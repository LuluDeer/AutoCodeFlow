/**
 * R40-S7：技能大厅页面局部 api 模块。
 *
 * 为什么放页面目录、不复用 `src/api/*`：后端契约仍在冻结期，窄接口留在页面目录，
 * 契约一变只影响本切片；不向共享 api 图引入未启用端点的依赖（与 my-credentials
 * 同口径）。reject 形态由 client 拦截器归一为响应体本身，页面 catch 用
 * `getErrMsg` / `showApiError` 兜底，避免双 toast。
 */
import { client } from '../../api/client';
import type {
  FavoriteItem,
  FavoritePageResult,
  InstallationItem,
  InstallationPageResult,
  ReviewListResult,
  ReviewSummary,
  SkillHubCapability,
  SkillHubPageResult,
} from './types';

/** 浏览面默认页大小（后端 pageSize 上限 100）。 */
export const SKILL_HUB_PAGE_SIZE = 20;

/** 目录列表查询参数。 */
export interface CatalogQuery {
  q?: string;
  kind?: string;
  visibility?: string;
  page: number;
  pageSize: number;
}

export const skillHubApi = {
  /** 目录目录：服务端分页 + 可见性收窄 + kind/q 过滤。 */
  catalog(
    query: CatalogQuery,
    signal?: AbortSignal,
  ): Promise<SkillHubPageResult<SkillHubCapability>> {
    const params = new URLSearchParams();
    params.set('page', String(query.page));
    params.set('pageSize', String(query.pageSize));
    if (query.q) params.set('q', query.q);
    if (query.kind) params.set('kind', query.kind);
    if (query.visibility) params.set('visibility', query.visibility);
    return client.get<SkillHubPageResult<SkillHubCapability>>(
      `/capabilities?${params.toString()}`,
      signal ? { signal } : undefined,
    );
  },

  /** 能力详情（受同一可见性约束，不可见 = 404）。 */
  detail(key: string): Promise<SkillHubCapability> {
    return client.get<SkillHubCapability>(
      `/capabilities/${encodeURIComponent(key)}`,
    );
  },

  /** 我的收藏分页（{ items, total }）。 */
  favorites(
    page: number,
    pageSize: number,
    signal?: AbortSignal,
  ): Promise<FavoritePageResult> {
    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('pageSize', String(pageSize));
    return client.get<FavoritePageResult>(
      `/me/favorite-capabilities?${params.toString()}`,
      signal ? { signal } : undefined,
    );
  },

  /** 收藏（幂等）。 */
  favorite(key: string): Promise<{ favorited: boolean }> {
    return client.post<{ favorited: boolean }>(
      `/capabilities/${encodeURIComponent(key)}/favorite`,
    );
  },

  /** 取消收藏（幂等）。 */
  unfavorite(key: string): Promise<{ favorited: boolean }> {
    return client.delete<{ favorited: boolean }>(
      `/capabilities/${encodeURIComponent(key)}/favorite`,
    );
  },

  /** 我的安装（个人作用域，市场「已装」读面）。 */
  installationsMine(
    page: number,
    pageSize: number,
    signal?: AbortSignal,
  ): Promise<InstallationPageResult> {
    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('pageSize', String(pageSize));
    return client.get<InstallationPageResult>(
      `/me/installations?${params.toString()}`,
      signal ? { signal } : undefined,
    );
  },

  /** 安装 / 就地升级：已装且版本落后时后端就地升级同一行，不新起第二行。 */
  install(
    key: string,
    body: {
      scopeType: 'user' | 'project' | 'employee';
      scopeId?: string;
      version?: string;
    },
  ): Promise<InstallationItem> {
    return client.post<InstallationItem>(
      `/capabilities/${encodeURIComponent(key)}/install`,
      body,
    );
  },

  /** 卸载（软删：写卸载时刻，重装可成功）。 */
  uninstall(id: string): Promise<InstallationItem> {
    return client.delete<InstallationItem>(
      `/installations/${encodeURIComponent(id)}`,
    );
  },

  /** 评价列表 + 全量摘要。 */
  reviews(
    key: string,
    page: number,
    pageSize: number,
    signal?: AbortSignal,
  ): Promise<ReviewListResult> {
    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('pageSize', String(pageSize));
    return client.get<ReviewListResult>(
      `/capabilities/${encodeURIComponent(key)}/reviews?${params.toString()}`,
      signal ? { signal } : undefined,
    );
  },

  /** 提交 / 覆盖我的评价（rating 1..5 整数，comment 可空）。 */
  submitReview(
    key: string,
    body: { rating: number; comment?: string },
  ): Promise<ReviewListResult['items'][number]> {
    return client.post<ReviewListResult['items'][number]>(
      `/capabilities/${encodeURIComponent(key)}/reviews`,
      body,
    );
  },

  /** 批量评价摘要：按 key 合并卡片评分均值 / 人数。 */
  reviewSummary(
    keys: string[],
    signal?: AbortSignal,
  ): Promise<{ items: ReviewSummary[] }> {
    const params = new URLSearchParams();
    if (keys.length > 0) params.set('keys', keys.join(','));
    return client.get<{ items: ReviewSummary[] }>(
      `/me/skill-hub/review-summary${keys.length ? `?${params.toString()}` : ''}`,
      signal ? { signal } : undefined,
    );
  },
};

/** 收藏条目本地类型别名（供组件复用）。 */
export type { FavoriteItem };
