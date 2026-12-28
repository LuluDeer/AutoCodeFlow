import { isObject } from "../join/orchestration-shared.util";
import { withStaleResultCleared } from "./stale-result.util";

/**
 * ADR-053 · `resume` / `cancel` 的「沿图往下走」窄工具面。
 *
 * 这两个动作比 pause/retry/reassign/takeover 多一层语义：
 *   · resume 要把节点从 `blocked` 放回 `queued`，并**重算恢复节点的出边条件**
 *     ——哪些后继该继续、哪些已收敛（终态/在途）不该被重复派发；
 *   · cancel 要沿 fork 子树（`input_snapshot.forkParentNodeRunId` 这条 children 链）
 *     逐层取消，并释放每层的未用预算预留。
 *
 * 抽成纯函数 + 常量 SQL 的理由：service 保持「唯一写入面」不变胖，而
 * 「条件怎么判」可以不依赖 DataSource 单测（判据错了会静默放行/静默漏派发）。
 */

/** 节点终态：取消/恢复都不再改动这些行。 */
export const NODE_TERMINAL_STATES = [
  "succeeded",
  "failed",
  "cancelled",
  "taken_over",
] as const;

/**
 * 已派发或已收敛的状态。resume 重算分支时只报告、不重复派发：
 * `queued`/`running` 说明已有持有者在跑，`escalated` 在等人工裁决。
 */
export const NODE_DISPATCHED_STATES: readonly string[] = [
  ...NODE_TERMINAL_STATES,
  "running",
  "queued",
  "escalated",
];

/** resume 的目标：run 里唯一被 pause 置为 `blocked` 的节点。 */
export const SELECT_PAUSED_NODE_SQL = `
  SELECT "id","run_id","node_id","state","attempt","assigned_employee_id",
         "assigned_clone_id","owner_user_id","result","dedupe_key",
         "budget_allocation_id","input_snapshot"
    FROM "orchestration_node_run"
   WHERE "run_id" = $1::uuid AND "state" = 'blocked'
   ORDER BY "dedupe_key" LIMIT 1
`;

/**
 * run 级批量 resume 的目标集合：该 run 下**全部** `blocked` 节点实例。
 *
 * 与 `SELECT_PAUSED_NODE_SQL` 的 LIMIT 1 相对：run 级 resume 必须一次恢复所有
 * 被 pause 停下的分支。`$2` 由调用方传「上限 + 1」，多探一行判超限（先探测后写）。
 */
export const SELECT_RUN_BLOCKED_NODES_SQL = `
  SELECT "id","run_id","node_id","state","attempt","assigned_employee_id",
         "assigned_clone_id","owner_user_id","result","dedupe_key",
         "budget_allocation_id","input_snapshot"
    FROM "orchestration_node_run"
   WHERE "run_id" = $1::uuid AND "state" = 'blocked'
   ORDER BY "dedupe_key"
   LIMIT $2::int
`;

/** 恢复节点的出边（条件重算的输入；不带 graph_id，避免多一次 run 查询）。 */
export const SELECT_OUTGOING_EDGE_SQL = `
  SELECT "to_node_id","branch_key","condition"
    FROM "orchestration_edge"
   WHERE "from_node_id" = $1::uuid
`;

/** run 内全部节点实例的轻量状态（判定后继是否已收敛）。 */
export const SELECT_RUN_NODES_SQL = `
  SELECT "id","node_id","state" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid
`;

/** 取消递归的深度上限（根为 depth 0；超过即 fail-closed，先探测后写）。 */
export const CANCEL_SUBTREE_MAX_DEPTH = 32;

/** 取消递归的节点数上限（不含根本身；超过即 fail-closed，先探测后写）。 */
export const CANCEL_SUBTREE_MAX_NODES = 500;

/**
 * fork 子树（含根）：children 链是 `input_snapshot.forkParentNodeRunId`，
 * 与 join 的 `SELECT_BRANCHES_SQL` 同一判据；用递归 CTE 一次取全，避免 N+1。
 *
 * `$2` = 最大递归深度（调用方传 CANCEL_SUBTREE_MAX_DEPTH + 1，多探一层判超限），
 * `$3` = 行数上限（调用方传 CANCEL_SUBTREE_MAX_NODES + 2，多两行判超限）。
 * 多带 `depth` 列用于「先探测、后写」的 fail-closed 判定，不靠静默截断。
 */
export const SELECT_CHILD_TREE_SQL = `
  WITH RECURSIVE "tree" AS (
    SELECT "id","run_id","node_id","state","budget_allocation_id",
           "input_snapshot","dedupe_key", 0::int AS "depth"
      FROM "orchestration_node_run" WHERE "id" = $1::uuid
    UNION ALL
    SELECT c."id", c."run_id", c."node_id", c."state", c."budget_allocation_id",
           c."input_snapshot", c."dedupe_key", t."depth" + 1
      FROM "orchestration_node_run" c
      JOIN "tree" t ON c."input_snapshot"->>'forkParentNodeRunId' = t."id"::text
     WHERE t."depth" < $2::int
  )
  SELECT "id","run_id","node_id","state","budget_allocation_id",
         "input_snapshot","dedupe_key","depth"
    FROM "tree" WHERE "id" <> $1::uuid
   ORDER BY "depth", "dedupe_key"
   LIMIT $3::int
`;

