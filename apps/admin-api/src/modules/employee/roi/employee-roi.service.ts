import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import type { EmployeeRoiScorecardDto } from "./dto/employee-roi.dto";
import {
  buildEmployeeRoiScorecard,
  clampWindowDays,
  toIsoStringOrNull,
  toNonNegativeFloat,
  toNonNegativeInt,
  toOptionalNonNegativeInt,
  type EmployeeApprovalAggregateRow,
  type EmployeeDeliverableAggregateRow,
  type EmployeeRosterRow,
  type EmployeeSessionAggregateRow,
  type EmployeeUsageLedgerRow,
  type RoiModelPriceEntry,
} from "./employee-roi.util";

const DAY_MS = 24 * 60 * 60 * 1000;

export const SECTION_EMPLOYEE = "employee";
export const SECTION_AGENT_SESSIONS = "agent_sessions";
export const SECTION_AGENT_TURN_DELIVERABLES = "agent_turn_deliverables";
export const SECTION_AGENT_APPROVALS = "agent_approvals";
export const SECTION_AI_USAGE_LEDGER = "ai_usage_ledger";
export const SECTION_MODEL_PRICES = "model_prices";

const UUID_REGEX_SQL =
  "'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'";

/** 与迁移 1790000000368 / `resolveSessionEmployeeId` 同源的会话归属提取表达式。 */
const SESSION_EMPLOYEE_ID_EXPR = `
  COALESCE(
    NULLIF(btrim(s."contextJson" ->> 'employeeId'), ''),
    NULLIF(btrim(s."contextJson" -> 'extra' ->> 'employeeId'), '')
  )
`;

const SESSION_SERVER_OWNER_PREDICATE = `
  (
    s."kind" IN ('employee_run', 'employee_chat')
    OR s."createdBy" LIKE 'user:%'
    OR s."createdBy" LIKE 'system:%'
  )
`;

const SQL_EMPLOYEES = `
  SELECT
    e."id"::text AS "employeeId",
    e."name" AS "name",
    e."title" AS "title",
    e."avatar" AS "avatar",
    e."grade" AS "grade",
    e."status" AS "status",
    e."project_id"::text AS "projectId"
  FROM "employee" e
  ORDER BY
    CASE e."status" WHEN 'published' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END ASC,
    e."updated_at" DESC
  LIMIT 500
`;

const SQL_SESSIONS = `
  WITH scoped AS (
    SELECT
      LOWER(${SESSION_EMPLOYEE_ID_EXPR}) AS "employeeId",
      s."kind",
      s."status",
      s."totalSteps",
      s."totalToolCalls",
      s."totalTokensIn",
      s."totalTokensOut",
      s."startedAt",
      s."finishedAt",
      s."createdAt"
    FROM "agent_sessions" s
    WHERE s."createdAt" >= $1
      AND ${SESSION_SERVER_OWNER_PREDICATE}
      AND ${SESSION_EMPLOYEE_ID_EXPR} ~* ${UUID_REGEX_SQL}
  )
  SELECT
    "employeeId",
    COUNT(*)::bigint AS "totalSessions",
    COUNT(*) FILTER (
      WHERE "status" IN ('succeeded', 'failed', 'aborted', 'budget_exceeded')
    )::bigint AS "terminalSessions",
    COUNT(*) FILTER (WHERE "status" = 'succeeded')::bigint AS "succeededSessions",
    COUNT(*) FILTER (WHERE "status" = 'failed')::bigint AS "failedSessions",
    COUNT(*) FILTER (WHERE "status" = 'aborted')::bigint AS "abortedSessions",
    COUNT(*) FILTER (WHERE "status" = 'budget_exceeded')::bigint AS "budgetExceededSessions",
    COUNT(*) FILTER (
      WHERE "status" IN ('pending', 'running', 'waiting_input')
    )::bigint AS "activeSessions",
    COUNT(*) FILTER (WHERE "kind" = 'employee_run')::bigint AS "autonomousRuns",
    COUNT(*) FILTER (WHERE "kind" = 'employee_chat')::bigint AS "interactiveChats",
    COALESCE(SUM(GREATEST(COALESCE("totalSteps", 0), 0)), 0)::bigint AS "totalSteps",
    COALESCE(SUM(GREATEST(COALESCE("totalToolCalls", 0), 0)), 0)::bigint AS "totalToolCalls",
    COALESCE(SUM(GREATEST(COALESCE("totalTokensIn", 0), 0)), 0)::bigint AS "totalTokensIn",
    COALESCE(SUM(GREATEST(COALESCE("totalTokensOut", 0), 0)), 0)::bigint AS "totalTokensOut",
    COUNT(*) FILTER (
      WHERE "finishedAt" IS NOT NULL
        AND COALESCE("startedAt", "createdAt") IS NOT NULL
        AND "finishedAt" >= COALESCE("startedAt", "createdAt")
    )::bigint AS "durationSampleCount",
    COALESCE(
      SUM(
        EXTRACT(EPOCH FROM ("finishedAt" - COALESCE("startedAt", "createdAt"))) * 1000
      ) FILTER (
        WHERE "finishedAt" IS NOT NULL
          AND COALESCE("startedAt", "createdAt") IS NOT NULL
          AND "finishedAt" >= COALESCE("startedAt", "createdAt")
      ),
      0
    )::double precision AS "totalDurationMs",
    MAX("createdAt") AS "lastActiveAt"
  FROM scoped
  GROUP BY "employeeId"
`;

