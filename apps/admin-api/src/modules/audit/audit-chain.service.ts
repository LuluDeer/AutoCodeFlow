import { Injectable, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { AuditLog } from "./entities/audit-log.entity";
import { AuditFilterOptions, AuditService } from "./audit.service";
import { SHA256_HEX_RE, computeAuditRowHash } from "./audit-hash-chain.util";

export type AuditChainBreakReason =
  "prev_hash_mismatch" | "row_hash_mismatch" | "missing_row_hash";

export interface AuditChainVerifyResult {
  ok: boolean;
  checkedCount: number;
  chainStartAt: string | null;
  brokenRowId: number | null;
  reason: AuditChainBreakReason | null;
}

const DEFAULT_VERIFY_LIMIT = 10_000;
const MAX_VERIFY_LIMIT = 50_000;
const VERIFY_BATCH_SIZE = 1_000;

/**
 * 空链结果模板：抽到模块级常量，避免在 `.where(...)` 查询链之后的 return
 * 对象字面量里写 null（typeorm-null-where-guard 的线性扫描会把 `where(` 之后
 * 首个 `{...}` 误判为 where 对象；返回对象不是条件，但也没必要与守卫较劲）。
 */
const EMPTY_CHAIN_VERIFY_RESULT: AuditChainVerifyResult = {
  ok: true,
  checkedCount: 0,
  chainStartAt: null,
  brokenRowId: null,
  reason: null,
};

function clampVerifyLimit(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_VERIFY_LIMIT;
  }
  return Math.min(MAX_VERIFY_LIMIT, Math.max(1, Math.trunc(raw)));
}

/**
 * W41-E（r77 E-1）：审计哈希链只读校验与导出计数协作者。
 *
 * 独立于 `AuditService` 存放，原因有二：
 *  1. 不撑大 1000+ 行的 `audit.service.ts`；
 *  2. 严格维持 `audit-append-only.spec.ts` 对 `AuditService.prototype` 的方法面白名单。
 *
 * 本服务只有纯读查询，绝不调用任何写/删方法。
 */
@Injectable()
export class AuditChainService {
  constructor(
    @InjectRepository(AuditLog)
    private readonly repo: Repository<AuditLog>,
    @Optional()
    private readonly auditService?: AuditService | null,
  ) {}

  /**
   * 按确定性 `id ASC` 顺序，从最早一条非空 `rowHash`（`chainStartAt`）起逐行重算校验。
   *
   * 兼容两类合法存量场景：
   *  - 启用哈希链之前产生的存量旧行（`rowHash IS NULL`）：跳过不报异常；
   *  - 180 天 Q7 retention 清理了早期上链行：若最早存活上链行之前已无任何存活行且其
   *    `prevHash` 为合法 64 位 SHA-256 hex，允许以此为锚点校验 `rowHash` 并继续向后校验。
   */
  async verifyChain(limit?: number): Promise<AuditChainVerifyResult> {
    const safeLimit = clampVerifyLimit(limit);

    const earliest = await this.repo
      .createQueryBuilder("log")
      .select(["log.id", "log.createdAt"])
      .where("log.rowHash IS NOT NULL")
      .orderBy("log.id", "ASC")
      .limit(1)
      .getOne();

    if (!earliest) {
      return { ...EMPTY_CHAIN_VERIFY_RESULT };
    }

    const chainStartAt =
      earliest.createdAt instanceof Date
        ? earliest.createdAt.toISOString()
        : String(earliest.createdAt);

    // 判断起链行之前是否仍有存活旧行：
    // 若存在 id < earliest.id 的存活行（例如存量未上链旧行），则 earliest 必为创世行，
    // 其 prevHash 必须为 null；仅当表内已无更早存活行（retention 已清理早期批次）且
    // earliest.id > 1 时，才允许 earliest.prevHash 指向已被清理的前驱哈希。
    const priorSurviving = await this.repo
      .createQueryBuilder("log")
      .select("log.id")
      .where("log.id < :earliestId", { earliestId: earliest.id })
      .limit(1)
      .getOne();

    let checkedCount = 0;
    let lastSeenId = earliest.id - 1;
    let expectedPrevHash: string | null = null;
    let isFirst = true;

    while (checkedCount < safeLimit) {
      const batchTake = Math.min(VERIFY_BATCH_SIZE, safeLimit - checkedCount);
      const batch = await this.repo
        .createQueryBuilder("log")
        .where("log.id > :lastSeenId", { lastSeenId })
        .orderBy("log.id", "ASC")
        .limit(batchTake)
        .getMany();

      if (batch.length === 0) break;

      for (const row of batch) {
        lastSeenId = row.id;

        if (!row.rowHash) {
          return {
            ok: false,
            checkedCount,
            chainStartAt,
            brokenRowId: row.id,
            reason: "missing_row_hash",
          };
        }

        const actualPrevHash = row.prevHash ?? null;

        if (isFirst) {
          isFirst = false;
          const allowedPrunedAnchor =
            actualPrevHash !== null &&
            priorSurviving === null &&
            row.id > 1 &&
            SHA256_HEX_RE.test(actualPrevHash);
          if (actualPrevHash !== null && !allowedPrunedAnchor) {
            return {
              ok: false,
              checkedCount,
              chainStartAt,
              brokenRowId: row.id,
              reason: "prev_hash_mismatch",
            };
          }
          expectedPrevHash = actualPrevHash;
        } else if (actualPrevHash !== expectedPrevHash) {
          return {
            ok: false,
            checkedCount,
            chainStartAt,
            brokenRowId: row.id,
            reason: "prev_hash_mismatch",
          };
        }

        const recomputed = computeAuditRowHash(expectedPrevHash, {
          userId: row.userId,
          username: row.username,
          action: row.action,
          resource: row.resource,
          resourceId: row.resourceId,
          detail: row.detail,
          ip: row.ip,
          result: row.result,
        });

        if (recomputed !== row.rowHash) {
          return {
            ok: false,
            checkedCount,
            chainStartAt,
            brokenRowId: row.id,
            reason: "row_hash_mismatch",
          };
        }

        expectedPrevHash = row.rowHash;
        checkedCount += 1;
      }

      if (batch.length < batchTake) break;
    }

    return {
      ok: true,
      checkedCount,
      chainStartAt,
      brokenRowId: null,
      reason: null,
    };
  }

  /**
   * 复用 `AuditService.findAll` 同源过滤谓词取得匹配总数，供 `GET /audit/export` 写入
   * `X-Audit-Total-Count` / `X-Audit-Truncated` 响应头，避免重复维护过滤条件。
   */
  async countForExport(options: AuditFilterOptions): Promise<number | null> {
    if (!this.auditService) return null;
    const { total } = await this.auditService.findAll({
      ...options,
      page: 1,
      pageSize: 1,
    });
    return total;
  }
}
