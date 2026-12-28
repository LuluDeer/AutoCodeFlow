/**
 * W16-6 执行器出网策略页面（薄页面壳）。
 *
 * 路由 `/executor-network-policies`（ADMIN 管理面）与 i18n 单元
 * `executorNetworkPolicies` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import ExecutorNetworkPoliciesPanel from './ExecutorNetworkPoliciesPanel';

export default function ExecutorNetworkPoliciesPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="executor-network-policies-page">
      <PageHeader
        title={t('executorNetworkPolicies.title')}
        description={t('executorNetworkPolicies.description')}
      />
      <ExecutorNetworkPoliciesPanel />
    </PageCanvas>
  );
}
