import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { OrchestrationRunState } from "./entities/orchestration-run.entity";
import {
  countUsedReplans,
  edgeMatchesNodeOutcome,
  extractFailureEvalFields,
  parseEdgeTriggerOn,
  resolveReplanPolicy,
} from "./dispatch/orchestration-replan.util";
import { rowsOf } from "./join/orchestration-shared.util";
import type { SqlExecutor } from "./trace-writer.util";
import {
  selectRunWaitingOn,
  type RunWaitingOn,
  type WaitingNode,
} from "./waiting-on.util";

export const RUN_TERMINAL_STATES: readonly OrchestrationRunState[] = [
  "succeeded",
  "failed",
  "cancelled",
];

/**
 * 建行、fork 和终态收束共用 run 行锁。等锁后再用独立语句读取节点状态，
 * READ COMMITTED 才能看见并发收尾者刚提交的结果。NO KEY UPDATE 兼容外键检查。
 */
export async function lockOrchestrationRun(
  manager: SqlExecutor,
  runId: string,
): Promise<OrchestrationRunState | null> {
  const rows = rowsOf<{ state: OrchestrationRunState }>(
    await manager.query(
      'SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid FOR NO KEY UPDATE',
      [runId],
    ),
  );
  return rows[0]?.state ?? null;
}

/** (run_id, node_id, attempt) 唯一。所有实例都结束后，按每个节点最后一次尝试判定结果。 */
const LATEST_NODES_SQL = `
  SELECT DISTINCT ON ("node_id") "id", "node_id", "state", "result",
         "input_snapshot"->>'forkParentNodeRunId' AS "fork_parent"
    FROM "orchestration_node_run"
   WHERE "run_id" = $1::uuid
   ORDER BY "node_id", "attempt" DESC
`;

/**
 * startRun 只创建根实例。成功节点或带 `triggerOn: 'failed' | 'always'` 出边的
 * 失败节点仍有待建行的命中分支时，保留后续建行入口，避免 `on_failure` 重规划被提前收束。
 */
const MISSING_SUCCESSORS_SQL = `
  WITH latest AS (${LATEST_NODES_SQL})
  SELECT e."condition", n."result", n."state" AS "node_state"
    FROM "orchestration_edge" e
    JOIN latest n ON n."node_id" = e."from_node_id"
   WHERE (
       n."state" = 'succeeded'
       OR (
         n."state" = 'failed'
         AND e."condition"->>'triggerOn' IN ('failed', 'always')
       )
     )
     AND NOT EXISTS (
       SELECT 1 FROM latest successor WHERE successor."node_id" = e."to_node_id"
     )
`;

/**
 * 仅当存在命中的失败触发待建行后继时读取图/run 级重规划策略与已消耗波次，
 * 正常图与成功路径零额外查询。
 */
const REPLAN_BUDGET_CONTEXT_SQL = `
  SELECT r."context_snapshot" AS "contextSnapshot",
         g."spec" AS "graphSpec",
         COALESCE(
           (
             SELECT jsonb_agg(
               jsonb_build_object(
                 'id', nr."id",
                 'inputSnapshot', nr."input_snapshot"
               )
             )
             FROM "orchestration_node_run" nr
             WHERE nr."run_id" = r."id"
               AND nr."input_snapshot"->'failureContext'->>'triggeredBy' = 'on_failure'
           ),
           '[]'::jsonb
         ) AS "replanNodeRuns"
    FROM "orchestration_run" r
    LEFT JOIN "orchestration_graph" g ON g."id" = r."graph_id"
   WHERE r."id" = $1::uuid
`;

interface MissingSuccessorRow {
  condition: unknown;
  result: unknown;
  node_state?: string;
}

interface ReplanBudgetContextRow {
  contextSnapshot?: unknown;
  graphSpec?: unknown;
  replanNodeRuns?: unknown;
}

function resolveMissingSuccessorNodeState(
  edge: MissingSuccessorRow,
  states: readonly string[],
): "succeeded" | "failed" | null {
  if (edge.node_state === "succeeded" || edge.node_state === "failed") {
    return edge.node_state;
  }
  const triggerOn = parseEdgeTriggerOn(edge.condition);
  if (!triggerOn) return null;
  if (triggerOn === "succeeded") {
    return states.includes("succeeded") ? "succeeded" : null;
  }
  if (triggerOn === "failed") {
    return states.includes("failed") ? "failed" : null;
  }
  if (states.includes("succeeded")) return "succeeded";
  if (states.includes("failed")) return "failed";
  return null;
}

function parseReplanNodeRuns(
  raw: unknown,
): ReadonlyArray<{ id?: string; inputSnapshot?: unknown }> {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(value)
    ? (value as ReadonlyArray<{ id?: string; inputSnapshot?: unknown }>)
    : [];
}

/**
 * 显式取消优先于失败。join/merge 短路取消的分支、成功 any 已接纳的落选分支
 * 由裁决结果代表。另有消费者的失败分支仍影响整张图，不能被一个 any 吞掉。
 */
