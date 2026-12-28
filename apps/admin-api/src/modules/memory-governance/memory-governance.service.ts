import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AppError } from "../../common/errors/app-error";
import { Memory } from "../memory/entities/memory.entity";
import type {
  AutoScoreMemoriesDto,
  ListConflictsQueryDto,
  ListGovernanceMemoriesDto,
  MergeMemoriesDto,
  MemoryMergeStrategy,
} from "./dto/memory-governance.dto";

/** 潜在冲突对的相似度阈值（词/字元 Jaccard）。 */
const CONFLICT_SIMILARITY_THRESHOLD = 0.65;
/** 参与两两比对的候选池上限（防 N² 爆库：先取最近 N 条 active，再内存分组比对）。 */
const CONFLICT_SCAN_CAP = 500;
/** 冲突对返回条数上限。 */
const CONFLICT_PAIR_CAP = 100;
/** 打分批量上限。 */
const AUTO_SCORE_MAX_LIMIT = 500;
/** 拼接合并后的正文长度上限（与私人记忆正文上限同口径 8000）。 */
const CONTENT_MAX_LENGTH = 8000;
/** 拼接分隔符。 */
const CONCAT_DELIMITER = "\n——\n";
/** 待审状态：写入审阅门，未通过前不进普通召回面（与迁移 0291 CHECK 同值域）。 */
const STATUS_PENDING_REVIEW = "pending_review";

/** 治理视角的记忆摘要（去掉内部列，供前端 / 冲突对 / 合并结果回显）。 */
export interface GovernanceMemorySummary {
  id: string;
  employeeId: string;
  scope: string;
  content: string;
  sensitivity: string;
  importance: number;
  status: string;
  supersededById: string | null;
  createdAt: Date;
}

export interface GovernanceStats {
  active: number;
  superseded: number;
  archived: number;
  lowImportance: number;
  avgImportance: number;
  candidateGroups: number;
}

export interface ConflictPair {
  memoryA: GovernanceMemorySummary;
  memoryB: GovernanceMemorySummary;
  similarity: number;
  reason: string;
}

export interface ScoredMemory {
  id: string;
  employeeId: string;
  current: number;
  proposed: number;
}

/**
 * W4-8 · 记忆治理服务。
 *
 * 职责：重要性打分、冲突对识别、合并（supersede 链）、归档 / 恢复、治理列表。
 * 所有状态写都走带前置状态谓词的条件 UPDATE（where 同时带 `id` 与 `status`），
 * 不用整行 `save()`；并发争抢由 affected 行数判定，0 行即 409 回滚。
 *
 * 审计走 `@Optional()` 旁路：standalone 装配没有 AuditModule 时静默跳过，不阻断业务写。
 */
@Injectable()
export class MemoryGovernanceService {
  private readonly logger = new Logger(MemoryGovernanceService.name);

