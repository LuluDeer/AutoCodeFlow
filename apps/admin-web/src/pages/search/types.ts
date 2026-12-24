/**
 * W6-5 全局搜索前端契约类型（对齐后端 `modules/search` 的 DTO）。
 *
 * 类型刻意放在页面目录而不是 `src/api`：`check-web-type-drift` 棘轮把
 * `src/api` 下的手写类型判成新增欠账（与 meeting-notes 同款取舍）。
 */

/** 后端 type 白名单（与 `modules/search/search.constants.ts` 同序）。 */
export const SEARCH_TYPES = [
  'tasks',
  'sops',
  'employees',
  'kbDocs',
  'sessions',
  'skills',
  'projects',
] as const;

export type SearchType = (typeof SEARCH_TYPES)[number];

/** 关键词最短长度（trim 后，与后端 MIN_QUERY_LENGTH 一致）。 */
export const SEARCH_MIN_QUERY_LENGTH = 2;

/** 每组缺省条数（与后端 DEFAULT_LIMIT 一致）。 */
export const SEARCH_DEFAULT_LIMIT = 10;

/** 单条结果。 */
export interface SearchItem {
  id: string;
  title: string;
  subtitle: string | null;
  /** 前端目标页路径（后端只返回已存在的路由）。 */
  href: string;
  updatedAt: string;
}

/** 一个资源类型的分组。 */
export interface SearchGroup {
  type: SearchType;
  /** 服务端中文兜底标签；界面按 `type` 走自己的 i18n 词条。 */
  label: string;
  items: SearchItem[];
}

/** `GET /search` 响应。 */
export interface SearchResponse {
  query: string;
  /** 只含非空分组，按白名单顺序。 */
  groups: SearchGroup[];
  /** 是否有分组命中超过 limit。 */
  truncated: boolean;
}

/** `GET /search` 查询参数。 */
export interface SearchQuery {
  q: string;
  /** 逗号分隔的类型白名单；缺省 = 全部。 */
  types?: string;
  limit?: number;
}

/** 轻量建议条目。 */
export interface SearchSuggestItem {
  type: SearchType;
  id: string;
  title: string;
  href: string;
}

/** `GET /search/suggest` 响应。 */
export interface SearchSuggestResponse {
  query: string;
  items: SearchSuggestItem[];
  truncated: boolean;
}

/** `GET /search/suggest` 查询参数。 */
export interface SearchSuggestQuery {
  q: string;
  limit?: number;
}
