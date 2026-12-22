/**
 * S1 侧栏组织能力的纯函数层：不持有 React 状态、不发 IPC。
 *
 * 会话摘要的可选字段在 bridge agent 落桥前可能不存在，这里用局部 augmentation
 * 类型收敛，绝不修改 types.ts / api.ts。membership 与手动顺序落 localStorage。
 */
import type { LocalSessionView } from '../api';
import { projectKeyOf } from '../view-model';

export interface RailSessionFields {
  unreadAt?: string | null;
  pinned?: boolean;
  archived?: boolean;
  groupId?: string | null;
  order?: number;
}
export type RailSession = LocalSessionView & RailSessionFields;

export interface RailGroup {
  id: string;
  name: string;
  color: string;
}
export type RailSortMode = 'updated' | 'created' | 'manual';
/** 归档视图本地排序：更新时间新→旧 / 旧→新 / 标题。 */
export type RailArchiveSortMode = 'updated-desc' | 'updated-asc' | 'title';
export type RailViewMode = 'all' | 'archived' | 'groups';
export type RailListMode = 'project' | 'recent' | 'timeline';

export interface RailOrganizationState {
  groups: RailGroup[];
  membership: Record<string, string | null>;
  order: Record<string, number>;
}

export const RAIL_GROUPS_KEY = 'acf-wb-rail-groups-v1';
export const RAIL_MEMBERSHIP_KEY = 'acf-wb-rail-membership-v1';
export const RAIL_ORDER_KEY = 'acf-wb-rail-order-v1';

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function readJson<T>(key: string, fallback: T): T {
  const store = storage();
  if (!store) return fallback;
  try {
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(key, JSON.stringify(value));
  } catch {
    // 受限环境（隐私模式 / 配额耗尽）下静默降级为内存态
  }
}

export function loadOrganization(): RailOrganizationState {
  const groupsRaw = readJson<unknown>(RAIL_GROUPS_KEY, []);
  const membershipRaw = readJson<unknown>(RAIL_MEMBERSHIP_KEY, {});
  const orderRaw = readJson<unknown>(RAIL_ORDER_KEY, {});
  const groups: RailGroup[] = Array.isArray(groupsRaw)
    ? groupsRaw.filter((g): g is RailGroup => Boolean(g)
      && typeof g.id === 'string' && g.id !== ''
      && typeof g.name === 'string' && typeof g.color === 'string').slice(0, 64)
    : [];
  const membership: Record<string, string | null> = {};
  if (membershipRaw && typeof membershipRaw === 'object') {
    for (const [id, value] of Object.entries(membershipRaw as Record<string, unknown>)) {
      if (typeof id === 'string' && id) membership[id] = typeof value === 'string' ? value : null;
    }
  }
  const order: Record<string, number> = {};
  if (orderRaw && typeof orderRaw === 'object') {
    for (const [id, value] of Object.entries(orderRaw as Record<string, unknown>)) {
      if (typeof id === 'string' && id && typeof value === 'number' && Number.isFinite(value)) order[id] = value;
    }
  }
  return { groups, membership, order };
}

export function saveGroups(groups: RailGroup[]): void { writeJson(RAIL_GROUPS_KEY, groups); }
export function saveMembership(membership: Record<string, string | null>): void { writeJson(RAIL_MEMBERSHIP_KEY, membership); }
export function saveOrder(order: Record<string, number>): void { writeJson(RAIL_ORDER_KEY, order); }

export function asRailSession(item: LocalSessionView): RailSession {
  return item as RailSession;
}

export function unreadAtOf(item: RailSession | null | undefined): string | null {
  const value = item?.unreadAt;
  return typeof value === 'string' && value !== '' ? value : null;
}

export function isPinned(item: RailSession | null | undefined): boolean {
  return item?.pinned === true;
}

export function isArchived(item: RailSession | null | undefined): boolean {
  return item?.archived === true;
}

export function groupIdOf(item: RailSession, membership: Record<string, string | null>): string | null {
  const stored = membership[item.id];
  if (stored !== undefined) return stored;
  return typeof item.groupId === 'string' && item.groupId !== '' ? item.groupId : null;
}

export function isUnread(item: RailSession, cleared: Record<string, string>): boolean {
  const marker = unreadAtOf(item);
  return marker !== null && cleared[item.id] !== marker;
}

function timeOf(iso: string | undefined): number {
  const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
}

export type TimelineBucketId =
  | 'today'
  | 'yesterday'
  | 'daysAgo:2'
  | 'daysAgo:3'
  | 'thisWeek'
  | 'lastWeek'
  | 'thisMonth'
  | 'lastMonth'
  | 'earlier';

export type TimelineLabelKey =
  | 'rail.timeline.today'
  | 'rail.timeline.yesterday'
  | 'rail.timeline.daysAgo'
  | 'rail.timeline.thisWeek'
  | 'rail.timeline.lastWeek'
  | 'rail.timeline.thisMonth'
  | 'rail.timeline.lastMonth'
  | 'rail.timeline.earlier';

