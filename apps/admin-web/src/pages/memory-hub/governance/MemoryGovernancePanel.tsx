// ALLOW: Wave 44–58 功能与测试集中本文件（MemoryGovernancePanel@L183 函数体 311 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * W4-8 · 记忆治理面板（默认导出）。
 *
 * 组合：概览统计卡片、冲突对合并、治理列表（归档 / 恢复）。
 * 可选 `employeeId` 传入时全部请求按该员工过滤。挂载点由 lead 负责。
 */
import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Button, Card, Progress, Select, Skeleton, Space, Table, Tabs, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import { BookOutlined, HistoryOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { isAdminUser, useAuthStore } from '../../../store/auth';
import { message } from '../../../utils/toast';
import { showApiError } from '../../../utils/error';
import { formatDateTime } from '../../../utils/timeFormat';
import { MemoryPromoteAssetModal } from '../MemoryPromoteAssetModal';
import { memoryGovApi } from './api';
import GovernanceStatsCards from './GovernanceStatsCards';
import ConflictPairs from './ConflictPairs';
import GovernanceMemoryTable from './GovernanceMemoryTable';
import MemoryConsolidationRevisionsDrawer from './MemoryConsolidationRevisionsDrawer';
import { useConsolidationCopy } from './consolidation-copy';
import { statusColor, statusLabelKey } from './labels';
import type {
  ConflictPair,
  GovernanceMemoriesQuery,
  GovernanceMemory,
  GovernanceStats,
  MergeStrategy,
} from './types';

const { Paragraph, Text } = Typography;

const MemoryCrystallizerPanel = lazy(() => import('./MemoryCrystallizerPanel'));

interface MemoryGovernancePanelProps {
  /** 只治理指定员工的记忆（可选）。 */
  employeeId?: string;
}

const DEFAULT_PAGE_SIZE = 20;

interface GovernanceMemoryListProps {
  items: GovernanceMemory[];
  total: number;
  loading: boolean;
  page: number;
  pageSize: number;
  statusFilter: string | undefined;
  isEn: boolean;
  onStatusChange: (value: string | undefined) => void;
  onPageChange: (page: number, pageSize: number) => void;
  onArchive: (id: string) => void;
  onRestore: (id: string) => void;
  onPromote: (memory: GovernanceMemory) => void;
  actingId: string | null;
}

function GovernanceMemoryListWithPromote({
  items,
  total,
  loading,
  page,
  pageSize,
  statusFilter,
  isEn,
  onStatusChange,
  onPageChange,
  onArchive,
  onRestore,
  onPromote,
  actingId,
}: GovernanceMemoryListProps) {
  const { t } = useTranslation();

  const statusOptions = [
    { value: 'active', label: t('memoryGov.status.active') },
    { value: 'superseded', label: t('memoryGov.status.superseded') },
    { value: 'archived', label: t('memoryGov.status.archived') },
    { value: 'pending_review', label: t('memoryGov.status.pendingReview') },
  ];

  const columns: TableProps<GovernanceMemory>['columns'] = [
    {
      title: t('memoryGov.list.colContent'),
      dataIndex: 'content',
      render: (content: string) => (
        <Paragraph ellipsis={{ rows: 2 }} style={{ marginBottom: 0 }}>
          {content}
        </Paragraph>
      ),
    },
    {
      title: t('memoryGov.list.colEmployee'),
      dataIndex: 'employeeId',
      width: 180,
      render: (value: string) => <Text type="secondary">{value}</Text>,
    },
    { title: t('memoryGov.list.colScope'), dataIndex: 'scope', width: 100 },
    {
      title: t('memoryGov.list.colImportance'),
      dataIndex: 'importance',
      width: 120,
      render: (value: number) => (
        <Progress percent={Math.round(value * 100)} size="small" showInfo={false} />
      ),
    },
    {
      title: t('memoryGov.list.colStatus'),
      dataIndex: 'status',
      width: 110,
      render: (status: string) => <Tag color={statusColor(status)}>{t(statusLabelKey(status))}</Tag>,
    },
    {
      title: t('memoryGov.list.colTime'),
      dataIndex: 'createdAt',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('memoryGov.action.merge'),
      key: 'actions',
      width: 260,
      render: (_, record) => {
        const disabled = actingId !== null && actingId !== record.id;
        if (record.status === 'active') {
          return (
            <Space size={4} wrap>
              <Button
                size="small"
                icon={<BookOutlined />}
                disabled={disabled}
                data-testid={`memory-gov-promote-${record.id}`}
                onClick={() => onPromote(record)}
              >
                {isEn ? 'Promote to KB / SOP' : '沉淀为知识库 / SOP 修订'}
              </Button>
              <Button size="small" danger disabled={disabled} onClick={() => onArchive(record.id)}>
                {t('memoryGov.action.archive')}
              </Button>
            </Space>
          );
        }
        if (record.status === 'archived') {
          return (
            <Button size="small" disabled={disabled} onClick={() => onRestore(record.id)}>
              {t('memoryGov.action.restore')}
            </Button>
          );
        }
        return <Text type="secondary">—</Text>;
      },
    },
  ];

  return (
    <Space orientation="vertical" style={{ width: '100%' }} size={12}>
      <Select
        allowClear
        style={{ minWidth: 180 }}
        placeholder={t('memoryGov.list.filterStatus')}
        options={statusOptions}
        value={statusFilter}
        onChange={(value) => onStatusChange(value)}
      />
      <Table<GovernanceMemory>
        rowKey="id"
        columns={columns}
        dataSource={items}
        loading={loading}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          onChange: (nextPage, nextPageSize) => onPageChange(nextPage, nextPageSize),
        }}
      />
    </Space>
  );
}

