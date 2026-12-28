/**
 * W15-2 授权复核 API 客户端（后端前缀 `/api/access-reviews`，仅 ADMIN）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/access-reviews/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import { parsePageResponse } from './pagination';
import type {
  AccessReviewCampaign,
  AccessReviewCampaignDetail,
  AccessReviewCampaignListResponse,
  AccessReviewCampaignMutationResult,
  CreateAccessReviewCampaignPayload,
  DecideAccessReviewItemPayload,
  DecideAccessReviewItemResult,
  ListAccessReviewCampaignsQuery,
} from '../pages/access-reviews/types';

/** 分页列出授权复核活动（可按状态过滤）。 */
export async function listAccessReviewCampaigns(
  params: ListAccessReviewCampaignsQuery = {},
  signal?: AbortSignal,
): Promise<AccessReviewCampaignListResponse> {
  const body = await client.get<unknown>('/access-reviews', { params, signal });
  const page = parsePageResponse<AccessReviewCampaign>(body, {
    module: 'accessReviews.list',
    endpoint: '/access-reviews',
  });
  return {
    items: page.items,
    total: page.total,
    page: page.page ?? params.page ?? 1,
    pageSize: page.pageSize ?? params.pageSize ?? 20,
    totalPages: page.totalPages ?? 0,
  };
}

/** 新建复核活动草稿。 */
export function createAccessReviewCampaign(
  body: CreateAccessReviewCampaignPayload,
): Promise<AccessReviewCampaign> {
  return client.post<AccessReviewCampaign>('/access-reviews', body);
}

/** 读取活动详情与快照复核项（后端上限 500 项）。 */
export function getAccessReviewCampaignDetail(
  id: string,
  signal?: AbortSignal,
): Promise<AccessReviewCampaignDetail> {
  return client.get<AccessReviewCampaignDetail>(
    `/access-reviews/${encodeURIComponent(id)}`,
    { signal },
  );
}

/** 启动复核：draft → active，并快照当前生效授权。 */
export function startAccessReviewCampaign(
  id: string,
): Promise<AccessReviewCampaignMutationResult> {
  return client.post<AccessReviewCampaignMutationResult>(
    `/access-reviews/${encodeURIComponent(id)}/start`,
  );
}

/** 完成复核：active → completed（允许残留 pending 项）。 */
export function completeAccessReviewCampaign(
  id: string,
): Promise<AccessReviewCampaignMutationResult> {
  return client.post<AccessReviewCampaignMutationResult>(
    `/access-reviews/${encodeURIComponent(id)}/complete`,
  );
}

/** 取消复核：draft|active → cancelled。 */
export function cancelAccessReviewCampaign(
  id: string,
): Promise<AccessReviewCampaignMutationResult> {
  return client.post<AccessReviewCampaignMutationResult>(
    `/access-reviews/${encodeURIComponent(id)}/cancel`,
  );
}

/** 对单项复核项裁决 keep / revoke（revoke 同事务撤销源授权）。 */
export function decideAccessReviewItem(
  campaignId: string,
  itemId: string,
  body: DecideAccessReviewItemPayload,
): Promise<DecideAccessReviewItemResult> {
  return client.post<DecideAccessReviewItemResult>(
    `/access-reviews/${encodeURIComponent(campaignId)}/items/${encodeURIComponent(itemId)}/decision`,
    body,
  );
}
