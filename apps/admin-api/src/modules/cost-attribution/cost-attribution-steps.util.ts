import type { Logger } from "@nestjs/common";
import type { DataSource } from "typeorm";

import {
  UNASSIGNED_GROUP_LABEL,
  UNASSIGNED_KEY,
  UNASSIGNED_PROJECT_LABEL,
  type CostAttributionGroupBy,
  type CostAttributionWindow,
} from "./cost-attribution.types";

/** 归因查询共享的组织与归属映射（一次查库供网关日志与 Agent 步骤共用）。 */
export interface AttributionLookupContext {
  readonly usernameById: ReadonlyMap<number, string>;
  readonly userIdByUsername: ReadonlyMap<string, number>;
  readonly departmentByUserId: ReadonlyMap<number, string>;
  readonly projectNameById: ReadonlyMap<string, string>;
  readonly projectsByUserId: ReadonlyMap<number, readonly string[]>;
  readonly taskProjectsByUserId: ReadonlyMap<number, readonly string[]>;
}

/** 单分组的 Agent 步骤成本聚合桶（微美元整数）。 */
export interface AgentStepBucket {
  key: string;
  label: string;
  stepCount: number;
  tokensIn: number;
  tokensOut: number;
  costMicroUsd: bigint;
}

export interface AgentStepCollectResult {
  readonly buckets: Map<string, AgentStepBucket>;
  readonly totalCostMicroUsd: bigint;
  readonly totalSteps: number;
  readonly ok: boolean;
}

export interface AgentStepJoinRow {
  costMicroUsd: string | number | bigint | null;
  tokensIn?: number | string | null;
  tokensOut?: number | string | null;
  stepCount?: number | string | null;
  createdBy?: string | null;
  scopeJson?: Record<string, unknown> | null;
  contextJson?: Record<string, unknown> | null;
}

export interface AgentStepQueryResult {
  readonly rows: AgentStepJoinRow[];
  readonly ok: boolean;
}

/**
 * 将 `bigint` 微美元金额按 `count` 等分，余数确定性地分配给前 `rem` 项：
 * 保证 `sum(shares) === total`（零微美元漂移）且各项差值至多 1 µUSD。
 */
export function splitBigIntEqually(total: bigint, count: number): bigint[] {
  if (count <= 1) return [total];
  const divisor = BigInt(count);
  const base = total / divisor;
  const rem = Number(total % divisor);
  const shares: bigint[] = new Array(count);
  for (let i = 0; i < count; i++) {
    shares[i] = base + (i < rem ? 1n : 0n);
  }
  return shares;
}

/**
 * 将非负整数（如 token 数）按 `count` 等分，余数确定性地分配给前 `rem` 项：
 * 保证 `sum(shares) === total`。
 */
export function splitIntEqually(total: number, count: number): number[] {
  const safe = Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0;
  if (count <= 1) return [safe];
  const base = Math.floor(safe / count);
  const rem = safe % count;
  const shares: number[] = new Array(count);
  for (let i = 0; i < count; i++) {
    shares[i] = base + (i < rem ? 1 : 0);
  }
  return shares;
}

function asNonNegativeInt(value: unknown): number {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function parseMicroUsdBigInt(value: unknown): bigint | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return BigInt(trimmed);
  }
  return null;
}

/**
 * 从 `agent_sessions.createdBy` 解析用户 ID：
 * 兼容 `user:<username>`、`user:<id>` 以及历史裸值 `<username>` / `<id>`。
 */
export function resolveAgentSessionUserId(
  createdBy: string | null | undefined,
  lookup: Pick<AttributionLookupContext, "usernameById" | "userIdByUsername">,
): number {
  const raw = typeof createdBy === "string" ? createdBy.trim() : "";
  if (!raw || raw.startsWith("system:")) return 0;
  const stripped = raw.startsWith("user:") ? raw.slice(5).trim() : raw;
  if (!stripped) return 0;

  if (/^\d+$/.test(stripped)) {
    const numericId = Number(stripped);
    if (Number.isSafeInteger(numericId) && lookup.usernameById.has(numericId)) {
      return numericId;
    }
  }
  const byUsername = lookup.userIdByUsername.get(stripped);
  if (byUsername) return byUsername;

  if (/^\d+$/.test(stripped)) {
    const numericId = Number(stripped);
    return Number.isSafeInteger(numericId) && numericId > 0 ? numericId : 0;
  }
  return 0;
}

function extractJsonProjectIds(
  obj: Record<string, unknown> | null | undefined,
): string[] {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [];
  const found = new Set<string>();
  const direct = obj["projectId"];
  if (typeof direct === "string" && direct.trim()) {
    found.add(direct.trim());
  }
  for (const listKey of ["projects", "projectIds"] as const) {
    const list = obj[listKey];
    if (Array.isArray(list)) {
      for (const item of list) {
        if (typeof item === "string" && item.trim()) {
          found.add(item.trim());
        }
      }
    }
  }
  return [...found].sort((a, b) => a.localeCompare(b));
}

