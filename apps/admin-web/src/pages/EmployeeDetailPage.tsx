/**
 * P3-UI：员工详情页在既有 Tab 上新增「工作项」「组织」两个只读面板。
 * 组装逻辑集中在 EmployeeDetailPage 函数体（304 行）；拆分会改变既有深链与
 * Tab 状态语义，属独立重构任务。
 * ALLOW: P3-UI 两个只读 Tab 的组装集中在 304 行，拆分属独立重构任务
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Dropdown, Empty, Tabs } from 'antd';
import {
  AppstoreOutlined,
  ArrowLeftOutlined,
  CalendarOutlined,
  MessageOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { message } from '../utils/toast';
import { confirmDanger } from '../utils/confirmDanger';
import {
  employeesApi,
  type Employee,
  type EmployeeVersion,
  type UpdateVersionPayload,
} from '../api/employees';
import { capabilitiesApi, type Capability } from '../api/capabilities';
import {
  isFormValidationError,
  isNotFoundError,
  showApiError,
} from '../utils/error';
import { useRaceGuard } from '../utils/raceGuard';
import { useIsMobile } from '../hooks/useIsMobile';
import { employeeWorkbenchHash } from '../routes/workbench-employee-link';
import PageHeader from '../components/PageHeader';
import PageSkeleton from '../components/PageSkeleton';
import StateError from '../components/StateError';
import { type EmployeeInfoValues } from './employee-detail/EmployeeInfoForm';
import EmployeeDecisionBadge from './employee-detail/EmployeeDecisionBadge';
import {
  EmployeeAuditTab,
  EmployeeGrantsTab,
  EmployeeOverviewTab,
  EmployeeUsageTab,
} from './employee-detail/EmployeeDetailTabPanels';
import EmployeeWorkItemsTab from './employee-detail/EmployeeWorkItemsTab';
import EmployeeOrgTab from './employee-detail/EmployeeOrgTab';
import EmployeeRoleMemoriesPanel from './employee-detail/EmployeeRoleMemoriesPanel';
import EmployeeSessionArchivesPanel from './employee-detail/EmployeeSessionArchivesPanel';
import EmployeeLifecyclePanel from './employee-detail/EmployeeLifecyclePanel';
import EmployeeReactivateAction from './employee-detail/EmployeeReactivateAction';
import { isAdminUser, useAuthStore } from '../store/auth';
import { EmployeeEnvBindingsPanel } from './employees/EmployeeEnvBindingsPanel';
const EmployeePreflightDrawer = lazy(() => import('./employees/EmployeePreflightDrawer'));
const EmployeeEvolutionProposalsPanel = lazy(
  () => import('../components/employee/EmployeeEvolutionProposalsPanel'),
);
const EmployeeShadowRunPanel = lazy(
  () => import('../components/employee/EmployeeShadowRunPanel'),
);
const CapabilityGapRadarPanel = lazy(
  () => import('../components/employee/CapabilityGapRadarPanel'),
);
const EmployeeActivityReplayPanel = lazy(
  () => import('../components/employee/EmployeeActivityReplayPanel'),
);
const EmployeeSkillMatrixDrawer = lazy(
  () => import('../components/employee/EmployeeSkillMatrixDrawer'),
);
import '../i18n';
import '../styles/resource-pages-v5.css';
import '../styles/detail-pages-v5.css';
import './employee-detail/employee-detail.css';


/**
 * S4：员工详情按用户任务收敛为 Tab（概览 / 授权与权限 / 工作项 / 组织 /
 * 运行与使用 / 审计与记忆 / 岗位共享记忆 / 会话归档）。只读面板各自在面板内取数。
 * Tab 状态写进 URL `?tab=`，与 settings/index.tsx、ExecutionDetailPage 同源；
 * 非法值回退默认概览，刷新/深链/前进后退均保留。
 */
