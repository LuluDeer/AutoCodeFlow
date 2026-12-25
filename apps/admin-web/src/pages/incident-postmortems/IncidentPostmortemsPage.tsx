/**
 * W16-11 事故复盘页面（薄页面壳）。
 *
 * 路由 `/incident-postmortems`、i18n 单元 `incidentPostmortems` 与导航项由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import IncidentPostmortemsPanel from './IncidentPostmortemsPanel';

export default function IncidentPostmortemsPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="incident-postmortems-page">
      <PageHeader
        title={t('incidentPostmortems.title')}
        description={t('incidentPostmortems.description')}
      />
      <IncidentPostmortemsPanel />
    </PageCanvas>
  );
}