const EFFECTIVE_STATES_SQL = `
  WITH latest AS (${LATEST_NODES_SQL}),
  successful_any AS (
    SELECT parent."id", parent."node_id", m."branch_results"
      FROM "merge_decision" m
      JOIN latest parent ON parent."id" = m."node_run_id" AND parent."state" = 'succeeded'
      JOIN latest winner ON winner."id"::text = m."chosen" AND winner."state" = 'succeeded'
     WHERE m."run_id" = $1::uuid AND m."join_policy" = 'any'
       AND m."status" IN ('decided', 'applied')
       AND m."branch_results" @> jsonb_build_array(
         jsonb_build_object('nodeRunId', winner."id", 'state', 'succeeded')
       )
  )
  SELECT DISTINCT n."state" FROM latest n
   WHERE NOT (n."state" = 'cancelled' AND EXISTS (
       SELECT 1 FROM "orchestration_trace_span" s
        WHERE s."run_id" = $1::uuid AND s."kind" = 'join'
          AND COALESCE(s."payload"->>'outcome', s."payload"#>>'{result,outcome}') IN ('success', 'failed')
          AND COALESCE(s."payload"->'cancelledBranches',
                       s."payload"#>'{result,cancelledNodeRunIds}') ? n."id"::text
   ))
     AND NOT (n."state" = 'failed' AND EXISTS (
       SELECT 1 FROM successful_any a
        WHERE a."branch_results" @> jsonb_build_array(jsonb_build_object('nodeRunId', n."id"))
          AND CASE WHEN n."fork_parent" IS NOT NULL THEN n."fork_parent" = a."id"::text
                   ELSE EXISTS (
                     SELECT 1 FROM "orchestration_edge" e
                      WHERE e."from_node_id" = n."node_id" AND e."to_node_id" = a."node_id"
                   ) END
          AND NOT EXISTS (
            SELECT 1 FROM "orchestration_edge" e
             WHERE e."from_node_id" = n."node_id" AND e."to_node_id" <> a."node_id"
          )
     ))
`;

export async function terminalRunStatus(
  manager: SqlExecutor,
  runId: string,
  states: readonly string[],
): Promise<"succeeded" | "cancelled" | "failed" | null> {
  if (states.includes("succeeded") || states.includes("failed")) {
    const missing = rowsOf<MissingSuccessorRow>(
      await manager.query(MISSING_SUCCESSORS_SQL, [runId]),
    );
    let hasSucceededMatch = false;
    let hasFailedMatch = false;
    for (const edge of missing) {
      const nodeState = resolveMissingSuccessorNodeState(edge, states);
      if (!nodeState) continue;
      if (nodeState === "succeeded") {
        if (edgeMatchesNodeOutcome(edge.condition, "succeeded", edge.result)) {
          hasSucceededMatch = true;
          break;
        }
      } else {
        const evalFields = extractFailureEvalFields(edge.result);
        if (
          edgeMatchesNodeOutcome(
            edge.condition,
            "failed",
            edge.result,
            evalFields,
          )
        ) {
          hasFailedMatch = true;
        }
      }
    }
    if (hasSucceededMatch) {
      return null;
    }
    if (hasFailedMatch) {
      const budgetRows = rowsOf<ReplanBudgetContextRow>(
        await manager.query(REPLAN_BUDGET_CONTEXT_SQL, [runId]),
      );
      const budgetRow = budgetRows[0];
      const replanPolicy = resolveReplanPolicy({
        graphSpec: budgetRow?.graphSpec,
        runContext: budgetRow?.contextSnapshot,
      });
      const usedReplans = countUsedReplans(
        parseReplanNodeRuns(budgetRow?.replanNodeRuns),
        budgetRow?.contextSnapshot,
      );
      if (usedReplans < replanPolicy.maxReplans) {
        return null;
      }
    }
  }
  // 单一状态无需区分历史尝试和裁决分支。
  const effective =
    states.length === 1
      ? states
      : rowsOf<{ state: string }>(
          await manager.query(EFFECTIVE_STATES_SQL, [runId]),
        ).map((row) => row.state);
  if (effective.includes("cancelled")) return "cancelled";
  return effective.length === 1 && effective[0] === "succeeded"
    ? "succeeded"
    : "failed";
}

/** 新建节点和 fork 共享收束写者的锁，且必须在预留预算或写入新行前重验。 */
export async function lockRunForNodeCreation(
  manager: SqlExecutor,
  runId: string,
): Promise<void> {
  assertRunAcceptsNodes(runId, await lockOrchestrationRun(manager, runId));
}

export function assertRunAcceptsNodes(
  runId: string,
  state: OrchestrationRunState | null,
): void {
  if (!state) throw new AppError(ErrorCode.ORCH_RUN_NOT_FOUND, { runId });
  if (RUN_TERMINAL_STATES.includes(state)) {
    throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, { runId, state });
  }
}

/**
 * P1-4 · run 级等待摘要（**只读派生**，不改 run 的 stored state，也不改
 * `terminalRunStatus` / `RUN_TERMINAL_STATES` 的收束判据）。
 *
 * 「run 在等谁」的读面口径：run 已终态 ⇒ 没有等待（null）；否则从 waitingNodes
 * 选一个最能解释「为什么还没收束」的节点（见 `selectRunWaitingOn`），并把等待
 * 节点数一并带出。`escalated` 仍**不是**终态 —— 这里只是让读面能说出
 * 「在等人工裁决」，sweep / 预算回收的语义一格未动。
 */
export function deriveRunWaitingOn(
  runState: OrchestrationRunState,
  waitingNodes: readonly WaitingNode[],
): RunWaitingOn | null {
  if (RUN_TERMINAL_STATES.includes(runState)) return null;
  return selectRunWaitingOn(waitingNodes);
}
