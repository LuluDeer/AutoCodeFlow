/**
 * W7-9 合规巡检页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/compliance-checks` 数据并处理错误。
 * 路由 `/compliance-checks` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import ComplianceChecksPanel from './ComplianceChecksPanel';

export default function ComplianceChecksPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="compliance-checks-page">
      <PageHeader
        title={t('complianceChecks.title')}
        description={t('complianceChecks.description')}
      />
      <ComplianceChecksPanel />
    </PageCanvas>
  );
}
