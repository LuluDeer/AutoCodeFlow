/**
 * W6-5 全局搜索 API 客户端（后端前缀 `/api/search`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/search/types`——`src/api` 下的手写类型会被 `check-web-type-drift`
 * 棘轮判成新增欠账（与 `api/meetingNotes.ts` 同款取舍）。
 */
import { client } from './client';
import type {
  SearchQuery,
  SearchResponse,
  SearchSuggestQuery,
  SearchSuggestResponse,
} from '../pages/search/types';

/**
 * 分组搜索。`q` 至少 2 个字符，否则后端返回 400 `SEARCH_QUERY_TOO_SHORT`；
 * 未知类型返回 400 `SEARCH_INVALID_TYPE`。调用方应先做本地长度判断，避免把
 * 「还没输完」变成一次错误提示。
 */
export function searchAll(
  params: SearchQuery,
  signal?: AbortSignal,
): Promise<SearchResponse> {
  return client.get<SearchResponse>('/search', { params, signal });
}

/** 轻量标题建议（只查任务 / SOP / 员工 / 知识库），供顶栏下拉使用。 */
export function suggestSearch(
  params: SearchSuggestQuery,
  signal?: AbortSignal,
): Promise<SearchSuggestResponse> {
  return client.get<SearchSuggestResponse>('/search/suggest', { params, signal });
}
