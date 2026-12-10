import { Injectable, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, type SelectQueryBuilder } from "typeorm";

import { AgentApproval } from "../entities/agent-approval.entity";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentPolicySnapshotService } from "../boundary/agent-policy-snapshot.service";
import {
  classifyGrantPolicyState,
  computeApprovalPolicyFingerprint,
} from "./agent-approvals.service";
import {
  buildGrantInventoryCsvWithMeta,
  type GrantInventoryCsvBuildResult,
  type GrantInventoryCsvRow,
} from "./agent-grant-inventory-csv";
import type {
  AgentGrantInventoryExportQueryDto,
  AgentGrantInventoryItemDto,
  AgentGrantInventoryQueryDto,
  AgentGrantInventoryResponseDto,
  AgentGrantInventorySummaryDto,
} from "../dto/agent-grant-inventory.dto";

/** Active grant expiry window counted as "expiring soon" (24h). */
const EXPIRING_SOON_MS = 24 * 60 * 60 * 1_000;

/** CSV 导出行上限（超过即有痕截断，追加 `# truncated at …` 标记）。 */
const EXPORT_ROW_CAP = 10_000;

/** QueryBuilder 原始行：仅内部分类用；`policyFingerprint` 不进响应投影。 */
interface RawInventoryRow {
  sessionId: string;
  sessionTitle: string | null;
  sessionCreatedBy: string | null;
  approvalKey: string;
  toolName: string;
  decidedBy: string | null;
  decidedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  policyFingerprint: string | null;
}

/**
 * R309 · 全局会话级免审授权只读盘点（ADMIN-only，零写操作）。
 *
 * ## 谓词口径（与既有 `listActiveSessionGrants` 同形）
 * `scope='session' AND status='granted' AND expiresAt > now AND revokedAt IS NULL`，
 * `innerJoin agent_sessions`——会话已清理的孤儿授权不展示（不 leftJoin 造空标题）。
 *
 * ## 策略态汇总与 `classifyGrantPolicyState` 逐分支等价
 *  · `currentFingerprint === null`（快照缺席）：`current=stale=0`、`unknown=total`，
 *    每行派生 `unknown` / `usable=null`，列表仍 200，绝不 503；
 *  · 非空：`current` = 指纹与当前相等的行（SQL `policyFingerprint = :fp` 自然排除
 *    NULL 指纹行，与纯函数 `rowFingerprint !== null && === current` 同分支）；
 *    `unknown=0`；`stale = total - current`（含 NULL 指纹行与不匹配行）。
 *
 * ## R311 · policyState 明细过滤
 * `policyState` 只收窄 items 与过滤后 total；`summary` 恒定按 username/toolName
 * 统计全集（不含状态谓词），点卡片切状态时 KPI 数字不跳。谓词分支见
 * `applyPolicyStateFilter`，与 `classifyGrantPolicyState` 逐分支等价。
 *
 * ## 白名单投影
 * 响应只取核对所需字段；`preview` / `argsDigest` / `policyFingerprint` / `reason` /
 * 原始参数 / `detail` 不被 select 之外的任何形式带出。
 */
@Injectable()
export class AgentGrantInventoryService {
  constructor(
    @InjectRepository(AgentApproval)
    private readonly approvals: Repository<AgentApproval>,
    // 快照缺席（裁剪部署 / 单测装配）⇒ 指纹 null，派生 unknown，不崩。
    @Optional()
    private readonly policySnapshot?: AgentPolicySnapshotService | null,
  ) {}