const SQL_DELIVERABLES_FULL = `
  WITH scoped AS (
    SELECT
      LOWER(
        COALESCE(
          d."employeeId"::text,
          ${SESSION_EMPLOYEE_ID_EXPR}
        )
      ) AS "employeeId",
      d."sessionId",
      d."source",
      d."added",
      d."deleted"
    FROM "agent_turn_deliverables" d
    LEFT JOIN "agent_sessions" s ON s."id" = d."sessionId"
    WHERE d."createdAt" >= $1
      AND (
        d."employeeId" IS NOT NULL
        OR (
          ${SESSION_SERVER_OWNER_PREDICATE}
          AND ${SESSION_EMPLOYEE_ID_EXPR} ~* ${UUID_REGEX_SQL}
        )
      )
  )
  SELECT
    "employeeId",
    COUNT(*)::bigint AS "totalDeliverables",
    COUNT(*) FILTER (WHERE "source" = 'declared')::bigint AS "declaredDeliverables",
    COUNT(*) FILTER (WHERE "source" = 'changed')::bigint AS "changedDeliverables",
    COUNT(DISTINCT "sessionId")::bigint AS "sessionsWithDeliverables",
    COALESCE(
      SUM(GREATEST(COALESCE("added", 0), 0) + GREATEST(COALESCE("deleted", 0), 0)),
      0
    )::bigint AS "totalLinesChanged"
  FROM scoped
  WHERE "employeeId" ~* ${UUID_REGEX_SQL}
  GROUP BY "employeeId"
`;

const SQL_DELIVERABLES_LEGACY = `
  WITH scoped AS (
    SELECT
      LOWER(${SESSION_EMPLOYEE_ID_EXPR}) AS "employeeId",
      d."sessionId",
      d."source",
      d."added",
      d."deleted"
    FROM "agent_turn_deliverables" d
    INNER JOIN "agent_sessions" s ON s."id" = d."sessionId"
    WHERE d."createdAt" >= $1
      AND ${SESSION_SERVER_OWNER_PREDICATE}
      AND ${SESSION_EMPLOYEE_ID_EXPR} ~* ${UUID_REGEX_SQL}
  )
  SELECT
    "employeeId",
    COUNT(*)::bigint AS "totalDeliverables",
    COUNT(*) FILTER (WHERE "source" = 'declared')::bigint AS "declaredDeliverables",
    COUNT(*) FILTER (WHERE "source" = 'changed')::bigint AS "changedDeliverables",
    COUNT(DISTINCT "sessionId")::bigint AS "sessionsWithDeliverables",
    COALESCE(
      SUM(GREATEST(COALESCE("added", 0), 0) + GREATEST(COALESCE("deleted", 0), 0)),
      0
    )::bigint AS "totalLinesChanged"
  FROM scoped
  GROUP BY "employeeId"
`;

