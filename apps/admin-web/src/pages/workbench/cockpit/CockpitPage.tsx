import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Alert, Button, Select, Segmented, Space, Typography, theme } from 'antd';
import { ApartmentOutlined, AuditOutlined, ProfileOutlined, ReloadOutlined, TeamOutlined } from '@ant-design/icons';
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
const sectionIcons = {
  clones: TeamOutlined,
  decisions: AuditOutlined,
  'work-items': ProfileOutlined,
  org: ApartmentOutlined,
};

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
  const layoutRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);

  // R11-2：验收在 click() 返回后立刻读面板可见性；URL 路由提交是异步的。
  // 用乐观 section 同步渲染面板，URL 追上后即回落，深链/前进后退仍以 URL 为准。
  const [pendingSection, setPendingSection] = useState<CockpitSection | null>(null);
  const section = pendingSection ?? url.section;
  useEffect(() => {
    if (pendingSection === url.section) setPendingSection(null);
  }, [pendingSection, url.section]);
  const selectSection = (value: string) => {
    // 仅在导航已吸顶时回到新分区开头，不打断首屏、筛选或刷新时的阅读位置。
    const layout = layoutRef.current;
    const nav = navRef.current;
    if (value !== section && layout && nav && layout.getBoundingClientRect().top < nav.getBoundingClientRect().top) {
      layout.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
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

  const navLabel = t('workbench.cockpit.nav.label');
  const options = COCKPIT_SECTIONS.map((value) => ({ value, label: sectionLabel(t, value) }));
  const nav = isMobile ? (
    <Select
      className="cockpit-nav-select"
      style={{ width: '100%', minHeight: 'var(--acf-touch-target)' }}
      aria-label={navLabel}
      prefix={t('workbench.cockpit.nav.section')}
      data-testid="cockpit-section-select"
      value={section}
      options={options}
      onChange={selectSection}
    />
  ) : tabs ? (
    <Segmented
      aria-label={navLabel}
      aria-controls="cockpit-panel"
      tabIndex={-1}
      data-testid="cockpit-section-tabs"
      value={section}
      options={options}
      onChange={(value) => selectSection(String(value))}
    />
  ) : (
    options.map(({ value, label }) => {
      const Icon = sectionIcons[value];
      return (
        <Button
          key={value}
          type="text"
          icon={<Icon aria-hidden />}
          data-testid={`cockpit-section-${value}`}
          aria-controls="cockpit-panel"
          aria-current={section === value ? 'page' : undefined}
          onClick={() => selectSection(value)}
        >
          {label}
        </Button>
      );
    })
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
      <header className="cockpit-header">
        <h1 style={{ margin: 0, fontSize: token.fontSizeHeading3 }}>
          {t('workbench.cockpit.title')}
        </h1>
        <Button
          icon={<ReloadOutlined aria-hidden />}
          aria-label={t('workbench.cockpit.refresh')}
          data-testid="cockpit-refresh"
          onClick={refresh}
        >
          {t('workbench.cockpit.refresh')}
        </Button>
        <Text type="secondary">{t('workbench.cockpit.description')}</Text>
      </header>
      <div className="cockpit-layout" ref={layoutRef}>
        <nav
          className="cockpit-nav"
          ref={navRef}
          aria-label={navLabel}
          data-testid={tabs ? undefined : 'cockpit-section-nav'}
        >
          {nav}
        </nav>
        <section className="cockpit-main" id="cockpit-panel" aria-labelledby="cockpit-heading" data-testid="cockpit-main">
          <Space orientation="vertical" size={isMobile ? token.padding : token.paddingLG} style={{ width: '100%' }}>
            <div>
              <h2 id="cockpit-heading" aria-live="polite" style={{ margin: 0, fontSize: token.fontSizeLG }}>
                {sectionLabel(t, section)}
              </h2>
              <Text type="secondary">{sectionDescription(t, section)}</Text>
            </div>
            {panel}
          </Space>
        </section>
      </div>
    </div>
  );
}