const EMP_DETAIL_TAB_DEFAULT = 'overview';
const EMP_DETAIL_TABS = [
  'overview',
  'grants',
  'envBindings',
  'workItems',
  'org',
  'usage',
  'audit',
  'roleMemories',
  'archives',
  'evolution',
  'shadowCanary',
  'gapRadar',
  'activityReplay',
] as const;
type EmployeeDetailTabKey = (typeof EMP_DETAIL_TABS)[number];

function normalizeEmployeeDetailTab(raw: string | null): EmployeeDetailTabKey {
  return (EMP_DETAIL_TABS as readonly string[]).includes(raw || '')
    ? (raw as EmployeeDetailTabKey)
    : EMP_DETAIL_TAB_DEFAULT;
}

/** 员工详情：URL 中的 tab 对应各业务面板。 */
export default function EmployeeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const { t, i18n } = useTranslation();
  const isMobile = useIsMobile();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);
  const raceGuard = useRaceGuard();
  // 版本请求独立守卫：与员工本体请求分开编号，避免「保存/重试」互相作废。
  const versionsRaceGuard = useRaceGuard();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = normalizeEmployeeDetailTab(searchParams.get('tab'));

  const [employee, setEmployee] = useState<Employee | null>(null);
  const [versions, setVersions] = useState<EmployeeVersion[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  // R10-05：版本列表独立错误/加载态——版本失败只落在概览面板内，不再冒充「整页加载失败」。
  const [versionsError, setVersionsError] = useState<unknown>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);

  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const [capabilitiesLoadError, setCapabilitiesLoadError] = useState<unknown>(null);

  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [infoSaving, setInfoSaving] = useState(false);
  const [versionSaving, setVersionSaving] = useState(false);
  const [versionCreating, setVersionCreating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [skillMatrixOpen, setSkillMatrixOpen] = useState(false);

  const fetchEmployee = useCallback(async () => {
    if (!id) return;
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    setNotFound(false);
    try {
      const employee = await employeesApi.get(id);
      if (!raceGuard.isLatest(seq)) return;
      setEmployee(employee);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      if (isNotFoundError(err)) {
        setNotFound(true);
      } else {
        setLoadError(err);
        showApiError(err, t('empDetail.loadFail'));
      }
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, raceGuard]);

  const fetchVersions = useCallback(async () => {
    if (!id) return;
    const seq = versionsRaceGuard.next();
    setVersionsLoading(true);
    setVersionsError(null);
    try {
      const rows = await employeesApi.listVersions(id);
      if (!versionsRaceGuard.isLatest(seq)) return;
      setVersions(rows ?? []);
    } catch (err: unknown) {
      if (!versionsRaceGuard.isLatest(seq)) return;
      setVersionsError(err);
    } finally {
      if (versionsRaceGuard.isLatest(seq)) setVersionsLoading(false);
    }
  }, [id, versionsRaceGuard]);

  const fetchCapabilities = useCallback(async () => {
    try {
      const rows = await capabilitiesApi.list();
      setCapabilities(rows ?? []);
      setCapabilitiesLoadError(null);
    } catch (err: unknown) {
      setCapabilitiesLoadError(err);
    }
  }, []);

  useEffect(() => {
    void fetchEmployee();
    void fetchVersions();
    void fetchCapabilities();
  }, [fetchEmployee, fetchVersions, fetchCapabilities]);

  const refreshAfterMutation = useCallback(() => {
    void fetchEmployee();
    void fetchVersions();
  }, [fetchEmployee, fetchVersions]);

  // 防御性倒序：契约要求版本列表倒序，页面侧按 version 降序兜底（同 VersionList 口径）。
  const sortedVersions = useMemo(
    () => [...versions].sort((a, b) => b.version - a.version),
    [versions],
  );

  const shadowVersionOptions = useMemo(
    () =>
      sortedVersions.map((v) => ({
        id: v.id,
        version: v.version,
        status: v.status,
        changelog: v.changelog ?? null,
      })),
    [sortedVersions],
  );

  const selectedVersion = useMemo(() => {
    if (selectedVersionId) {
      const match = versions.find((v) => v.id === selectedVersionId);
      if (match) return match;
    }
    const currentId = employee?.currentVersion?.id ?? employee?.currentVersionId;
    if (currentId) {
      const current = versions.find((v) => v.id === currentId);
      if (current) return current;
    }
    return sortedVersions[0] ?? null;
  }, [selectedVersionId, versions, sortedVersions, employee]);

  const archived = employee?.status === 'archived';

  const handleInfoSave = async (values: EmployeeInfoValues) => {
    if (!employee) return;
    setInfoSaving(true);
    try {
      await employeesApi.update(employee.id, {
        name: values.name,
        ...(values.title?.trim() ? { title: values.title.trim() } : {}),
        ...(values.avatar?.trim() ? { avatar: values.avatar.trim() } : {}),
      });
      message.success(t('empDetail.info.saved'));
      refreshAfterMutation();
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, t('empDetail.info.saveFail'));
    } finally {
      setInfoSaving(false);
    }
  };

  const handleCreateVersion = async () => {
    if (!employee || versionCreating) return;
    setVersionCreating(true);
    try {
      const created = await employeesApi.createVersion(employee.id);
      message.success(t('empDetail.version.createDone'));
      setSelectedVersionId(created.id);
      refreshAfterMutation();
    } catch (err: unknown) {
      showApiError(err, t('empDetail.version.createFail'));
    } finally {
      setVersionCreating(false);
    }
  };

  const handleVersionSave = async (payload: UpdateVersionPayload) => {
    if (!employee || !selectedVersion) return;
    setVersionSaving(true);
    try {
      await employeesApi.updateVersion(employee.id, selectedVersion.id, payload);
      message.success(t('empDetail.editor.saved'));
      refreshAfterMutation();
    } catch (err: unknown) {
      showApiError(err, t('empDetail.editor.saveFail'));
    } finally {
      setVersionSaving(false);
    }
  };

  const doPublish = async (version: EmployeeVersion) => {
    if (!employee) return;
    setPublishing(true);
    try {
      await employeesApi.publishVersion(employee.id, version.id);
      message.success(t('empDetail.publishDone'));
      refreshAfterMutation();
    } catch (err: unknown) {
      showApiError(err, t('empDetail.publishFail'));
    } finally {
      setPublishing(false);
    }
  };

  const handlePublishClick = async (version: EmployeeVersion) => {
    // 二次确认：点「发布」只弹窗，不发请求；确认后才调 publish 端点。
    const ok = await confirmDanger({
      title: t('empDetail.publish.confirmTitle'),
      content: t('empDetail.publish.confirmDesc'),
      confirmText: t('empDetail.publish.ok'),
      cancelText: t('empDetail.publish.cancel'),
      danger: true,
    });
    if (!ok) return;
    await doPublish(version);
  };

  /** S4：Tab 切换只改 `tab` 键，保留 project 等全局查询参数。 */
  const handleTabChange = (key: string) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('tab', normalizeEmployeeDetailTab(key));
      return next;
    }, { replace: true });
  };

  const tabItems = [
    {
      key: 'overview',
      label: t('empDetail.tab.overview'),
      children: (
        <>
          <EmployeeOverviewTab
            employee={employee}
            infoSaving={infoSaving}
            archived={archived}
            onInfoSave={handleInfoSave}
            versions={sortedVersions}
            loading={versionsLoading}
            loadError={versionsError}
            selectedVersion={selectedVersion}
            onSelectVersion={setSelectedVersionId}
            onCreateVersion={handleCreateVersion}
            onRetry={() => void fetchVersions()}
            capabilities={capabilities}
            capabilitiesLoadError={capabilitiesLoadError}
            versionSaving={versionSaving}
            versionCreating={versionCreating}
            publishing={publishing}
            onVersionSave={handleVersionSave}
            onPublish={handlePublishClick}
          />
          {id && <EmployeeLifecyclePanel employeeId={id} employee={employee} />}
        </>
      ),
    },
    {
      key: 'grants',
      label: t('empDetail.tab.grants'),
      children: id ? (
        <EmployeeGrantsTab
          employeeId={id}
          capabilities={capabilities}
          capabilitiesLoadError={capabilitiesLoadError}
          onOpenFullAudit={() => handleTabChange('audit')}
        />
      ) : null,
    },
    {
      key: 'envBindings',
      label: isEn ? 'Env & Credential Bindings' : '环境变量与凭据绑定',
      children:
        id && activeTab === 'envBindings' ? (
          <EmployeeEnvBindingsPanel
            key={`env-bindings-${id}`}
            employeeId={employee?.id ?? id}
            readOnly={archived}
          />
        ) : null,
    },
    {
      key: 'workItems',
      label: t('empDetail.tab.workItems'),
      children: id ? <EmployeeWorkItemsTab key={id} employeeId={id} /> : null,
    },
    {
      key: 'org',
      label: t('empDetail.tab.org'),
      children: id ? (
        <EmployeeOrgTab
          key={id}
          employeeId={id}
          managerId={employee ? employee.managerId ?? null : undefined}
        />
      ) : null,
    },
    {
      key: 'usage',
      label: t('empDetail.tab.usage'),
      children: id ? <EmployeeUsageTab employeeId={id} /> : null,
    },
    {
      key: 'audit',
      label: t('empDetail.tab.audit'),
      children: id ? <EmployeeAuditTab employeeId={id} /> : null,
    },
    {
      key: 'roleMemories',
      label: t('empDetail.tab.roleMemories'),
      children: id ? (
        <EmployeeRoleMemoriesPanel key={`role-memories-${id}`} employeeId={id} />
      ) : null,
    },
    {
      key: 'archives',
      label: t('empDetail.tab.archives'),
      children: id ? (
        <EmployeeSessionArchivesPanel key={`archives-${id}`} employeeId={id} />
      ) : null,
    },
    {
      key: 'evolution',
      label: isEn ? 'Self-Evolution' : '自进化提案',
      children: employee ? (
        <Suspense fallback={<PageSkeleton />}>
          <EmployeeEvolutionProposalsPanel
            key={`evolution-${employee.id}`}
            employeeId={employee.id}
            archived={archived}
            onStaged={refreshAfterMutation}
          />
        </Suspense>
      ) : null,
    },
    {
      key: 'shadowCanary',
      label: isEn ? 'Shadow Canary' : '影子灰度',
      children:
        employee && activeTab === 'shadowCanary' ? (
          <Suspense fallback={<PageSkeleton />}>
            <EmployeeShadowRunPanel
              key={`shadow-canary-${employee.id}`}
              employeeId={employee.id}
              versions={shadowVersionOptions}
              canManage={isAdmin && !archived}
              onPromoted={refreshAfterMutation}
            />
          </Suspense>
        ) : null,
    },
    {
      key: 'gapRadar',
      label: isEn ? 'Gap Radar' : '能力缺口雷达',
      children:
        employee && activeTab === 'gapRadar' ? (
          <Suspense fallback={<PageSkeleton />}>
            <CapabilityGapRadarPanel
              key={`gap-radar-${employee.id}`}
              employeeId={employee.id}
              canManage={isAdmin && !archived}
            />
          </Suspense>
        ) : null,
    },
    {
      key: 'activityReplay',
      label: isEn ? 'Activity Replay' : '活动时间轴回放',
      children:
        employee && activeTab === 'activityReplay' ? (
          <Suspense fallback={<PageSkeleton />}>
            <EmployeeActivityReplayPanel
              key={`activity-replay-${employee.id}`}
              employeeId={employee.id}
              employeeName={employee.name}
            />
          </Suspense>
        ) : null,
    },
  ];

  const sectionLabel = t('empDetail.allSections');
  if (notFound) {
    return (
      <div className="cx-page">
        <Empty description={t('empDetail.notFound')}>
          <Button onClick={() => nav('/employees')}>{t('empDetail.back')}</Button>
        </Empty>
      </div>
    );
  }

  if (loading && !employee && !loadError) {
    return (
      <div className="cx-page">
        <PageSkeleton variant="detail" />
      </div>
    );
  }

  return (
    <div className="cx-page cx-res-page cx-emp-detail-page">
      <PageHeader
        title={employee?.name ?? t('empDetail.title')}
        description={employee?.title || undefined}
        breadcrumb={[
          { title: t('nav.employees'), to: '/employees' },
          { title: employee?.name ?? t('empDetail.title') },
        ]}
        extra={
          <>
            <Button
              icon={<ArrowLeftOutlined aria-hidden />}
              aria-label={t('empDetail.back')}
              title={t('empDetail.back')}
              onClick={() => nav('/employees')}
            />
            {id && <EmployeeDecisionBadge employeeId={id} />}
            {id && (
              <EmployeeReactivateAction
                employeeId={id}
                archived={archived}
                onDone={refreshAfterMutation}
              />
            )}
            {id && !archived && (
              <Button
                icon={<SafetyCertificateOutlined />}
                data-testid="employee-preflight-btn"
                onClick={() => setPreflightOpen(true)}
              >
                {isEn ? 'Preflight' : '发布预检'}
              </Button>
            )}
            <Button
              icon={<TeamOutlined />}
              data-testid="employee-detail-skill-matrix-btn"
              onClick={() => setSkillMatrixOpen(true)}
            >
              {isEn ? 'Skill Matrix & Handover' : '技能矩阵与交接'}
            </Button>
            <Button
              icon={<ReloadOutlined aria-hidden />}
              title={t('empDetail.refresh')}
              aria-label={t('empDetail.refresh')}
              onClick={refreshAfterMutation}
              loading={loading}
            />
            {id && (
              // W-5（R79-A）：员工的一天此前只有路由与深链、无任何入口。
              // 用原生 <Link>（可键盘聚焦的真链接），样式在 employee-detail.css。
              <Link
                className="emp-day-entry-link"
                to={`/employee-desk/${encodeURIComponent(employee?.id ?? id)}/day`}
                data-testid="employee-day-entry"
              >
                <CalendarOutlined aria-hidden />
                <span>{t('empDetail.dayEntry')}</span>
              </Link>
            )}
            {id && (
              <Button
                type="primary"
                icon={<MessageOutlined />}
                disabled={archived}
                title={archived ? t('empDetail.archivedNotice') : undefined}
                data-testid="employee-chat-workbench-btn"
                onClick={() => nav(`/workbench${employeeWorkbenchHash(employee?.id ?? id)}`)}
              >
                {isEn ? 'Chat in Workbench' : '在工作台对话'}
              </Button>
            )}
          </>
        }
      />

      {loadError !== null && !loading && (
        <StateError error={loadError} onRetry={refreshAfterMutation} style={{ marginBottom: 16 }} />
      )}

      {archived && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={t('empDetail.archivedNotice')} />
      )}

      <Tabs
        className="emp-detail-tabs"
        more={{ trigger: 'click' }}
        tabBarExtraContent={isMobile && (
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            menu={{
              items: tabItems.map(({ key, label }) => ({ key, label })),
              selectedKeys: [activeTab],
              onClick: ({ key }) => handleTabChange(key),
              className: 'employee-section-menu',
            }}
          >
            <Button
              icon={<AppstoreOutlined aria-hidden />}
              title={sectionLabel}
              aria-label={sectionLabel}
              data-testid="employee-section-switcher"
            />
          </Dropdown>
        )}
        tabBarGutter={20}
        activeKey={activeTab}
        onChange={handleTabChange}
        destroyOnHidden={false}
        items={tabItems}
      />
      {preflightOpen && id ? (
        <Suspense fallback={null}>
          <EmployeePreflightDrawer
            open
            employeeId={employee?.id ?? id}
            employeeName={employee?.name}
            versionId={selectedVersionId ?? undefined}
            onClose={() => setPreflightOpen(false)}
          />
        </Suspense>
      ) : null}
      {skillMatrixOpen ? (
        <Suspense fallback={null}>
          <EmployeeSkillMatrixDrawer
            open
            canManage={isAdmin}
            initialEmployeeId={employee?.id ?? id}
            onClose={() => setSkillMatrixOpen(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
