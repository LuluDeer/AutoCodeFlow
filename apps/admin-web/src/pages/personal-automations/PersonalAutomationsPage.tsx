/**
 * W7-10 个人自动化规则页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/personal-automations` 数据并处理错误。
 * 路由 `/personal-automations` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import PersonalAutomationsPanel from './PersonalAutomationsPanel';

export default function PersonalAutomationsPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="personal-automations-page">
      <PageHeader
        title={t('personalAutomations.title')}
        description={t('personalAutomations.description')}
      />
      <PersonalAutomationsPanel />
    </PageCanvas>
  );
}
