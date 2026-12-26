/**
 * W15-2 授权复核前端契约类型（对齐后端 `modules/access-review`）。
 *
 * 字段名与后端 DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新欠账。
 */

/** 复核活动状态（对齐 `AccessReviewCampaignStatus`）。 */
export type AccessReviewCampaignStatus = 'draft' | 'active' | 'completed' | 'cancelled';

/** 复核项决定（对齐 `AccessReviewItemDecision`）。 */
export type AccessReviewItemDecision = 'pending' | 'keep' | 'revoke';

/** 裁决动作（pending 是初始态，不能由客户端提交）。 */
export type AccessReviewDecisionAction = 'keep' | 'revoke';

/** 活动内复核项计数（对齐 `AccessReviewCountsDto`）。 */
export interface AccessReviewItemCounts {
  total: number;
  pending: number;
  keep: number;
  revoke: number;
}

/** 复核活动视图（对齐 `AccessReviewCampaignViewDto`）。 */
export interface AccessReviewCampaign {
  id: string;
  name: string;
  description: string | null;
  status: AccessReviewCampaignStatus;
  dueAt: string | null;
  overdue?: boolean;
  createdByUserId: number;
  createdByUsername: string | null;
  startedAt: string | null;
  completedAt: string | null;
  itemCounts: AccessReviewItemCounts;
  createdAt: string;
  updatedAt: string;
}

/** 复核项视图（对齐 `AccessReviewItemViewDto`）。 */
export interface AccessReviewItem {
  id: string;
  campaignId: string;
  grantId: string;
  employeeId: string;
  employeeName: string;
  userId: number | null;
  userName: string | null;
  capabilitySubset: string[];
  scopeJson: Record<string, unknown>;
  expiryAt: string | null;
  decision: AccessReviewItemDecision;
  decidedByUsername: string | null;
  decidedAt: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 分页列表信封（对齐 `AccessReviewCampaignListDto`）。 */
export interface AccessReviewCampaignListResponse {
  items: AccessReviewCampaign[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 活动详情（对齐 `AccessReviewCampaignDetailDto`；items 上限 500）。 */
export interface AccessReviewCampaignDetail {
  campaign: AccessReviewCampaign;
  items: AccessReviewItem[];
}

/** 新建复核活动请求体（对齐 `CreateAccessReviewCampaignDto`）。 */
export interface CreateAccessReviewCampaignPayload {
  name: string;
  description?: string;
  dueAt?: string;
}

/** 单项裁决请求体（对齐 `DecideAccessReviewItemDto`）。 */
export interface DecideAccessReviewItemPayload {
  decision: AccessReviewDecisionAction;
  note?: string;
}

/** 列表查询参数（对齐 `ListAccessReviewCampaignsQueryDto`）。 */
export interface ListAccessReviewCampaignsQuery {
  page?: number;
  pageSize?: number;
  status?: AccessReviewCampaignStatus;
  overdueOnly?: boolean;
}

/** 启动 / 完成 / 取消的返回：直接 campaign 或 `{campaign, counts|pendingCount}`（做容忍）。 */
export type AccessReviewCampaignMutationResult =
  | AccessReviewCampaign
  | {
      campaign: AccessReviewCampaign;
      counts?: AccessReviewItemCounts;
      pendingCount?: number;
    };

/** 裁决返回：更新后的复核项 + 活动计数。 */
export interface DecideAccessReviewItemResult {
  item: AccessReviewItem;
  counts: AccessReviewItemCounts;
}
