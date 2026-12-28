import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import {
  DataSource,
  EntityManager,
  FindOptionsWhere,
  IsNull,
  Not,
  Repository,
} from "typeorm";

import {
  paginate,
  type PaginatedEnvelope,
} from "../../common/dto/pagination.dto";
import { AppError } from "../../common/errors/app-error";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import {
  Memory,
  type MemoryGovernanceStatus,
} from "../memory/entities/memory.entity";
import {
  MemoryConsolidationRevision,
  type MemoryConsolidationOperation,
  type MemoryConsolidationOperationAction,
  type MemoryConsolidationRevisionSummary,
  type MemoryConsolidationSnapshot,
  type MemoryConsolidationTriggerMode,
} from "./memory-consolidation-revision.entity";

/** 事务级 advisory lock：串行化整合执行、revision_seq 递增与回滚，避免并发覆盖或序号竞争。 */
export const MEMORY_CONSOLIDATION_LOCK_KEY = "memory_consolidation:run";
export const MEMORY_CONSOLIDATION_LOCK_SQL =
  "SELECT pg_advisory_xact_lock(hashtext($1))";

const REVISION_RECORD_SAVEPOINT = "mem_consol_rev_rec";
const DEFAULT_CONTENT_PREVIEW_LENGTH = 120;

const VALID_MEMORY_STATUSES = new Set<MemoryGovernanceStatus>([
  "active",
  "superseded",
  "archived",
  "pending_review",
]);

export interface RecordMemoryConsolidationRevisionInput {
  triggerMode: MemoryConsolidationTriggerMode;
  actorUserId?: number | null;
  summary: MemoryConsolidationRevisionSummary;
  operations: MemoryConsolidationOperation[];
}

export interface ListMemoryConsolidationRevisionsOptions {
  page?: number;
  pageSize?: number;
  triggerMode?: MemoryConsolidationTriggerMode;
  rolledBack?: boolean | "true" | "false";
}

export interface MemoryConsolidationRevisionListItem {
  id: string;
  revisionSeq: number;
  triggerMode: MemoryConsolidationTriggerMode;
  actorUserId: number | null;
  summary: MemoryConsolidationRevisionSummary;
  affectedCount: number;
  rolledBackAt: string | null;
  rolledBackByUserId: number | null;
  createdAt: string;
}

export interface MemoryConsolidationDiffGroups {
  merged: MemoryConsolidationOperation[];
  decayed: MemoryConsolidationOperation[];
  archived: MemoryConsolidationOperation[];
  gc: MemoryConsolidationOperation[];
}

export interface MemoryConsolidationRevisionDiff {
  id: string;
  revisionSeq: number;
  triggerMode: MemoryConsolidationTriggerMode;
  actorUserId: number | null;
  affectedCount: number;
  operationCount: number;
  rolledBackAt: string | null;
  rolledBackByUserId: number | null;
  createdAt: string;
  summary: MemoryConsolidationRevisionSummary;
  groupCounts: Record<MemoryConsolidationOperationAction, number>;
  groups: MemoryConsolidationDiffGroups;
}

export interface MemoryConsolidationRollbackActor {
  userId?: number | null;
  username?: string | null;
}

export interface MemoryConsolidationRollbackResult {
  id: string;
  revisionSeq: number;
  affectedCount: number;
  restoredCount: number;
  skippedCount: number;
  missingMemoryIds: string[];
  rolledBackAt: string;
  rolledBackByUserId: number | null;
}

/**
 * 记忆自动整合版本修订服务：持久化修订历史、按操作类型分组 Diff 与事务内原子回滚。
 */
@Injectable()
export class MemoryConsolidationRevisionService {
  private readonly logger = new Logger(MemoryConsolidationRevisionService.name);

