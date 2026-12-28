import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository, type FindOptionsWhere } from "typeorm";

import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  OperationQualitySnapshot,
  type OperationQualityScope,
} from "./entities/operation-quality-snapshot.entity";
import { OperationQualityError } from "./operation-quality.errors";
import {
  DEFAULT_SUMMARY_DAYS,
  TOP_LIMIT,
  aggregateQualityMetrics,
  assertScopeShape,
  assertValidPeriod,
  type DegradedToolRow,
  type ExecutionStatusRow,
  type FailureReasonRow,
  type QualityMetrics,
} from "./operation-quality.metrics";
import type {
  GenerateSnapshotDto,
  ListSnapshotsQueryDto,
  OperationQualitySummaryQueryDto,
} from "./dto/operation-quality-request.dto";
import type {
  DegradedToolItemDto,
  OperationQualitySnapshotListDto,
  OperationQualitySnapshotViewDto,
  OperationQualitySummaryDto,
  TopFailureItemDto,
} from "./dto/operation-quality-view.dto";

/**
 * 客观运行质量汇总快照服务（W9-6）。
 *
 * ## 权限口径
 * - ADMIN 可读全部快照、全部范围的汇总；
 * - 普通用户仅可读 `scope='user' AND scopeId=String(user.id)` 的快照与本人汇总；
 * - 生成周期快照仅 ADMIN（控制器 `@Roles(UserRole.ADMIN)` + service 兜底）。
 *
 * ## 指标口径（去 Mock 原则）
 * - 基于 `task_executions` 与 `agent_tool_calls` 真实表参数化 SQL 聚合；
 * - 时间窗为 `[periodStart, periodEnd)`，跨度 ≤ 90 天；
 * - 同 `(scope, scopeId, periodStart)` 唯一，重复 409；
 * - 无表 / 无数据时全 0、null、空数组，绝不生成假数据，也不抛错；
 * - 审计 `operation_quality.snapshot_generate` / `operation_quality`，
 *   `@Optional()` 注入 `AuditService`，失败 fail-open。
 */
@Injectable()
export class OperationQualityService {
  private readonly logger = new Logger(OperationQualityService.name);

