import { useState } from 'react';
import { Alert, Button, Select, Segmented, Space, Typography, theme } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { useListTableNarrow } from '../../task-list/useListTableCompact';
import { isAdminUser, useAuthStore } from '../../../store/auth';
import { COCKPIT_SECTIONS } from './types';
import { sectionDescription, sectionLabel } from './utils';
import { useCockpitUrlState } from './useCockpitUrlState';
import ClonesPanel from './ClonesPanel';
import DecisionsPanel from './DecisionsPanel';
import WorkItemsPanel from './WorkItemsPanel';
import OrgPanel from './OrgPanel';

const { Text } = Typography;

/** 工作台驾驶舱：/workbench 的视图状态，不新增一级路由。 */
export default function CockpitPage() {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const narrow = useListTableNarrow();
  const user = useAuthStore((state) => state.user);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((value) => value + 1);
  const url = useCockpitUrlState(refresh);

  if (!isAdminUser(user)) {
    return (
      <div style={{ maxWidth: 1280, margin: '0 auto', padding: token.paddingLG }}>
        <Alert
          type="warning"
          showIcon
          data-testid="cockpit-forbidden"
          title={t('workbench.cockpit.forbidden')}
        />
      </div>
    );
  }

  const nav = narrow ? (
    isMobile ? (
      <Select
        style={{ width: '100%' }}
        aria-label={t('workbench.cockpit.nav.label')}
        data-testid="cockpit-section-select"
        value={url.section}
        options={COCKPIT_SECTIONS.map((section) => ({
          value: section,
          label: sectionLabel(t, section),
        }))}
        onChange={url.setSection}
      />
    ) : (
      <Segmented
        aria-label={t('workbench.cockpit.nav.label')}
        data-testid="cockpit-section-tabs"
        value={url.section}
        options={COCKPIT_SECTIONS.map((section) => ({
          value: section,
          label: sectionLabel(t, section),
        }))}
        onChange={(value) => url.setSection(String(value))}
      />
    )
  ) : (
    <nav
      aria-label={t('workbench.cockpit.nav.label')}
      data-testid="cockpit-section-nav"
      style={{
        width: 200,
        flexShrink: 0,
        borderInlineEnd: `1px solid ${token.colorBorderSecondary}`,
        paddingInlineEnd: token.padding,
      }}
    >
      <Space orientation="vertical" size={4} style={{ width: '100%' }}>
        {COCKPIT_SECTIONS.map((section) => (
          <Button
            key={section}
            type={url.section === section ? 'primary' : 'text'}
            block
            data-testid={`cockpit-section-${section}`}
            aria-current={url.section === section ? 'page' : undefined}
            onClick={() => url.setSection(section)}
          >
            {sectionLabel(t, section)}
          </Button>
        ))}
      </Space>
    </nav>
  );

  const panel = url.section === 'decisions' ? (
    <DecisionsPanel
      employeeId={url.employeeId}
      status={url.decisionStatus}
      kind={url.decisionKind}
      page={url.decisionPage}
      refreshKey={refreshKey}
      onEmployeeChange={(value) => url.setParam('employeeId', value)}
      onStatusChange={(value) => url.setParam('decisionStatus', value)}
      onKindChange={(value) => url.setParam('decisionKind', value)}
      onPageChange={(value) => url.setPage('decisionPage', value)}
    />
  ) : url.section === 'work-items' ? (
    <WorkItemsPanel
      employeeId={url.workEmployeeId}
      cloneId={url.workCloneId}
      state={url.workState}
      businessObjectId={url.workBusinessObjectId}
      page={url.workPage}
      refreshKey={refreshKey}
      onEmployeeChange={(value) => url.setParam('workEmployeeId', value)}
      onCloneChange={(value) => url.setParam('workCloneId', value)}
      onStateChange={(value) => url.setParam('workState', value)}
      onBusinessObjectChange={(value) => url.setParam('workObject', value)}
      onPageChange={(value) => url.setPage('workPage', value)}
    />
  ) : url.section === 'org' ? (
    <OrgPanel
      grade={url.orgGrade}
      status={url.orgStatus}
      query={url.orgQuery}
      refreshKey={refreshKey}
      onGradeChange={(value) => url.setParam('orgGrade', value)}
      onStatusChange={(value) => url.setParam('orgStatus', value)}
      onQueryChange={(value) => url.setParam('orgQuery', value)}
    />
  ) : (
    <ClonesPanel
      employeeId={url.employeeId}
      status={url.cloneStatus}
      ownerQuery={url.cloneOwner}
      refreshKey={refreshKey}
      onEmployeeChange={(value) => url.setParam('employeeId', value)}
      onStatusChange={(value) => url.setParam('cloneStatus', value)}
      onOwnerQueryChange={(value) => url.setParam('cloneOwner', value)}
    />
  );

  return (
    <div style={{ maxWidth: 1280, margin: '0 auto', padding: token.paddingLG }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: token.paddingLG, marginBottom: token.paddingLG }}>
        <Space orientation="vertical" size={4}>
          <h1 style={{ margin: 0, fontSize: token.fontSizeHeading3 }}>
            {t('workbench.cockpit.title')}
          </h1>
          <Text type="secondary">{t('workbench.cockpit.description')}</Text>
        </Space>
        <Button
          icon={<ReloadOutlined aria-hidden />}
          aria-label={t('workbench.cockpit.refresh')}
          data-testid="cockpit-refresh"
          onClick={refresh}
        >
          {t('workbench.cockpit.refresh')}
        </Button>
      </header>
      <div style={{ display: 'flex', gap: token.paddingLG, alignItems: 'flex-start' }}>
        {nav}
        <main style={{ flex: 1, minWidth: 0 }} data-testid="cockpit-main">
          <Space orientation="vertical" size={token.paddingLG} style={{ width: '100%' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: token.fontSizeLG }}>
                {sectionLabel(t, url.section)}
              </h2>
              <Text type="secondary">{sectionDescription(t, url.section)}</Text>
            </div>
            {panel}
          </Space>
        </main>
      </div>
    </div>
  );
}
