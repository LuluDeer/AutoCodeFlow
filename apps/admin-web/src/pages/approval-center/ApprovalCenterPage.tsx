import { lazy, Suspense, useMemo, useState } from 'react';
import { Button, Tabs } from 'antd';
import { useTranslation } from 'react-i18next';
import ApprovalRiskHighlightCard from '../../components/approvals/ApprovalRiskHighlightCard';
import PageHeader from '../../components/PageHeader';
import PageSkeleton from '../../components/PageSkeleton';
import { isAdminUser, useAuthStore } from '../../store/auth';
import {
  buildApprovalRiskInput,
  pickHighestRiskSelected,
} from './components/approval-risk';
import { PendingApprovalTable } from './components/PendingApprovalTable';
import { RuleManagement } from './components/RuleManagement';
import ApprovalImCardsPanel from '../approval-im/ApprovalImCardsPanel';
import PolicySnapshotDrawer from './PolicySnapshotDrawer';
import ApprovalCosignPanel from './ApprovalCosignPanel';
import type { ApprovalItem } from './types';
import './approval-center.css';

const ApprovalEscalationPanel = lazy(() => import('./ApprovalEscalationPanel'));
const ApprovalAutoPolicyPanel = lazy(() => import('./ApprovalAutoPolicyPanel'));

/**
 * R40-W2 统一审批中心页面（W41 A-2：ADMIN 或持有生效委托的普通用户可进入待办/会签）。
 *
 * · Tab「统一待办」：跨源 pending 聚合、多选批量批准 / 拒绝、详情抽屉、结果汇总；
 * · Tab「SLA 催办规则」/「IM 交互卡片」：仅 ADMIN 可见（后端同样 ADMIN-only）；
 * · Tab「双人复核 / 会签」：ADMIN 或审批相关人 / 生效受托人可见。
 *
 * 决策鉴权口径全部由后端服务层收口（ApprovalCenterService.decideOne）；
 * 本组件只按角色隐藏无权访问的管理端 Tab，避免无谓 403。
 */
export function ApprovalCenterPage() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const isAdmin = isAdminUser(user);
  const [activeTab, setActiveTab] = useState('pending');
  const [policyDrawerOpen, setPolicyDrawerOpen] = useState(false);
  const [selectedPendingItems, setSelectedPendingItems] = useState<ApprovalItem[]>([]);
  const focusedHighRiskItem = useMemo(
    () => pickHighestRiskSelected(selectedPendingItems),
    [selectedPendingItems],
  );

  return (
    <div className="acf-ac-page">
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
        className="acf-ac-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'pending',
            label: t('approvalCenter.tab.pending'),
            children: (
              <>
                {focusedHighRiskItem ? (
                  <ApprovalRiskHighlightCard
                    {...buildApprovalRiskInput(focusedHighRiskItem)}
                    pending={false}
                    style={{ marginBottom: 16 }}
                  />
                ) : null}
                <PendingApprovalTable
                  onSelectedItemsChange={setSelectedPendingItems}
                />
              </>
            ),
          },
          ...(isAdmin
            ? [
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
              ]
            : []),
          {
            key: 'cosign',
            label: t('approvalCosign.panel.title'),
            children: <ApprovalCosignPanel />,
          },
          {
            key: 'escalation',
            label: t('approvalCenter.tab.escalation'),
            children:
              activeTab === 'escalation' ? (
                <Suspense fallback={<PageSkeleton />}>
                  <ApprovalEscalationPanel canManage={isAdmin} />
                </Suspense>
              ) : null,
          },
          {
            key: 'autoPolicy',
            label: t('approvalCenter.tab.autoPolicy'),
            children:
              activeTab === 'autoPolicy' ? (
                <Suspense fallback={<PageSkeleton />}>
                  <ApprovalAutoPolicyPanel canManage={isAdmin} />
                </Suspense>
              ) : null,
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