export interface TimelineGroup {
  id: TimelineBucketId;
  labelKey: TimelineLabelKey;
  /** daysAgo 两组共用文案函数，参数为 2 或 3。 */
  labelArg?: number;
  sessions: RailSession[];
}

export const TIMELINE_BUCKET_ORDER: readonly TimelineBucketId[] = [
  'today', 'yesterday', 'daysAgo:2', 'daysAgo:3',
  'thisWeek', 'lastWeek', 'thisMonth', 'lastMonth', 'earlier',
];

const TIMELINE_LABELS: Record<TimelineBucketId, { labelKey: TimelineLabelKey; labelArg?: number }> = {
  today: { labelKey: 'rail.timeline.today' },
  yesterday: { labelKey: 'rail.timeline.yesterday' },
  'daysAgo:2': { labelKey: 'rail.timeline.daysAgo', labelArg: 2 },
  'daysAgo:3': { labelKey: 'rail.timeline.daysAgo', labelArg: 3 },
  thisWeek: { labelKey: 'rail.timeline.thisWeek' },
  lastWeek: { labelKey: 'rail.timeline.lastWeek' },
  thisMonth: { labelKey: 'rail.timeline.thisMonth' },
  lastMonth: { labelKey: 'rail.timeline.lastMonth' },
  earlier: { labelKey: 'rail.timeline.earlier' },
};

/** 本地日历日序号（UTC 午夜差 / 86400000，避开 DST 的 23/25 小时天）。 */
function localCalendarDay(value: Date): number {
  return Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) / 86_400_000;
}

function startOfNaturalWeek(day: number, weekStartsOn: 0 | 1): number {
  const weekday = new Date(day * 86_400_000).getUTCDay();
  return day - ((weekday - weekStartsOn + 7) % 7);
}

/**
 * 时间线 8 档桶（本地时区）。先判 today/yesterday/2-3 天前，再判自然周
 * （英文周日起 / 中文周一起），最后本月/上月，避免边界被粗粒度窗口覆盖。
 * 非法时间落 'earlier'，不抛错。
 */
export function timelineBucketOf(
  iso: string | null | undefined,
  now: Date,
  locale: 'zh' | 'en' = 'zh',
): TimelineBucketId {
  const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms) || !Number.isFinite(now.getTime())) return 'earlier';
  const date = new Date(ms);
  const today = localCalendarDay(now);
  const day = localCalendarDay(date);
  const daysAgo = today - day;
  if (daysAgo === 0) return 'today';
  if (daysAgo === 1) return 'yesterday';
  if (daysAgo === 2) return 'daysAgo:2';
  if (daysAgo === 3) return 'daysAgo:3';
  const weekStart = startOfNaturalWeek(today, locale === 'en' ? 0 : 1);
  if (day >= weekStart && day < weekStart + 7) return 'thisWeek';
  if (day >= weekStart - 7 && day < weekStart) return 'lastWeek';
  if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()) return 'thisMonth';
  const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  if (date.getFullYear() === previousMonth.getFullYear() && date.getMonth() === previousMonth.getMonth()) {
    return 'lastMonth';
  }
  return 'earlier';
}

/**
 * 按时间线分档：sort=created 时看 createdAt，其余（updated/manual）看 updatedAt。
 * 输入顺序即组内顺序（调用方已按 sortSessions 排好）；空组不返回。
 */
export function groupTimelineSessions(
  sessions: readonly RailSession[],
  sort: RailSortMode,
  now: Date,
  locale: 'zh' | 'en' = 'zh',
): TimelineGroup[] {
  const buckets = new Map<TimelineBucketId, RailSession[]>();
  for (const item of sessions) {
    const id = timelineBucketOf(sort === 'created' ? item.createdAt : item.updatedAt, now, locale);
    const bucket = buckets.get(id);
    if (bucket) bucket.push(item);
    else buckets.set(id, [item]);
  }
  const groups: TimelineGroup[] = [];
  for (const id of TIMELINE_BUCKET_ORDER) {
    const list = buckets.get(id);
    if (!list || list.length === 0) continue;
    const label = TIMELINE_LABELS[id];
    groups.push(label.labelArg === undefined
      ? { id, labelKey: label.labelKey, sessions: list }
      : { id, labelKey: label.labelKey, labelArg: label.labelArg, sessions: list });
  }
  return groups;
}

/**
 * 新会话置顶：已知 id 沿用落盘顺序；新 id 取当前最小值再减一。
 * 已不存在的 id 清掉，避免 localStorage 无限膨胀。
 */
export function reconcileOrders(
  sessions: readonly RailSession[],
  stored: Record<string, number>,
): Record<string, number> {
  const ids = new Set(sessions.map((item) => item.id));
  const next: Record<string, number> = {};
  for (const [id, value] of Object.entries(stored)) {
    if (ids.has(id)) next[id] = value;
  }
  let min = 0;
  for (const value of Object.values(next)) min = Math.min(min, value);
  for (const item of sessions) {
    if (item.id in next) continue;
    min -= 1;
    next[item.id] = min;
  }
  return next;
}