const SQL_APPROVALS_FULL = `
  WITH scoped AS (
    SELECT
      LOWER(${SESSION_EMPLOYEE_ID_EXPR}) AS "employeeId",
      a."sessionId",
      a."status"
    FROM "agent_approvals" a
    INNER JOIN "agent_sessions" s ON s."id" = a."sessionId"
    WHERE a."createdAt" >= $1
      AND COALESCE(a."scope", 'once') = 'once'
      AND ${SESSION_SERVER_OWNER_PREDICATE}
      AND ${SESSION_EMPLOYEE_ID_EXPR} ~* ${UUID_REGEX_SQL}
  )
  SELECT
    "employeeId",
    COUNT(*)::bigint AS "totalApprovals",
    COUNT(DISTINCT "sessionId")::bigint AS "sessionsWithApprovals",
    COUNT(*) FILTER (WHERE "status" IN ('granted', 'consumed'))::bigint AS "grantedApprovals",
    COUNT(*) FILTER (WHERE "status" = 'denied')::bigint AS "deniedApprovals",
    COUNT(*) FILTER (WHERE "status" = 'expired')::bigint AS "expiredApprovals",
    COUNT(*) FILTER (WHERE "status" = 'pending')::bigint AS "pendingApprovals"
  FROM scoped
  GROUP BY "employeeId"
`;

const SQL_APPROVALS_LEGACY = `
  WITH scoped AS (
    SELECT
      LOWER(${SESSION_EMPLOYEE_ID_EXPR}) AS "employeeId",
      a."sessionId",
      a."status"
    FROM "agent_approvals" a
    INNER JOIN "agent_sessions" s ON s."id" = a."sessionId"
    WHERE a."createdAt" >= $1
      AND ${SESSION_SERVER_OWNER_PREDICATE}
      AND ${SESSION_EMPLOYEE_ID_EXPR} ~* ${UUID_REGEX_SQL}
  )
  SELECT
    "employeeId",
    COUNT(*)::bigint AS "totalApprovals",
    COUNT(DISTINCT "sessionId")::bigint AS "sessionsWithApprovals",
    COUNT(*) FILTER (WHERE "status" IN ('granted', 'consumed'))::bigint AS "grantedApprovals",
    COUNT(*) FILTER (WHERE "status" = 'denied')::bigint AS "deniedApprovals",
    COUNT(*) FILTER (WHERE "status" = 'expired')::bigint AS "expiredApprovals",
    COUNT(*) FILTER (WHERE "status" = 'pending')::bigint AS "pendingApprovals"
  FROM scoped
  GROUP BY "employeeId"
`;

const SQL_USAGE_LEDGER = `
  WITH scoped AS (
    SELECT
      LOWER(${SESSION_EMPLOYEE_ID_EXPR}) AS "employeeId",
      COALESCE(NULLIF(btrim(l."providerId"), ''), '') AS "providerId",
      COALESCE(NULLIF(btrim(l."model"), ''), 'unknown') AS "model",
      l."tokensIn",
      l."tokensOut",
      l."cachedTokens",
      l."callCount",
      l."latencyMs"
    FROM "ai_usage_ledger" l
    INNER JOIN "agent_sessions" s ON s."id" = l."sessionId"
    WHERE l."createdAt" >= $1
      AND l."sessionId" IS NOT NULL
      AND l."status" <> 'quota_rejected'
      AND ${SESSION_SERVER_OWNER_PREDICATE}
      AND ${SESSION_EMPLOYEE_ID_EXPR} ~* ${UUID_REGEX_SQL}
  )
  SELECT
    "employeeId",
    "providerId",
    "model",
    COALESCE(SUM(GREATEST(COALESCE("tokensIn", 0), 0)), 0)::bigint AS "tokensIn",
    COALESCE(SUM(GREATEST(COALESCE("tokensOut", 0), 0)), 0)::bigint AS "tokensOut",
    COALESCE(SUM(GREATEST(COALESCE("cachedTokens", 0), 0)), 0)::bigint AS "cachedTokens",
    COALESCE(SUM(GREATEST(COALESCE("callCount", 1), 0)), 0)::bigint AS "callCount",
    COALESCE(SUM(GREATEST(COALESCE("latencyMs", 0), 0)), 0)::bigint AS "latencyMs"
  FROM scoped
  GROUP BY "employeeId", "providerId", "model"
`;

