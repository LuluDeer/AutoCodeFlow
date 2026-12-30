import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Table,
  Button,
  Segmented,
  Space,
  Tag,
  Input,
  Select,
  Empty,
  Tooltip,
} from 'antd';
import {
  PlusOutlined,
  ReloadOutlined,
  EyeOutlined,
  LockOutlined,
  SearchOutlined,
  TeamOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { message } from '../utils/toast';
import { confirmDanger } from '../utils/confirmDanger';
import { employeesApi, type Employee, type EmployeeStatus } from '../api/employees';
import { showApiError, isFormValidationError } from '../utils/error';
import { formatRelativeTime } from '../utils/timeFormat';
import { useRaceGuard } from '../utils/raceGuard';
import { listQueryKey } from '../lib/list-scroll-anchor';
import { useEmployeeListFocusFallback } from './employee-list/useEmployeeListFocusFallback';
import { useEmployeeListScrollAnchor } from './employee-list/useEmployeeListScrollAnchor';
import { useEmployeeRowKeyboardNav } from './employee-list/useEmployeeRowKeyboardNav';
import { useProjectFilter } from '../hooks/useProjectFilter';
import { isAdminUser, useAuthStore } from '../store/auth';
import PageHeader from '../components/PageHeader';
import PageSkeleton, { shouldShowPageSkeleton } from '../components/PageSkeleton';
import StateError from '../components/StateError';
import CreateEmployeeModal, { type CreateEmployeeValues } from './employee-list/CreateEmployeeModal';
import OnboardEmployeeDrawer from './employee-list/OnboardEmployeeDrawer';
import EmployeeGrantRequestsEntry from '../components/employee-list/EmployeeGrantRequestsEntry';
// S3（R8）：<1440 收掉低优先列；≥1440 全列恢复。
import { LIST_TABLE_NARROW_HIDDEN_KEYS, useListTableCompact, useListTableNarrow } from './task-list/useListTableCompact';
// MOBILE-CARD-01 / AR-381-04：≤768px 表格 → 卡片列表（结构级降级，CSS 做不到）
import { useIsMobile } from '../hooks/useIsMobile';
import EmployeeMobileList from './employee-list/EmployeeMobileList';
const EmployeeRoiScorecardPanel = lazy(() => import('./employees/EmployeeRoiScorecardPanel'));
const EmployeeSkillMatrixDrawer = lazy(
  () => import('../components/employee/EmployeeSkillMatrixDrawer'),
);
import '../i18n';
import '../styles/resource-pages-v5.css';
import '../styles/viewport-pages-r13.css';
import './employee-list/employee-list.css';
import '../styles/employee-list-row-keyboard.css';

const STATUS_COLORS: Record<EmployeeStatus, string> = {
  draft: 'default',
  published: 'green',
  archived: 'default',
};

function buildEmployeeColumns(
  t: ReturnType<typeof useTranslation>['t'],
  nav: ReturnType<typeof useNavigate>,
  onArchive: (employee: Employee) => void,
  compact: boolean,
) {
  return [
    {
      title: t('empList.col.name'),
      dataIndex: 'name',
      key: 'name',
      width: 260,
      render: (name: string, record: Employee) => (
        <div className="employee-identity">
          <Link to={`/employees/${record.id}`} title={name}>{name}</Link>
          {compact && record.title && <span title={record.title}>{record.title}</span>}
        </div>
      ),
    },
    {
      title: t('empList.col.title'),
      dataIndex: 'title',
      key: 'title',
      width: 160,
      render: (title?: string | null) => (
        <span className="employee-role" title={title || undefined}>{title || '—'}</span>
      ),
    },
    {
      title: t('empList.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (status: EmployeeStatus) => (
        <Tag color={STATUS_COLORS[status] || 'default'}>{t(`empList.status.${status}`)}</Tag>
      ),
    },
    {
      title: t('empList.col.currentVersion'),
      key: 'currentVersion',
      width: 120,
      render: (_: unknown, record: Employee) =>
        record.currentVersion
          ? <Tag>{`v${record.currentVersion.version}`}</Tag>
          : <span style={{ color: 'var(--chart-axis-text)' }}>{t('empList.currentVersion.none')}</span>,
    },
    {
      title: t('empList.col.updatedAt'),
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      width: 130,
      render: (value: string) => formatRelativeTime(value, t),
    },
    {
      title: t('empList.col.actions'),
      key: 'actions',
      width: 200,
      fixed: 'right' as const,
      render: (_: unknown, record: Employee) => (
        <Space>
          <Button
            type="link"
            size="small"
            icon={<EyeOutlined />}
            onClick={() => nav(`/employees/${record.id}`)}
          >
            {t('empList.action.detail')}
          </Button>
          <Tooltip title={record.status === 'archived' ? t('empList.archive.alreadyArchived') : undefined}>
            <span>
              <Button
                type="link"
                size="small"
                danger
                disabled={record.status === 'archived'}
                icon={<LockOutlined />}
                onClick={() => onArchive(record)}
              >
                {t('empList.action.archive')}
              </Button>
            </span>
          </Tooltip>
        </Space>
      ),
    },
  ];
}

/** 列表页：数字员工实体清单（名称 / 岗位 / 状态 / 当前版本 / 更新时间）。 */
export default function EmployeeListPage() {
  const nav = useNavigate();
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const isAdmin = isAdminUser(useAuthStore((s) => s.user));
  const [viewMode, setViewMode] = useState<'list' | 'roi'>('list');
  const [skillMatrixOpen, setSkillMatrixOpen] = useState(false);
  const { backendProjectId } = useProjectFilter();
  const raceGuard = useRaceGuard();
  // S3（R8）：1024 内容宽 762，六列 980 会内部横滚 218px。
  // <1440 只保留名称/状态/更新时间/操作；岗位/当前版本收进紧凑模式，≥1440 全部恢复。
  const isCompactTable = useListTableCompact();
  // AR-381-06：<1024 第二档——820 内容宽 698，再收「更新时间」（700→570）。
  const isNarrowTable = useListTableNarrow();
  const isMobile = useIsMobile();

  const [rows, setRows] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [onboardOpen, setOnboardOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState<EmployeeStatus | undefined>();
  const [listPagination, setListPagination] = useState({ current: 1, pageSize: 10 });

  const fetchList = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    try {
      const envelope = await employeesApi.list({
        projectId: backendProjectId, status: statusFilter, page: 1, pageSize: 100,
      });
      if (!raceGuard.isLatest(seq)) return;
      setRows(envelope.items ?? []);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      setLoadError(err);
      showApiError(err, t('empList.loadFail'));
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raceGuard, backendProjectId, statusFilter]);

  useEffect(() => { void fetchList(); }, [fetchList]);

  const refreshAfterMutation = useCallback(() => {
    void fetchList();
  }, [fetchList]);

  const query = searchText.trim().toLowerCase();
  const hasFilters = Boolean(query || statusFilter);
  const clearFilters = () => {
    setSearchText('');
    setStatusFilter(undefined);
  };
  const filtered = useMemo(() => rows.filter((e) => {
    const matchSearch = !query
      || e.name.toLowerCase().includes(query)
      || (e.title?.toLowerCase().includes(query) ?? false);
    const matchStatus = !statusFilter || e.status === statusFilter;
    return matchSearch && matchStatus;
  }), [rows, query, statusFilter]);

  // R105-S1: remember scroll anchor per query fingerprint; filter/sort/page changes invalidate it.
  const anchorQueryKey = useMemo(() => listQueryKey({ scopeKey: 'employee-list',
    filterKey: JSON.stringify([query, statusFilter ?? '', backendProjectId ?? '']),
    sortKey: 'default', page: listPagination.current, pageSize: listPagination.pageSize, version: 1,
  }), [query, statusFilter, backendProjectId, listPagination.current, listPagination.pageSize]);
  const { tableBodyRef, captureAnchor } = useEmployeeListScrollAnchor({
    queryKey: anchorQueryKey, enabled: !loading && filtered.length > 0,
  });
  const scheduleFocusFallback = useEmployeeListFocusFallback(filtered, tableBodyRef);
  // R107-U2：行 roving tabindex + 键盘选择（逻辑在 useEmployeeRowKeyboardNav）。
  const rowKeyboardProps = useEmployeeRowKeyboardNav({ rowIds: filtered.map((r) => r.id) });

  const statusLabel = useCallback((status: EmployeeStatus): string =>
    t(`empList.status.${status}`), [t]);

  const handleCreate = async (values: CreateEmployeeValues) => {
    setSaving(true);
    try {
      await employeesApi.create({
        name: values.name,
        ...(values.title?.trim() ? { title: values.title.trim() } : {}),
        ...(values.avatar?.trim() ? { avatar: values.avatar.trim() } : {}),
        ...(backendProjectId ? { projectId: backendProjectId } : {}),
      });
      message.success(t('empList.created'));
      setModalOpen(false);
      refreshAfterMutation();
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, t('empList.createFail'));
    } finally {
      setSaving(false);
    }
  };

  const handleArchive = useCallback((employee: Employee) => {
    void confirmDanger({
      title: t('empList.archive.confirm'),
      content: t('empList.archive.confirmDesc'),
      confirmText: t('empList.archive.ok'),
      cancelText: t('empList.archive.cancel'),
    }).then(async (confirmed) => {
      if (!confirmed) return;
        try {
          await employeesApi.archive(employee.id);
          message.success(t('empList.archiveDone'));
          scheduleFocusFallback(filtered.length, filtered.findIndex((r) => r.id === employee.id));
          refreshAfterMutation();
        } catch (err: unknown) {
          showApiError(err, t('empList.archiveFail'));
        }
    });
  }, [t, refreshAfterMutation, filtered, scheduleFocusFallback]);

  const columns = useMemo(
    () => buildEmployeeColumns(t, nav, handleArchive, isCompactTable),
    [t, nav, handleArchive, isCompactTable],
  );

  // S3（R8）：紧凑模式过滤岗位/当前版本两个低优先列（700px < 762 内容宽）。
  const tableColumns = useMemo(() => {
    if (!isCompactTable) return columns;
    const compactHiddenKeys = new Set([
      'title', 'currentVersion',
      ...(isNarrowTable ? LIST_TABLE_NARROW_HIDDEN_KEYS.employees : []),
    ]);
    return columns.filter((c) => !compactHiddenKeys.has(String(c.key)));
  }, [columns, isCompactTable, isNarrowTable]);

  const showSkeleton = shouldShowPageSkeleton(loading, loadError, rows.length);
  const matrixLabel = isEn ? 'Skill Matrix & Handover' : '技能矩阵与交接';
  const listFailed = viewMode === 'list' && loadError !== null && !loading;
  const emptyState = (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={hasFilters ? t('empList.empty.noMatch') : t('empList.empty.none')}
    >
      {hasFilters ? (
        <Button onClick={clearFilters}>{t('common.clearFilters')}</Button>
      ) : (
        <Button type="primary" onClick={() => setModalOpen(true)}>
          {t('empList.empty.createFirst')}
        </Button>
      )}
    </Empty>
  );

  return (
    <div className="cx-page cx-list-page cx-res-page employee-list-page">
      <PageHeader
        title={t('empList.title')}
        description={t('empList.description')}
        extra={
          <>
            <EmployeeGrantRequestsEntry />
            <Button
              icon={<TeamOutlined aria-hidden />}
              title={matrixLabel}
              aria-label={matrixLabel}
              data-testid="employee-list-skill-matrix-btn"
              onClick={() => setSkillMatrixOpen(true)}
            >
              {!isMobile && matrixLabel}
            </Button>
            {viewMode === 'list' && (
              <Button
                icon={<ReloadOutlined aria-hidden />}
                title={t('empList.refresh')}
                aria-label={t('empList.refresh')}
                onClick={refreshAfterMutation}
                loading={loading}
              />
            )}
            <Button
              icon={<ThunderboltOutlined aria-hidden />}
              title={t('empList.onboard.button')}
              aria-label={t('empList.onboard.button')}
              data-testid="employee-list-onboard-btn"
              onClick={() => setOnboardOpen(true)}
            >
              {!isMobile && t('empList.onboard.button')}
            </Button>
            <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={() => setModalOpen(true)}>
              {t('empList.create')}
            </Button>
          </>
        }
      />

      <section className="cx-card cx-res-panel">
        {/* 视图切换始终可用；读失败时不再渲染无效的筛选和空表。 */}
        <div className="cx-card-head cx-card-head--toolbar">
          <div className="cx-card-tools employee-tools">
            <Segmented<'list' | 'roi'>
              value={viewMode}
              onChange={setViewMode}
              data-testid="employee-list-view-switch"
              options={[
                { value: 'list', label: isEn ? 'Employees' : '员工清单' },
                { value: 'roi', label: isEn ? 'ROI Scorecard' : 'ROI 效能记分卡' },
              ]}
            />
            {viewMode === 'list' && !listFailed && (
              <div className="employee-filters">
                <Input
                  aria-label={t('empList.searchPlaceholder')}
                  placeholder={t('empList.searchPlaceholder')}
                  prefix={<SearchOutlined />}
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  allowClear
                />
                <Select
                  aria-label={t('empList.statusFilter')}
                  placeholder={t('empList.statusFilter')}
                  allowClear
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={([
                    { value: 'draft', label: t('empList.status.draft') },
                    { value: 'published', label: t('empList.status.published') },
                    { value: 'archived', label: t('empList.status.archived') },
                  ] as const)}
                />
              </div>
            )}
          </div>
        </div>

        {viewMode === 'roi' ? (
          <div className="cx-card-body">
            <Suspense fallback={<PageSkeleton variant="cards" rows={4} />}>
              <EmployeeRoiScorecardPanel />
            </Suspense>
          </div>
        ) : listFailed ? (
          <StateError error={loadError} onRetry={fetchList} style={{ marginBottom: 16 }} />
        ) : (
          <div className="cx-card-body cx-card-body--table" ref={tableBodyRef} onClickCapture={captureAnchor} tabIndex={-1}>
            {isMobile ? (
              <EmployeeMobileList
                rows={filtered}
                loading={loading}
                error={loadError}
                emptyState={emptyState}
                statusLabel={statusLabel}
                onOpen={(id) => nav(`/employees/${id}`)}
                onArchive={handleArchive}
              />
            ) : (
              <Table
                rootClassName="cx-table-scroll"
                columns={tableColumns}
                dataSource={filtered}
                rowKey="id"
                onRow={rowKeyboardProps}
                loading={loading}
                scroll={{ x: isNarrowTable ? 570 : isCompactTable ? 700 : 980 }}
                pagination={{ showSizeChanger: true, showTotal: (n) => t('empList.total', { count: n }),
                  current: listPagination.current, pageSize: listPagination.pageSize,
                  onChange: (current, pageSize) => setListPagination({ current, pageSize }) }}
                locale={{ emptyText: showSkeleton ? <PageSkeleton variant="table" /> : emptyState }}
              />
            )}
          </div>
        )}
      </section>

      <CreateEmployeeModal
        open={modalOpen}
        saving={saving}
        onOk={handleCreate}
        onCancel={() => setModalOpen(false)}
      />
      <OnboardEmployeeDrawer
        open={onboardOpen}
        projectId={backendProjectId}
        onClose={() => setOnboardOpen(false)}
        onCreated={(employeeId) => nav(`/employees/${employeeId}`)}
      />
      {skillMatrixOpen ? (
        <Suspense fallback={null}>
          <EmployeeSkillMatrixDrawer
            open
            canManage={isAdmin}
            onClose={() => setSkillMatrixOpen(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
