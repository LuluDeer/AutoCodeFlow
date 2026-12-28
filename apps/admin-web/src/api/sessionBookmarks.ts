/**
 * 工作台会话置顶 / 星标 / 自定义标签 API 客户端（对接 `AgentSessionBookmarksController`）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已解包信封）：
 *  - `GET  /api/agent/session-bookmarks`
 *  - `PUT  /api/agent/sessions/:sessionId/bookmark`
 *  - `POST /api/agent/session-bookmarks/batch-tag`
 *
 * 契约类型单源定义在 `components/workbench/SessionBookmarkControls.tsx` 并经
 * `export type` 重导出，遵循 `check-web-type-drift` 守卫约束（不在 `src/api/*.ts`
 * 顶格手写类型声明）。
 */
import { client } from './client';
import type {
  BatchTagSessionBookmarksPayload,
  BatchTagSessionBookmarksResult,
  ListSessionBookmarksQuery,
  SessionBatchTagPopoverProps,
  SessionBookmarkColorPreset,
  SessionBookmarkFilterBarProps,
  SessionBookmarkFilterValue,
  SessionBookmarkListResponse,
  SessionBookmarkQuickActionsProps,
  SessionBookmarkRequestConfig,
  SessionBookmarksSnapshot,
  SessionBookmarkTagCount,
  SessionBookmarkTagValidationError,
  SessionBookmarkView,
  UpsertSessionBookmarkPayload,
  UpsertSessionBookmarkResponse,
} from '../components/workbench/SessionBookmarkControls';

export type {
  BatchTagSessionBookmarksPayload,
  BatchTagSessionBookmarksResult,
  ListSessionBookmarksQuery,
  SessionBatchTagPopoverProps,
  SessionBookmarkColorPreset,
  SessionBookmarkFilterBarProps,
  SessionBookmarkFilterValue,
  SessionBookmarkListResponse,
  SessionBookmarkQuickActionsProps,
  SessionBookmarkRequestConfig,
  SessionBookmarksSnapshot,
  SessionBookmarkTagCount,
  SessionBookmarkTagValidationError,
  SessionBookmarkView,
  UpsertSessionBookmarkPayload,
  UpsertSessionBookmarkResponse,
};

/** 单条会话允许携带的最大标签数量（与后端 `MAX_SESSION_BOOKMARK_TAGS` 对齐）。 */
export const MAX_SESSION_BOOKMARK_TAGS = 10;

/** 单个标签最小字符数（去首尾空白后，与后端 `MIN_SESSION_BOOKMARK_TAG_LENGTH` 对齐）。 */
export const MIN_SESSION_BOOKMARK_TAG_LENGTH = 1;

/** 单个标签最大字符数（去首尾空白后，与后端 `MAX_SESSION_BOOKMARK_TAG_LENGTH` 对齐）。 */
export const MAX_SESSION_BOOKMARK_TAG_LENGTH = 32;

/** 色标最大长度（与后端 `MAX_SESSION_BOOKMARK_COLOR_LENGTH` 对齐）。 */
export const MAX_SESSION_BOOKMARK_COLOR_LENGTH = 24;

/** 个人短备注最大长度（与后端 `MAX_SESSION_BOOKMARK_NOTE_LENGTH` 对齐）。 */
export const MAX_SESSION_BOOKMARK_NOTE_LENGTH = 240;

/** 批量追加 / 移除标签单次最多处理的会话数量（与后端 `MAX_BATCH_TAG_SESSIONS` 对齐）。 */
export const MAX_BATCH_TAG_SESSIONS = 50;

/** 6 色小色点预设（十六进制色值均满足后端 `/^[#a-zA-Z0-9_-]{1,24}$/` 白名单）。 */
export const SESSION_BOOKMARK_COLOR_PRESETS: readonly SessionBookmarkColorPreset[] = [
  { value: '#1677ff', zh: '海蓝', en: 'Blue' },
  { value: '#52c41a', zh: '翠绿', en: 'Green' },
  { value: '#faad14', zh: '琥珀', en: 'Amber' },
  { value: '#ff4d4f', zh: '绯红', en: 'Red' },
  { value: '#722ed1', zh: '紫罗兰', en: 'Purple' },
  { value: '#13c2c2', zh: '青碧', en: 'Cyan' },
];

/** 默认空筛选状态。 */
export const EMPTY_SESSION_BOOKMARK_FILTER: SessionBookmarkFilterValue = {
  pinnedOnly: false,
  starredOnly: false,
  tag: null,
};