/** 取消：只认非终态行（条件写；终态行 0 行 ⇒ 由调用方区分幂等与 409）。 */
export const CANCEL_NODE_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'cancelled', "finished_at" = now()
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
  RETURNING "id"
`;

/** 恢复：只认 `blocked`（pause 写出的唯一暂停态）；`sla_at` 一并清空。 */
export const RESUME_NODE_SQL = `
  UPDATE "orchestration_node_run"
     SET ${withStaleResultCleared(`"state" = 'queued', "sla_at" = NULL, "finished_at" = NULL`)}
   WHERE "id" = $1::uuid AND "state" = 'blocked'
  RETURNING "id"
`;

/** 恢复 run：只认 `paused`（并发 resume 第二个在这里 0 行 ⇒ 409）。 */
export const RESUME_RUN_SQL = `
  UPDATE "orchestration_run" SET "state" = 'running'
   WHERE "id" = $1::uuid AND "state" = 'paused'
  RETURNING "id"
`;

/** 预算事实：恢复前必须仍有 reserved>0 的分配（与 dispatch 的 start 同判据）。 */
export const SELECT_BUDGET_RESERVED_SQL = `
  SELECT "id" FROM "budget_allocation" WHERE "id" = $1::uuid AND "reserved" > 0
`;

export interface BranchRow {
  id: string;
  run_id: string;
  node_id: string;
  state: string;
  budget_allocation_id: string | null;
  input_snapshot: Record<string, unknown> | null;
  dedupe_key: string;
  depth?: number | string | null;
}

export interface EdgeRow {
  to_node_id: string;
  branch_key: string | null;
  condition: Record<string, unknown> | null;
}

export interface NodeStateRow {
  id: string;
  node_id: string;
  state: string;
}

/** run 级批量 resume 的分支判定聚合：按首次出现顺序去重。 */
export function mergeResumeBranches(
  plans: Array<{ resumed: string[]; skipped: string[] }>,
): { resumed: string[]; skipped: string[] } {
  const resumed = new Set<string>();
  const skipped = new Set<string>();
  for (const plan of plans) {
    for (const id of plan.resumed) resumed.add(id);
    for (const id of plan.skipped) skipped.add(id);
  }
  return { resumed: [...resumed], skipped: [...skipped] };
}

function jsonEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((value, index) => jsonEqual(value, right[index]))
    );
  }
  if (isObject(left) && isObject(right)) {
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every((key) => key in right && jsonEqual(left[key], right[key]))
    );
  }
  return false;
}

/**
 * 出边条件判据：空条件恒成立；否则 **每条键值都要在结果里逐字命中**。
 *
 * 为什么不做表达式求值：`orchestration_edge.condition` 是 jsonb 事实，任务书
 * （§2.2）只要求「条件」而非 DSL；P4 的实现里 `branchKey` 与 `condition` 都是
 * 声明式匹配（`{verdict:'allow'}` 这类）。引入求值器等于在本切片里造第二个
 * 裁决引擎（ADR-053 明确否决复制裁决逻辑）。结果里缺键 ⇒ 不成立（fail-closed）。
 */
export function edgeConditionMatches(
  condition: unknown,
  result: unknown,
): boolean {
  if (!isObject(condition) || Object.keys(condition).length === 0) return true;
  if (!isObject(result)) return false;
  return Object.entries(condition).every(([key, value]) =>
    jsonEqual(result[key], value),
  );
}

/**
 * 整 run 暂停 / 整 run 回收的目标集合：该 run 下**全部非终态**节点实例。
 *
 * 与 `SELECT_FIRST_NODE_SQL` 的区别就是本切片的核心缺陷修复：run 级干预不许
 * 猜「第一个在途节点」——多分支 run 只暂停一个节点等于没暂停（其余分支继续
 * 派发、继续花钱）。`$2` 由调用方传「上限 + 1」，多探一行判超限（先探测后写）。
 */
export const SELECT_RUN_LIVE_NODES_SQL = `
  SELECT "id","run_id","node_id","state","attempt","assigned_employee_id",
         "assigned_clone_id","owner_user_id","result","dedupe_key",
         "budget_allocation_id","input_snapshot"
    FROM "orchestration_node_run"
   WHERE "run_id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
   ORDER BY "dedupe_key"
   LIMIT $2::int
`;

/**
 * 整 run 暂停：一次条件写把全部在途节点置 `blocked`（`sla_at` 必填，见 244 的
 * `chk_orch_node_run_sla`）。
 *
 * 已在 `blocked` 的节点不再重写：重复暂停不该反复延长 SLA，也让「本次到底停了
 * 几个」在 RETURNING 里是可读的事实（重复调用返回空数组 = 已经是暂停态）。
 */
export const PAUSE_RUN_NODES_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'blocked', "sla_at" = $2::timestamptz
   WHERE "run_id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over','blocked')
  RETURNING "id"
`;

/** 整 run 回收：run 置 `cancelled` + `finished_at`；已是终态 0 行 ⇒ 调用方按幂等处理。 */
export const CANCEL_RUN_SQL = `
  UPDATE "orchestration_run"
     SET "state" = 'cancelled', "finished_at" = now()
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled')
  RETURNING "id"
`;
