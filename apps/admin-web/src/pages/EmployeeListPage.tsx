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
} from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { message } from '../utils/toast';
import { Modal as confirmModal } from '../utils/modal';
import { employeesApi, type Employee, type EmployeeStatus } from '../api/employees';
import { showApiError, isFormValidationError } from '../utils/error';
import { formatRelativeTime } from '../utils/timeFormat';
import { useRaceGuard } from '../utils/raceGuard';
import { useProjectFilter } from '../hooks/useProjectFilter';
import { isAdminUser, useAuthStore } from '../store/auth';
import PageHeader from '../components/PageHeader';
import PageSkeleton, { shouldShowPageSkeleton } from '../components/PageSkeleton';
import StateError from '../components/StateError';
import CreateEmployeeModal, { type CreateEmployeeValues } from './employee-list/CreateEmployeeModal';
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

const STATUS_COLORS: Record<EmployeeStatus, string> = {
  draft: 'default',
  published: 'green',
  archived: 'default',
};

function buildEmployeeColumns(
  t: ReturnType<typeof useTranslation>['t'],
  nav: ReturnType<typeof useNavigate>,
  onArchive: (employee: Employee) => void,
) {
  return [
    {
      title: t('empList.col.name'),
      dataIndex: 'name',
      key: 'name',
      width: 260,
      render: (name: string, record: Employee) => (
        <Link to={`/employees/${record.id}`}>{name}</Link>
      ),
    },
    {
      title: t('empList.col.title'),
      dataIndex: 'title',
      key: 'title',
      width: 160,
      render: (title?: string | null) => title || <span>—</span>,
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
  const [saving, setSaving] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState<EmployeeStatus | undefined>();

  const fetchList = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    try {
      const envelope = await employeesApi.list({
        projectId: backendProjectId,
        status: statusFilter,
        page: 1,
        pageSize: 100,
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

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  const refreshAfterMutation = useCallback(() => {
    void fetchList();
  }, [fetchList]);

  const filtered = useMemo(() => rows.filter((e) => {
    const matchSearch = !searchText
      || e.name.toLowerCase().includes(searchText.toLowerCase())
      || (e.title?.toLowerCase().includes(searchText.toLowerCase()) ?? false);
    const matchStatus = !statusFilter || e.status === statusFilter;
    return matchSearch && matchStatus;
  }), [rows, searchText, statusFilter]);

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
    confirmModal.confirm({
      title: t('empList.archive.confirm'),
      content: t('empList.archive.confirmDesc'),
      okText: t('empList.archive.ok'),
      okButtonProps: { danger: true },
      cancelText: t('empList.archive.cancel'),
      onOk: async () => {
        try {
          await employeesApi.archive(employee.id);
          message.success(t('empList.archiveDone'));
          refreshAfterMutation();
        } catch (err: unknown) {
          showApiError(err, t('empList.archiveFail'));
        }
      },
    });
  }, [t, refreshAfterMutation]);

  const columns = useMemo(
    () => buildEmployeeColumns(t, nav, handleArchive),
    [t, nav, handleArchive],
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

  return (
    <div className="cx-page cx-list-page cx-res-page employee-list-page">
      <PageHeader
        title={t('empList.title')}
        description={t('empList.description')}
        extra={
          <>
            <Segmented<'list' | 'roi'>
              size="small"
              value={viewMode}
              onChange={(val) => setViewMode(val)}
              data-testid="employee-list-view-switch"
              options={[
                { value: 'list', label: isEn ? 'Employees' : '员工清单' },
                { value: 'roi', label: isEn ? 'ROI Scorecard' : 'ROI 效能记分卡' },
              ]}
            />
            <EmployeeGrantRequestsEntry />
            <Button
              icon={<TeamOutlined />}
              data-testid="employee-list-skill-matrix-btn"
              onClick={() => setSkillMatrixOpen(true)}
            >
              {isEn ? 'Skill Matrix & Handover' : '技能矩阵与交接'}
            </Button>
            <Button icon={<ReloadOutlined />} onClick={refreshAfterMutation} loading={loading}>
              {t('empList.refresh')}
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setModalOpen(true)}>
              {t('empList.create')}
            </Button>
          </>
        }
      />

      {viewMode === 'roi' ? (
        <section className="cx-card cx-res-panel" style={{ padding: 16 }}>
          <Suspense fallback={<PageSkeleton variant="cards" rows={4} />}>
            <EmployeeRoiScorecardPanel />
          </Suspense>
        </section>
      ) : null}

      {viewMode === 'list' && loadError !== null && !loading && (
        <StateError error={loadError} onRetry={fetchList} style={{ marginBottom: 16 }} />
      )}

      {/* 读失败时只保留上方 StateError（重试 + 复制）：搜索/状态筛选工具条与空表壳
          再出现在错误块下方，会形成「错误 + 空数据」双重噪声。重试成功后面板自然恢复。 */}
      {viewMode === 'list' && !(loadError !== null && !loading) && (
      <section className="cx-card cx-res-panel">
        {/* 本页卡头没有标题块，只承载搜索 + 状态筛选；--toolbar 变体避免
            `.cx-card-head > div:first-child` 把工具条误当标题块竖排（AW-05）。 */}
        <div className="cx-card-head cx-card-head--toolbar">
          <div className="cx-card-tools">
            <Input
              aria-label={t('empList.searchPlaceholder')}
              placeholder={t('empList.searchPlaceholder')}
              prefix={<SearchOutlined />}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              allowClear
              style={{ width: 220 }}
            />
            <Select
              aria-label={t('empList.statusFilter')}
              placeholder={t('empList.statusFilter')}
              allowClear
              style={{ width: 160 }}
              value={statusFilter}
              onChange={setStatusFilter}
              options={([
                { value: 'draft', label: t('empList.status.draft') },
                { value: 'published', label: t('empList.status.published') },
                { value: 'archived', label: t('empList.status.archived') },
              ] as const)}
            />
          </div>
        </div>

        <div className="cx-card-body cx-card-body--table">
          {isMobile ? (
            <EmployeeMobileList
              rows={filtered}
              loading={loading}
              error={loadError}
              filtered={Boolean(searchText || statusFilter)}
              statusLabel={statusLabel}
              onCreate={() => setModalOpen(true)}
              onOpen={(id) => nav(`/employees/${id}`)}
              onArchive={handleArchive}
            />
          ) : (
          <Table
            rootClassName="cx-table-scroll"
            columns={tableColumns}
            dataSource={filtered}
            rowKey="id"
            loading={loading}
            // S3（R8）：紧凑四列（260+110+130+200=700）在 1024 内容宽内，无内部横滚；
            // ≥1440 仍为修复前的 980（六列全宽）。
            scroll={{ x: isNarrowTable ? 570 : isCompactTable ? 700 : 980 }}
            pagination={{ showSizeChanger: true, showTotal: (n) => t('empList.total', { count: n }) }}
            locale={{
              emptyText: showSkeleton
                ? <PageSkeleton variant="table" />
                : (loadError
                  ? null
                  : (searchText || statusFilter
                    ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('empList.empty.noMatch')} />
                    : (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('empList.empty.none')}>
                        <Button type="primary" onClick={() => setModalOpen(true)}>
                          {t('empList.empty.createFirst')}
                        </Button>
                      </Empty>
                    ))),
            }}
          />
          )}
        </div>
      </section>
      )}

      <CreateEmployeeModal
        open={modalOpen}
        saving={saving}
        onOk={handleCreate}
        onCancel={() => setModalOpen(false)}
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
