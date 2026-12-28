import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AppError } from "../../../common/errors/app-error";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { DEFAULT_PROJECT_ID } from "../../project/project.entity";
import {
  ExecutionFailureReason,
  ExecutionStatus,
} from "../entities/task-execution.entity";
import { TaskStatus } from "../entities/task.entity";
import { resolveTaskLogReadActor } from "../task-log-read-scope.util";
import {
  TaskFlakinessQueryDto,
  TaskFlakinessReportDto,
  TerminalOutcome,
} from "./dto/task-reliability.dto";
import {
  ExecutorReliabilityAggregateInput,
  TaskReliabilityAggregateInput,
  buildTaskFlakinessReport,
  clampReliabilityLimit,
  clampReliabilityWindowDays,
} from "./task-reliability.util";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 单次只读聚合扫描的最近执行行硬上限，防止超大规模集群在无界窗口内拖垮数据库。
 */
export const MAX_SCANNED_EXECUTIONS = 20_000;
/** 单次聚合允许返回参与排序的任务硬上限。 */
export const MAX_ANALYZED_TASKS = 500;
/** 单次执行器偏斜细分查询允许返回的 (taskId, executor) 聚合行硬上限。 */
export const MAX_EXECUTOR_BREAKDOWN_ROWS = 2_000;

interface RawTaskReliabilityRow {
  taskId: string;
  taskName: string | null;
  taskStatus: string | null;
  triggerType: string | null;
  timeoutSec: number | string | null;
  maxRetry: number | string | null;
  retryDelaySec: number | string | null;
  timeoutAction: string | null;
  pinnedExecutorId: string | null;
  totalRuns: number | string | null;
  successCount: number | string | null;
  failedCount: number | string | null;
  timeoutCount: number | string | null;
  transitionCount: number | string | null;
  flipCount: number | string | null;
  retryUsedRuns: number | string | null;
  avgDurationMs: number | string | null;
  p95DurationMs: number | string | null;
  maxDurationMs: number | string | null;
  lastOutcome: string | null;
  lastExecutionAt: Date | string | null;
  scannedRowCount: number | string | null;
}

interface RawExecutorBreakdownRow {
  taskId: string;
  executorKey: string | null;
  executorId: string | null;
  executorAddress: string | null;
  executorName: string | null;
  totalRuns: number | string | null;
  successCount: number | string | null;
  failedCount: number | string | null;
  timeoutCount: number | string | null;
  avgDurationMs: number | string | null;
}

function toInt(
  value: number | string | null | undefined,
  fallback = 0,
): number {
  if (value === null || value === undefined) return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : fallback;
}

