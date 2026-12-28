/**
 * W7-2 知识库采集定时同步页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/kb-ingest-schedules` 数据并
 * 处理错误。路由 `/kb-ingest-schedules` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import KbIngestSchedulesPanel from './KbIngestSchedulesPanel';

export default function KbIngestSchedulesPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="kb-ingest-schedules-page">
      <PageHeader
        title={t('kbIngestSchedules.title')}
        description={t('kbIngestSchedules.description')}
      />
      <KbIngestSchedulesPanel />
    </PageCanvas>
  );
}
