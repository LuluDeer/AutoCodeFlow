import type { DocReviewStatus } from './types';

/**
 * 状态 → i18n 文案键映射（显式 `Record<string, string>`，键值即完整
 * `docReview.*` 字面量，供组件 `t()` 直取，避免动态 `t(var)` 被守卫漏识别）。
 */
export const STATUS_LABEL_KEYS: Record<DocReviewStatus, string> = {
  pending: 'docReview.status.pending',
  reviewed: 'docReview.status.reviewed',
  snoozed: 'docReview.status.snoozed',
};

/** 状态标签色（逾期由表格额外覆盖为 red）。 */
export const STATUS_COLOR: Record<DocReviewStatus, string> = {
  pending: 'gold',
  reviewed: 'green',
  snoozed: 'blue',
};