/** pinned 永远单独一节；其余按排序模式。非法时间落底，不抛错。 */
export function sortSessions(
  sessions: readonly RailSession[],
  mode: RailSortMode,
  order: Record<string, number>,
): RailSession[] {
  const sorted = [...sessions].sort((a, b) => {
    if (mode === 'created') return timeOf(b.createdAt) - timeOf(a.createdAt);
    if (mode === 'manual') return (order[a.id] ?? 0) - (order[b.id] ?? 0);
    return timeOf(b.updatedAt) - timeOf(a.updatedAt);
  });
  const pinned = sorted.filter(isPinned);
  const rest = sorted.filter((item) => !isPinned(item));
  return [...pinned, ...rest];
}

export function partitionPinned(sessions: readonly RailSession[]): {
  pinned: RailSession[];
  rest: RailSession[];
} {
  return {
    pinned: sessions.filter(isPinned),
    rest: sessions.filter((item) => !isPinned(item)),
  };
}

export function applyView(
  sessions: readonly RailSession[],
  view: RailViewMode,
  membership: Record<string, string | null>,
  activeGroupId: string | null,
): RailSession[] {
  if (view === 'archived') return sessions.filter(isArchived);
  const active = sessions.filter((item) => !isArchived(item));
  if (view === 'groups') {
    return active.filter((item) => activeGroupId
      ? groupIdOf(item, membership) === activeGroupId
      : groupIdOf(item, membership) === null);
  }
  return active;
}

/**
 * 归档视图投影：只收已归档项，按标题/goal 即时搜索，再按本地排序模式派生。
 * 纯本地派生——不发起 IPC、不修改入参；非法时间落底由 timeOf 兜住。
 */
export function projectArchivedSessions(
  sessions: readonly RailSession[],
  query: string,
  sort: RailArchiveSortMode,
): RailSession[] {
  const needle = typeof query === 'string' ? query.trim().toLocaleLowerCase() : '';
  const matched = sessions.filter((item) => {
    if (!isArchived(item)) return false;
    if (!needle) return true;
    const title = typeof item.title === 'string' ? item.title.toLocaleLowerCase() : '';
    const goal = typeof item.goal === 'string' ? item.goal.toLocaleLowerCase() : '';
    return title.includes(needle) || goal.includes(needle);
  });
  return matched.sort((a, b) => {
    if (sort === 'updated-asc') return timeOf(a.updatedAt) - timeOf(b.updatedAt);
    if (sort === 'title') {
      const left = a.title || a.goal || '';
      const right = b.title || b.goal || '';
      const byTitle = left.localeCompare(right);
      return byTitle !== 0 ? byTitle : timeOf(b.updatedAt) - timeOf(a.updatedAt);
    }
    return timeOf(b.updatedAt) - timeOf(a.updatedAt);
  });
}

/** 方向键/拖拽统一产出新顺序 id 列表；越界或同 id 返回 null（不制造副作用）。 */
export function moveId(ids: readonly string[], fromId: string, beforeId: string | null): string[] | null {
  const list = [...ids];
  const from = list.indexOf(fromId);
  if (from < 0) return null;
  const [moved] = list.splice(from, 1);
  const target = beforeId === null ? list.length : list.indexOf(beforeId);
  if (target < 0) return null;
  list.splice(target, 0, moved);
  return list;
}

export function orderFromIds(ids: readonly string[]): Record<string, number> {
  const next: Record<string, number> = {};
  ids.forEach((id, index) => { next[id] = index; });
  return next;
}

export interface ProjectBucket {
  key: string;
  label: string;
  total: number;
  shown: number;
  hidden: number;
  sessions: RailSession[];
}

/** 按项目分组 + 首屏 5 条；展开键为项目键，切视图由调用方清空。 */
export function projectBuckets(
  sessions: readonly RailSession[],
  expanded: Record<string, boolean>,
  pageSize = 5,
): ProjectBucket[] {
  const buckets: ProjectBucket[] = [];
  const byKey = new Map<string, ProjectBucket>();
  for (const item of sessions) {
    const key = projectKeyOf(item);
    let bucket = byKey.get(key);
    if (!bucket) {
      const parts = (item.workspaceRoot || '').split(/[\\/]/).filter(Boolean);
      bucket = {
        key,
        label: parts[parts.length - 1] || item.workspaceRoot || '—',
        total: 0, shown: 0, hidden: 0, sessions: [],
      };
      byKey.set(key, bucket);
      buckets.push(bucket);
    }
    bucket.sessions.push(item);
    bucket.total += 1;
  }
  for (const bucket of buckets) {
    const open = expanded[bucket.key] === true;
    bucket.shown = open ? bucket.total : Math.min(pageSize, bucket.total);
    bucket.hidden = bucket.total - bucket.shown;
  }
  return buckets;
}
