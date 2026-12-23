/**
 * R34 · 免审授权盘点页批量撤销的共享口径（选择集合运算 / 结果类型）。
 *
 * 纯函数、无 state、无 API 调用：页面 hook 与测试共用同一「可选行」判据
 * （与行内撤销一致：只有 grantRevokeBlockReason(row)===null 的行可选）。
 */
import type { AgentGrantInventoryItem } from '../../api/agent';
import { grantRevokeBlockReason } from './shared';

/** 当前 items 中可批量撤销的 approvalKey（过期 / 畸形行不在内）。 */
export function selectableGrantKeys(items: readonly AgentGrantInventoryItem[]): string[] {
  return items
    .filter((row) => grantRevokeBlockReason(row) === null)
    .map((row) => row.approvalKey);
}

/** 选择集裁剪：只保留仍存在于当前 items 且可撤销的 key；无变化时返回原集合。 */
export function pruneGrantSelection(
  selected: ReadonlySet<string>,
  items: readonly AgentGrantInventoryItem[],
): ReadonlySet<string> {
  if (selected.size === 0) return selected;
  const allowed = new Set(selectableGrantKeys(items));
  let changed = false;
  const next = new Set<string>();
  for (const key of selected) {
    if (allowed.has(key)) next.add(key);
    else changed = true;
  }
  return changed ? next : selected;
}

/** 反选：只对当前 items 中可撤销的行取反；不可选 key 不会进入选择集。 */
export function invertGrantSelection(
  selected: ReadonlySet<string>,
  items: readonly AgentGrantInventoryItem[],
): ReadonlySet<string> {
  const next = new Set(selected);
  for (const key of selectableGrantKeys(items)) {
    if (next.has(key)) next.delete(key);
    else next.add(key);
  }
  return next;
}

/** 批量执行目标（选择行 / 失败重试项都归一成这一形状）。 */
export type GrantBatchTarget = Pick<
  AgentGrantInventoryItem,
  'approvalKey' | 'sessionId' | 'toolName'
>;

/** 单条失败（失败原因已用 getErrMsg(err, fallback) 归一成本地化文案）。 */
export interface GrantBatchFailure extends GrantBatchTarget {
  message: string;
}

/** 一轮批量的持久汇总（成功数 / 失败数 / 失败明细）。 */
export interface GrantBatchResult {
  total: number;
  succeeded: number;
  failed: GrantBatchFailure[];
}
