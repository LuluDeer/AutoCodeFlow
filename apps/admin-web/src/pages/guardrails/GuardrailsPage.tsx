/**
 * W7-3：内容安全护栏页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/guardrails` 数据并处理错误。
 * 路由 `/guardrails`（ADMIN 管理面）由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import GuardrailsPanel from './GuardrailsPanel';

export default function GuardrailsPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="guardrails-page">
      <PageHeader
        title={t('guardrails.title')}
        description={t('guardrails.description')}
      />
      <GuardrailsPanel />
    </PageCanvas>
  );
}