/**
 * 解析会话关联的项目 ID 列表：
 * 优先取 `scopeJson` / `contextJson` 中显式声明的项目，否则回落到发起用户的项目成员 / 任务归属。
 */
export function resolveAgentSessionProjectIds(
  scopeJson: Record<string, unknown> | null | undefined,
  contextJson: Record<string, unknown> | null | undefined,
  userId: number,
  lookup: Pick<
    AttributionLookupContext,
    "projectsByUserId" | "taskProjectsByUserId"
  >,
): readonly string[] {
  const fromScope = extractJsonProjectIds(scopeJson);
  if (fromScope.length > 0) return fromScope;
  const fromContext = extractJsonProjectIds(contextJson);
  if (fromContext.length > 0) return fromContext;
  if (userId > 0) {
    const memberProjects = lookup.projectsByUserId.get(userId);
    if (memberProjects && memberProjects.length > 0) return memberProjects;
    const taskProjects = lookup.taskProjectsByUserId.get(userId);
    if (taskProjects && taskProjects.length > 0) return taskProjects;
  }
  return [];
}

function buildAgentStepSessionSql(groupBy: CostAttributionGroupBy): string {
  // PERF-01：先按 sessionId 在 SQL 层聚合 step 成本与 token，再 JOIN agent_sessions，
  // 消除按 step 倍数重复传输完整 scopeJson / contextJson 大 JSONB 的放大开销。
  const projectJsonSelect =
    groupBy === "project"
      ? ", CASE WHEN jsonb_typeof(sess.\"scopeJson\") = 'object' " +
        "AND (sess.\"scopeJson\"->'projectId' IS NOT NULL " +
        "OR sess.\"scopeJson\"->'projects' IS NOT NULL " +
        "OR sess.\"scopeJson\"->'projectIds' IS NOT NULL) " +
        "THEN jsonb_build_object('projectId', sess.\"scopeJson\"->'projectId', " +
        "'projects', sess.\"scopeJson\"->'projects', " +
        "'projectIds', sess.\"scopeJson\"->'projectIds') " +
        'END AS "scopeJson", ' +
        "CASE WHEN jsonb_typeof(sess.\"contextJson\") = 'object' " +
        "AND (sess.\"contextJson\"->'projectId' IS NOT NULL " +
        "OR sess.\"contextJson\"->'projects' IS NOT NULL " +
        "OR sess.\"contextJson\"->'projectIds' IS NOT NULL) " +
        "THEN jsonb_build_object('projectId', sess.\"contextJson\"->'projectId', " +
        "'projects', sess.\"contextJson\"->'projects', " +
        "'projectIds', sess.\"contextJson\"->'projectIds') " +
        'END AS "contextJson" '
      : " ";

  return (
    'SELECT agg."costMicroUsd" AS "costMicroUsd", ' +
    'agg."tokensIn" AS "tokensIn", ' +
    'agg."tokensOut" AS "tokensOut", ' +
    'agg."stepCount" AS "stepCount", ' +
    'sess."createdBy" AS "createdBy"' +
    projectJsonSelect +
    "FROM (" +
    'SELECT s."sessionId" AS "sessionId", ' +
    'SUM(s."costMicroUsd")::text AS "costMicroUsd", ' +
    'SUM(GREATEST(COALESCE(s."tokensIn", 0), 0))::bigint AS "tokensIn", ' +
    'SUM(GREATEST(COALESCE(s."tokensOut", 0), 0))::bigint AS "tokensOut", ' +
    'COUNT(*)::int AS "stepCount" ' +
    'FROM "agent_steps" s ' +
    'WHERE s."createdAt" >= $1 AND s."createdAt" <= $2 ' +
    'AND s."costMicroUsd" IS NOT NULL ' +
    'AND s."costMicroUsd" >= 0 ' +
    'GROUP BY s."sessionId"' +
    ") agg " +
    'INNER JOIN "agent_sessions" sess ON sess."id" = agg."sessionId"'
  );
}

/**
 * 仅执行 `agent_steps` 按会话预聚合查询，供 `source=both / agent_step` 与关系表/网关日志并行执行。
 *
 * fail-open：表/列缺失或异常时返回 `{ rows: [], ok: false }`，绝不阻断主读面。
 */