const SQL_MODEL_PRICES_FULL = `
  SELECT
    "provider",
    "model",
    "inputMicroUsdPer1k",
    "outputMicroUsdPer1k",
    "cacheReadMicroUsdPer1k",
    "cacheWriteMicroUsdPer1k"
  FROM "model_prices"
  ORDER BY "effectiveFrom" DESC
  LIMIT 5000
`;

const SQL_MODEL_PRICES_LEGACY = `
  SELECT
    "provider",
    "model",
    "inputMicroUsdPer1k",
    "outputMicroUsdPer1k",
    NULL AS "cacheReadMicroUsdPer1k",
    NULL AS "cacheWriteMicroUsdPer1k"
  FROM "model_prices"
  ORDER BY "effectiveFrom" DESC
  LIMIT 5000
`;

type RawRow = Record<string, unknown>;

function isUndefinedColumnError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as Record<string, unknown>;
  const code =
    typeof rec.code === "string"
      ? rec.code
      : typeof (rec.driverError as Record<string, unknown> | undefined)
            ?.code === "string"
        ? String((rec.driverError as Record<string, unknown>).code)
        : "";
  if (code === "42703") return true;
  const msg = typeof rec.message === "string" ? rec.message : "";
  return /column .* does not exist/i.test(msg);
}

function readStringOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function mapEmployeeRow(row: RawRow): EmployeeRosterRow {
  return {
    employeeId: String(row.employeeId ?? "").trim(),
    name: String(row.name ?? "").trim(),
    title: readStringOrNull(row.title),
    avatar: readStringOrNull(row.avatar),
    grade: readStringOrNull(row.grade) ?? "L1",
    status: readStringOrNull(row.status) ?? "draft",
    projectId: readStringOrNull(row.projectId),
  };
}

function mapSessionAggregateRow(row: RawRow): EmployeeSessionAggregateRow {
  return {
    employeeId: String(row.employeeId ?? "").trim(),
    totalSessions: toNonNegativeInt(row.totalSessions),
    terminalSessions: toNonNegativeInt(row.terminalSessions),
    succeededSessions: toNonNegativeInt(row.succeededSessions),
    failedSessions: toNonNegativeInt(row.failedSessions),
    abortedSessions: toNonNegativeInt(row.abortedSessions),
    budgetExceededSessions: toNonNegativeInt(row.budgetExceededSessions),
    activeSessions: toNonNegativeInt(row.activeSessions),
    autonomousRuns: toNonNegativeInt(row.autonomousRuns),
    interactiveChats: toNonNegativeInt(row.interactiveChats),
    totalSteps: toNonNegativeInt(row.totalSteps),
    totalToolCalls: toNonNegativeInt(row.totalToolCalls),
    totalTokensIn: toNonNegativeInt(row.totalTokensIn),
    totalTokensOut: toNonNegativeInt(row.totalTokensOut),
    durationSampleCount: toNonNegativeInt(row.durationSampleCount),
    totalDurationMs: toNonNegativeFloat(row.totalDurationMs),
    lastActiveAt: toIsoStringOrNull(row.lastActiveAt),
  };
}