/** 侧边栏与筛选条共用的双语标签常量（单源保持中英一致）。 */
export const SESSION_BOOKMARK_GROUP_PINNED_LABEL = { zh: '已置顶', en: 'Pinned' } as const;
export const SESSION_BOOKMARK_FILTER_PINNED_LABEL = { zh: '置顶', en: 'Pinned' } as const;
export const SESSION_BOOKMARK_FILTER_STARRED_LABEL = { zh: '仅看收藏', en: 'Starred' } as const;

/** 与后端 `UNSAFE_TAG_CONTROL_RE` 一致：禁止 ASCII 控制字符。 */
// eslint-disable-next-line no-control-regex
const UNSAFE_TAG_CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** 与后端 `UNSAFE_NOTE_CONTROL_RE` 一致：禁止除制表符/换行外的 ASCII 控制字符。 */
// eslint-disable-next-line no-control-regex
const UNSAFE_NOTE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** 生成指定会话的空书签视图（未置顶、未星标、无标签/色标/备注）。 */
export function createEmptySessionBookmark(sessionId: string): SessionBookmarkView {
  return {
    id: null,
    sessionId,
    pinned: false,
    starred: false,
    tags: [],
    color: null,
    note: null,
    pinnedAt: null,
    createdAt: null,
    updatedAt: null,
  };
}

/** 判定书签视图是否为全空状态（与后端自动清理条件一致）。 */
export function isSessionBookmarkEmpty(
  view: Pick<SessionBookmarkView, 'pinned' | 'starred' | 'tags' | 'color' | 'note'>,
): boolean {
  return (
    !view.pinned &&
    !view.starred &&
    view.tags.length === 0 &&
    !view.color &&
    !view.note
  );
}

/** 对标签列表做去首尾空白、去空串与保序去重。 */
export function sanitizeBookmarkTags(raw: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** 校验单个待添加标签（对齐后端长度、控制字符、去重与 10 个上限约束）。 */
export function validateBookmarkTag(
  raw: string,
  existingTags: readonly string[] = [],
  maxTags = MAX_SESSION_BOOKMARK_TAGS,
): SessionBookmarkTagValidationError | null {
  const trimmed = raw.trim();
  if (trimmed.length < MIN_SESSION_BOOKMARK_TAG_LENGTH) return 'empty';
  if (trimmed.length > MAX_SESSION_BOOKMARK_TAG_LENGTH) return 'too_long';
  if (UNSAFE_TAG_CONTROL_RE.test(trimmed)) return 'control_char';
  if (existingTags.includes(trimmed)) return 'duplicate';
  if (existingTags.length >= maxTags) return 'max_tags';
  return null;
}

/** 校验个人短备注（对齐后端 240 字与控制字符校验）。 */
export function validateBookmarkNote(raw: string): 'too_long' | 'control_char' | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_SESSION_BOOKMARK_NOTE_LENGTH) return 'too_long';
  if (UNSAFE_NOTE_CONTROL_RE.test(trimmed)) return 'control_char';
  return null;
}

function timestampOf(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** 与后端 `compareBookmarks` 保持一致：置顶优先（按 pinnedAt 倒序），其次星标与更新时间倒序。 */
export function compareSessionBookmarks(a: SessionBookmarkView, b: SessionBookmarkView): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.pinned && b.pinned) {
    const pinDiff = timestampOf(b.pinnedAt) - timestampOf(a.pinnedAt);
    if (pinDiff !== 0) return pinDiff;
  }
  if (a.starred !== b.starred) return a.starred ? -1 : 1;
  const updDiff = timestampOf(b.updatedAt) - timestampOf(a.updatedAt);
  if (updDiff !== 0) return updDiff;
  return a.sessionId.localeCompare(b.sessionId);
}

/** 与后端 `aggregateTagCounts` 保持一致：按 count 降序、tag 升序聚合标签计数。 */
export function aggregateSessionBookmarkTagCounts(
  items: readonly SessionBookmarkView[],
): SessionBookmarkTagCount[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const tag of sanitizeBookmarkTags(item.tags)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort(([tagA, countA], [tagB, countB]) => {
      if (countB !== countA) return countB - countA;
      return tagA.localeCompare(tagB);
    })
    .map(([tag, count]) => ({ tag, count }));
}

/** 判断书签筛选条件是否处于激活态。 */
export function isBookmarkFilterActive(filter: SessionBookmarkFilterValue): boolean {
  return Boolean(filter.pinnedOnly || filter.starredOnly || (filter.tag && filter.tag.trim()));
}

