/**
 * 历史执行深链的唯一出/入口。
 *
 * 出口：命令中心选中「历史执行」、总览页「最近失败」行点击，都走
 * `requestTabSwitch('history', { historyExecutionId })` —— 复用 tab-switch.ts 的
 * 白名单归一，不新增事件名/字段。
 *
 * 入口：旧的 `acf:open-executor-history` 事件仍被保留（其它调用方/外部深链可能
 * 还在用）。旧载荷只有 `{ executionId }` 甚至什么都没有，App 必须把它转成
 * 白名单深链，不能只 setTab('history') —— 否则用户点了失败行只到历史页，还得
 * 自己再搜 executionId。
 */
import { requestTabSwitch } from '../../tab-switch';

export const LEGACY_HISTORY_EVENT = 'acf:open-executor-history';

/** 与 tab-switch.ts 的 DEEP_LINK_FIELD_MAX 同口径。 */
export const HISTORY_DEEP_LINK_MAX = 256;

/**
 * 旧载荷归一：接受裸字符串、`{ executionId }` 或新形态 `{ historyExecutionId }`。
 * 只收非空字符串（trim 后 ≤256），数字/对象/超长值一律丢弃。
 */
export function historyExecutionIdOf(detail: unknown): string | null {
  const record = detail !== null && typeof detail === 'object' && !Array.isArray(detail)
    ? detail as Record<string, unknown>
    : null;
  const raw = typeof detail === 'string'
    ? detail
    : record?.executionId ?? record?.historyExecutionId;
  if (typeof raw !== 'string') return null;
  const id = raw.trim();
  return id !== '' && id.length <= HISTORY_DEEP_LINK_MAX ? id : null;
}

/**
 * 切到历史页并定位到 executionId（无 id 时只切页）。
 * 返回是否带上了深链字段，便于调用方/测试断言。
 */
export function openHistoryDeepLink(detail?: unknown): boolean {
  const executionId = historyExecutionIdOf(detail);
  if (!executionId) {
    requestTabSwitch('history');
    return false;
  }
  requestTabSwitch('history', { historyExecutionId: executionId });
  return true;
}

/**
 * App 侧旧事件转发：有 executionId → 白名单深链；没有 → 保留旧的「只切页」语义。
 * `setTab` 由 App 注入，单测可用替身验证两条分支。
 */
export function forwardLegacyHistoryOpen(
  detail: unknown,
  setTab: (tab: 'history') => void,
): 'deep-link' | 'tab-only' {
  const executionId = historyExecutionIdOf(detail);
  if (!executionId) {
    setTab('history');
    return 'tab-only';
  }
  requestTabSwitch('history', { historyExecutionId: executionId });
  return 'deep-link';
}
