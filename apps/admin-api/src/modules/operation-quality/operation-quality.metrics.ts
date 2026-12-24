import { OPERATION_QUALITY_SCOPES } from "./entities/operation-quality-snapshot.entity";
import type { OperationQualityScope } from "./entities/operation-quality-snapshot.entity";
import { OperationQualityError } from "./operation-quality.errors";

/** 单次生成允许的最大统计跨度（天）。 */
export const MAX_PERIOD_DAYS = 90;
/** 汇总默认窗口（天）。 */
export const DEFAULT_SUMMARY_DAYS = 30;
/** TopN 截断。 */
export const TOP_LIMIT = 5;

/** 执行记录按 status 聚合的原始行（参数化 SQL 输出）。 */
export interface ExecutionStatusRow {
  status: string;
  count: string | number;
  avgDurationMs: string | number | null;
}

/** 失败原因归一化后的原始行。 */
export interface FailureReasonRow {
  reason: string | null;
  count: string | number;
}

/** 降级工具（status='error'）的原始行。 */
export interface DegradedToolRow {
  toolName: string;
  errorCount: string | number;
  avgDurationMs: string | number | null;
}

/** 聚合口径结果。 */
export interface QualityMetrics {
  totalExecutions: number;
  succeeded: number;
  failed: number;
  timeout: number;
  successRate: number;
  avgDurationMs: number | null;
  topFailures: { reason: string; count: number }[];
  degradedTools: {
    toolName: string;
    errorCount: number;
    avgDurationMs: number | null;
  }[];
}

/** 合法统计范围判断。 */
export function isQualityScope(value: unknown): value is OperationQualityScope {
  return (
    typeof value === "string" &&
    (OPERATION_QUALITY_SCOPES as readonly string[]).includes(value)
  );
}

/** 数值化处理（PG count 可能是字符串，avg 可能是带小数的 numeric 字符串）。 */
export function toNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** 保留两位小数。 */
export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * 校验时间窗：起点早于终点、跨度 ≤ 90 天、起始时间可解析。
 * 不合法抛 `OPERATION_QUALITY_INVALID_PERIOD`。
 */
export function assertValidPeriod(
  periodStart: Date | string,
  periodEnd: Date | string,
): { start: Date; end: Date } {
  const start = new Date(periodStart);
  const end = new Date(periodEnd);
  const maxSpanMs = MAX_PERIOD_DAYS * 24 * 60 * 60 * 1000;
  if (
    !(start instanceof Date) ||
    !(end instanceof Date) ||
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    end.getTime() <= start.getTime() ||
    end.getTime() - start.getTime() > maxSpanMs
  ) {
    throw new OperationQualityError("OPERATION_QUALITY_INVALID_PERIOD");
  }
  return { start, end };
}

/**
 * 校验 scope / scopeId 契约：scope=all 时 scopeId 必须为空；
 * scope=project/user 时 scopeId 必须提供（1~64 字符）。
 */
export function assertScopeShape(
  scope: OperationQualityScope,
  scopeId?: string | null,
): string | null {
  const normalized = scopeId?.trim() || null;
  if (scope === "all" && normalized !== null) {
    throw new OperationQualityError("OPERATION_QUALITY_INVALID_PERIOD");
  }
  if (scope !== "all" && (!normalized || normalized.length > 64)) {
    throw new OperationQualityError("OPERATION_QUALITY_INVALID_PERIOD");
  }
  return normalized;
}

/** 归一化失败原因：裁剪空白、折叠空白、截断 240 字符；空值归入“未知错误”。 */
export function normalizeFailureReason(raw: unknown): string {
  if (typeof raw !== "string") return "未知错误";
  const text = raw.replace(/\s+/g, " ").trim().slice(0, 240);
  return text || "未知错误";
}

/**
 * 由按 status 分组的执行行 + 失败原因行 + 降级工具行合成指标。
 *
 * 成功率口径：`succeeded / totalExecutions * 100`（两位小数）；
 * `failed` 含 failed/killed/cancelled，`timeout` 单列；`avgDurationMs` 仅在
 * 有耗时样本时非空；空数据全部 0 / null / 空数组，不造样例。
 */
export function aggregateQualityMetrics(
  statusRows: ExecutionStatusRow[],
  failureRows: FailureReasonRow[],
  toolRows: DegradedToolRow[],
): QualityMetrics {
  let totalExecutions = 0;
  let succeeded = 0;
  let failed = 0;
  let timeout = 0;
  let durationSum = 0;
  let durationCount = 0;

  for (const row of statusRows) {
    const count = Math.max(0, Math.trunc(toNumber(row.count)));
    const status = String(row.status ?? "").toLowerCase();
    totalExecutions += count;
    if (status === "success") {
      succeeded += count;
    } else if (status === "timeout") {
      timeout += count;
    } else {
      failed += count;
    }
    const avg = row.avgDurationMs;
    if (avg !== null && avg !== undefined && Number.isFinite(Number(avg))) {
      durationSum += Number(avg) * count;
      durationCount += count;
    }
  }

  const topFailures = [...failureRows]
    .map((row) => ({
      reason: normalizeFailureReason(row.reason),
      count: Math.max(0, Math.trunc(toNumber(row.count))),
    }))
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))
    .slice(0, TOP_LIMIT);

  const degradedTools = [...toolRows]
    .map((row) => ({
      toolName: String(row.toolName ?? "")
        .trim()
        .slice(0, 64),
      errorCount: Math.max(0, Math.trunc(toNumber(row.errorCount))),
      avgDurationMs:
        row.avgDurationMs === null || row.avgDurationMs === undefined
          ? null
          : Math.round(toNumber(row.avgDurationMs)),
    }))
    .filter((item) => item.toolName && item.errorCount > 0)
    .sort(
      (a, b) =>
        b.errorCount - a.errorCount || a.toolName.localeCompare(b.toolName),
    )
    .slice(0, TOP_LIMIT);

  return {
    totalExecutions,
    succeeded,
    failed,
    timeout,
    successRate:
      totalExecutions > 0 ? round2((succeeded / totalExecutions) * 100) : 0,
    avgDurationMs:
      durationCount > 0 ? Math.round(durationSum / durationCount) : null,
    topFailures,
    degradedTools,
  };
}
