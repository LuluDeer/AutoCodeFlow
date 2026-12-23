/**
 * 工作台会话栏的本地视图偏好：排序 + 行密度。
 *
 * 事实源边界：列表接口 `GET /api/workbench/sessions` 的条目带 createdAt 与
 * updatedAt（R30 起控制器真实投影；旧后端/旧夹具可能缺 updatedAt）。
 * 三种排序口径：
 *  · `recent` = 按 `updatedAt ?? createdAt` 倒序（最近更新优先；缺失回退 createdAt）；
 *  · `created` = 按 createdAt 倒序；
 *  · `title` = 按 fallbackTitle 本地化升序。
 * 非法/缺失时间统一落底，相同时间保持原始相对顺序。三者都只改前端投影，
 * 不产生任何请求参数、不改 API 类型、不改变服务端返回顺序。
 *
 * 持久化是纯本地视图状态：坏值 / 不可用 localStorage 一律安全回落默认，
 * 写入失败静默（用户仍能正常用工作台）。
 */
import { sessionFallbackTitle } from '../../pages/workbench/format';
import type { WorkbenchSessionListItem } from '../../pages/workbench/types-public';

export const SESSION_SORT_MODES = ['recent', 'created', 'title'] as const;
export type SessionSortMode = (typeof SESSION_SORT_MODES)[number];

export const SESSION_ROW_DENSITIES = ['compact', 'comfortable'] as const;
export type SessionRowDensity = (typeof SESSION_ROW_DENSITIES)[number];

export const DEFAULT_SESSION_SORT: SessionSortMode = 'recent';
export const DEFAULT_SESSION_ROW_DENSITY: SessionRowDensity = 'comfortable';
export const SESSION_LIST_PREFERENCES_KEY = 'workbench.rail.listPreferences.v1';

export interface SessionListPreferences {
  sort: SessionSortMode;
  density: SessionRowDensity;
}

function defaultPreferences(): SessionListPreferences {
  return { sort: DEFAULT_SESSION_SORT, density: DEFAULT_SESSION_ROW_DENSITY };
}

export function normalizeSessionSort(value: unknown): SessionSortMode {
  return SESSION_SORT_MODES.includes(value as SessionSortMode)
    ? (value as SessionSortMode)
    : DEFAULT_SESSION_SORT;
}

export function normalizeSessionRowDensity(value: unknown): SessionRowDensity {
  return SESSION_ROW_DENSITIES.includes(value as SessionRowDensity)
    ? (value as SessionRowDensity)
    : DEFAULT_SESSION_ROW_DENSITY;
}

/** 读取偏好；JSON 坏值 / 非对象 / 存储不可用都回落默认，绝不抛错。 */
export function loadSessionListPreferences(): SessionListPreferences {
  const fallback = defaultPreferences();
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(SESSION_LIST_PREFERENCES_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    const record = parsed as Record<string, unknown>;
    return {
      sort: normalizeSessionSort(record.sort),
      density: normalizeSessionRowDensity(record.density),
    };
  } catch {
    return fallback;
  }
}

/** 写回偏好；返回归一化后的值，写入异常静默不影响当前视图。 */
export function saveSessionListPreferences(
  preferences: SessionListPreferences,
): SessionListPreferences {
  const normalized: SessionListPreferences = {
    sort: normalizeSessionSort(preferences.sort),
    density: normalizeSessionRowDensity(preferences.density),
  };
  try {
    if (typeof window === 'undefined' || !window.localStorage) return normalized;
    window.localStorage.setItem(SESSION_LIST_PREFERENCES_KEY, JSON.stringify(normalized));
  } catch {
    // 隐私模式 / 配额耗尽：本次会话仍生效，只是刷新后不保留。
  }
  return normalized;
}

/** 非法时间统一落底；相同时间的行保持服务端原始相对顺序。 */
function timeOf(value: unknown): number {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
  }
  if (typeof value !== 'string' || !value.trim()) return Number.NEGATIVE_INFINITY;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

/** 最近更新的排序键：updatedAt 优先；缺失（null/undefined）回退 createdAt。 */
function recentTimeOf(item: WorkbenchSessionListItem): number {
  return item.updatedAt == null ? timeOf(item.createdAt) : timeOf(item.updatedAt);
}

/** 稳定倒序：合法时间在前，非法/缺失时间落底，相同时间保持原始相对顺序。 */
function sortByTimeDesc<T>(
  indexed: Array<{ item: T; index: number }>,
  timeOfItem: (item: T) => number,
): void {
  indexed.sort((a, b) => {
    const at = timeOfItem(a.item);
    const bt = timeOfItem(b.item);
    // 两边都非法/相等 → 落回原始顺序；合法时间恒排在非法时间之前。
    if (at === bt) return a.index - b.index;
    return bt > at ? 1 : -1;
  });
}

/**
 * 纯函数派生列表顺序，永远返回新数组（不 mutate 入参）。
 * - `recent`：按 `updatedAt ?? createdAt` 倒序（缺失 updatedAt 回退 createdAt）；
 * - `created`：按 createdAt 倒序；
 * - `title`：按 fallbackTitle 本地化升序。
 * 三种口径都是稳定排序：相同时间保持原始相对顺序，非法/缺失时间落底。
 */
export function sortSessionListItems<T extends WorkbenchSessionListItem>(
  items: readonly T[],
  sort: SessionSortMode,
): T[] {
  const indexed = items.map((item, index) => ({ item, index }));
  if (sort === 'recent') {
    sortByTimeDesc(indexed, recentTimeOf);
  } else if (sort === 'created') {
    sortByTimeDesc(indexed, (item) => timeOf(item.createdAt));
  } else {
    indexed.sort((a, b) => {
      const delta = sessionFallbackTitle(a.item).localeCompare(
        sessionFallbackTitle(b.item),
        undefined,
        { sensitivity: 'base', numeric: true },
      );
      return delta !== 0 ? delta : a.index - b.index;
    });
  }
  return indexed.map(({ item }) => item);
}