function mapDeliverableAggregateRow(
  row: RawRow,
): EmployeeDeliverableAggregateRow {
  return {
    employeeId: String(row.employeeId ?? "").trim(),
    totalDeliverables: toNonNegativeInt(row.totalDeliverables),
    declaredDeliverables: toNonNegativeInt(row.declaredDeliverables),
    changedDeliverables: toNonNegativeInt(row.changedDeliverables),
    sessionsWithDeliverables: toNonNegativeInt(row.sessionsWithDeliverables),
    totalLinesChanged: toNonNegativeInt(row.totalLinesChanged),
  };
}

function mapApprovalAggregateRow(row: RawRow): EmployeeApprovalAggregateRow {
  return {
    employeeId: String(row.employeeId ?? "").trim(),
    totalApprovals: toNonNegativeInt(row.totalApprovals),
    sessionsWithApprovals: toNonNegativeInt(row.sessionsWithApprovals),
    grantedApprovals: toNonNegativeInt(row.grantedApprovals),
    deniedApprovals: toNonNegativeInt(row.deniedApprovals),
    expiredApprovals: toNonNegativeInt(row.expiredApprovals),
    pendingApprovals: toNonNegativeInt(row.pendingApprovals),
  };
}

function mapUsageLedgerRow(row: RawRow): EmployeeUsageLedgerRow {
  return {
    employeeId: String(row.employeeId ?? "").trim(),
    providerId: String(row.providerId ?? "").trim(),
    model: String(row.model ?? "unknown").trim() || "unknown",
    tokensIn: toNonNegativeInt(row.tokensIn),
    tokensOut: toNonNegativeInt(row.tokensOut),
    cachedTokens: toNonNegativeInt(row.cachedTokens),
    callCount: toNonNegativeInt(row.callCount),
    latencyMs: toNonNegativeInt(row.latencyMs),
  };
}

function mapModelPriceRow(row: RawRow): RoiModelPriceEntry {
  return {
    provider: String(row.provider ?? "").trim(),
    model: String(row.model ?? "").trim(),
    inputMicroUsdPer1k: toNonNegativeInt(row.inputMicroUsdPer1k),
    outputMicroUsdPer1k: toNonNegativeInt(row.outputMicroUsdPer1k),
    cacheReadMicroUsdPer1k: toOptionalNonNegativeInt(
      row.cacheReadMicroUsdPer1k,
    ),
    cacheWriteMicroUsdPer1k: toOptionalNonNegativeInt(
      row.cacheWriteMicroUsdPer1k,
    ),
  };
}

/**
 * INNOV-16：企业数字员工效能与投资回报（ROI）记分卡服务（零迁移、纯只读聚合 SQL、fail-open）。
 *
 * 并发聚合 `employee`、`agent_sessions`、`agent_turn_deliverables`、`agent_approvals`、
 * `ai_usage_ledger` 与 `model_prices`，经纯评分模型计算综合档位、节省工时、单交付物成本及
 * 中英文调优建议；任意单表查询异常均通过 `Promise.allSettled` 优雅降级并记入 `degradedSections`。
 */
