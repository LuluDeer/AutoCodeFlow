import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { Alert, Button, Select, Segmented, Space, Typography, theme } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { isAdminUser, useAuthStore } from '../../../store/auth';
import { COCKPIT_SECTIONS, normalizeCockpitSection, type CockpitSection } from './types';
import { sectionDescription, sectionLabel } from './utils';
import { useCockpitTabs } from './useCockpitTabs';
import { useCockpitUrlState } from './useCockpitUrlState';
import ClonesPanel from './ClonesPanel';
import DecisionsPanel from './DecisionsPanel';
import WorkItemsPanel from './WorkItemsPanel';
import OrgPanel from './OrgPanel';
import './cockpit-responsive.css';

const { Text } = Typography;

/** 工作台驾驶舱：/workbench 的视图状态，不新增一级路由。 */
export default function CockpitPage() {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const tabs = useCockpitTabs();
  const user = useAuthStore((state) => state.user);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((value) => value + 1);
  const url = useCockpitUrlState(refresh);

  // R11-2：验收在 click() 返回后立刻读面板可见性；URL 路由提交是异步的。
  // 用乐观 section 同步渲染面板，URL 追上后即回落，深链/前进后退仍以 URL 为准。
  const [pendingSection, setPendingSection] = useState<CockpitSection | null>(null);
  const section = pendingSection ?? url.section;
  useEffect(() => {
    if (pendingSection === url.section) setPendingSection(null);
  }, [pendingSection, url.section]);
  const selectSection = (value: string) => {
    flushSync(() => setPendingSection(normalizeCockpitSection(value)));
    url.setSection(value);
  };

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

  const nav = tabs ? (
    isMobile ? (
      <Select
        className="cockpit-nav-select"
        style={{ width: '100%', minHeight: 'var(--acf-touch-target)' }}
        aria-label={t('workbench.cockpit.nav.label')}
        data-testid="cockpit-section-select"
        value={section}
        options={COCKPIT_SECTIONS.map((section) => ({
          value: section,
          label: sectionLabel(t, section),
        }))}
        onChange={selectSection}
      />
    ) : (
      <Segmented
        aria-label={t('workbench.cockpit.nav.label')}
        data-testid="cockpit-section-tabs"
        value={section}
        options={COCKPIT_SECTIONS.map((section) => ({
          value: section,
          label: sectionLabel(t, section),
        }))}
        onChange={(value) => selectSection(String(value))}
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
        {COCKPIT_SECTIONS.map((item) => (
          <Button
            key={item}
            type={section === item ? 'primary' : 'text'}
            block
            data-testid={`cockpit-section-${item}`}
            aria-current={section === item ? 'page' : undefined}
            onClick={() => selectSection(item)}
          >
            {sectionLabel(t, item)}
          </Button>
        ))}
      </Space>
    </nav>
  );

  const panel = section === 'decisions' ? (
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
  ) : section === 'work-items' ? (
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
  ) : section === 'org' ? (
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
    <div className="cockpit-page" style={{ maxWidth: 1280, margin: '0 auto' }}>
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
      <div className="cockpit-layout">
        {nav}
        <main className="cockpit-main" data-testid="cockpit-main">
          <Space orientation="vertical" size={token.paddingLG} style={{ width: '100%' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: token.fontSizeLG }}>
                {sectionLabel(t, section)}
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