export async function queryAgentStepSessionRows(
  dataSource: DataSource,
  window: CostAttributionWindow,
  groupBy: CostAttributionGroupBy,
  logger?: Logger,
): Promise<AgentStepQueryResult> {
  try {
    const raw = (await dataSource.query(buildAgentStepSessionSql(groupBy), [
      window.from,
      window.to,
    ])) as AgentStepJoinRow[];
    return { rows: Array.isArray(raw) ? raw : [], ok: true };
  } catch (err: unknown) {
    logger?.warn(
      `[cost-attribution] agent_steps read failed (fail-open to 0): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return { rows: [], ok: false };
  }
}

/**
 * 将 `queryAgentStepSessionRows` 返回的会话聚合行（亦兼容单测直接返回的逐 step 行形状）
 * 归并到目标分组桶中。
 */
export function aggregateAgentStepRows(
  queryResult: AgentStepQueryResult,
  groupBy: CostAttributionGroupBy,
  lookup: AttributionLookupContext,
): AgentStepCollectResult {
  if (!queryResult.ok) {
    return {
      buckets: new Map<string, AgentStepBucket>(),
      totalCostMicroUsd: 0n,
      totalSteps: 0,
      ok: false,
    };
  }

  const buckets = new Map<string, AgentStepBucket>();
  let totalCostMicroUsd = 0n;
  let totalSteps = 0;

  const addToBucket = (
    key: string,
    label: string,
    costMicroUsd: bigint,
    tokensIn: number,
    tokensOut: number,
    stepCount: number,
  ) => {
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        label,
        stepCount: 0,
        tokensIn: 0,
        tokensOut: 0,
        costMicroUsd: 0n,
      };
      buckets.set(key, bucket);
    }
    bucket.stepCount += stepCount;
    bucket.tokensIn += tokensIn;
    bucket.tokensOut += tokensOut;
    bucket.costMicroUsd += costMicroUsd;
  };

  for (const row of queryResult.rows) {
    const cost = parseMicroUsdBigInt(row.costMicroUsd);
    if (cost === null) continue;
    const stepCount =
      row.stepCount === undefined || row.stepCount === null
        ? 1
        : asNonNegativeInt(row.stepCount);
    if (stepCount <= 0) continue;
    const tokensIn = asNonNegativeInt(row.tokensIn);
    const tokensOut = asNonNegativeInt(row.tokensOut);
    totalCostMicroUsd += cost;
    totalSteps += stepCount;

    const userId = resolveAgentSessionUserId(row.createdBy, lookup);

    if (groupBy === "project") {
      const projectIds = resolveAgentSessionProjectIds(
        row.scopeJson,
        row.contextJson,
        userId,
        lookup,
      );
      if (projectIds.length === 0) {
        addToBucket(
          UNASSIGNED_KEY,
          UNASSIGNED_PROJECT_LABEL,
          cost,
          tokensIn,
          tokensOut,
          stepCount,
        );
      } else {
        const costShares = splitBigIntEqually(cost, projectIds.length);
        const inShares = splitIntEqually(tokensIn, projectIds.length);
        const outShares = splitIntEqually(tokensOut, projectIds.length);
        for (let i = 0; i < projectIds.length; i++) {
          const pid = projectIds[i];
          addToBucket(
            pid,
            lookup.projectNameById.get(pid) || UNASSIGNED_PROJECT_LABEL,
            costShares[i],
            inShares[i],
            outShares[i],
            stepCount,
          );
        }
      }
      continue;
    }

    if (groupBy === "team") {
      const dept = userId ? lookup.departmentByUserId.get(userId) : undefined;
      const key = `team:${dept ?? UNASSIGNED_KEY}`;
      const label = dept || UNASSIGNED_GROUP_LABEL;
      addToBucket(key, label, cost, tokensIn, tokensOut, stepCount);
      continue;
    }

    // groupBy === "employee"
    if (userId > 0) {
      addToBucket(
        `user:${userId}`,
        lookup.usernameById.get(userId) || UNASSIGNED_GROUP_LABEL,
        cost,
        tokensIn,
        tokensOut,
        stepCount,
      );
    } else {
      const principal =
        typeof row.createdBy === "string" && row.createdBy.trim()
          ? row.createdBy.trim()
          : "";
      addToBucket(
        principal ? `principal:${principal}` : UNASSIGNED_KEY,
        principal || UNASSIGNED_GROUP_LABEL,
        cost,
        tokensIn,
        tokensOut,
        stepCount,
      );
    }
  }

  return { buckets, totalCostMicroUsd, totalSteps, ok: true };
}

/**
 * W41 D-2 / PERF-01：从 `agent_steps.costMicroUsd`（迁移 1790000000373）按会话预聚合后关联 `agent_sessions`
 * 聚合时间窗内的步骤级真实落库成本，用于与网关调用成本并排对账。
 *
 * fail-open：表/列缺失或无数据时返回空映射与 `0n`，不阻断成本分摊主读面。
 */
export async function collectAgentStepBuckets(
  dataSource: DataSource,
  window: CostAttributionWindow,
  groupBy: CostAttributionGroupBy,
  lookup: AttributionLookupContext,
  logger?: Logger,
): Promise<AgentStepCollectResult> {
  const queried = await queryAgentStepSessionRows(
    dataSource,
    window,
    groupBy,
    logger,
  );
  return aggregateAgentStepRows(queried, groupBy, lookup);
}