  constructor(
    @InjectRepository(MemoryConsolidationRevision)
    private readonly revisionRepo: Repository<MemoryConsolidationRevision>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * 写入一条修订记录；若传入事务 `manager`，直接在调用方事务内落盘。
   * 调用方在事务内应先持有 `MEMORY_CONSOLIDATION_LOCK_KEY` 锁，确保 `revision_seq` 严格单调无冲突。
   */
  async recordRevision(
    input: RecordMemoryConsolidationRevisionInput,
    manager?: EntityManager,
  ): Promise<MemoryConsolidationRevision> {
    const repo = manager
      ? manager.getRepository(MemoryConsolidationRevision)
      : this.revisionRepo;

    const latestRows = await repo.find({
      order: { revisionSeq: "DESC" },
      take: 1,
      select: { id: true, revisionSeq: true },
    });
    const latest = latestRows[0];
    const nextSeq = latest ? Number(latest.revisionSeq) + 1 : 1;

    const operations = Array.isArray(input.operations) ? input.operations : [];
    const affectedCount = new Set(operations.map((op) => op.memoryId)).size;

    const entity = repo.create({
      revisionSeq: nextSeq,
      triggerMode: input.triggerMode,
      actorUserId:
        typeof input.actorUserId === "number" ? input.actorUserId : null,
      summaryJson: input.summary,
      operationsJson: operations,
      affectedCount,
      rolledBackAt: null,
      rolledBackByUserId: null,
    });
    return repo.save(entity);
  }

  /**
   * 事务内带 PostgreSQL SAVEPOINT 的 fail-safe 落盘：
   *  - 正常路径与记忆变更同事务原子提交；
   *  - 若修订落盘意外报错（如迁移未执行），回滚至 SAVEPOINT 恢复外层事务状态，绝不打断记忆整合。
   */
  async recordRevisionSafelyInTransaction(
    manager: EntityManager,
    input: RecordMemoryConsolidationRevisionInput,
  ): Promise<MemoryConsolidationRevision | null> {
    await manager.query(`SAVEPOINT ${REVISION_RECORD_SAVEPOINT}`);
    try {
      const saved = await this.recordRevision(input, manager);
      await manager.query(`RELEASE SAVEPOINT ${REVISION_RECORD_SAVEPOINT}`);
      return saved;
    } catch (err: unknown) {
      await manager
        .query(`ROLLBACK TO SAVEPOINT ${REVISION_RECORD_SAVEPOINT}`)
        .catch((): void => undefined);
      this.logger.warn(
        `memory consolidation revision record failed inside tx (fail-safe): err=${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  /** 分页查询历史修订（默认按 revisionSeq 倒序，列表投影跳过大体积 operations_json）。 */
  async listRevisions(
    options: ListMemoryConsolidationRevisionsOptions = {},
  ): Promise<PaginatedEnvelope<MemoryConsolidationRevisionListItem>> {
    const page = clampPage(options.page, 1);
    const pageSize = clampPageSize(options.pageSize, 20);

    const where: FindOptionsWhere<MemoryConsolidationRevision> = {};
    if (options.triggerMode === "cron" || options.triggerMode === "manual") {
      where.triggerMode = options.triggerMode;
    }
    const rolledBackFilter = parseOptionalBoolean(options.rolledBack);
    if (rolledBackFilter === true) {
      where.rolledBackAt = Not(IsNull());
    } else if (rolledBackFilter === false) {
      where.rolledBackAt = IsNull();
    }

    const [rows, total] = await this.revisionRepo.findAndCount({
      where,
      select: {
        id: true,
        revisionSeq: true,
        triggerMode: true,
        actorUserId: true,
        summaryJson: true,
        affectedCount: true,
        rolledBackAt: true,
        rolledBackByUserId: true,
        createdAt: true,
      },
      order: { revisionSeq: "DESC", createdAt: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    const items: MemoryConsolidationRevisionListItem[] = rows.map((row) => ({
      id: row.id,
      revisionSeq: Number(row.revisionSeq),
      triggerMode: row.triggerMode,
      actorUserId: row.actorUserId ?? null,
      summary: row.summaryJson,
      affectedCount: Number(row.affectedCount ?? 0),
      rolledBackAt: toIsoOrNull(row.rolledBackAt),
      rolledBackByUserId: row.rolledBackByUserId ?? null,
      createdAt: toIsoString(row.createdAt),
    }));

    return paginate(items, total, page, pageSize);
  }

  /** 查询指定修订的详细 Diff（按 merged / decayed / archived / gc 四类分组）。 */
  async getRevisionDiff(id: string): Promise<MemoryConsolidationRevisionDiff> {
    const row = await this.revisionRepo.findOne({ where: { id } });
    if (!row) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Memory consolidation revision ${id} not found`,
      });
    }

    const operations = Array.isArray(row.operationsJson)
      ? row.operationsJson
      : [];
    const groups = groupConsolidationOperations(operations);

    return {
      id: row.id,
      revisionSeq: Number(row.revisionSeq),
      triggerMode: row.triggerMode,
      actorUserId: row.actorUserId ?? null,
      affectedCount: Number(row.affectedCount ?? 0),
      operationCount: operations.length,
      rolledBackAt: toIsoOrNull(row.rolledBackAt),
      rolledBackByUserId: row.rolledBackByUserId ?? null,
      createdAt: toIsoString(row.createdAt),
      summary: row.summaryJson,
      groupCounts: {
        merged: groups.merged.length,
        decayed: groups.decayed.length,
        archived: groups.archived.length,
        gc: groups.gc.length,
      },
      groups,
    };
  }

