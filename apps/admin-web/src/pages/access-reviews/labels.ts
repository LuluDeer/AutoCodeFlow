/**
 * W15-2 授权复核文案标签与状态颜色（静态 key，避免动态 `t(key)` 触发缺键守卫与孤儿误报）。
 */
import type { TFunction } from 'i18next';

import type {
  AccessReviewCampaign,
  AccessReviewCampaignStatus,
  AccessReviewItemDecision,
} from './types';

/**
 * 判断复核活动是否已逾期：优先信任后端计算的 `overdue` 布尔字段，
 * 缺省时按 `status === 'active' && dueAt < now` 兜底判定。
 */
export function isCampaignOverdue(
  campaign: Pick<AccessReviewCampaign, 'status' | 'dueAt' | 'overdue'>,
  nowMs: number = Date.now(),
): boolean {
  if (typeof campaign.overdue === 'boolean') return campaign.overdue;
  if (campaign.status !== 'active' || !campaign.dueAt) return false;
  const dueMs = Date.parse(campaign.dueAt);
  return !Number.isNaN(dueMs) && dueMs < nowMs;
}

export function campaignStatusLabel(t: TFunction, status: AccessReviewCampaignStatus): string {
  switch (status) {
    case 'draft':
      return t('accessReviews.status.draft');
    case 'active':
      return t('accessReviews.status.active');
    case 'completed':
      return t('accessReviews.status.completed');
    case 'cancelled':
      return t('accessReviews.status.cancelled');
  }
}

export function campaignStatusColor(status: AccessReviewCampaignStatus): string {
  switch (status) {
    case 'draft':
      return 'default';
    case 'active':
      return 'processing';
    case 'completed':
      return 'green';
    case 'cancelled':
      return 'red';
  }
}

export function decisionLabel(t: TFunction, decision: AccessReviewItemDecision): string {
  switch (decision) {
    case 'pending':
      return t('accessReviews.counts.pending');
    case 'keep':
      return t('accessReviews.counts.keep');
    case 'revoke':
      return t('accessReviews.counts.revoke');
  }
}

export function decisionColor(decision: AccessReviewItemDecision): string {
  switch (decision) {
    case 'pending':
      return 'default';
    case 'keep':
      return 'green';
    case 'revoke':
      return 'red';
  }
}