export default function MemoryGovernancePanel({ employeeId }: MemoryGovernancePanelProps) {
  const { t, i18n } = useTranslation();
  const consolidationCopy = useConsolidationCopy();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const authUser = useAuthStore((s) => s.user);
  const [promoteTarget, setPromoteTarget] = useState<GovernanceMemory | null>(null);
  const [revisionsOpen, setRevisionsOpen] = useState(false);

  const [stats, setStats] = useState<GovernanceStats | null>(null);
  const [pairs, setPairs] = useState<ConflictPair[]>([]);
  const [items, setItems] = useState<GovernanceMemory[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [statusFilter, setStatusFilter] = useState<string | undefined>(undefined);

  const [pendingItems, setPendingItems] = useState<GovernanceMemory[]>([]);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [pendingPage, setPendingPage] = useState(1);
  const [pendingPageSize, setPendingPageSize] = useState(DEFAULT_PAGE_SIZE);

  const [statsLoading, setStatsLoading] = useState(false);
  const [conflictsLoading, setConflictsLoading] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [scoring, setScoring] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);
  const [mergingId, setMergingId] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      const res = await memoryGovApi.stats(employeeId);
      setStats(res);
    } catch (err) {
      showApiError(err);
    } finally {
      setStatsLoading(false);
    }
  }, [employeeId]);

  const loadConflicts = useCallback(async () => {
    setConflictsLoading(true);
    try {
      const res = await memoryGovApi.conflicts({ employeeId });
      setPairs(res.items);
    } catch (err) {
      showApiError(err);
    } finally {
      setConflictsLoading(false);
    }
  }, [employeeId]);

  const loadMemories = useCallback(
    async (query: GovernanceMemoriesQuery) => {
      setListLoading(true);
      try {
        const res = await memoryGovApi.memories(query);
        setItems(res.items);
        setTotal(res.total);
      } catch (err) {
        showApiError(err);
      } finally {
        setListLoading(false);
      }
    },
    [],
  );

  const loadPending = useCallback(
    async (query: GovernanceMemoriesQuery) => {
      setPendingLoading(true);
      try {
        const res = await memoryGovApi.pending(query);
        setPendingItems(res.items);
        setPendingTotal(res.total);
      } catch (err) {
        showApiError(err);
      } finally {
        setPendingLoading(false);
      }
    },
    [],
  );

  const refreshAll = useCallback(() => {
    void loadStats();
    void loadConflicts();
    void loadMemories({ employeeId, status: statusFilter, page, pageSize });
    void loadPending({ employeeId, page: pendingPage, pageSize: pendingPageSize });
  }, [loadStats, loadConflicts, loadMemories, loadPending, employeeId, statusFilter, page, pageSize, pendingPage, pendingPageSize]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const runScore = useCallback(
    async (dryRun: boolean) => {
      setScoring(true);
      try {
        const res = await memoryGovApi.autoScore({ dryRun, employeeId });
        if (dryRun) {
          message.success(
            t('memoryGov.message.scorePreview', { total: res.total, updated: res.results.length }),
          );
        } else {
          message.success(t('memoryGov.message.scoreDone', { updated: res.updated }));
          void loadStats();
          void loadMemories({ employeeId, status: statusFilter, page, pageSize });
        }
      } catch (err) {
        showApiError(err);
      } finally {
        setScoring(false);
      }
    },
    [employeeId, t, loadStats, loadMemories, statusFilter, page, pageSize],
  );

  const handlePreview = useCallback(() => void runScore(true), [runScore]);
  const handleAutoScore = useCallback(() => void runScore(false), [runScore]);

  const handleConfirmMerge = useCallback(
    async (payload: { sourceId: string; targetId: string; strategy: MergeStrategy }) => {
      const pairId = `${payload.sourceId}__${payload.targetId}`;
      setMergingId(pairId);
      try {
        await memoryGovApi.merge(payload);
        message.success(t('memoryGov.message.merged'));
        void loadStats();
        void loadConflicts();
        void loadMemories({ employeeId, status: statusFilter, page, pageSize });
      } catch (err) {
        showApiError(err);
      } finally {
        setMergingId(null);
      }
    },
    [employeeId, t, loadStats, loadConflicts, loadMemories, statusFilter, page, pageSize],
  );

  const runRowAction = useCallback(
    async (
      id: string,
      action: (targetId: string) => Promise<unknown>,
      successMsg: string,
      refreshPending = false,
    ) => {
      setActingId(id);
      try {
        await action(id);
        message.success(successMsg);
        void loadStats();
        if (refreshPending) {
          void loadPending({ employeeId, page: pendingPage, pageSize: pendingPageSize });
        }
        void loadMemories({ employeeId, status: statusFilter, page, pageSize });
      } catch (err) {
        showApiError(err);
      } finally {
        setActingId(null);
      }
    },
    [employeeId, loadStats, loadPending, loadMemories, statusFilter, page, pageSize, pendingPage, pendingPageSize],
  );

  const handleArchive = useCallback(
    (id: string) => void runRowAction(id, memoryGovApi.archive, t('memoryGov.message.archived')),
    [runRowAction, t],
  );

  const handleRestore = useCallback(
    (id: string) => void runRowAction(id, memoryGovApi.restore, t('memoryGov.message.restored')),
    [runRowAction, t],
  );

  const handleApprove = useCallback(
    (id: string) =>
      void runRowAction(id, memoryGovApi.approveReview, t('memoryGov.message.approved'), true),
    [runRowAction, t],
  );

  const handleReject = useCallback(
    (id: string) =>
      void runRowAction(id, memoryGovApi.rejectReview, t('memoryGov.message.rejected'), true),
    [runRowAction, t],
  );

  const handlePendingPageChange = useCallback((nextPage: number, nextPageSize: number) => {
    setPendingPage(nextPage);
    setPendingPageSize(nextPageSize);
  }, []);

  const handleStatusChange = useCallback((value: string | undefined) => {
    setStatusFilter(value);
    setPage(1);
  }, []);

  const handlePageChange = useCallback((nextPage: number, nextPageSize: number) => {
    setPage(nextPage);
    setPageSize(nextPageSize);
  }, []);

  return (
    <Card
      title={t('memoryGov.panel.title')}
      extra={
        <Button
          icon={<HistoryOutlined />}
          data-testid="memory-gov-open-revisions"
          onClick={() => setRevisionsOpen(true)}
        >
          {consolidationCopy.entryButton}
        </Button>
      }
    >
      <Space orientation="vertical" style={{ width: '100%' }} size={16}>
        <GovernanceStatsCards
          stats={stats}
          loading={statsLoading}
          scoring={scoring}
          onPreview={handlePreview}
          onAutoScore={handleAutoScore}
        />
        <Tabs
          items={[
            {
              key: 'conflicts',
              label: t('memoryGov.tab.conflicts'),
              children: (
                <ConflictPairs
                  pairs={pairs}
                  loading={conflictsLoading}
                  mergingId={mergingId}
                  onConfirmMerge={handleConfirmMerge}
                />
              ),
            },
            {
              key: 'memories',
              label: t('memoryGov.tab.memories'),
              children: (
                <GovernanceMemoryListWithPromote
                  items={items}
                  total={total}
                  loading={listLoading}
                  page={page}
                  pageSize={pageSize}
                  statusFilter={statusFilter}
                  isEn={isEn}
                  onStatusChange={handleStatusChange}
                  onPageChange={handlePageChange}
                  onArchive={handleArchive}
                  onRestore={handleRestore}
                  onPromote={(memory) => setPromoteTarget(memory)}
                  actingId={actingId}
                />
              ),
            },
            {
              key: 'pending',
              label: t('memoryGov.tab.pending'),
              children: (
                <GovernanceMemoryTable
                  items={pendingItems}
                  total={pendingTotal}
                  loading={pendingLoading}
                  page={pendingPage}
                  pageSize={pendingPageSize}
                  statusFilter={undefined}
                  onStatusChange={handleStatusChange}
                  onPageChange={handlePendingPageChange}
                  onApprove={handleApprove}
                  onReject={handleReject}
                  hideStatusFilter
                  actingId={actingId}
                />
              ),
            },
            {
              key: 'crystallizer',
              label: isEn ? 'Decay Radar & SOP Crystallizer' : '衰减雷达与 SOP 结晶',
              children: (
                <Suspense fallback={<Skeleton active paragraph={{ rows: 4 }} />}>
                  <MemoryCrystallizerPanel
                    employeeId={employeeId}
                    canManage={isAdminUser(authUser)}
                  />
                </Suspense>
              ),
            },
          ]}
        />
      </Space>
      <MemoryPromoteAssetModal
        open={promoteTarget !== null}
        memory={promoteTarget}
        onClose={() => setPromoteTarget(null)}
        onPromotedToKb={() => {
          void loadStats();
          void loadMemories({ employeeId, status: statusFilter, page, pageSize });
        }}
      />
      <MemoryConsolidationRevisionsDrawer
        open={revisionsOpen}
        onClose={() => setRevisionsOpen(false)}
        onMutated={refreshAll}
      />
    </Card>
  );
}