  /**
   * 事务内原子回滚指定修订：
   *  1. 获取事务级 advisory lock 与修订行悲观写锁；
   *  2. 若已回滚则直接抛 409 Conflict（严格幂等护栏）；
   *  3. 将所有受影响记忆行恢复至本修订首次变更前的 `{ status, vitality, supersededById }`；
   *  4. 条件更新 `rolled_back_at` / `rolled_back_by_user_id`；
   *  5. 提交后旁路写审计日志（fail-open）。
   */
  async rollbackRevision(
    id: string,
    actor: MemoryConsolidationRollbackActor = {},
  ): Promise<MemoryConsolidationRollbackResult> {
    const actorUserId = typeof actor.userId === "number" ? actor.userId : null;

    const result = await this.dataSource.transaction(async (manager) => {
      await manager.query(MEMORY_CONSOLIDATION_LOCK_SQL, [
        MEMORY_CONSOLIDATION_LOCK_KEY,
      ]);

      const revision = await manager.findOne(MemoryConsolidationRevision, {
        where: { id },
        lock: { mode: "pessimistic_write" },
      });

      if (!revision) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: `Memory consolidation revision ${id} not found`,
        });
      }

      if (revision.rolledBackAt) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `Memory consolidation revision #${revision.revisionSeq} (${revision.id}) was already rolled back at ${toIsoString(revision.rolledBackAt)}`,
        });
      }

      const targets = buildRollbackRestoreTargets(revision.operationsJson);
      let restoredCount = 0;
      const missingMemoryIds: string[] = [];

      for (const [memoryId, before] of targets.entries()) {
        const updateRes = await manager.update(
          Memory,
          { id: memoryId },
          {
            status: before.status,
            vitality: before.vitality,
            supersededById: before.supersededById,
          },
        );
        if ((updateRes.affected ?? 0) > 0) {
          restoredCount += 1;
        } else {
          missingMemoryIds.push(memoryId);
        }
      }

      const rolledBackAt = new Date();
      const markRes = await manager.update(
        MemoryConsolidationRevision,
        { id: revision.id, rolledBackAt: IsNull() },
        {
          rolledBackAt,
          rolledBackByUserId: actorUserId,
        },
      );
      if ((markRes.affected ?? 0) !== 1) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `Memory consolidation revision #${revision.revisionSeq} (${revision.id}) was already rolled back`,
        });
      }

      return {
        id: revision.id,
        revisionSeq: Number(revision.revisionSeq),
        affectedCount: Number(revision.affectedCount ?? targets.size),
        restoredCount,
        skippedCount: missingMemoryIds.length,
        missingMemoryIds,
        rolledBackAt: rolledBackAt.toISOString(),
        rolledBackByUserId: actorUserId,
      };
    });

    await this.writeAudit({
      action: "memory_governance.memory_consolidate_rollback",
      resource: "memory_consolidation_revision",
      resourceId: result.id,
      userId: actorUserId ?? undefined,
      username: actor.username ?? undefined,
      detail: {
        revisionId: result.id,
        revisionSeq: result.revisionSeq,
        affectedCount: result.affectedCount,
        restoredCount: result.restoredCount,
        skippedCount: result.skippedCount,
        missingMemoryIds: result.missingMemoryIds,
        rolledBackAt: result.rolledBackAt,
      },
    });

    return result;
  }

  private async writeAudit(payload: {
    action: string;
    resource: string;
    resourceId?: string;
    userId?: number;
    username?: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `memory consolidation revision audit write failed (fail-open): action=${payload.action} err=${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

// -------------------------------------------------------------------- 纯函数

/** 生成紧凑正文预览（折叠空白并按上限截断，供 diff 展示；绝不用于回滚覆盖正文）。 */
export function buildContentPreview(
  content: string | null | undefined,
  maxLength = DEFAULT_CONTENT_PREVIEW_LENGTH,
): string {
  if (!content) return "";
  const normalized = content.replace(/\s+/g, " ").trim();
  const limit = Math.max(8, Math.trunc(maxLength));
  if (normalized.length <= limit) return normalized;
  return `${normalized.slice(0, limit - 1)}…`;
}

/** 按操作类型将操作明细分组为 merged / decayed / archived / gc。 */
export function groupConsolidationOperations(
  operations: readonly MemoryConsolidationOperation[] | null | undefined,
): MemoryConsolidationDiffGroups {
  const groups: MemoryConsolidationDiffGroups = {
    merged: [],
    decayed: [],
    archived: [],
    gc: [],
  };
  if (!Array.isArray(operations)) return groups;

  for (const op of operations) {
    if (!op || typeof op !== "object") continue;
    switch (op.action) {
      case "merged":
        groups.merged.push(op);
        break;
      case "decayed":
        groups.decayed.push(op);
        break;
      case "archived":
        groups.archived.push(op);
        break;
      case "gc":
        groups.gc.push(op);
        break;
      default:
        break;
    }
  }
  return groups;
}

/**
 * 为每条受影响记忆计算回滚目标快照：取该记忆在本修订中**首次**变更前的 `before` 状态。
 * （若同一条记忆在单轮内先 decay 再 archive/merge/gc，首次 `before` 完整还原到整合前初态。）
 */
export function buildRollbackRestoreTargets(
  operations: readonly MemoryConsolidationOperation[] | null | undefined,
): Map<string, MemoryConsolidationSnapshot> {
  const targets = new Map<string, MemoryConsolidationSnapshot>();
  if (!Array.isArray(operations)) return targets;

  for (const op of operations) {
    if (!op || typeof op.memoryId !== "string" || !op.memoryId) continue;
    if (targets.has(op.memoryId)) continue;
    const before = op.before;
    if (!before || typeof before !== "object") continue;

    const status: MemoryGovernanceStatus = VALID_MEMORY_STATUSES.has(
      before.status,
    )
      ? before.status
      : "active";
    const rawVitality = Number(before.vitality);
    const vitality = Number.isFinite(rawVitality)
      ? Math.min(1, Math.max(0, rawVitality))
      : 1;
    const supersededById =
      typeof before.supersededById === "string" &&
      before.supersededById.trim().length > 0
        ? before.supersededById
        : null;

    targets.set(op.memoryId, {
      status,
      vitality,
      supersededById,
      contentPreview:
        typeof before.contentPreview === "string" ? before.contentPreview : "",
    });
  }

  return targets;
}

function parseOptionalBoolean(
  value: boolean | "true" | "false" | undefined,
): boolean | undefined {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return undefined;
}

function toIsoString(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return toIsoString(value);
}
