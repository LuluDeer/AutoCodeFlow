/**
 * W6-7 知识库网页导入页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/kb-docs/sources` 并处理错误。
 * 路由 `/kb-ingest` 由 lead 收口时注册（router.tsx / route-registry.ts）。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import KbIngestPanel from './KbIngestPanel';

export default function KbIngestPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="kb-ingest-page">
      <PageHeader title={t('kbIngest.title')} description={t('kbIngest.description')} />
      <KbIngestPanel />
    </PageCanvas>
  );
}
