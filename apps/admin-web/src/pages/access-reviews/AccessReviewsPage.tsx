/**
 * W15-2 授权复核页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部拉取复核活动列表、创建抽屉与详情抽屉。
 * 路由 `/access-reviews`（仅 ADMIN）与 i18n 单元 `accessReviews` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import AccessReviewsPanel from './AccessReviewsPanel';

export default function AccessReviewsPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="access-reviews-page">
      <PageHeader
        title={t('accessReviews.title')}
        description={t('accessReviews.description')}
      />
      <AccessReviewsPanel />
    </PageCanvas>
  );
}
