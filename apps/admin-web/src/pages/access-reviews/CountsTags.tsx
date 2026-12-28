/**
 * W15-2 复核项计数标签（pending / keep / revoke）。
 *
 * 列表列与详情抽屉共用；文案走 i18n 静态键（`accessReviews.counts.*`）。
 */
import { Space, Tag } from 'antd';
import type { TFunction } from 'i18next';

import type { AccessReviewItemCounts } from './types';

export interface CountsTagsProps {
  t: TFunction;
  counts: AccessReviewItemCounts;
}

export default function CountsTags({ t, counts }: CountsTagsProps) {
  return (
    <Space size={4} wrap>
      <Tag>{`${t('accessReviews.counts.pending')} ${counts.pending}`}</Tag>
      <Tag color="green">{`${t('accessReviews.counts.keep')} ${counts.keep}`}</Tag>
      <Tag color="red">{`${t('accessReviews.counts.revoke')} ${counts.revoke}`}</Tag>
    </Space>
  );
}
