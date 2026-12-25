import { useState } from 'react';
import { Button, Tabs } from 'antd';
import { useTranslation } from 'react-i18next';
import PageHeader from '../../components/PageHeader';
import { PendingApprovalTable } from './components/PendingApprovalTable';
import { RuleManagement } from './components/RuleManagement';
import ApprovalImCardsPanel from '../approval-im/ApprovalImCardsPanel';
import PolicySnapshotDrawer from './PolicySnapshotDrawer';
import ApprovalCosignPanel from './ApprovalCosignPanel';

/**
 * R40-W2 统一审批中心页面（ADMIN-only，路由挂载由 lead 包 `<RequireAdmin>`）。
 *
 * · Tab「统一待办」：跨源 pending 聚合、多选批量批准 / 拒绝、详情抽屉、结果汇总；
 * · Tab「SLA 催办规则」：规则 CRUD 与启停。
 *
 * 鉴权口径全部由后端收口（`ApprovalCenterController` 类级 `@Roles(ADMIN)`）；
 * 本组件不另做角色判断。
 */
export function ApprovalCenterPage() {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState('pending');
  const [policyDrawerOpen, setPolicyDrawerOpen] = useState(false);

  return (
    <div>
      <PageHeader
        title={t('approvalCenter.title')}
        description={t('approvalCenter.subtitle')}
        extra={
          <Button onClick={() => setPolicyDrawerOpen(true)}>
            {t('approvalCenter.policySnapshot.entry')}
          </Button>
        }
      />
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'pending',
            label: t('approvalCenter.tab.pending'),
            children: <PendingApprovalTable />,
          },
          {
            key: 'rules',
            label: t('approvalCenter.tab.rules'),
            children: <RuleManagement />,
          },
          {
            key: 'imCards',
            label: t('approvalIm.title'),
            children: <ApprovalImCardsPanel />,
          },
          {
            key: 'cosign',
            label: t('approvalCosign.panel.title'),
            children: <ApprovalCosignPanel />,
          },
        ]}
      />
      <PolicySnapshotDrawer
        open={policyDrawerOpen}
        onClose={() => setPolicyDrawerOpen(false)}
      />
    </div>
  );
}
