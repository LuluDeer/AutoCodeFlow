/**
 * W7-4 数字员工评测集与回归运行页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/agent-evals` 数据并处理错误。
 * 路由 `/agent-evals` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import AgentEvalsPanel from './AgentEvalsPanel';

export default function AgentEvalsPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="agent-evals-page">
      <PageHeader
        title={t('agentEvals.title')}
        description={t('agentEvals.description')}
      />
      <AgentEvalsPanel />
    </PageCanvas>
  );
}