  constructor(
    @InjectRepository(OperationQualitySnapshot)
    private readonly snapshots: Repository<OperationQualitySnapshot>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 分页列出可见快照（ADMIN 全量；普通用户仅自己的 user 快照）。 */
  async listSnapshots(
    user: AuthUser,
    query: ListSnapshotsQueryDto,
  ): Promise<OperationQualitySnapshotListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const isAdmin = user.role === UserRole.ADMIN;
    const where: FindOptionsWhere<OperationQualitySnapshot> = {};

    if (isAdmin) {
      if (query.scope) where.scope = query.scope;
    } else {
      where.scope = "user";
      where.scopeId = String(user.id);
      if (query.scope && query.scope !== "user") {
        return {
          items: [],
          total: 0,
          page,
          pageSize,
          totalPages: 0,
        };
      }
    }

    const fromDate = query.from ? new Date(query.from) : null;
    const toDate = query.to ? new Date(query.to) : null;
    const rows = await this.snapshots.find({
      where,
      order: { periodStart: "DESC", createdAt: "DESC", id: "DESC" },
    });

    let filtered = rows;
    if (fromDate && !Number.isNaN(fromDate.getTime())) {
      filtered = filtered.filter((r) => r.periodStart >= fromDate);
    }
    if (toDate && !Number.isNaN(toDate.getTime())) {
      filtered = filtered.filter((r) => r.periodStart <= toDate);
    }
    if (query.status === "empty") {
      filtered = filtered.filter((r) => Number(r.totalExecutions) === 0);
    } else if (query.status === "non_empty") {
      filtered = filtered.filter((r) => Number(r.totalExecutions) > 0);
    }

    const total = filtered.length;
    const paged = filtered.slice((page - 1) * pageSize, page * pageSize);
    return {
      items: paged.map((row) => this.toView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** 读取快照详情（权限同列表；不存在或无权同形 404）。 */
  async getSnapshot(
    user: AuthUser,
    id: string,
  ): Promise<OperationQualitySnapshotViewDto> {
    const row = await this.snapshots.findOne({ where: { id } });
    if (!row || !this.canView(user, row)) {
      throw new OperationQualityError("OPERATION_QUALITY_NOT_FOUND");
    }
    return this.toView(row);
  }

  /** 生成周期快照（ADMIN；从真实执行记录聚合，重复 409）。 */
  async generateSnapshot(
    user: AuthUser,
    dto: GenerateSnapshotDto,
  ): Promise<OperationQualitySnapshotViewDto> {
    if (user.role !== UserRole.ADMIN) {
      throw new OperationQualityError("OPERATION_QUALITY_FORBIDDEN");
    }
    const { start, end } = assertValidPeriod(dto.periodStart, dto.periodEnd);
    const scope = dto.scope;
    const scopeId = assertScopeShape(scope, dto.scopeId);

    // TypeORM 1.1.4 默认 `invalidWhereValuesBehavior.null = "throw"`：
    // `scope='all'` 时 `scopeId=null` 直接进 where 会抛 TypeORMError，
    // 使全量快照生成恒失败（真 PG 复现）。改用原生 SQL 的 IS NOT DISTINCT FROM
    // 同时覆盖 NULL 与非 NULL 分支，与迁移 314 的唯一表达式索引口径一致。
    const dupRows = await this.dataSource.query(
      `SELECT "id" FROM "operation_quality_snapshots"
        WHERE "scope" = $1 AND "scopeId" IS NOT DISTINCT FROM $2
          AND "periodStart" = $3 LIMIT 1`,
      [scope, scopeId, start],
    );
    const duplicate = dupRows?.[0] ?? null;
    if (duplicate) {
      throw new OperationQualityError("OPERATION_QUALITY_DUPLICATE_SNAPSHOT");
    }

    const metrics = await this.collectMetrics(start, end, scope, scopeId);
    const now = new Date();
    const row = this.snapshots.create({
      id: randomUUID(),
      scope,
      scopeId,
      periodStart: start,
      periodEnd: end,
      totalExecutions: metrics.totalExecutions,
      succeeded: metrics.succeeded,
      failed: metrics.failed,
      timeout: metrics.timeout,
      successRate: metrics.successRate,
      avgDurationMs: metrics.avgDurationMs,
      topFailures: metrics.topFailures,
      degradedTools: metrics.degradedTools,
      generatedByUserId: String(user.id),
      createdAt: now,
    });
    let saved: OperationQualitySnapshot;
    try {
      saved = await this.snapshots.save(row);
    } catch (err: unknown) {
      if (this.isUniqueViolation(err)) {
        throw new OperationQualityError("OPERATION_QUALITY_DUPLICATE_SNAPSHOT");
      }
      throw err;
    }
    await this.writeAudit(user, saved.id, {
      scope,
      scopeId,
      periodStart: start.toISOString(),
      periodEnd: end.toISOString(),
      totalExecutions: saved.totalExecutions,
      successRate: saved.successRate,
    });
    return this.toView(saved);
  }

  /** 最近 30 天（默认）汇总；ADMIN 全量或指定 scope，普通用户仅本人。 */
  async getSummary(
    user: AuthUser,
    query: OperationQualitySummaryQueryDto,
  ): Promise<OperationQualitySummaryDto> {
    const isAdmin = user.role === UserRole.ADMIN;
    const days = query.days ?? DEFAULT_SUMMARY_DAYS;
    const end = new Date();
    const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);

    let scope: OperationQualityScope | undefined = query.scope;
    let scopeId: string | null = null;
    const rows = await this.snapshots.find({
      order: { periodStart: "DESC" },
    });

    let visible: OperationQualitySnapshot[];
    if (isAdmin) {
      visible = rows.filter((r) => {
        if (scope && r.scope !== scope) return false;
        return r.periodEnd >= start && r.periodStart <= end;
      });
    } else {
      scope = "user";
      scopeId = String(user.id);
      visible = rows.filter(
        (r) =>
          r.scope === "user" &&
          r.scopeId === scopeId &&
          r.periodEnd >= start &&
          r.periodStart <= end,
      );
    }

    // 优先合并窗口内已有快照；若窗口内没有快照，则直接按真实执行记录聚合，
    // 空数据仍返回 0 / 空结构（不造样例）。
    if (visible.length === 0) {
      const metrics = await this.collectMetrics(start, end, scope, scopeId);
      return {
        totalExecutions: metrics.totalExecutions,
        successRate: metrics.successRate,
        avgDurationMs: metrics.avgDurationMs,
        topFailures: metrics.topFailures,
        degradedTools: metrics.degradedTools,
        snapshotCount: 0,
      };
    }

    const totalExecutions = visible.reduce(
      (sum, r) => sum + Number(r.totalExecutions || 0),
      0,
    );
    const succeeded = visible.reduce(
      (sum, r) => sum + Number(r.succeeded || 0),
      0,
    );
    const durationWeighted = visible.reduce(
      (sum, r) =>
        sum +
        (r.avgDurationMs === null || r.avgDurationMs === undefined
          ? 0
          : Number(r.avgDurationMs) * Number(r.totalExecutions || 0)),
      0,
    );
    const topFailures = this.mergeTopFailures(visible);
    const degradedTools = this.mergeDegradedTools(visible);

    return {
      totalExecutions,
      successRate:
        totalExecutions > 0
          ? Math.round((succeeded / totalExecutions) * 10000) / 100
          : 0,
      avgDurationMs:
        totalExecutions > 0 && durationWeighted > 0
          ? Math.round(durationWeighted / totalExecutions)
          : null,
      topFailures,
      degradedTools,
      snapshotCount: visible.length,
    };
  }

  /**
   * 从真实执行表按参数化 SQL 聚合质量指标。
   *
   * 无表 / 无数据时捕获异常并返回全 0 空结构（不抛错），保证去 Mock 原则。
   */
  private async collectMetrics(
    start: Date,
    end: Date,
    scope?: OperationQualityScope,
    scopeId?: string | null,
  ): Promise<QualityMetrics> {
    const execFilter = await this.buildExecutionScopeFilter(scope, scopeId);
    const statusRows = await this.safeQuery<ExecutionStatusRow>(
      `SELECT te."status" AS status,
              count(*) AS count,
              avg(te."duration") AS "avgDurationMs"
       FROM "task_executions" te
       INNER JOIN "tasks" t ON t."id" = te."taskId"
       WHERE te."createdAt" >= $1 AND te."createdAt" < $2
         AND COALESCE(te."synthetic", false) = false
         ${execFilter.clause}
       GROUP BY te."status"`,
      [start, end, ...execFilter.params],
    );
    const failureRows = await this.safeQuery<FailureReasonRow>(
      `SELECT COALESCE(NULLIF(te."failureReason", ''), NULLIF(te."errorMessage", '')) AS reason,
              count(*) AS count
       FROM "task_executions" te
       INNER JOIN "tasks" t ON t."id" = te."taskId"
       WHERE te."createdAt" >= $1 AND te."createdAt" < $2
         AND te."status" IN ('failed', 'timeout', 'killed', 'cancelled')
         AND COALESCE(te."synthetic", false) = false
         ${execFilter.clause}
       GROUP BY 1
       ORDER BY count(*) DESC
       LIMIT ${TOP_LIMIT}`,
      [start, end, ...execFilter.params],
    );

    const toolFilter = this.buildToolScopeFilter(scope, scopeId);
    const toolRows = await this.safeQuery<DegradedToolRow>(
      `SELECT atc."toolName" AS "toolName",
              count(*) AS "errorCount",
              avg(atc."durationMs") AS "avgDurationMs"
       FROM "agent_tool_calls" atc
       ${toolFilter.joinClause}
       WHERE atc."createdAt" >= $1 AND atc."createdAt" < $2
         AND atc."status" = 'error'
         ${toolFilter.clause}
       GROUP BY atc."toolName"
       ORDER BY count(*) DESC
       LIMIT ${TOP_LIMIT}`,
      [start, end, ...toolFilter.params],
    );

    return aggregateQualityMetrics(statusRows, failureRows, toolRows);
  }

  /**
   * 构造执行记录的 scope 过滤（全部参数化，不拼接用户输入）。
   *  - project: `tasks."projectId" = $n`
   *  - user: `tasks."ownerUserId" = $n::int`（非数字 scopeId 退化为 0 = 恒空）
   *  - all: 无附加条件
   */
  private async buildExecutionScopeFilter(
    scope?: OperationQualityScope,
    scopeId?: string | null,
  ): Promise<{ clause: string; params: unknown[] }> {
    if (scope === "project" && scopeId) {
      return { clause: `AND t."projectId" = $3`, params: [scopeId] };
    }
    if (scope === "user" && scopeId) {
      const uid = /^\d+$/.test(scopeId) ? Number(scopeId) : 0;
      return {
        clause: `AND t."ownerUserId" = $3::int`,
        params: [uid],
      };
    }
    return { clause: "", params: [] };
  }

  /** 构造工具调用的 scope 过滤（无表时安全降级为空数组）。 */
  private buildToolScopeFilter(
    scope?: OperationQualityScope,
    scopeId?: string | null,
  ): { clause: string; joinClause: string; params: unknown[] } {
    if (scope === "user" && scopeId) {
      return {
        joinClause: `INNER JOIN "agent_sessions" a ON a."id" = atc."sessionId"`,
        clause: `AND a."createdBy" = $3`,
        params: [scopeId],
      };
    }
    if (scope === "project" && scopeId) {
      return {
        joinClause: `INNER JOIN "agent_sessions" a ON a."id" = atc."sessionId"`,
        clause: `AND a."scopeJson" ->> 'projectId' = $3`,
        params: [scopeId],
      };
    }
    return { joinClause: "", clause: "", params: [] };
  }
  /** 容缺 SQL 查询：表缺失 / 列缺失时记 warn 并返回空集，不抛错。 */
  private async safeQuery<T>(sql: string, params: unknown[]): Promise<T[]> {
    try {
      const rows = await this.dataSource.query<T>(sql, params);
      return Array.isArray(rows) ? rows : [];
    } catch (err: unknown) {
      this.logger.warn(
        `operation quality aggregation degraded (fail-open): ${String(err)}`,
      );
      return [];
    }
  }

  private mergeTopFailures(
    rows: OperationQualitySnapshot[],
  ): { reason: string; count: number }[] {
    const map = new Map<string, number>();
    for (const row of rows) {
      for (const item of Array.isArray(row.topFailures)
        ? row.topFailures
        : []) {
        if (!item || typeof item !== "object") continue;
        const rec = item as { reason?: unknown; count?: unknown };
        const reason = String(rec.reason ?? "").trim();
        if (!reason) continue;
        map.set(reason, (map.get(reason) ?? 0) + Number(rec.count ?? 0));
      }
    }
    return [...map.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))
      .slice(0, TOP_LIMIT);
  }

  private mergeDegradedTools(
    rows: OperationQualitySnapshot[],
  ): { toolName: string; errorCount: number; avgDurationMs: number | null }[] {
    const map = new Map<string, { errorCount: number; weightedMs: number }>();
    for (const row of rows) {
      for (const item of Array.isArray(row.degradedTools)
        ? row.degradedTools
        : []) {
        if (!item || typeof item !== "object") continue;
        const rec = item as {
          toolName?: unknown;
          errorCount?: unknown;
          avgDurationMs?: unknown;
        };
        const toolName = String(rec.toolName ?? "").trim();
        if (!toolName) continue;
        const errorCount = Number(rec.errorCount ?? 0);
        const avg = Number(rec.avgDurationMs ?? 0);
        const prev = map.get(toolName) ?? { errorCount: 0, weightedMs: 0 };
        prev.errorCount += errorCount;
        prev.weightedMs += (Number.isFinite(avg) ? avg : 0) * errorCount;
        map.set(toolName, prev);
      }
    }
    return [...map.entries()]
      .map(([toolName, v]) => ({
        toolName,
        errorCount: v.errorCount,
        avgDurationMs:
          v.errorCount > 0 && v.weightedMs > 0
            ? Math.round(v.weightedMs / v.errorCount)
            : null,
      }))
      .sort(
        (a, b) =>
          b.errorCount - a.errorCount || a.toolName.localeCompare(b.toolName),
      )
      .slice(0, TOP_LIMIT);
  }

  private canView(user: AuthUser, row: OperationQualitySnapshot): boolean {
    return (
      user.role === UserRole.ADMIN ||
      (row.scope === "user" && row.scopeId === String(user.id))
    );
  }

  private isUniqueViolation(err: unknown): boolean {
    if (!err || typeof err !== "object") return false;
    const code = (err as { code?: unknown }).code;
    return code === "23505";
  }

  private toView(
    row: OperationQualitySnapshot,
  ): OperationQualitySnapshotViewDto {
    return {
      id: row.id,
      scope: row.scope,
      scopeId: row.scopeId ?? null,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      totalExecutions: Number(row.totalExecutions || 0),
      succeeded: Number(row.succeeded || 0),
      failed: Number(row.failed || 0),
      timeout: Number(row.timeout || 0),
      successRate: Number(row.successRate || 0),
      avgDurationMs:
        row.avgDurationMs === null || row.avgDurationMs === undefined
          ? null
          : Number(row.avgDurationMs),
      topFailures: Array.isArray(row.topFailures)
        ? (row.topFailures as TopFailureItemDto[])
        : [],
      degradedTools: Array.isArray(row.degradedTools)
        ? (row.degradedTools as DegradedToolItemDto[])
        : [],
      generatedByUserId: row.generatedByUserId ?? null,
      createdAt: row.createdAt,
    };
  }

  private async writeAudit(
    user: AuthUser,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: "operation_quality.snapshot_generate",
        resource: "operation_quality",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `audit operation_quality.snapshot_generate failed (fail-open): ${String(err)}`,
      );
    }
  }
}