  constructor(
    @InjectRepository(Memory)
    private readonly repo: Repository<Memory>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ---------------------------------------------------------------- 统计

  /** 治理概览：按状态聚合计数、平均 / 低重要性、可候选合并组数。 */
  async getStats(employeeId?: string): Promise<GovernanceStats> {
    const employeeCond = employeeId ? `WHERE "employee_id" = $1` : "";
    const params = employeeId ? [employeeId] : [];

    const aggRows = (await this.repo.manager.query(
      `
      SELECT
        count(*) FILTER (WHERE "status" = 'active')::int AS "active",
        count(*) FILTER (WHERE "status" = 'superseded')::int AS "superseded",
        count(*) FILTER (WHERE "status" = 'archived')::int AS "archived",
        count(*) FILTER (WHERE "status" = 'active' AND "importance" < 0.3)::int AS "lowImportance",
        COALESCE(AVG("importance") FILTER (WHERE "status" = 'active'), 0)::float AS "avgImportance"
      FROM "memory"
      ${employeeCond}
      `,
      params,
    )) as Array<Omit<GovernanceStats, "candidateGroups">>;

    const groupRows = (await this.repo.manager.query(
      `
      SELECT count(*)::int AS "candidateGroups"
        FROM (
          SELECT "employee_id", "scope"
            FROM "memory"
           WHERE "status" = 'active'
           ${employeeId ? `AND "employee_id" = $1` : ""}
           GROUP BY "employee_id", "scope"
          HAVING count(*) > 1
        ) g
      `,
      params,
    )) as Array<{ candidateGroups: number }>;

    const agg = aggRows[0] ?? {
      active: 0,
      superseded: 0,
      archived: 0,
      lowImportance: 0,
      avgImportance: 0,
    };
    return {
      active: agg.active,
      superseded: agg.superseded,
      archived: agg.archived,
      lowImportance: agg.lowImportance,
      avgImportance: Number(agg.avgImportance ?? 0),
      candidateGroups: groupRows[0]?.candidateGroups ?? 0,
    };
  }

  // ---------------------------------------------------------------- 打分

  /**
   * 一键智能打分：确定性规则重算 active 记忆的 importance。
   *
   * 规则公式（clamp 到 [0,1]）：
   *  - 基准 0.5；
   *  - 7 天内有更新 +0.15；超过 90 天未更新 -0.15；
   *  - kind='experience' +0.10；kind='episode' -0.05。
   * dryRun 只算不写库；真跑按条条件 UPDATE（where 带 `status='active'`）。
   */
  async autoScore(dto: AutoScoreMemoriesDto): Promise<{
    dryRun: boolean;
    total: number;
    updated: number;
    results: ScoredMemory[];
  }> {
    const employeeId = dto.employeeId?.trim() || undefined;
    const limit = Math.min(
      Math.max(Math.trunc(dto.limit ?? 100), 1),
      AUTO_SCORE_MAX_LIMIT,
    );

    const rows = await this.repo.find({
      where: { status: "active", ...(employeeId ? { employeeId } : {}) },
      order: { updatedAt: "DESC" },
      take: limit,
    });

    const results: ScoredMemory[] = rows.map((row) => ({
      id: row.id,
      employeeId: row.employeeId,
      current: row.importance,
      proposed: scoreMemory(row),
    }));

    if (dto.dryRun) {
      return { dryRun: true, total: results.length, updated: 0, results };
    }

    let updated = 0;
    for (const row of rows) {
      const proposed = scoreMemory(row);
      if (Math.abs(proposed - row.importance) < 1e-9) continue;
      const res = await this.repo.update(
        { id: row.id, status: "active" },
        { importance: proposed },
      );
      updated += res.affected ?? 0;
    }

    await this.writeAudit({
      action: "memory_governance.auto_score",
      resource: "memory",
      detail: {
        dryRun: false,
        employeeId,
        total: rows.length,
        updated,
      },
    });

    return { dryRun: false, total: rows.length, updated, results };
  }

  // ---------------------------------------------------------------- 冲突对

  /**
   * 潜在重复 / 冲突记忆对：同员工同 scope 下，词 / 字元 Jaccard ≥ 0.65。
   * 候选池限最近 500 条 active，内存分组两两比对，避免全表 N²。
   */
  async listConflicts(query: ListConflictsQueryDto): Promise<{
    items: ConflictPair[];
  }> {
    const employeeId = query.employeeId?.trim() || undefined;
    const pairCap = Math.min(
      Math.max(Math.trunc(query.limit ?? 20), 1),
      CONFLICT_PAIR_CAP,
    );

    const pool = await this.repo.find({
      where: { status: "active", ...(employeeId ? { employeeId } : {}) },
      order: { createdAt: "DESC" },
      take: CONFLICT_SCAN_CAP,
    });

    const groups = new Map<string, Memory[]>();
    for (const row of pool) {
      const key = `${row.employeeId}::${row.scope}`;
      const list = groups.get(key);
      if (list) list.push(row);
      else groups.set(key, [row]);
    }

    const items: ConflictPair[] = [];
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i += 1) {
        for (let j = i + 1; j < list.length; j += 1) {
          const a = list[i];
          const b = list[j];
          const similarity = jaccard(tokenize(a.content), tokenize(b.content));
          if (similarity < CONFLICT_SIMILARITY_THRESHOLD) continue;
          items.push({
            memoryA: summarize(a),
            memoryB: summarize(b),
            similarity: Number(similarity.toFixed(4)),
            reason: `同一员工同一范围内内容相似度 ${(similarity * 100).toFixed(1)}%，可能是重复或冲突记忆`,
          });
          if (items.length >= pairCap) return { items };
        }
      }
    }
    return { items };
  }

  // ---------------------------------------------------------------- 合并

  /**
   * 合并两条 active 记忆：事务内悲观锁两条行，按策略定 winner / loser；
   * loser 条件更新为 `superseded` 并指向 winner；winner 保留内容 / 取重要性最大值。
   * 并发下任一条件更新命中 0 行即 409 回滚，绝不二次覆盖。
   */
  async merge(
    dto: MergeMemoriesDto,
    actor: AuthUser,
  ): Promise<{
    winner: GovernanceMemorySummary;
    loser: GovernanceMemorySummary;
  }> {
    const strategy: MemoryMergeStrategy = dto.strategy;

    return this.dataSource.transaction(async (manager) => {
      const source = await manager.findOne(Memory, {
        where: { id: dto.sourceId },
        lock: { mode: "pessimistic_write" },
      });
      const target = await manager.findOne(Memory, {
        where: { id: dto.targetId },
        lock: { mode: "pessimistic_write" },
      });

      if (!source || !target) {
        throw new AppError("MEMORY_GOVERNANCE_NOT_FOUND", {
          sourceId: dto.sourceId,
          targetId: dto.targetId,
        });
      }
      if (source.id === target.id) {
        throw new AppError("MEMORY_GOVERNANCE_SELF_MERGE", {
          id: source.id,
        });
      }
      if (source.status !== "active") {
        throw new AppError("MEMORY_GOVERNANCE_ALREADY_SUPERSEDED", {
          id: source.id,
          status: source.status,
        });
      }
      if (target.status !== "active") {
        throw new AppError("MEMORY_GOVERNANCE_INVALID_TARGET", {
          id: target.id,
          status: target.status,
        });
      }

      let winner: Memory;
      let loser: Memory;
      let winnerContent: string;
      if (strategy === "keep_source") {
        winner = source;
        loser = target;
        winnerContent = source.content;
      } else if (strategy === "concat") {
        winner = target;
        loser = source;
        winnerContent = concatContent(source.content, target.content);
      } else {
        winner = target;
        loser = source;
        winnerContent = target.content;
      }

      const loserUpdate = await manager.update(
        Memory,
        { id: loser.id, status: "active" },
        { status: "superseded", supersededById: winner.id },
      );
      if ((loserUpdate.affected ?? 0) !== 1) {
        throw new AppError("MEMORY_GOVERNANCE_VERSION_CONFLICT", {
          id: loser.id,
        });
      }

      const winnerContentChanged =
        winnerContent.trim() !== winner.content.trim();
      const winnerImportance = Math.max(winner.importance, loser.importance);
      const winnerUpdate = await manager.update(
        Memory,
        { id: winner.id, status: "active" },
        {
          ...(winnerContentChanged ? { content: winnerContent } : {}),
          importance: winnerImportance,
        },
      );
      if ((winnerUpdate.affected ?? 0) !== 1) {
        throw new AppError("MEMORY_GOVERNANCE_VERSION_CONFLICT", {
          id: winner.id,
        });
      }

      await this.writeAudit({
        action: "memory_governance.merge",
        resource: "memory",
        resourceId: winner.id,
        userId: actor.id,
        username: actor.username,
        detail: {
          winnerId: winner.id,
          loserId: loser.id,
          sourceId: source.id,
          targetId: target.id,
          strategy,
          winnerContentChanged,
          winnerImportance,
        },
      });

      const winnerAfter = await manager.findOne(Memory, {
        where: { id: winner.id },
      });
      const loserAfter = await manager.findOne(Memory, {
        where: { id: loser.id },
      });
      return {
        winner: summarize(winnerAfter ?? winner),
        loser: summarize(loserAfter ?? loser),
      };
    });
  }

  // ---------------------------------------------------------------- 归档 / 恢复

  /** 归档：仅 active 可归档；已 superseded / archived 返回明确业务冲突。 */
  async archive(id: string, actor: AuthUser): Promise<GovernanceMemorySummary> {
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("MEMORY_GOVERNANCE_NOT_FOUND", { id });
    }
    if (existing.status === "superseded") {
      throw new AppError("MEMORY_GOVERNANCE_INVALID_STATUS", {
        id,
        status: existing.status,
      });
    }
    if (existing.status === "archived") {
      return summarize(existing);
    }

    const res = await this.repo.update(
      { id, status: "active" },
      { status: "archived" },
    );
    if ((res.affected ?? 0) !== 1) {
      throw new AppError("MEMORY_GOVERNANCE_VERSION_CONFLICT", { id });
    }

    await this.writeAudit({
      action: "memory_governance.archive",
      resource: "memory",
      resourceId: existing.employeeId,
      userId: actor.id,
      username: actor.username,
      detail: { memoryId: id },
    });

    const after = await this.repo.findOne({ where: { id } });
    return summarize(after ?? existing);
  }

  /** 恢复：仅 archived 可恢复为 active；superseded 不可直接恢复，需重新建立记忆。 */
  async restore(id: string, actor: AuthUser): Promise<GovernanceMemorySummary> {
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("MEMORY_GOVERNANCE_NOT_FOUND", { id });
    }
    if (existing.status === "superseded") {
      throw new AppError("MEMORY_GOVERNANCE_INVALID_STATUS", {
        id,
        status: existing.status,
      });
    }
    if (existing.status === "active") {
      return summarize(existing);
    }

    const res = await this.repo.update(
      { id, status: "archived" },
      { status: "active" },
    );
    if ((res.affected ?? 0) !== 1) {
      throw new AppError("MEMORY_GOVERNANCE_VERSION_CONFLICT", { id });
    }

    await this.writeAudit({
      action: "memory_governance.restore",
      resource: "memory",
      resourceId: existing.employeeId,
      userId: actor.id,
      username: actor.username,
      detail: { memoryId: id },
    });

    const after = await this.repo.findOne({ where: { id } });
    return summarize(after ?? existing);
  }

  // ---------------------------------------------------------------- 审阅门

  /** 列出待审记忆（pending_review），分页信封同治理列表。 */
  async listPending(query: ListGovernanceMemoriesDto): Promise<{
    items: GovernanceMemorySummary[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    return this.listMemories({ ...query, status: STATUS_PENDING_REVIEW });
  }

  /**
   * 提交审阅：`active` → `pending_review`；已待审幂等返回；
   * `superseded` / `archived` 拒绝进入审阅流。
   */
  async submitReview(
    id: string,
    actor: AuthUser,
  ): Promise<GovernanceMemorySummary> {
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("MEMORY_GOVERNANCE_NOT_FOUND", { id });
    }
    if (existing.status === STATUS_PENDING_REVIEW) {
      return summarize(existing);
    }
    if (existing.status !== "active") {
      throw new AppError("MEMORY_GOVERNANCE_INVALID_STATUS", {
        id,
        status: existing.status,
      });
    }

    const res = await this.repo.update(
      { id, status: "active" },
      { status: STATUS_PENDING_REVIEW },
    );
    if ((res.affected ?? 0) !== 1) {
      throw new AppError("MEMORY_GOVERNANCE_VERSION_CONFLICT", { id });
    }

    await this.writeAudit({
      action: "memory_governance.review_submit",
      resource: "memory",
      resourceId: existing.employeeId,
      userId: actor.id,
      username: actor.username,
      detail: { memoryId: id },
    });

    const after = await this.repo.findOne({ where: { id } });
    return summarize(after ?? existing);
  }

  /** 审阅通过：`pending_review` → `active`；已 active 幂等返回；其余状态拒绝。 */
  async approveReview(
    id: string,
    actor: AuthUser,
  ): Promise<GovernanceMemorySummary> {
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("MEMORY_GOVERNANCE_NOT_FOUND", { id });
    }
    if (existing.status === "active") {
      return summarize(existing);
    }
    if (existing.status !== STATUS_PENDING_REVIEW) {
      throw new AppError("MEMORY_GOVERNANCE_INVALID_STATUS", {
        id,
        status: existing.status,
      });
    }

    const res = await this.repo.update(
      { id, status: STATUS_PENDING_REVIEW },
      { status: "active" },
    );
    if ((res.affected ?? 0) !== 1) {
      throw new AppError("MEMORY_GOVERNANCE_VERSION_CONFLICT", { id });
    }

    await this.writeAudit({
      action: "memory_governance.review_approve",
      resource: "memory",
      resourceId: existing.employeeId,
      userId: actor.id,
      username: actor.username,
      detail: { memoryId: id },
    });

    const after = await this.repo.findOne({ where: { id } });
    return summarize(after ?? existing);
  }

  /**
   * 审阅驳回：`pending_review` → `archived`。驳回即停用、召回面排除；
   * 不走回 `active` 的路径（如需重新收录请重新提交审阅）。
   */
  async rejectReview(
    id: string,
    actor: AuthUser,
  ): Promise<GovernanceMemorySummary> {
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("MEMORY_GOVERNANCE_NOT_FOUND", { id });
    }
    if (existing.status !== STATUS_PENDING_REVIEW) {
      throw new AppError("MEMORY_GOVERNANCE_INVALID_STATUS", {
        id,
        status: existing.status,
      });
    }

    const res = await this.repo.update(
      { id, status: STATUS_PENDING_REVIEW },
      { status: "archived" },
    );
    if ((res.affected ?? 0) !== 1) {
      throw new AppError("MEMORY_GOVERNANCE_VERSION_CONFLICT", { id });
    }

    await this.writeAudit({
      action: "memory_governance.review_reject",
      resource: "memory",
      resourceId: existing.employeeId,
      userId: actor.id,
      username: actor.username,
      detail: { memoryId: id },
    });

    const after = await this.repo.findOne({ where: { id } });
    return summarize(after ?? existing);
  }

  // ---------------------------------------------------------------- 治理列表

  /** 治理视角分页列表：状态 / 员工 / 重要性区间过滤，按重要性、时间倒序。 */
  async listMemories(query: ListGovernanceMemoriesDto): Promise<{
    items: GovernanceMemorySummary[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const employeeId = query.employeeId?.trim() || undefined;

    const qb = this.repo.createQueryBuilder("m");
    if (query.status)
      qb.andWhere("m.status = :status", { status: query.status });
    if (employeeId) qb.andWhere("m.employeeId = :employeeId", { employeeId });
    if (typeof query.minImportance === "number") {
      qb.andWhere("m.importance >= :minImportance", {
        minImportance: query.minImportance,
      });
    }
    if (typeof query.maxImportance === "number") {
      qb.andWhere("m.importance <= :maxImportance", {
        maxImportance: query.maxImportance,
      });
    }
    qb.orderBy("m.importance", "DESC").addOrderBy("m.createdAt", "DESC");
    qb.skip((page - 1) * pageSize).take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    return { items: rows.map(summarize), total, page, pageSize };
  }

  // ---------------------------------------------------------------- 审计旁路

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
      await this.audit.log({
        action: payload.action,
        resource: payload.resource,
        resourceId: payload.resourceId,
        userId: payload.userId,
        username: payload.username,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `memory governance audit write failed (fail-open): action=${payload.action} err=${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

/** 确定性打分规则（与 autoScore 文档口径一致），返回 0..1。 */
function scoreMemory(row: Memory): number {
  let score = 0.5;
  const now = Date.now();
  const updated = row.updatedAt instanceof Date ? row.updatedAt.getTime() : now;
  const ageDays = (now - updated) / 86_400_000;
  if (ageDays <= 7) score += 0.15;
  else if (ageDays > 90) score -= 0.15;
  if (row.kind === "experience") score += 0.1;
  else if (row.kind === "episode") score -= 0.05;
  const clamped = Math.min(1, Math.max(0, score));
  return Number(clamped.toFixed(4));
}

/** 文本分词：拉丁词 + 数字 + CJK 字符；中文同时收单字，便于跨表达比对。 */
function tokenize(content: string): Set<string> {
  const lower = content.toLowerCase();
  const tokens = new Set<string>();
  const parts = lower.split(/[^a-z0-9一-鿿]+/).filter(Boolean);
  for (const part of parts) {
    tokens.add(part);
    if (/[一-鿿]/.test(part)) {
      for (const ch of part) tokens.add(ch);
    }
  }
  return tokens;
}

/** 两个词元集合的 Jaccard 相似度。 */
function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return intersection / union;
}

/** 两段正文拼接：完全相同去重；否则按分隔符拼接并截断到长度上限。 */
function concatContent(source: string, target: string): string {
  const a = source.trim();
  const b = target.trim();
  if (a === b) return b;
  const combined = `${a}${CONCAT_DELIMITER}${b}`;
  if (combined.length <= CONTENT_MAX_LENGTH) return combined;
  return combined.slice(0, CONTENT_MAX_LENGTH);
}

/** 实体 → 治理摘要投影。 */
function summarize(row: Memory): GovernanceMemorySummary {
  return {
    id: row.id,
    employeeId: row.employeeId,
    scope: row.scope,
    content: row.content,
    sensitivity: row.sensitivity,
    importance: row.importance,
    status: row.status,
    supersededById: row.supersededById,
    createdAt: row.createdAt,
  };
}
