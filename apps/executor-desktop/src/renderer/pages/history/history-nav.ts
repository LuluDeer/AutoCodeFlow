/**
 * 历史台账纯逻辑辅助：键盘上下导航、日期分桶、耗时/状态/错误摘要计算、
 * T1/T3 深链载荷的归一与命中解析。
 */
import type { HistoryDeepLinkFields, HistoryStatusFilter } from '../../tab-switch';

export interface HistoryRecordLike {
  executionId: string;
  taskId: string;
  taskName: string;
  startTime: number;
  endTime?: number;
  status?: 'running' | 'success' | 'failed';
  exitCode?: number;
  errorMessage?: string;
}

/** 键盘上下导航：ArrowDown/ArrowUp/Home/End 返回目标下标，其余返回 null。 */
export function nextHistoryIndex(key: string, currentIndex: number, total: number): number | null {
  if (total <= 0) return null;
  if (key === 'ArrowDown') return Math.min(total - 1, currentIndex + 1);
  if (key === 'ArrowUp') return Math.max(0, currentIndex - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return null;
}

/**
 * 窄窗详情抽屉的焦点环判定（与 SessionRail / SessionInspector 的首尾循环同口径）。
 *
 * 参数 activeIndex 是「当前焦点在抽屉可聚焦列表里的下标」；-1 表示焦点已经
 * 丢失到 `document.body`（真实浏览器里从末尾 Tab 出去时 focusin 不触发，正是
 * admin-web `ModalFocusTrap` 修过的同类漏网形态）。返回需要显式移动到的下标，
 * null 表示保持浏览器默认 Tab 顺序。纯函数便于 renderer selftest 覆盖所有分支。
 */
export function nextDrawerFocusIndex(activeIndex: number, total: number, shift: boolean): number | null {
  if (total <= 0) return null;
  if (activeIndex < 0 || activeIndex >= total) return shift ? total - 1 : 0;
  if (shift && activeIndex === 0) return total - 1;
  if (!shift && activeIndex === total - 1) return 0;
  return null;
}

/** 开始时间缺省值（避免 NaN 参与排序导致台账顺序抖动）。 */
export function startOf(r: HistoryRecordLike): number {
  return typeof r.startTime === 'number' && Number.isFinite(r.startTime) ? r.startTime : 0;
}

/** 一次执行所属的日期桶（本地时区自然日）：今天=0、昨天=1、近 7 天=2、更早=3。 */
export function dateBucketOf(latestStart: number, nowMs: number): number {
  if (!latestStart) return 3;
  const startOfDay = (ms: number) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const dayDiff = Math.round((startOfDay(nowMs) - startOfDay(latestStart)) / 86_400_000);
  if (dayDiff <= 0) return 0;
  if (dayDiff === 1) return 1;
  if (dayDiff <= 6) return 2;
  return 3;
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function statusTone(status?: string): string {
  if (status === 'success') return 'is-success';
  if (status === 'failed') return 'is-failed';
  if (status === 'running') return 'is-running';
  return 'is-unknown';
}

export function taskKeyOf(r: HistoryRecordLike): string {
  return r.taskName || r.taskId || r.executionId;
}

export function isStaleRunning(run: HistoryRecordLike, nowMs: number, staleThresholdMs: number): boolean {
  return run.status === 'running' && startOf(run) > 0 && nowMs - startOf(run) > staleThresholdMs;
}

export function rowErrorSummary(
  run: HistoryRecordLike,
  formatExitCode: (code: number) => string,
): string {
  if (run.errorMessage) return run.errorMessage.replace(/\s+/g, ' ').trim();
  if (run.status === 'failed' && run.exitCode !== undefined) return formatExitCode(run.exitCode);
  return '';
}

/** 深链消费结果（页面据此 setSelectedId / setQuery 并滚到目标行）。 */
export interface HistoryDeepLinkTarget {
  executionId?: string;
  query?: string;
  statusFilter?: HistoryStatusFilter;
}

const HISTORY_LINK_MAX = 256;

/**
 * T3：深链字段的本地白名单归一（与 tab-switch.ts 的 normalizeTabSwitchDetail
 * 完全同口径）。刻意不 import 那个模块：本文件被裸 Node selftest 直接以
 * `history-nav.ts` 加载，而 vite/tsc 的解析不带扩展名——运行时跨文件 import
 * 会让两边解析规则打架。两份纯函数在 history-nav.selftest.mjs 里对齐断言。
 */
function normalizeHistoryDetail(raw: unknown): HistoryDeepLinkFields & { tab?: string } | null {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  const tab = typeof raw === 'string' ? raw : obj?.tab;
  if (tab !== 'history') return null;
  if (!obj) return { tab };
  const detail: HistoryDeepLinkFields & { tab?: string } = { tab };
  const field = (key: string): string | undefined => {
    const value = obj[key];
    return typeof value === 'string' && value.trim() !== '' && value.length <= HISTORY_LINK_MAX
      ? value.trim()
      : undefined;
  };
  const id = field('historyExecutionId');
  const query = field('historyTaskQuery');
  const status = obj.historyStatusFilter;
  if (id) detail.historyExecutionId = id;
  if (query) detail.historyTaskQuery = query;
  if (status === 'success' || status === 'failed' || status === 'running') {
    detail.historyStatusFilter = status;
  }
  return detail;
}

/**
 * T3：从 switch-tab 的 CustomEvent detail 提取深链意图。非 history 意图返回空对象。
 */
export function historyDeepLinkFromDetail(raw: unknown): HistoryDeepLinkTarget {
  const detail = normalizeHistoryDetail(raw);
  if (!detail) return {};
  const target: HistoryDeepLinkTarget = {};
  if (detail.historyStatusFilter) target.statusFilter = detail.historyStatusFilter;
  if (detail.historyExecutionId) target.executionId = detail.historyExecutionId;
  if (detail.historyTaskQuery) target.query = detail.historyTaskQuery;
  return target;
}

/**
 * T1/T3：把深链落到当前记录集。
 *  · 执行 ID 命中（或数据尚未到达）→ 直接选中该行；
 *  · 仅带任务检索串 → 先精确匹配 taskName/taskId/executionId，再退化为子串
 *    匹配，命中则选中并返回查询串（搜索框同步显示线索）；
 *  · 都没命中 → 只回传查询串让搜索框呈现，不瞎选一行。
 */
export function resolveHistoryDeepLink(
  records: ReadonlyArray<HistoryRecordLike>,
  target: HistoryDeepLinkTarget,
): Pick<HistoryDeepLinkTarget, 'executionId' | 'query'> {
  const id = target.executionId;
  if (id && (records.length === 0 || records.some((r) => r.executionId === id))) {
    return { executionId: id };
  }
  const query = target.query?.trim();
  if (query) {
    const lower = query.toLowerCase();
    const exact = records.find((r) =>
      [r.taskName, r.taskId, r.executionId].some((v) => typeof v === 'string' && v.toLowerCase() === lower));
    const partial = records.find((r) =>
      [r.taskName, r.taskId, r.executionId, r.errorMessage].some((v) => typeof v === 'string' && v.toLowerCase().includes(lower)));
    const hit = exact ?? partial;
    if (hit) return { executionId: hit.executionId, query };
    return { query };
  }
  return {};
}

/** 保留类型再导出，页面无需分别 import 两份白名单定义。 */
export type { HistoryDeepLinkFields };
