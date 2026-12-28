import type { ConfigService } from "@nestjs/config";

import { isObject, isUuid } from "../join/orchestration-shared.util";
import { DISPATCH_BUDGET_DEFER_PREDICATE_SQL } from "./budget-unavailable.util";
import type { NodeStartHandle } from "./dto/dispatch.dto";

/**
 * P4 · dispatch worker 的常量、候选查询与结果形状。
 *
 * 候选只有一类：`orchestration_node_run.state='queued'` 且所属
 * `orchestration_run.state IN ('created','running')`。paused/blocked/终态 run
 * 一律不消费（由干预/回收面负责收口）。排序固定为
 * `run.created_at ASC, node_run.dedupe_key ASC, node_run.id ASC`，limit 有
 * 硬上限，不允许无界扫描。
 *
 * P0-2：还排除「预算暂时不可用、退避未到点」的节点——判据在
 * `budget-unavailable.util.ts` 的 `DISPATCH_BUDGET_DEFER_PREDICATE_SQL`
 * （`result.dispatch.budget.nextEligibleAtMs` 仍未到点 ⇒ 这一拍不参与扫描）。
 * 没有这条谓词，一个「预算还没预留」的节点会每一拍都排在最前面、吃掉 limit
 * 名额却什么都写不出来。
 */

export const ORCH_DISPATCH_LIMIT_DEFAULT = 50;
export const ORCH_DISPATCH_LIMIT_MAX = 200;
export const ORCH_DISPATCH_LIMIT_CONFIG_KEY = "orchestration.dispatch.limit";

export interface OrchestrationDispatchOptions {
  /** 测试/内部调用可覆盖本轮扫描上限；仍受 ORCH_DISPATCH_LIMIT_MAX 硬上限约束。 */
  limit?: number;
}

export interface DispatchSkippedItem {
  nodeRunId: string;
  reason: string;
}

export interface DispatchFailedItem {
  nodeRunId: string;
  errorCode: string;
}

export interface OrchestrationDispatchResult {
  /** 本轮候选 SQL 取回的行数（≤ limit）。 */
  scanned: number;
  /** start 成功提交的运行句柄（含传输层失败的节点——它们确实已落 running 事实）。 */
  started: NodeStartHandle[];
  /** 前置条件不满足/并发落败/幂等重入，未产生新事实行的节点。 */
  skipped: DispatchSkippedItem[];
  /** 非预期错误（含传输层异常）；不自动改节点终态、不写失败审计。 */
  failed: DispatchFailedItem[];
}

/** 候选行（一条 SQL 带出 node_run + run + node.config + 是否有入边）。 */
export interface DispatchCandidateRow {
  nodeRunId: string;
  runId: string;
  nodeId: string;
  attempt: number | string;
  state: string;
  assignedEmployeeId: string | null;
  assignedCloneId: string | null;
  ownerUserId: number | string | null;
  inputSnapshot: unknown;
  budgetAllocationId: string | null;
  dedupeKey: string;
  rootWorkItemId: string | null;
  runState: string;
  traceId: string | null;
  nodeConfig: unknown;
  hasIncomingEdge: boolean | string | number | null;
  /** 既有 `result`（预算暂时态的退避标记就写在这里；旧行没有该列值时缺席）。 */
  result?: unknown;
  /** 节点定义上的 `sla_ms`（预算终态写 blocked 的期限来源之一；节点行缺失时缺席）。 */
  nodeSlaMs?: number | string | null;
}

/**
 * 一轮候选查询：不先取 id 再逐条查列，node_run / run / node config / 入边
 * 存在性 / 既有 `result` 一次带出。`$1` = 本轮 limit（调用方已夹紧上限）。
 *
 * `result` 带上来的用途只有一个：读 `result.dispatch.budget` 的退避事实
 * （判据在 `budget-unavailable.util.ts`）。预算暂时不可用的节点因此能在
 * `nextEligibleAtMs` 之前退出候选集，不再每一拍占据队首。
 */