function toNullableNumber(
  value: number | string | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toIsoStringOrNull(
  value: Date | string | null | undefined,
): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function normalizeTerminalOutcome(
  value: string | null | undefined,
): TerminalOutcome {
  if (value === "success") return "success";
  if (value === "timeout") return "timeout";
  return "failed";
}

/**
 * INNOV-15：定时任务抖动/脆弱度评分与执行器偏斜诊断引擎（零迁移、纯只读参数化 SQL）。
 *
 * 权限隔离与扫描保护：
 * - ADMIN：分析全局未删除任务在近 N 天内的真实执行（`synthetic = false`）；
 * - 普通用户 / API Key：严格按任务属主（`ownerUserId`）或项目成员（`project_members`，
 *   未分配 `projectId` 归一到 `DEFAULT_PROJECT_ID`）隔离；
 * - 所有聚合查询内层均带 `ORDER BY "createdAt" DESC LIMIT MAX_SCANNED_EXECUTIONS`，
 *   外层带 `LIMIT`，彻底杜绝无界全表扫描。
 */
@Injectable()
export class TaskReliabilityService {
  private readonly logger = new Logger(TaskReliabilityService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async getFlakinessReport(
    query: TaskFlakinessQueryDto,
    user: RequestUser | null | undefined,
    now: Date = new Date(),
  ): Promise<TaskFlakinessReportDto> {
    const actor = resolveTaskLogReadActor(user);
    if (!actor) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "Authentication required",
      });
    }

    const windowDays = clampReliabilityWindowDays(query?.days);
    const limit = clampReliabilityLimit(query?.limit);
    const sinceDate = new Date(now.getTime() - windowDays * DAY_MS);

    const { rows: taskRows, scannedRowCount } =
      await this.queryTaskReliabilityAggregates({
        sinceDate,
        actorId: actor.id,
        isAdmin: actor.isAdmin,
      });

    if (taskRows.length === 0) {
      return buildTaskFlakinessReport([], new Map(), {
        now,
        windowDays,
        limit,
        truncated: false,
      });
    }

    const truncated =
      scannedRowCount >= MAX_SCANNED_EXECUTIONS ||
      taskRows.length >= MAX_ANALYZED_TASKS;

    if (truncated) {
      this.logger.warn(
        `Task reliability scan reached cap (scanned=${scannedRowCount}/${MAX_SCANNED_EXECUTIONS}, tasks=${taskRows.length}/${MAX_ANALYZED_TASKS}); report truncated`,
      );
    }

    const taskInputs = taskRows.map((row) => this.mapTaskRow(row));
    const candidateTaskIds = taskInputs.map((t) => t.taskId);

    const executorsByTask = await this.queryExecutorBreakdowns({
      sinceDate,
      taskIds: candidateTaskIds,
    });

    return buildTaskFlakinessReport(taskInputs, executorsByTask, {
      now,
      windowDays,
      limit,
      truncated,
    });
  }

  private async queryTaskReliabilityAggregates(params: {
    sinceDate: Date;
    actorId: number;
    isAdmin: boolean;
  }): Promise<{ rows: RawTaskReliabilityRow[]; scannedRowCount: number }> {
    // 刻意将 ExecutionStatus.TIMEOUT ($4, enum) 与 ExecutionFailureReason.TIMEOUT ($5, varchar)
    // 拆为两个独立绑定参数，避免 PostgreSQL 对同一占位符推断出冲突类型（42804）。
    const sqlParams: unknown[] = [
      params.sinceDate,
      ExecutionStatus.SUCCESS,
      ExecutionStatus.FAILED,
      ExecutionStatus.TIMEOUT,
      ExecutionFailureReason.TIMEOUT,
      TaskStatus.DELETED,
    ];

    const whereClauses: string[] = [
      `e."synthetic" = false`,
      `e."createdAt" >= $1`,
      `e."status" IN ($2, $3, $4)`,
      `t."deletedAt" IS NULL`,
      `t."status" != $6`,
    ];

    if (!params.isAdmin) {
      sqlParams.push(params.actorId);
      const userIdIdx = sqlParams.length;
      sqlParams.push(DEFAULT_PROJECT_ID);
      const defaultProjIdx = sqlParams.length;
      whereClauses.push(
        `(t."ownerUserId" = $${userIdIdx} OR EXISTS (` +
          `SELECT 1 FROM "project_members" pm ` +
          `WHERE pm."userId" = $${userIdIdx} ` +
          `AND pm."projectId" = COALESCE(t."projectId", $${defaultProjIdx}::uuid)` +
          `))`,
      );
    }

    sqlParams.push(MAX_SCANNED_EXECUTIONS);
    const scanCapIdx = sqlParams.length;
    sqlParams.push(MAX_ANALYZED_TASKS);
    const taskCapIdx = sqlParams.length;

    const sql =
      `WITH scoped AS (` +
      `SELECT ` +
      `e."id", ` +
      `e."taskId", ` +
      `t."name" AS "taskName", ` +
      `t."status"::text AS "taskStatus", ` +
      `t."triggerType"::text AS "triggerType", ` +
      `t."timeout" AS "timeoutSec", ` +
      `t."maxRetry" AS "maxRetry", ` +
      `t."retryDelay" AS "retryDelaySec", ` +
      `t."timeoutAction" AS "timeoutAction", ` +
      `t."executorId" AS "pinnedExecutorId", ` +
      `e."status", ` +
      `e."failureReason", ` +
      `e."duration", ` +
      `e."retryCount", ` +
      `e."createdAt" ` +
      `FROM "task_executions" e ` +
      `INNER JOIN "tasks" t ON t."id" = e."taskId" ` +
      `WHERE ${whereClauses.join(" AND ")} ` +
      `ORDER BY e."createdAt" DESC, e."id" DESC ` +
      `LIMIT $${scanCapIdx}` +
      `), ` +
      `ordered AS (` +
      `SELECT ` +
      `s.*, ` +
      `CASE WHEN s."status" = $2 THEN 1 ELSE 0 END AS "isSuccess", ` +
      `CASE WHEN s."status" = $4 OR s."failureReason" = $5 THEN 1 ELSE 0 END AS "isTimeout", ` +
      `LAG(CASE WHEN s."status" = $2 THEN 1 ELSE 0 END) ` +
      `OVER (PARTITION BY s."taskId" ORDER BY s."createdAt" ASC, s."id" ASC) AS "prevIsSuccess", ` +
      `ROW_NUMBER() ` +
      `OVER (PARTITION BY s."taskId" ORDER BY s."createdAt" DESC, s."id" DESC) AS "recentRank" ` +
      `FROM scoped s` +
      `) ` +
      `SELECT ` +
      `o."taskId" AS "taskId", ` +
      `MAX(o."taskName") AS "taskName", ` +
      `MAX(o."taskStatus") AS "taskStatus", ` +
      `MAX(o."triggerType") AS "triggerType", ` +
      `MAX(o."timeoutSec") AS "timeoutSec", ` +
      `MAX(o."maxRetry") AS "maxRetry", ` +
      `MAX(o."retryDelaySec") AS "retryDelaySec", ` +
      `MAX(o."timeoutAction") AS "timeoutAction", ` +
      `MAX(o."pinnedExecutorId") AS "pinnedExecutorId", ` +
      `COUNT(*)::int AS "totalRuns", ` +
      `SUM(o."isSuccess")::int AS "successCount", ` +
      `SUM(1 - o."isSuccess")::int AS "failedCount", ` +
      `SUM(o."isTimeout")::int AS "timeoutCount", ` +
      `COUNT(o."prevIsSuccess")::int AS "transitionCount", ` +
      `SUM(CASE WHEN o."prevIsSuccess" IS NOT NULL AND o."isSuccess" <> o."prevIsSuccess" THEN 1 ELSE 0 END)::int AS "flipCount", ` +
      `SUM(CASE WHEN COALESCE(o."retryCount", 0) > 0 THEN 1 ELSE 0 END)::int AS "retryUsedRuns", ` +
      `AVG(o."duration") FILTER (WHERE o."duration" IS NOT NULL AND o."duration" >= 0) AS "avgDurationMs", ` +
      `PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY o."duration") FILTER (WHERE o."duration" IS NOT NULL AND o."duration" >= 0) AS "p95DurationMs", ` +
      `MAX(o."duration") FILTER (WHERE o."duration" IS NOT NULL AND o."duration" >= 0) AS "maxDurationMs", ` +
      `MAX(CASE WHEN o."recentRank" = 1 THEN CASE WHEN o."isTimeout" = 1 THEN 'timeout' WHEN o."isSuccess" = 1 THEN 'success' ELSE 'failed' END END) AS "lastOutcome", ` +
      `MAX(o."createdAt") AS "lastExecutionAt", ` +
      `(SELECT COUNT(*)::int FROM scoped) AS "scannedRowCount" ` +
      `FROM ordered o ` +
      `GROUP BY o."taskId" ` +
      `ORDER BY "failedCount" DESC, "flipCount" DESC, "totalRuns" DESC, o."taskId" ASC ` +
      `LIMIT $${taskCapIdx}`;

    const rawRows = (await this.dataSource.query(
      sql,
      sqlParams,
    )) as RawTaskReliabilityRow[];
    const rows = Array.isArray(rawRows) ? rawRows : [];
    const scannedRowCount =
      rows.length > 0 ? toInt(rows[0].scannedRowCount, rows.length) : 0;

    return { rows, scannedRowCount };
  }

  private async queryExecutorBreakdowns(params: {
    sinceDate: Date;
    taskIds: string[];
  }): Promise<Map<string, ExecutorReliabilityAggregateInput[]>> {
    const map = new Map<string, ExecutorReliabilityAggregateInput[]>();
    if (params.taskIds.length === 0) return map;

    const sqlParams: unknown[] = [
      params.sinceDate,
      ExecutionStatus.SUCCESS,
      ExecutionStatus.FAILED,
      ExecutionStatus.TIMEOUT,
      ExecutionFailureReason.TIMEOUT,
      params.taskIds,
      MAX_SCANNED_EXECUTIONS,
      MAX_EXECUTOR_BREAKDOWN_ROWS,
    ];

    const sql =
      `WITH scoped AS (` +
      `SELECT ` +
      `e."taskId", ` +
      `e."executorId", ` +
      `NULLIF(BTRIM(e."executorAddress"), '') AS "executorAddress", ` +
      `e."status", ` +
      `e."failureReason", ` +
      `e."duration" ` +
      `FROM "task_executions" e ` +
      `WHERE e."synthetic" = false ` +
      `AND e."createdAt" >= $1 ` +
      `AND e."status" IN ($2, $3, $4) ` +
      `AND e."taskId" = ANY($6::uuid[]) ` +
      `AND (e."executorId" IS NOT NULL OR NULLIF(BTRIM(e."executorAddress"), '') IS NOT NULL) ` +
      `ORDER BY e."createdAt" DESC, e."id" DESC ` +
      `LIMIT $7` +
      `), ` +
      `grouped AS (` +
      `SELECT ` +
      `s."taskId", ` +
      `COALESCE(s."executorId"::text, s."executorAddress") AS "executorKey", ` +
      `MAX(s."executorId"::text) AS "executorId", ` +
      `MAX(s."executorAddress") AS "executorAddress", ` +
      `COUNT(*)::int AS "totalRuns", ` +
      `SUM(CASE WHEN s."status" = $2 THEN 1 ELSE 0 END)::int AS "successCount", ` +
      `SUM(CASE WHEN s."status" <> $2 THEN 1 ELSE 0 END)::int AS "failedCount", ` +
      `SUM(CASE WHEN s."status" = $4 OR s."failureReason" = $5 THEN 1 ELSE 0 END)::int AS "timeoutCount", ` +
      `AVG(s."duration") FILTER (WHERE s."duration" IS NOT NULL AND s."duration" >= 0) AS "avgDurationMs" ` +
      `FROM scoped s ` +
      `GROUP BY s."taskId", COALESCE(s."executorId"::text, s."executorAddress")` +
      `) ` +
      `SELECT ` +
      `g."taskId" AS "taskId", ` +
      `g."executorKey" AS "executorKey", ` +
      `g."executorId" AS "executorId", ` +
      `COALESCE(g."executorAddress", ex."address") AS "executorAddress", ` +
      `ex."appName" AS "executorName", ` +
      `g."totalRuns" AS "totalRuns", ` +
      `g."successCount" AS "successCount", ` +
      `g."failedCount" AS "failedCount", ` +
      `g."timeoutCount" AS "timeoutCount", ` +
      `g."avgDurationMs" AS "avgDurationMs" ` +
      `FROM grouped g ` +
      `LEFT JOIN "executors" ex ON ex."id"::text = g."executorId" ` +
      `ORDER BY g."taskId" ASC, g."failedCount" DESC, g."totalRuns" DESC, g."executorKey" ASC ` +
      `LIMIT $8`;

    try {
      const rawRows = (await this.dataSource.query(
        sql,
        sqlParams,
      )) as RawExecutorBreakdownRow[];
      const rows = Array.isArray(rawRows) ? rawRows : [];
      for (const row of rows) {
        const entry: ExecutorReliabilityAggregateInput = {
          taskId: row.taskId,
          executorKey:
            row.executorKey?.trim() ||
            row.executorId?.trim() ||
            row.executorAddress?.trim() ||
            "unknown",
          executorId: row.executorId?.trim() || null,
          executorAddress: row.executorAddress?.trim() || null,
          executorName: row.executorName?.trim() || null,
          totalRuns: toInt(row.totalRuns, 0),
          successCount: toInt(row.successCount, 0),
          failedCount: toInt(row.failedCount, 0),
          timeoutCount: toInt(row.timeoutCount, 0),
          avgDurationMs: toNullableNumber(row.avgDurationMs),
        };
        const list = map.get(entry.taskId);
        if (list) {
          list.push(entry);
        } else {
          map.set(entry.taskId, [entry]);
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Task reliability failed to load executor skew breakdown (degraded to task-only metrics): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    return map;
  }

  private mapTaskRow(
    row: RawTaskReliabilityRow,
  ): TaskReliabilityAggregateInput {
    return {
      taskId: row.taskId,
      taskName: row.taskName?.trim() || row.taskId,
      taskStatus: row.taskStatus?.trim() || TaskStatus.ACTIVE,
      triggerType: row.triggerType?.trim() || "cron",
      timeoutSec: toInt(row.timeoutSec, 0),
      maxRetry: toInt(row.maxRetry, 0),
      retryDelaySec: toInt(row.retryDelaySec, 0),
      timeoutAction: row.timeoutAction?.trim() || null,
      pinnedExecutorId: row.pinnedExecutorId?.trim() || null,
      totalRuns: toInt(row.totalRuns, 0),
      successCount: toInt(row.successCount, 0),
      failedCount: toInt(row.failedCount, 0),
      timeoutCount: toInt(row.timeoutCount, 0),
      transitionCount: toInt(row.transitionCount, 0),
      flipCount: toInt(row.flipCount, 0),
      retryUsedRuns: toInt(row.retryUsedRuns, 0),
      avgDurationMs: toNullableNumber(row.avgDurationMs),
      p95DurationMs: toNullableNumber(row.p95DurationMs),
      maxDurationMs: toNullableNumber(row.maxDurationMs),
      lastOutcome: normalizeTerminalOutcome(row.lastOutcome),
      lastExecutionAt: toIsoStringOrNull(row.lastExecutionAt),
    };
  }
}
