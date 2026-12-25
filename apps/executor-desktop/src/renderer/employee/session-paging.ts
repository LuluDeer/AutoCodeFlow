/**
 * 员工会话历史分页与「已加载项」过滤纯函数（C9，Wave 23）。
 *
 * 后端 `GET /api/employee-desk/:employeeId/sessions` 本就分页
 * （`EmployeeDeskSessionsQueryDto` page/pageSize，信封 `{data,total,page,pageSize}`），
 * 此前客户端写死 `page:1,pageSize:50`，第 51 条起的会话在客户端看不到。
 *
 * 纪律：
 *  - 分页合并按 `sessionId` 去重、保序追加，绝不重排已加载项（切换上下页不乱序）；
 *  - `total` 缺失/落后于已加载项时不虚报，摘要取 `max(已加载, total)`；
 *  - 过滤只作用于**已加载**项（标题大小写不敏感 + 可选状态），
 *    UI 必须标明「仅筛选已加载的会话」，不假装是全量搜索；
 *  - 文案随本模块（进 `texts.ts` 会撑破既有键集单源），口径与 `tEmployee` 一致。
 */
import { normalizeSessionItem, type EmployeeSessionItemView } from './model';
import { resolveRendererLocale } from '../i18n';

/** 每页条数：沿用既有默认（page 1 / pageSize 50），保持旧调用兼容。 */
export const SESSION_PAGE_SIZE = 50;
/** 后端 DTO 上限：page ≤ 10000、pageSize ≤ 100。 */
export const SESSION_MAX_PAGE = 10000;
export const SESSION_MAX_PAGE_SIZE = 100;

export interface SessionPageInput {
  page?: number;
  pageSize?: number;
}

/** 会话历史信封视图：显式保留 page/pageSize（`normalizePaged` 只留 items/total）。 */
export interface SessionPageView {
  items: EmployeeSessionItemView[];
  total: number;
  page: number;
  pageSize: number;
}

/** 已加载项过滤条件（空值表示不过滤）。 */
export interface SessionFilter {
  query?: string | null;
  status?: string | null;
}

