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
  status?: HistoryStatus;
  exitCode?: number;
  errorMessage?: string;
  /** 终态原因（HD-02）：新 meta 直接写入，旧 meta 由 terminalReasonOf 推断。 */
  terminalReason?: TerminalReason;
  signal?: string;
  command?: string;
  workDir?: string;
  artifactPaths?: string[];
  envKeys?: string[];
  /** R396 DL-09：损坏/字段不全的 meta 被补成错误行，供 UI 汇总读取失败数。 */
  readError?: boolean;
}

export type HistoryStatus = 'running' | 'success' | 'failed' | 'canceled' | 'error';
export type TerminalReason = 'canceled' | 'timeout' | 'killed' | 'failed';

/** 键盘上下导航：ArrowDown/ArrowUp/Home/End 返回目标下标，其余返回 null。 */
export function nextHistoryIndex(key: string, currentIndex: number, total: number): number | null {
  if (total <= 0) return null;
  if (key === 'ArrowDown') return Math.min(total - 1, currentIndex + 1);
  if (key === 'ArrowUp') return Math.max(0, currentIndex - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return null;
}

/** CR10-07：行的上下文菜单快捷键（Shift+F10 / ContextMenu）。 */
export function isHistoryMenuKey(key: string, shiftKey: boolean): boolean {
  return key === 'ContextMenu' || (shiftKey && key === 'F10');
}

/**
 * CR10-07：台账行的 roving tabindex 落点。同一时刻只有一行可 Tab 进入：
 * 优先当前选中行；未选中/选中行不在当前筛选结果里时，退回最近一次键盘
 * 焦点行；都没有则为第一行。空列表返回 -1（不渲染任何行）。
 */
export function rovingHistoryIndex(
  selectedId: string | null,
  focusedId: string | null,
  ids: ReadonlyArray<string>,
): number {
  if (ids.length === 0) return -1;
  const selected = selectedId ? ids.indexOf(selectedId) : -1;
  if (selected >= 0) return selected;
  const focused = focusedId ? ids.indexOf(focusedId) : -1;
  return focused >= 0 ? focused : 0;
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
  if (status === 'canceled') return 'is-canceled';
  if (status === 'error') return 'is-failed';
  return 'is-unknown';
}

export function taskKeyOf(r: HistoryRecordLike): string {
  return r.taskId || r.taskName || r.executionId;
}

/**
 * HD-02：终态原因的单一派生口径。
 *
 * 新 meta 由 execute-task-report 写入 terminalReason；旧 meta 没有该字段时，
 * 这里只做保守回退：显式 status=canceled → canceled；信号字段/信号文案 →
 * killed；明确超时文案或 124 退出码 → timeout；「按请求终止/已取消」→
 * canceled；其余失败 → failed。无法判定时宁可按 failed，不瞎猜。
 */
export function terminalReasonOf(run: HistoryRecordLike): TerminalReason | undefined {
  if (run.terminalReason) return run.terminalReason;
  if (run.status === 'canceled') return 'canceled';
  if (run.status !== 'failed') return undefined;
  const message = run.errorMessage?.trim() ?? '';
  if (run.signal || /进程被信号|SIGKILL|SIGTERM|killed/i.test(message)) return 'killed';
  if (/执行超时|任务超时|timed?\s*out|timeout/i.test(message)) return 'timeout';
  if (/已取消|取消执行|按.{0,12}请求终止|cancell?ed|cancell?ation|aborted?/i.test(message)) return 'canceled';
  if (run.exitCode === 124) return 'timeout';
  if (run.exitCode === 137 || run.exitCode === 143) return 'killed';
  return 'failed';
}

/** HD-01/HD-02：详情错误区的展示分类（文案由组件按 kind/reason 本地化）。 */
export interface HistoryErrorView {
  kind: 'error' | 'reason' | 'neutral';
  errorText?: string;
  reason?: TerminalReason;
}

export function historyErrorView(run: HistoryRecordLike): HistoryErrorView {
  const reason = terminalReasonOf(run);
  const message = run.errorMessage?.trim();
  // 取消不是「错误」：结构化原因优先于原始 message（后者多是通用终止文案）。
  if (run.status === 'canceled' || reason === 'canceled') return { kind: 'reason', reason: 'canceled' };
  if (message) return { kind: 'error', errorText: message, reason };
  if (run.status === 'failed') {
    if (reason === 'timeout' || reason === 'killed') return { kind: 'reason', reason };
    // HD-01：失败但无 errorMessage（仅有 exitCode 也一样）→ 中性，不重复退出码。
    return { kind: 'neutral' };
  }
  return { kind: 'neutral' };
}

/** HD-05：约 6 行（含多行小文本/长单行）以上才需要折叠。 */
export function isLongErrorMessage(text: string): boolean {
  const lines = text.split('\n');
  return text.length > 220 || lines.length > 6 || lines.some((line) => line.length > 180);
}

/** HD-03：任务下拉选项按 taskId 优先去重；同名不同任务用短 ID 后缀区分。 */
export function buildTaskOptions<R extends HistoryRecordLike>(
  records: ReadonlyArray<R>,
  unnamedLabel: string,
): Array<{ value: string; label: string }> {
  const seen = new Map<string, string>();
  for (const rec of records) {
    const key = taskKeyOf(rec);
    if (!seen.has(key)) seen.set(key, rec.taskName || unnamedLabel);
  }
  const labelCounts = new Map<string, number>();
  for (const label of seen.values()) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  return Array.from(seen.entries(), ([value, label]) => ({
    value,
    label: (labelCounts.get(label) ?? 0) > 1 ? `${label} · ${value.slice(-8)}` : label,
  })).sort((a, b) => a.label.localeCompare(b.label));
}

export interface HistoryStatusCounts {
  all: number;
  success: number;
  failed: number;
  running: number;
  canceled: number;
}

/** HD-02：筛选 chip 的唯一计数口径（all 必须包含 canceled，与行徽章一致）。 */
export function statusChipTotals<R extends HistoryRecordLike>(records: ReadonlyArray<R>): HistoryStatusCounts {
  const counts: HistoryStatusCounts = { all: 0, success: 0, failed: 0, running: 0, canceled: 0 };
  for (const rec of records) {
    if (rec.status === 'success' || rec.status === 'failed' || rec.status === 'running' || rec.status === 'canceled') {
      counts[rec.status] += 1;
    }
    counts.all += 1;
  }
  return counts;
}

export function isStaleRunning(run: HistoryRecordLike, nowMs: number, staleThresholdMs: number): boolean {
  return run.status === 'running' && startOf(run) > 0 && nowMs - startOf(run) > staleThresholdMs;
}

export function rowErrorSummary(
  run: HistoryRecordLike,
  formatExitCode: (code: number) => string,
): string {
  if (run.status === 'canceled') return '';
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

/**
 * R399 DL-10：深链目标不在已加载窗口时，沿游标自动向前翻页的纯状态机。
 *
 * 刻意不依赖 React/IPC：fetchPage 是注入的，selftest 用假分页器即可覆盖
 * 「窗口外找到」「过期 ID」「筛选态不受影响」三条路径。职责边界：
 *  · 只通过 onPage 回吐**新增**记录（调用方负责并入 ledger），不碰筛选/选中；
 *  · 每页按 executionId 去重，下一页优先用服务端 nextBefore，缺则用 cursorOf
 *    从累计记录回退计算；游标不前进（或服务端声明无更多）立即停；
 *  · maxPages 硬上限 + 错误返回，杜绝死循环与无限拉取。
 */
export interface HistoryDeepLinkPage<T> {
  records?: T[];
  nextBefore?: string | null;
  hasMore?: boolean;
}

export interface HistoryDeepLinkPagingOptions<T extends HistoryRecordLike> {
  executionId: string;
  records: ReadonlyArray<T>;
  /** 与 use-history-paging 的 oldestHistoryCursor 同口径的回退游标。 */
  cursorOf: (records: ReadonlyArray<T>) => string | null;
  fetchPage: (before: string) => Promise<HistoryDeepLinkPage<T>>;
  /** 每页新记录入账回调；all 为截至当前的累计视图（含已加载记录）。 */
  onPage?: (fresh: ReadonlyArray<T>, all: ReadonlyArray<T>) => void;
  maxPages?: number;
}

export interface HistoryDeepLinkPagingResult {
  status: 'found' | 'missing' | 'error';
  pages: number;
  fetched: number;
  total: number;
  hasMore: boolean;
  error?: string;
}

/** 深链自动翻页的硬上限（每页约 40 条，覆盖 R396 IV 验证过的 1500 条量级）。 */
export const DEEPLINK_PAGING_MAX_PAGES = 50;

export async function pageHistoryUntilFound<T extends HistoryRecordLike>({
  executionId,
  records,
  cursorOf,
  fetchPage,
  onPage,
  maxPages = DEEPLINK_PAGING_MAX_PAGES,
}: HistoryDeepLinkPagingOptions<T>): Promise<HistoryDeepLinkPagingResult> {
  const all: T[] = records.slice();
  const seen = new Set(records.map((record) => record.executionId));
  let cursor = cursorOf(records);
  let pages = 0;
  let fetched = 0;
  let hasMore = cursor !== null;
  while (hasMore && cursor && pages < maxPages) {
    let page: HistoryDeepLinkPage<T>;
    try {
      page = await fetchPage(cursor);
    } catch (err) {
      return { status: 'error', pages, fetched, total: all.length, hasMore, error: err instanceof Error ? err.message : String(err) };
    }
    pages += 1;
    const incoming = Array.isArray(page?.records) ? page.records : [];
    fetched += incoming.length;
    const fresh: T[] = [];
    for (const record of incoming) {
      if (record?.executionId && !seen.has(record.executionId)) {
        seen.add(record.executionId);
        fresh.push(record);
        all.push(record);
      }
    }
    if (fresh.length) onPage?.(fresh, all.slice());
    if (all.some((record) => record.executionId === executionId)) {
      return { status: 'found', pages, fetched, total: all.length, hasMore: page?.hasMore === true };
    }
    hasMore = page?.hasMore === true && incoming.length > 0;
    const next = typeof page?.nextBefore === 'string' && page.nextBefore ? page.nextBefore : cursorOf(all);
    if (!next || next === cursor) break;
    cursor = next;
  }
  return { status: 'missing', pages, fetched, total: all.length, hasMore };
}

/**
 * LG-02（2026-12 台账审计）：详情面板「同任务最近」小列表的派生结果。
 *  - rows：按开始时间倒序的展示行（**不含当前选中项**，最多 4 条同类近邻 +
 *    至多 1 条更早的成功记录）；
 *  - consecutiveFailures：该任务**从最近一次执行算起**连续失败的次数（最近一次
 *    不是失败则为 0）；
 *  - lastSuccess：rows 里被追加的那条更早成功记录（没有则为 null）。
 */
export interface RecentSameTaskView<R> {
  rows: R[];
  consecutiveFailures: number;
  lastSuccess: R | null;
}

/** 「最近」小列表保留的近邻条数（不含当前选中项）。 */
export const RECENT_NEIGHBORS = 4;

/**
 * 同任务最近记录：连续失败时用户要回答的是「从哪次开始坏的、上次成功是何时」。
 * 固定取最近 5 条且包含当前项时，连败 ≥5 次列表全是红点，起点不可见。
 *
 * 规则：
 *  1. 取同任务、开始时间严格早于当前项的记录，倒序保留前 4 条；
 *  2. 这 4 条里没有成功（或不足 4 条且都没有成功）→ 再往后找第一条成功记录追加；
 *  3. 当前项之后（更新）的执行不属于「最近历史」，不进列表。
 *
 * 输入顺序随意（函数内按 startOf 倒序、同刻按 executionId 稳定排序）；
 * 不修改入参。
 */
export function recentSameTaskView<R extends HistoryRecordLike>(
  records: ReadonlyArray<R>,
  selected: R,
): RecentSameTaskView<R> {
  const key = taskKeyOf(selected);
  const selectedStart = startOf(selected);
  const sorted = records
    .filter((r) => taskKeyOf(r) === key)
    .sort((a, b) => (startOf(b) - startOf(a)) || (a.executionId < b.executionId ? -1 : a.executionId > b.executionId ? 1 : 0));
  // 当前项在倒序列表里的位置：其后的元素即「更早的执行」。
  const selfIndex = sorted.findIndex((r) => r.executionId === selected.executionId);
  const earlier = selfIndex === -1
    ? sorted.filter((r) => startOf(r) < selectedStart)
    : sorted.slice(selfIndex + 1);

  const neighbors = earlier.slice(0, RECENT_NEIGHBORS);
  let lastSuccess: R | null = null;
  if (!neighbors.some((r) => r.status === 'success')) {
    // 近邻里没有成功：往后（更早）找第一条成功，作为「失败从何时开始」的锚点。
    lastSuccess = earlier.find((r) => r.status === 'success') ?? null;
  }
  // 连续失败：从同任务**最近一次**执行往回数，遇到非失败即停。
  let consecutiveFailures = 0;
  for (const r of sorted) {
    if (r.status !== 'failed') break;
    consecutiveFailures += 1;
  }
  return { rows: lastSuccess ? [...neighbors, lastSuccess] : neighbors, consecutiveFailures, lastSuccess };
}

/** 两次执行之间的粗粒度间隔（「3 天」「2 小时」），不足 1 分钟返回空串。 */
export function elapsedSinceText(
  fromMs: number,
  toMs: number,
  units: { d: string; h: string; m: string },
): string {
  const ms = toMs - fromMs;
  if (!Number.isFinite(ms) || ms < 60_000) return '';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}${units.m}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}${units.h}`;
  return `${Math.floor(hours / 24)}${units.d}`;
}

/** 保留类型再导出，页面无需分别 import 两份白名单定义。 */
export type { HistoryDeepLinkFields };