  /** 盘点入口：分页清单 + 同条件策略态汇总。 */
  async list(
    query: AgentGrantInventoryQueryDto,
  ): Promise<AgentGrantInventoryResponseDto> {
    const now = new Date();
    // DTO 已用 @Type(Number) + IsInt 收口；这里再 Number() 一次兜底字符串残留。
    const page = Number(query.page) || 1;
    const pageSize = Number(query.pageSize) || 20;
    const currentFingerprint = this.currentFingerprint();

    const owner = query.username
      ? this.normalizeOwner(query.username)
      : undefined;

    // summary **故意不吃** policyState：KPI 卡片必须恒定反映全集口径（只按
    // username/toolName 收敛），点卡片切状态时数字不跳；过滤只作用于 items 与 total。
    const summary = await this.summarize(
      now,
      owner,
      query.toolName,
      currentFingerprint,
    );

    // items 与过滤后 total 共用受限 QB（base + policyState 谓词）。count 走
    // `clone()`：不把后续 select/order/offset/limit 叠加到计数那份上。
    const itemsQb = this.buildBaseQuery(now, owner, query.toolName);
    this.applyPolicyStateFilter(itemsQb, query.policyState, currentFingerprint);
    const total = await itemsQb.clone().getCount();

    // `select` 而非默认全列投影：`preview` / `argsDigest` / `reason` 连**读都不读**
    // （默认 QueryBuilder 会把实体全列 select 出来），只取白名单字段 + 分类所需的
    // `policyFingerprint`（后者只在内存里用于派生 policyState，不出域）。
    this.attachInventoryProjection(itemsQb);
    const rows = await itemsQb
      .offset((page - 1) * pageSize)
      .limit(pageSize)
      .getRawMany<RawInventoryRow>();

    const items: AgentGrantInventoryItemDto[] = rows.map((row) => ({
      sessionId: row.sessionId,
      sessionTitle: row.sessionTitle ?? null,
      sessionCreatedBy: row.sessionCreatedBy,
      approvalKey: row.approvalKey,
      toolName: row.toolName,
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      ...classifyGrantPolicyState(row.policyFingerprint, currentFingerprint),
    }));

    return { items, total, page, pageSize, summary };
  }

  /**
   * R314 · 导出当前筛选下的**全部** active 会话级授权为 CSV（无分页）。
   *
   * 过滤/谓词/投影与 `list` **共用同一套装配**：`buildBaseQuery` +
   * `applyPolicyStateFilter` + `attachInventoryProjection`，不复制第二份过滤逻辑
   * （复制就会与列表漂移，审计场景最不能有）。查询多取 1 行（`cap + 1`）判断是否
   * 超限；CSV 组装与截断标记由纯函数 `buildGrantInventoryCsvWithMeta` 完成，并
   * 返回同一判定下的 `rowCount/truncated` 供响应头与审计使用。
   */
  async exportCsv(
    query: AgentGrantInventoryExportQueryDto,
  ): Promise<GrantInventoryCsvBuildResult> {
    const now = new Date();
    const currentFingerprint = this.currentFingerprint();
    const owner = query.username
      ? this.normalizeOwner(query.username)
      : undefined;

    const qb = this.buildBaseQuery(now, owner, query.toolName);
    this.applyPolicyStateFilter(qb, query.policyState, currentFingerprint);
    this.attachInventoryProjection(qb);

    const rows = await qb
      .limit(EXPORT_ROW_CAP + 1)
      .getRawMany<RawInventoryRow>();

    const items: GrantInventoryCsvRow[] = rows.map((row) => ({
      sessionId: row.sessionId,
      sessionTitle: row.sessionTitle ?? null,
      sessionCreatedBy: row.sessionCreatedBy,
      approvalKey: row.approvalKey,
      toolName: row.toolName,
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      ...classifyGrantPolicyState(row.policyFingerprint, currentFingerprint),
    }));

    return buildGrantInventoryCsvWithMeta(items, EXPORT_ROW_CAP);
  }

  /**
   * 共享白名单投影 + 排序：列表与导出走同一处，避免两份 select/order 漂移。
   * `policyFingerprint` 只在内存用于派生 policyState，不出域。
   */
  private attachInventoryProjection(
    qb: SelectQueryBuilder<AgentApproval>,
  ): void {
    qb.select('s."id"', "sessionId")
      .addSelect("s.title", "sessionTitle")
      .addSelect('s."createdBy"', "sessionCreatedBy")
      .addSelect('a."approvalKey"', "approvalKey")
      .addSelect('a."toolName"', "toolName")
      .addSelect('a."decidedBy"', "decidedBy")
      .addSelect('a."decidedAt"', "decidedAt")
      .addSelect('a."expiresAt"', "expiresAt")
      .addSelect('a."createdAt"', "createdAt")
      .addSelect('a."policyFingerprint"', "policyFingerprint")
      .orderBy('a."expiresAt"', "ASC")
      .addOrderBy('a."approvalKey"', "ASC");
  }

