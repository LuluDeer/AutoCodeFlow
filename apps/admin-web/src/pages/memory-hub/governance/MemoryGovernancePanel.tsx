/**
 * W4-8 · 记忆治理面板（默认导出）。
 *
 * 组合：概览统计卡片、冲突对合并、治理列表（归档 / 恢复）。
 * 可选 `employeeId` 传入时全部请求按该员工过滤。挂载点由 lead 负责。
 */
import { useCallback, useEffect, useState } from 'react';
import { Card, Space, Tabs } from 'antd';
import { useTranslation } from 'react-i18next';
import { message } from '../../../utils/toast';
import { showApiError } from '../../../utils/error';
import { memoryGovApi } from './api';
import GovernanceStatsCards from './GovernanceStatsCards';
import ConflictPairs from './ConflictPairs';
import GovernanceMemoryTable from './GovernanceMemoryTable';
import type {
  ConflictPair,
  GovernanceMemoriesQuery,
  GovernanceMemory,
  GovernanceStats,
  MergeStrategy,
} from './types';

interface MemoryGovernancePanelProps {
  /** 只治理指定员工的记忆（可选）。 */
  employeeId?: string;
}

const DEFAULT_PAGE_SIZE = 20;

export default function MemoryGovernancePanel({ employeeId }: MemoryGovernancePanelProps) {
  const { t } = useTranslation();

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

  useEffect(() => {
    void loadStats();
    void loadConflicts();
    void loadMemories({ employeeId, status: statusFilter, page, pageSize });
    void loadPending({ employeeId, page: pendingPage, pageSize: pendingPageSize });
  }, [
    loadStats,
    loadConflicts,
    loadMemories,
    loadPending,
    employeeId,
    statusFilter,
    page,
    pageSize,
    pendingPage,
    pendingPageSize,
  ]);

  const handlePreview = useCallback(async () => {
    setScoring(true);
    try {
      const res = await memoryGovApi.autoScore({ dryRun: true, employeeId });
      message.success(
        t('memoryGov.message.scorePreview', { total: res.total, updated: res.results.length }),
      );
    } catch (err) {
      showApiError(err);
    } finally {
      setScoring(false);
    }
  }, [employeeId, t]);

  const handleAutoScore = useCallback(async () => {
    setScoring(true);
    try {
      const res = await memoryGovApi.autoScore({ dryRun: false, employeeId });
      message.success(t('memoryGov.message.scoreDone', { updated: res.updated }));
      void loadStats();
      void loadMemories({ employeeId, status: statusFilter, page, pageSize });
    } catch (err) {
      showApiError(err);
    } finally {
      setScoring(false);
    }
  }, [employeeId, t, loadStats, loadMemories, statusFilter, page, pageSize]);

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

  const handleArchive = useCallback(
    async (id: string) => {
      setActingId(id);
      try {
        await memoryGovApi.archive(id);
        message.success(t('memoryGov.message.archived'));
        void loadStats();
        void loadMemories({ employeeId, status: statusFilter, page, pageSize });
      } catch (err) {
        showApiError(err);
      } finally {
        setActingId(null);
      }
    },
    [employeeId, t, loadStats, loadMemories, statusFilter, page, pageSize],
  );

  const handleRestore = useCallback(
    async (id: string) => {
      setActingId(id);
      try {
        await memoryGovApi.restore(id);
        message.success(t('memoryGov.message.restored'));
        void loadStats();
        void loadMemories({ employeeId, status: statusFilter, page, pageSize });
      } catch (err) {
        showApiError(err);
      } finally {
        setActingId(null);
      }
    },
    [employeeId, t, loadStats, loadMemories, statusFilter, page, pageSize],
  );

  const handleApprove = useCallback(
    async (id: string) => {
      setActingId(id);
      try {
        await memoryGovApi.approveReview(id);
        message.success(t('memoryGov.message.approved'));
        void loadStats();
        void loadPending({ employeeId, page: pendingPage, pageSize: pendingPageSize });
        void loadMemories({ employeeId, status: statusFilter, page, pageSize });
      } catch (err) {
        showApiError(err);
      } finally {
        setActingId(null);
      }
    },
    [employeeId, t, loadStats, loadPending, loadMemories, statusFilter, page, pageSize, pendingPage, pendingPageSize],
  );

  const handleReject = useCallback(
    async (id: string) => {
      setActingId(id);
      try {
        await memoryGovApi.rejectReview(id);
        message.success(t('memoryGov.message.rejected'));
        void loadStats();
        void loadPending({ employeeId, page: pendingPage, pageSize: pendingPageSize });
        void loadMemories({ employeeId, status: statusFilter, page, pageSize });
      } catch (err) {
        showApiError(err);
      } finally {
        setActingId(null);
      }
    },
    [employeeId, t, loadStats, loadPending, loadMemories, statusFilter, page, pageSize, pendingPage, pendingPageSize],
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
    <Card title={t('memoryGov.panel.title')}>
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
                <GovernanceMemoryTable
                  items={items}
                  total={total}
                  loading={listLoading}
                  page={page}
                  pageSize={pageSize}
                  statusFilter={statusFilter}
                  onStatusChange={handleStatusChange}
                  onPageChange={handlePageChange}
                  onArchive={handleArchive}
                  onRestore={handleRestore}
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
          ]}
        />
      </Space>
    </Card>
  );
}