@Injectable()
export class EmployeeRoiService {
  private readonly logger = new Logger(EmployeeRoiService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async getScorecard(
    days?: number,
    now: Date = new Date(),
  ): Promise<EmployeeRoiScorecardDto> {
    const windowDays = clampWindowDays(days);
    const sinceDate = new Date(now.getTime() - windowDays * DAY_MS);

    const [
      employeesRes,
      sessionsRes,
      deliverablesRes,
      approvalsRes,
      usageRes,
      pricesRes,
    ] = await Promise.allSettled([
      this.queryEmployees(),
      this.querySessionAggregates(sinceDate),
      this.queryDeliverableAggregates(sinceDate),
      this.queryApprovalAggregates(sinceDate),
      this.queryUsageLedgerAggregates(sinceDate),
      this.queryModelPrices(),
    ]);

    const degradedSections: string[] = [];

    const employees = this.unwrapSection(
      employeesRes,
      SECTION_EMPLOYEE,
      degradedSections,
    );
    const sessions = this.unwrapSection(
      sessionsRes,
      SECTION_AGENT_SESSIONS,
      degradedSections,
    );
    const deliverables = this.unwrapSection(
      deliverablesRes,
      SECTION_AGENT_TURN_DELIVERABLES,
      degradedSections,
    );
    const approvals = this.unwrapSection(
      approvalsRes,
      SECTION_AGENT_APPROVALS,
      degradedSections,
    );
    const usageLedger = this.unwrapSection(
      usageRes,
      SECTION_AI_USAGE_LEDGER,
      degradedSections,
    );
    const prices = this.unwrapSection(
      pricesRes,
      SECTION_MODEL_PRICES,
      degradedSections,
    );

    return buildEmployeeRoiScorecard({
      generatedAt: now.toISOString(),
      windowDays,
      employees,
      sessions,
      deliverables,
      approvals,
      usageLedger,
      prices,
      degradedSections,
    });
  }

  private unwrapSection<T>(
    result: PromiseSettledResult<T[]>,
    sectionName: string,
    degradedSections: string[],
  ): T[] {
    if (result.status === "fulfilled") {
      return result.value;
    }
    degradedSections.push(sectionName);
    const reason =
      result.reason instanceof Error
        ? result.reason.message
        : String(result.reason);
    this.logger.warn(
      `[employee-roi] section "${sectionName}" degraded (fail-open): ${reason}`,
    );
    return [];
  }

  private async queryEmployees(): Promise<EmployeeRosterRow[]> {
    const rows = (await this.dataSource.query(SQL_EMPLOYEES)) as RawRow[];
    return Array.isArray(rows) ? rows.map(mapEmployeeRow) : [];
  }

  private async querySessionAggregates(
    sinceDate: Date,
  ): Promise<EmployeeSessionAggregateRow[]> {
    const rows = (await this.dataSource.query(SQL_SESSIONS, [
      sinceDate,
    ])) as RawRow[];
    return Array.isArray(rows) ? rows.map(mapSessionAggregateRow) : [];
  }

  private async queryDeliverableAggregates(
    sinceDate: Date,
  ): Promise<EmployeeDeliverableAggregateRow[]> {
    try {
      const rows = (await this.dataSource.query(SQL_DELIVERABLES_FULL, [
        sinceDate,
      ])) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapDeliverableAggregateRow) : [];
    } catch (err) {
      if (!isUndefinedColumnError(err)) throw err;
      const rows = (await this.dataSource.query(SQL_DELIVERABLES_LEGACY, [
        sinceDate,
      ])) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapDeliverableAggregateRow) : [];
    }
  }

  private async queryApprovalAggregates(
    sinceDate: Date,
  ): Promise<EmployeeApprovalAggregateRow[]> {
    try {
      const rows = (await this.dataSource.query(SQL_APPROVALS_FULL, [
        sinceDate,
      ])) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapApprovalAggregateRow) : [];
    } catch (err) {
      if (!isUndefinedColumnError(err)) throw err;
      const rows = (await this.dataSource.query(SQL_APPROVALS_LEGACY, [
        sinceDate,
      ])) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapApprovalAggregateRow) : [];
    }
  }

  private async queryUsageLedgerAggregates(
    sinceDate: Date,
  ): Promise<EmployeeUsageLedgerRow[]> {
    const rows = (await this.dataSource.query(SQL_USAGE_LEDGER, [
      sinceDate,
    ])) as RawRow[];
    return Array.isArray(rows) ? rows.map(mapUsageLedgerRow) : [];
  }

  private async queryModelPrices(): Promise<RoiModelPriceEntry[]> {
    try {
      const rows = (await this.dataSource.query(
        SQL_MODEL_PRICES_FULL,
      )) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapModelPriceRow) : [];
    } catch (err) {
      if (!isUndefinedColumnError(err)) throw err;
      const rows = (await this.dataSource.query(
        SQL_MODEL_PRICES_LEGACY,
      )) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapModelPriceRow) : [];
    }
  }
}
