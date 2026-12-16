import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { isObject, ruToText } from "../join/orchestration-shared.util";
import {
  CANCEL_SUBTREE_MAX_DEPTH,
  CANCEL_SUBTREE_MAX_NODES,
  type BranchRow,
} from "./intervention-branch.util";

/**
 * 跨 run 预算回收的窄工具面：cancel 的子树扩展（agent_run 终止、按
 * holderRunId 释放租约、释放 run 级预算）的判据与 SQL 都收在这里。
 */

/** 取消子树里的 agent_run：只认非终态（条件写，终态行 0 行是已收敛）。 */
export const CANCEL_AGENT_RUN_SQL = `
  UPDATE "agent_run"
     SET "state" = 'cancelled', "finished_at" = now()
   WHERE "node_run_id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled')
  RETURNING "id"
`;

/** 按 holderRunId（= node_run.id）查该节点持有的全部租约，不只 node: 前缀。 */
export const SELECT_LEASES_BY_HOLDER_SQL = `
  SELECT "id","resource_key","fencing_token"
    FROM "resource_lease"
   WHERE "holder_run_id" = $1
   ORDER BY "id"
`;

export const SELECT_BUDGET_ALLOCATION_FOR_RELEASE_SQL = `
  SELECT "id","scope","reserved"::text AS "reserved"
    FROM "budget_allocation"
   WHERE "id" = $1::uuid
`;

export const COUNT_ACTIVE_ALLOCATION_HOLDERS_SQL = `
  SELECT count(*)::int AS "n"
    FROM "orchestration_node_run"
   WHERE "budget_allocation_id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
`;

/** 节点快照里的预算切片（forkBudgetRu，4 位十进制字符串）。 */
export function forkBudgetRuOf(snapshot: unknown): string | null {
  if (!isObject(snapshot)) return null;
  return ruToText(snapshot.forkBudgetRu);
}

/**
 * 递归深度/节点数超限 fail-closed：抛 409 ORCH_NODE_NOT_RUNNABLE（带 reason）。
 * 纯函数、在任何写事务之前调用，保证「不半取消」。
 */
export function assertCancelSubtreeLimits(rows: BranchRow[]): void {
  let maxDepth = 0;
  for (const row of rows) {
    const depth = Number(row.depth ?? 1);
    if (Number.isFinite(depth) && depth > maxDepth) maxDepth = depth;
  }
  if (maxDepth > CANCEL_SUBTREE_MAX_DEPTH) {
    throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
      reason: "cancel_subtree_too_deep",
      depth: maxDepth,
      maxDepth: CANCEL_SUBTREE_MAX_DEPTH,
    });
  }
  if (rows.length > CANCEL_SUBTREE_MAX_NODES) {
    throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
      reason: "cancel_subtree_too_large",
      subtreeSize: rows.length,
      maxNodes: CANCEL_SUBTREE_MAX_NODES,
    });
  }
}

/**
 * 整 run 干预（暂停 / 回收）一次能覆盖的节点实例上限。
 *
 * 与 `CANCEL_SUBTREE_MAX_NODES` 同量级但独立常量：fork 扇出上限是 16，500 已经
 * 远超任何真实图；超限的 run 说明图或数据异常，此时**先探测后写**、直接 409
 * （零改写）比「改一半」安全——半回收的 run 既不是 running 也不是 cancelled。
 */
export const RUN_OPERATION_MAX_NODES = 500;

/**
 * 整 run 干预的节点数超限 fail-closed：抛 409 ORCH_NODE_NOT_RUNNABLE（带 reason
 * 与实测规模）。纯函数、在任何写事务与租约释放之前调用。
 */
export function assertRunOperationLimits(
  rows: Array<{ id: string }>,
  reason: string,
): void {
  if (rows.length > RUN_OPERATION_MAX_NODES) {
    throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
      reason,
      nodeCount: rows.length,
      maxNodes: RUN_OPERATION_MAX_NODES,
    });
  }
}