/** 判断指定会话是否命中当前书签筛选条件（供侧边栏列表接线直接复用）。 */
export function matchesSessionBookmarkFilter(
  sessionId: string,
  filter: SessionBookmarkFilterValue,
  bySessionId: Readonly<Record<string, SessionBookmarkView>>,
): boolean {
  if (!isBookmarkFilterActive(filter)) return true;
  const bookmark = bySessionId[sessionId];
  if (!bookmark) return false;
  if (filter.pinnedOnly && !bookmark.pinned) return false;
  if (filter.starredOnly && !bookmark.starred) return false;
  const filterTag = filter.tag?.trim();
  if (filterTag && !bookmark.tags.includes(filterTag)) return false;
  return true;
}

/** 将已置顶会话按 `pinnedAt` 倒序稳定置前，未置顶会话保持原相对顺序。 */
export function sortSessionsByBookmarkPin<T extends { sessionId: string }>(
  sessions: readonly T[],
  bySessionId: Readonly<Record<string, SessionBookmarkView>>,
): T[] {
  return sessions
    .map((item, index) => ({ item, index, bookmark: bySessionId[item.sessionId] }))
    .sort((a, b) => {
      const aPinned = Boolean(a.bookmark?.pinned);
      const bPinned = Boolean(b.bookmark?.pinned);
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      if (aPinned && bPinned) {
        const pinDiff = timestampOf(b.bookmark?.pinnedAt) - timestampOf(a.bookmark?.pinnedAt);
        if (pinDiff !== 0) return pinDiff;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

function normalizeBookmarkView(raw: SessionBookmarkView): SessionBookmarkView {
  return {
    id: typeof raw.id === 'string' ? raw.id : null,
    sessionId: raw.sessionId,
    pinned: Boolean(raw.pinned),
    starred: Boolean(raw.starred),
    tags: sanitizeBookmarkTags(raw.tags),
    color: typeof raw.color === 'string' && raw.color.trim() ? raw.color.trim() : null,
    note: typeof raw.note === 'string' && raw.note.trim() ? raw.note : null,
    pinnedAt: typeof raw.pinnedAt === 'string' ? raw.pinnedAt : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

function buildListQueryParams(
  query?: ListSessionBookmarksQuery,
): Record<string, string | boolean> | undefined {
  if (!query) return undefined;
  const params: Record<string, string | boolean> = {};
  if (typeof query.pinned === 'boolean') {
    params.pinned = query.pinned;
  }
  if (typeof query.starred === 'boolean') {
    params.starred = query.starred;
  }
  const tag = query.tag?.trim();
  if (tag) {
    params.tag = tag;
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

/** 1. `GET /api/agent/session-bookmarks`：列出当前用户会话书签与聚合标签计数。 */
export async function listSessionBookmarks(
  query?: ListSessionBookmarksQuery,
  config?: SessionBookmarkRequestConfig,
): Promise<SessionBookmarkListResponse> {
  const params = buildListQueryParams(query);
  const res = await client.get<SessionBookmarkListResponse>('/agent/session-bookmarks', {
    ...config,
    params,
  });
  const items = Array.isArray(res?.items) ? res.items.map(normalizeBookmarkView) : [];
  const tagCounts = Array.isArray(res?.tagCounts)
    ? res.tagCounts
        .filter((entry) => typeof entry?.tag === 'string' && entry.tag.trim().length > 0)
        .map((entry) => ({
          tag: entry.tag.trim(),
          count: typeof entry.count === 'number' ? entry.count : 0,
        }))
    : aggregateSessionBookmarkTagCounts(items);
  return { items, tagCounts };
}

/** 2. `PUT /api/agent/sessions/:sessionId/bookmark`：幂等更新置顶 / 星标 / 标签 / 色标 / 短备注。 */
export async function upsertSessionBookmark(
  sessionId: string,
  payload: UpsertSessionBookmarkPayload,
  config?: SessionBookmarkRequestConfig,
): Promise<UpsertSessionBookmarkResponse> {
  const res = await client.put<UpsertSessionBookmarkResponse>(
    `/agent/sessions/${encodeURIComponent(sessionId)}/bookmark`,
    payload,
    config,
  );
  return {
    ...normalizeBookmarkView(res),
    cleanedUp: Boolean(res?.cleanedUp),
  };
}

/** 3. `POST /api/agent/session-bookmarks/batch-tag`：批量为最多 50 个会话追加或移除标签。 */
export async function batchTagSessionBookmarks(
  payload: BatchTagSessionBookmarksPayload,
  config?: SessionBookmarkRequestConfig,
): Promise<BatchTagSessionBookmarksResult> {
  const res = await client.post<BatchTagSessionBookmarksResult>(
    '/agent/session-bookmarks/batch-tag',
    payload,
    config,
  );
  const items = Array.isArray(res?.items) ? res.items.map(normalizeBookmarkView) : [];
  return {
    processedCount: typeof res?.processedCount === 'number' ? res.processedCount : items.length,
    updatedCount: typeof res?.updatedCount === 'number' ? res.updatedCount : 0,
    cleanedUpCount: typeof res?.cleanedUpCount === 'number' ? res.cleanedUpCount : 0,
    items,
  };
}

export const sessionBookmarksApi = {
  list: listSessionBookmarks,
  upsert: upsertSessionBookmark,
  batchTag: batchTagSessionBookmarks,
};

// ── 轻量级共享状态同步器（筛选条、行内快操作与批量打标即时联动） ────────────────

const storeListeners = new Set<(snapshot: SessionBookmarksSnapshot) => void>();

let storeState: SessionBookmarksSnapshot = {
  items: [],
  bySessionId: {},
  tagCounts: [],
  loaded: false,
};

function emitSnapshot(next: SessionBookmarksSnapshot): SessionBookmarksSnapshot {
  storeState = next;
  const frozen: SessionBookmarksSnapshot = {
    items: next.items,
    bySessionId: next.bySessionId,
    tagCounts: next.tagCounts,
    loaded: next.loaded,
  };
  storeListeners.forEach((listener) => listener(frozen));
  return frozen;
}

function rebuildFromMap(
  bySessionId: Record<string, SessionBookmarkView>,
  loaded: boolean,
  explicitTagCounts?: SessionBookmarkTagCount[],
): SessionBookmarksSnapshot {
  const items = Object.values(bySessionId).sort(compareSessionBookmarks);
  const tagCounts = explicitTagCounts ?? aggregateSessionBookmarkTagCounts(items);
  return emitSnapshot({
    items,
    bySessionId,
    tagCounts,
    loaded,
  });
}

let storeGeneration = 0;
let inflightLoad: Promise<SessionBookmarksSnapshot> | null = null;

/** 侧边栏过滤条、会话行快捷按钮与批量打标弹层共享的响应式书签同步器。 */
export const sessionBookmarkStore = {
  getSnapshot: (): SessionBookmarksSnapshot => ({ ...storeState }),

  subscribe: (listener: (snapshot: SessionBookmarksSnapshot) => void): (() => void) => {
    storeListeners.add(listener);
    return () => {
      storeListeners.delete(listener);
    };
  },

  ensureLoaded: (options?: { force?: boolean }): Promise<SessionBookmarksSnapshot> => {
    const force = Boolean(options?.force);
    if (!force && storeState.loaded) {
      return Promise.resolve({ ...storeState });
    }
    if (!force && inflightLoad) {
      return inflightLoad;
    }
    const gen = storeGeneration;
    const request = listSessionBookmarks(undefined, { skipGlobalToast: true })
      .then((res) => {
        if (gen !== storeGeneration) return { ...storeState };
        return sessionBookmarkStore.publish(res);
      })
      .finally(() => {
        if (gen === storeGeneration && inflightLoad === request) {
          inflightLoad = null;
        }
      });
    inflightLoad = request;
    return request;
  },

  publish: (res: SessionBookmarkListResponse): SessionBookmarksSnapshot => {
    const bySessionId: Record<string, SessionBookmarkView> = {};
    for (const raw of res.items) {
      const view = normalizeBookmarkView(raw);
      if (!isSessionBookmarkEmpty(view)) {
        bySessionId[view.sessionId] = view;
      }
    }
    return rebuildFromMap(bySessionId, true, res.tagCounts);
  },

  upsert: (view: SessionBookmarkView, cleanedUp = false): SessionBookmarksSnapshot => {
    const normalized = normalizeBookmarkView(view);
    const nextMap = { ...storeState.bySessionId };
    if (cleanedUp || isSessionBookmarkEmpty(normalized)) {
      delete nextMap[normalized.sessionId];
    } else {
      nextMap[normalized.sessionId] = normalized;
    }
    return rebuildFromMap(nextMap, storeState.loaded);
  },

  applyBatchResult: (result: BatchTagSessionBookmarksResult): SessionBookmarksSnapshot => {
    const nextMap = { ...storeState.bySessionId };
    for (const raw of result.items) {
      const normalized = normalizeBookmarkView(raw);
      if (isSessionBookmarkEmpty(normalized)) {
        delete nextMap[normalized.sessionId];
      } else {
        nextMap[normalized.sessionId] = normalized;
      }
    }
    return rebuildFromMap(nextMap, storeState.loaded);
  },

  reset: (): void => {
    storeGeneration += 1;
    inflightLoad = null;
    emitSnapshot({
      items: [],
      bySessionId: {},
      tagCounts: [],
      loaded: false,
    });
  },
};
