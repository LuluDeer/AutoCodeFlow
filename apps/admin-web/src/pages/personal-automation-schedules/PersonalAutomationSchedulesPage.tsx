/**
 * W14-3 个人自动化调度计划页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取调度计划与规则列表并处理错误。
 * 路由 `/personal-automation-schedules` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import PersonalAutomationSchedulesPanel from './PersonalAutomationSchedulesPanel';

export default function PersonalAutomationSchedulesPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="personal-automation-schedules-page">
      <PageHeader
        title={t('personalAutomationSchedules.title')}
        description={t('personalAutomationSchedules.description')}
      />
      <PersonalAutomationSchedulesPanel />
    </PageCanvas>
  );
}
