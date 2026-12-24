/**
 * W6-8 知识库文档复审页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/kb-doc-reviews` 数据并处理错误。
 * 路由 `/doc-review` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import DocReviewPanel from './DocReviewPanel';

export default function DocReviewPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="doc-review-page">
      <PageHeader title={t('docReview.title')} description={t('docReview.description')} />
      <DocReviewPanel />
    </PageCanvas>
  );
}