export const SELECT_DISPATCH_CANDIDATES_SQL = `
  SELECT n."id" AS "nodeRunId",
         n."run_id" AS "runId",
         n."node_id" AS "nodeId",
         n."attempt" AS "attempt",
         n."state" AS "state",
         n."assigned_employee_id" AS "assignedEmployeeId",
         n."assigned_clone_id" AS "assignedCloneId",
         n."owner_user_id" AS "ownerUserId",
         n."input_snapshot" AS "inputSnapshot",
         n."budget_allocation_id" AS "budgetAllocationId",
         n."dedupe_key" AS "dedupeKey",
         r."root_work_item_id" AS "rootWorkItemId",
         r."state" AS "runState",
         r."trace_id" AS "traceId",
         node."config" AS "nodeConfig",
         node."sla_ms" AS "nodeSlaMs",
         n."result" AS "result",
         EXISTS (
           SELECT 1
             FROM "orchestration_edge" e
            WHERE e."to_node_id" = n."node_id"
              AND e."graph_id" = r."graph_id"
         ) AS "hasIncomingEdge"
    FROM "orchestration_node_run" n
    JOIN "orchestration_run" r ON r."id" = n."run_id"
    LEFT JOIN "orchestration_node" node ON node."id" = n."node_id"
   WHERE n."state" = 'queued'
     AND r."state" IN ('created','running')
     AND ${DISPATCH_BUDGET_DEFER_PREDICATE_SQL}
   ORDER BY r."created_at" ASC, n."dedupe_key" ASC, n."id" ASC
   LIMIT $1::int
`;

/**
 * 解析本轮 limit：override > ConfigService `orchestration.dispatch.limit` >
 * 默认 50；非法值回落默认，任何来源都不允许超过硬上限 200。
 */
export function resolveOrchestrationDispatchLimit(
  config?: ConfigService | null,
  override?: number,
): number {
  const raw =
    override !== undefined
      ? override
      : config?.get<unknown>(ORCH_DISPATCH_LIMIT_CONFIG_KEY);
  if (raw === undefined || raw === null || raw === "") {
    return ORCH_DISPATCH_LIMIT_DEFAULT;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    return ORCH_DISPATCH_LIMIT_DEFAULT;
  }
  return Math.min(parsed, ORCH_DISPATCH_LIMIT_MAX);
}

/** jsonb 列在 raw query 里通常已是对象；兼容测试替身/驱动返回字符串的形态。 */
export function normalizeJsonObject(value: unknown): Record<string, unknown> {
  if (isObject(value)) return value;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed: unknown = JSON.parse(value);
      return isObject(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function hasIncomingEdgeOf(value: unknown): boolean {
  return (
    value === true ||
    value === 1 ||
    value === "1" ||
    value === "t" ||
    value === "true"
  );
}

function asText(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  return value.trim();
}

/**
 * 派生 `workItemId`：
 *   ① `node_run.input_snapshot.workItemId`（必须是 UUID 形状）优先；
 *   ② 节点在所属图无入边（根节点）时回退 `orchestration_run.root_work_item_id`；
 *   ③ 否则返回 null（调用方记 skipped `work_item_missing`，零状态改写）。
 */
export function deriveDispatchWorkItemId(row: {
  inputSnapshot: unknown;
  rootWorkItemId: string | null;
  hasIncomingEdge: unknown;
}): string | null {
  const snapshot = normalizeJsonObject(row.inputSnapshot);
  if (isUuid(snapshot.workItemId)) return snapshot.workItemId;
  if (!hasIncomingEdgeOf(row.hasIncomingEdge) && isUuid(row.rootWorkItemId)) {
    return row.rootWorkItemId;
  }
  return null;
}

/**
 * 派生 `employeeId`：`node_run.assignedEmployeeId` 优先，其次节点
 * `config.employeeId`；都没有返回 null（调用方记 skipped `employee_missing`）。
 */
export function deriveDispatchEmployeeId(
  row: { assignedEmployeeId: string | null },
  nodeConfig: Record<string, unknown>,
): string | null {
  return (
    asText(row.assignedEmployeeId) ?? asText(nodeConfig.employeeId) ?? null
  );
}