/** 已加载/总数摘要（total 不虚报、不低于已加载数）。 */
export interface SessionPageSummary {
  loaded: number;
  total: number;
  hasMore: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function intInRange(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const n = Math.floor(value);
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 透传前收敛入参：默认 page 1 / pageSize 50，并夹到后端 DTO 边界。 */
export function clampSessionPageInput(
  input?: SessionPageInput | null,
): Required<SessionPageInput> {
  return {
    page: intInRange(input?.page, 1, SESSION_MAX_PAGE, 1),
    pageSize: intInRange(input?.pageSize, 1, SESSION_MAX_PAGE_SIZE, SESSION_PAGE_SIZE),
  };
}

/**
 * 归一会话历史信封 `{data,total,page,pageSize}`。
 * 坏形状（非对象 / data 非数组）→ null，由调用方显式报错，不伪造空列表。
 */
export function normalizeSessionPage(
  raw: unknown,
  requested?: SessionPageInput | null,
): SessionPageView | null {
  if (!isRecord(raw) || !Array.isArray(raw.data)) return null;
  const wanted = clampSessionPageInput(requested);
  const items: EmployeeSessionItemView[] = [];
  for (const row of raw.data) {
    if (!isRecord(row)) continue;
    const view = normalizeSessionItem(row);
    if (view) items.push(view);
  }
  const total = Math.max(numOrNull(raw.total) ?? items.length, 0);
  return {
    items,
    total,
    page: intInRange(raw.page, 1, SESSION_MAX_PAGE, wanted.page),
    pageSize: intInRange(raw.pageSize, 1, SESSION_MAX_PAGE_SIZE, wanted.pageSize),
  };
}

/**
 * 合并上一页与下一页：按 sessionId 去重、保序追加。
 * 已加载项保持原位置（含 `onSessionStatus` 就地更新过的行），只把新行接到尾部。
 */
export function mergeSessionPages(
  prevItems: readonly EmployeeSessionItemView[],
  nextItems: readonly EmployeeSessionItemView[],
): EmployeeSessionItemView[] {
  const merged = [...prevItems];
  const seen = new Set(merged.map((item) => item.sessionId));
  for (const item of nextItems) {
    if (seen.has(item.sessionId)) continue;
    seen.add(item.sessionId);
    merged.push(item);
  }
  return merged;
}

/** 还有下一页？`total` 不可用（缺失/非正）时不臆测「还有更多」。 */
export function hasMoreSessions(
  items: readonly EmployeeSessionItemView[],
  total: number,
): boolean {
  const loaded = items.length;
  if (!Number.isFinite(total) || total <= 0) return false;
  return loaded < Math.floor(total);
}

/**
 * 已加载项内过滤：标题大小写不敏感包含 + 可选精确状态。
 * 未命名会话（title=null）只在无关键词时保留。
 */
export function filterLoadedSessions(
  items: readonly EmployeeSessionItemView[],
  filter: SessionFilter = {},
): EmployeeSessionItemView[] {
  const query = (filter.query ?? '').trim().toLowerCase();
  const status = (filter.status ?? '').trim();
  if (!query && !status) return [...items];
  return items.filter((item) => {
    if (status && item.status !== status) return false;
    if (!query) return true;
    return (item.title ?? '').toLowerCase().includes(query);
  });
}

/** 已加载项里出现过的状态（喂给筛选下拉，不写死状态表，避免臆造未出现的选项）。 */
export function loadedSessionStatuses(
  items: readonly EmployeeSessionItemView[],
): string[] {
  const seen = new Set<string>();
  for (const item of items) {
    const status = (item.status ?? '').trim();
    if (status) seen.add(status);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/** 「已加载 N / 共 M」摘要：total 落后或缺失时不虚报，也不低于已加载数。 */
export function sessionPageSummary(
  items: readonly EmployeeSessionItemView[],
  total: number,
): SessionPageSummary {
  const loaded = items.length;
  const known = Number.isFinite(total) && total > 0 ? Math.floor(total) : loaded;
  const safeTotal = Math.max(known, loaded);
  return { loaded, total: safeTotal, hasMore: loaded < safeTotal };
}

/* -------------------------------------------------------------------------- */
/* 本模块文案（zh/en 成对；tEmployee 的键集单源在 texts.ts，不在此处扩键）      */
/* -------------------------------------------------------------------------- */

type PagingTextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.paging.summary': (loaded: string | number | boolean, total: string | number | boolean) =>
    `已加载 ${loaded} / 共 ${total}`,
  'employee.paging.filterPlaceholder': '筛选已加载会话的标题',
  'employee.paging.filterOnlyLoaded': '仅筛选已加载的会话',
  'employee.paging.statusLabel': '按状态筛选已加载会话',
  'employee.paging.statusAll': '全部状态',
  'employee.paging.loadMore': '加载更多',
  'employee.paging.loadingMore': '加载中…',
  'employee.paging.filterEmpty': '已加载的会话里没有匹配项，可「加载更多」后再试。',
  'employee.paging.clearFilter': '清除筛选',
} satisfies Record<string, PagingTextEntry>;

const EN = {
  'employee.paging.summary': (loaded: string | number | boolean, total: string | number | boolean) =>
    `${loaded} loaded / ${total} total`,
  'employee.paging.filterPlaceholder': 'Filter loaded session titles',
  'employee.paging.filterOnlyLoaded': 'Filters loaded sessions only',
  'employee.paging.statusLabel': 'Filter loaded sessions by status',
  'employee.paging.statusAll': 'All statuses',
  'employee.paging.loadMore': 'Load more',
  'employee.paging.loadingMore': 'Loading…',
  'employee.paging.filterEmpty': 'No loaded session matches. Load more, then filter again.',
  'employee.paging.clearFilter': 'Clear filter',
} satisfies Record<keyof typeof ZH, PagingTextEntry>;

export type SessionPagingTextKey = keyof typeof ZH;

export const SESSION_PAGING_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator/读取失败时按 zh。 */
export function tSessionPaging(
  key: SessionPagingTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = SESSION_PAGING_TEXTS[locale][key] as PagingTextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}

/** 「已加载 N / 共 M」一句话。 */
export function sessionPageSummaryText(summary: SessionPageSummary): string {
  return tSessionPaging('employee.paging.summary', summary.loaded, summary.total);
}