  /** 同一过滤条件的聚合汇总（不受分页影响；不逐行拉全表）。 */
  private async summarize(
    now: Date,
    owner: string | undefined,
    toolName: string | undefined,
    currentFingerprint: string | null,
  ): Promise<AgentGrantInventorySummaryDto> {
    const total = await this.buildBaseQuery(now, owner, toolName).getCount();

    const expiringSoon = await this.buildBaseQuery(now, owner, toolName)
      .andWhere('a."expiresAt" <= :soon', {
        soon: new Date(now.getTime() + EXPIRING_SOON_MS),
      })
      .getCount();

    if (currentFingerprint === null) {
      // 快照缺席：全部归 unknown，不参与 current/stale 计数（与纯函数 null 分支一致）。
      return { total, current: 0, stale: 0, unknown: total, expiringSoon };
    }

    const current = await this.buildBaseQuery(now, owner, toolName)
      .andWhere('a."policyFingerprint" = :fp', { fp: currentFingerprint })
      .getCount();

    return {
      total,
      current,
      stale: total - current,
      unknown: 0,
      expiringSoon,
    };
  }

  /**
   * policyState 明细过滤谓词，分支口径与 `classifyGrantPolicyState` 逐分支等价：
   *
   *  · 快照可用（`currentFingerprint !== null`）：
   *    - `current` ⇒ 指纹相等（`= :fp`，NULL 指纹行自然排除）；
   *    - `stale` ⇒ `IS DISTINCT FROM :fp`，**必须含 NULL 指纹行**
   *      （NULL 与任意值 DISTINCT，归 stale，同纯函数口径）；
   *    - `unknown` ⇒ 恒 0 行（`1 = 0`），此态在快照可用时不可达。
   *  · 快照缺席（`currentFingerprint === null`）：
   *    - `unknown` ⇒ 不加额外谓词（全部 active 行都归 unknown）；
   *    - `current` / `stale` ⇒ 恒 0 行。
   *  · 未传 ⇒ 不加谓词（与 R309 行为完全一致）。
   */
  private applyPolicyStateFilter(
    qb: SelectQueryBuilder<AgentApproval>,
    policyState: AgentGrantInventoryQueryDto["policyState"],
    currentFingerprint: string | null,
  ): void {
    if (policyState === undefined) return;

    if (currentFingerprint !== null) {
      if (policyState === "current") {
        qb.andWhere('a."policyFingerprint" = :fp', {
          fp: currentFingerprint,
        });
        return;
      }
      if (policyState === "stale") {
        qb.andWhere('a."policyFingerprint" IS DISTINCT FROM :fp', {
          fp: currentFingerprint,
        });
        return;
      }
      // unknown：快照可用时不可达，恒 0 行。
      qb.andWhere("1 = 0");
      return;
    }

    // 快照缺席：只有 unknown 有行；current/stale 恒 0。
    if (policyState === "unknown") return;
    qb.andWhere("1 = 0");
  }

  /** 共享谓词：active session 授权 + innerJoin 会话 + 可选等值过滤。 */
  private buildBaseQuery(
    now: Date,
    owner: string | undefined,
    toolName: string | undefined,
  ): SelectQueryBuilder<AgentApproval> {
    const qb = this.approvals
      .createQueryBuilder("a")
      .innerJoin(AgentSession, "s", 's."id" = a."sessionId"')
      .where("a.scope = :scope", { scope: "session" })
      .andWhere("a.status = :status", { status: "granted" })
      .andWhere('a."expiresAt" > :now', { now })
      .andWhere('a."revokedAt" IS NULL');

    if (owner !== undefined) {
      qb.andWhere('s."createdBy" = :owner', { owner });
    }
    if (toolName !== undefined) {
      qb.andWhere('a."toolName" = :toolName', { toolName });
    }
    return qb;
  }

  /**
   * 当前策略指纹：从快照四项策略值 + `executableSourceGate` 走既有单一派生点
   * `computeApprovalPolicyFingerprint`（不复制指纹算法）。快照缺席返回 null。
   */
  private currentFingerprint(): string | null {
    const snapshot = this.policySnapshot?.getSnapshot();
    if (!snapshot) return null;
    return computeApprovalPolicyFingerprint({
      ...snapshot.policy,
      executableSourceGate: snapshot.executableSourceGate,
    });
  }

  /**
   * 发起人归一化：入参带 `user:` 前缀先剥离一次再拼回，避免 `user:user:x`。
   * `system:` 等其它主体前缀不在本过滤面语义内（本端点只按 `user:<username>` 匹配）。
   */
  private normalizeOwner(username: string): string {
    const trimmed = username.trim();
    const UNPREFIX = "user:";
    const unprefixed = trimmed.startsWith(UNPREFIX)
      ? trimmed.slice(UNPREFIX.length)
      : trimmed;
    return `${UNPREFIX}${unprefixed}`;
  }
}
