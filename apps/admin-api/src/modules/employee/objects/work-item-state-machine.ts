import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { WorkItemState } from "./entities/work-item.entity";

/**
 * 工作项状态机（任务书 §3.3，冻结契约）：
 *
 * ```text
 * created → assigned | cancelled
 * assigned → running | cancelled
 * running → blocked | escalated | done | failed
 * blocked → running | cancelled
 * escalated → running | cancelled
 * failed → assigned | cancelled
 * done / cancelled 终态
 * ```
 *
 * 迁移必须走这张显式映射；`to === from` 由服务层做幂等返回（不进本表）。
 */
export const WORK_ITEM_TRANSITIONS: Readonly<
  Record<WorkItemState, readonly WorkItemState[]>
> = Object.freeze({
  created: ["assigned", "cancelled"],
  assigned: ["running", "cancelled"],
  running: ["blocked", "escalated", "done", "failed"],
  blocked: ["running", "cancelled"],
  escalated: ["running", "cancelled"],
  failed: ["assigned", "cancelled"],
  done: [],
  cancelled: [],
});

/** 该状态是否是终态（done / cancelled）。 */
export function isTerminalWorkItemState(state: WorkItemState): boolean {
  return WORK_ITEM_TRANSITIONS[state].length === 0;
}

/** 迁移是否合法（`to === from` 不算迁移，由调用方先做幂等短路）。 */
export function canTransitionWorkItem(
  from: WorkItemState,
  to: WorkItemState,
): boolean {
  return WORK_ITEM_TRANSITIONS[from].includes(to);
}

/** `blocked` / `escalated` 必须带未来或已过期的 SLA（§3.3）。 */
export function requiresSla(state: WorkItemState): boolean {
  return state === "blocked" || state === "escalated";
}

/**
 * 非法迁移统一 409 `WORK_ITEM_STATE_INVALID`（params 带 from/to，便于客户端
 * 展示「当前状态 → 目标状态」）。`to === from` 不调用本函数。
 */
export function assertWorkItemTransition(
  from: WorkItemState,
  to: WorkItemState,
): void {
  if (canTransitionWorkItem(from, to)) return;
  throw new AppError(ErrorCode.WORK_ITEM_STATE_INVALID, { from, to });
}
