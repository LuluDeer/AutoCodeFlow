/**
 * 记忆自动整合修订历史抽屉：版本列表 + 分组 Before/After Diff + 一键事务原子回滚。
 *
 * 对应后端端点：
 *  - `GET  /memory-governance/consolidate/revisions`
 *  - `GET  /memory-governance/consolidate/revisions/:id/diff`
 *  - `POST /memory-governance/consolidate/revisions/:id/rollback`
 *  - `POST /memory-governance/consolidate/run`（dryRun / live）
 */
import './memory-consolidation-revisions.css';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Drawer, Popconfirm, Select, Space, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import {
  DiffOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  RollbackOutlined,
} from '@ant-design/icons';
import { message } from '../../../utils/toast';
import { showApiError } from '../../../utils/error';
import { dangerPopconfirm } from '../../../utils/dangerPopconfirm';
import { formatDateTime } from '../../../utils/timeFormat';
import { memoryGovApi } from './api';
import { useConsolidationCopy, type ConsolidationCopy } from './consolidation-copy';
import MemoryConsolidationDiffViewer from './MemoryConsolidationDiffViewer';
import type {
  MemoryConsolidationRevisionDiff,
  MemoryConsolidationRevisionListItem,
  MemoryConsolidationTriggerMode,
} from './types';

interface MemoryConsolidationRevisionsDrawerProps {
  open: boolean;
  onClose: () => void;
  /** 执行真实整合或原子回滚成功后回调，便于主面板刷新统计与记忆列表。 */
  onMutated?: () => void;
}

const { Text } = Typography;
const DEFAULT_PAGE_SIZE = 10;

interface RevisionColumnsInput {
  copy: ConsolidationCopy;
  selectedId: string | null;
  rollingBackId: string | null;
  onViewDiff: (id: string) => void;
  onRollback: (id: string, seq: number) => void;
}

function buildRevisionColumns({
  copy,
  selectedId,
  rollingBackId,
  onViewDiff,
  onRollback,
}: RevisionColumnsInput): TableProps<MemoryConsolidationRevisionListItem>['columns'] {
  return [
    {
      title: copy.colSeq,
      dataIndex: 'revisionSeq',
      width: 88,
      render: (seq: number) => <Text strong>#{seq}</Text>,
    },
    {
      title: copy.colTrigger,
      dataIndex: 'triggerMode',
      width: 140,
      render: (mode: MemoryConsolidationTriggerMode) => (
        <Tag color={mode === 'cron' ? 'blue' : 'purple'}>{copy.triggerModes[mode]}</Tag>
      ),
    },
    {
      title: copy.colAffected,
      dataIndex: 'affectedCount',
      width: 96,
      render: (count: number) => <Text strong>{count}</Text>,
    },
    {
      title: copy.colBreakdown,
      key: 'breakdown',
      render: (_, row) => {
        const c = row.summary?.counts;
        if (!c) return <Text type="secondary">—</Text>;
        return (
          <Space size={4} wrap>
            <Tag color="orange">M:{c.merged}</Tag>
            <Tag color="blue">D:{c.decayed}</Tag>
            <Tag>A:{c.archivedLowVitality}</Tag>
            <Tag color="purple">GC:{c.archivedGc}</Tag>
          </Space>
        );
      },
    },
    {
      title: copy.colStatus,
      dataIndex: 'rolledBackAt',
      width: 120,
      render: (rolledBackAt: string | null) =>
        rolledBackAt ? (
          <Tag color="default">{copy.statusRolledBack}</Tag>
        ) : (
          <Tag color="success">{copy.statusActive}</Tag>
        ),
    },
    {
      title: copy.colCreatedAt,
      dataIndex: 'createdAt',
      width: 165,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: copy.colActions,
      key: 'actions',
      width: 200,
      render: (_, row) => {
        const isRolledBack = Boolean(row.rolledBackAt);
        return (
          <Space size={6}>
            <Button
              size="small"
              type={selectedId === row.id ? 'primary' : 'default'}
              icon={<DiffOutlined />}
              data-testid={`mcrev-view-diff-${row.id}`}
              onClick={() => onViewDiff(row.id)}
            >
              {copy.viewDiffBtn}
            </Button>
            <Button
              size="small"
              danger
              icon={<RollbackOutlined />}
              disabled={isRolledBack}
              loading={rollingBackId === row.id}
              data-testid={`mcrev-rollback-${row.id}`}
              onClick={(event) => {
                if (isRolledBack) return;
                void dangerPopconfirm({
                  title: copy.rollbackConfirmTitle(row.revisionSeq),
                  description: copy.rollbackConfirmDesc(row.affectedCount),
                  okText: copy.rollbackOk,
                  cancelText: copy.rollbackCancel,
                  event,
                }).then((confirmed) => {
                  if (confirmed) onRollback(row.id, row.revisionSeq);
                });
              }}
            >
              {copy.rollbackBtn}
            </Button>
          </Space>
        );
      },
    },
  ];
}

export default function MemoryConsolidationRevisionsDrawer({
  open,
  onClose,
  onMutated,
}: MemoryConsolidationRevisionsDrawerProps) {
  const copy = useConsolidationCopy();

  const [revisions, setRevisions] = useState<MemoryConsolidationRevisionListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [triggerFilter, setTriggerFilter] = useState<MemoryConsolidationTriggerMode | undefined>(
    undefined,
  );
  const [rolledBackFilter, setRolledBackFilter] = useState<'true' | 'false' | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [diff, setDiff] = useState<MemoryConsolidationRevisionDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [runningConsolidate, setRunningConsolidate] = useState(false);

  const loadRevisions = useCallback(async () => {
    if (typeof memoryGovApi.listConsolidateRevisions !== 'function') return;
    setLoading(true);
    try {
      const res = await memoryGovApi.listConsolidateRevisions({
        page,
        pageSize,
        triggerMode: triggerFilter,
        rolledBack: rolledBackFilter,
      });
      setRevisions(res.items ?? []);
      setTotal(res.total ?? 0);
    } catch (err) {
      showApiError(err, copy.loadFailed);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, triggerFilter, rolledBackFilter, copy.loadFailed]);

  const loadDiff = useCallback(
    async (revisionId: string) => {
      if (typeof memoryGovApi.getConsolidateRevisionDiff !== 'function') return;
      setSelectedId(revisionId);
      setDiffLoading(true);
      try {
        const res = await memoryGovApi.getConsolidateRevisionDiff(revisionId);
        setDiff(res);
      } catch (err) {
        showApiError(err, copy.diffLoadFailed);
      } finally {
        setDiffLoading(false);
      }
    },
    [copy.diffLoadFailed],
  );

  useEffect(() => {
    if (!open) return;
    void loadRevisions();
  }, [open, loadRevisions]);

  useEffect(() => {
    if (!open) {
      setSelectedId(null);
      setDiff(null);
    }
  }, [open]);

  const handleRollback = useCallback(
    async (revisionId: string, seq: number) => {
      if (typeof memoryGovApi.rollbackConsolidateRevision !== 'function') return;
      setRollingBackId(revisionId);
      try {
        const res = await memoryGovApi.rollbackConsolidateRevision(revisionId);
        message.success(
          copy.rollbackSuccessMsg(res.revisionSeq || seq, res.restoredCount, res.skippedCount),
        );
        await loadRevisions();
        if (selectedId === revisionId) {
          await loadDiff(revisionId);
        }
        onMutated?.();
      } catch (err) {
        showApiError(err, copy.rollbackFailed);
      } finally {
        setRollingBackId(null);
      }
    },
    [copy, loadRevisions, selectedId, loadDiff, onMutated],
  );

  const handleRunConsolidate = useCallback(
    async (dryRun: boolean) => {
      if (typeof memoryGovApi.runConsolidate !== 'function') return;
      setRunningConsolidate(true);
      try {
        const res = await memoryGovApi.runConsolidate({ dryRun });
        if (dryRun) {
          message.info(
            copy.dryRunResultMsg(
              res.counts.scanned,
              res.counts.decayed,
              res.counts.merged,
              res.counts.archived,
            ),
          );
        } else {
          message.success(copy.liveRunResultMsg(res.revisionSeq));
          setPage(1);
          await loadRevisions();
          if (res.revisionId) {
            await loadDiff(res.revisionId);
          }
          onMutated?.();
        }
      } catch (err) {
        showApiError(err);
      } finally {
        setRunningConsolidate(false);
      }
    },
    [copy, loadRevisions, loadDiff, onMutated],
  );

  const columns = useMemo(
    () =>
      buildRevisionColumns({
        copy,
        selectedId,
        rollingBackId,
        onViewDiff: (id) => void loadDiff(id),
        onRollback: (id, seq) => void handleRollback(id, seq),
      }),
    [copy, selectedId, rollingBackId, loadDiff, handleRollback],
  );

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={920}
      destroyOnHidden
      data-testid="memory-consolidation-revisions-drawer"
      title={
        <div>
          <div>{copy.drawerTitle}</div>
          <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
            {copy.drawerSubtitle}
          </Text>
        </div>
      }
    >
      <div className="acf-mcrev-toolbar">
        <Space size={8} wrap>
          <Select<MemoryConsolidationTriggerMode>
            allowClear
            style={{ minWidth: 150 }}
            placeholder={copy.filterTriggerPlaceholder}
            value={triggerFilter}
            onChange={(val) => {
              setTriggerFilter(val);
              setPage(1);
            }}
            options={[
              { value: 'cron', label: copy.triggerModes.cron },
              { value: 'manual', label: copy.triggerModes.manual },
            ]}
          />
          <Select<'true' | 'false'>
            allowClear
            style={{ minWidth: 130 }}
            placeholder={copy.filterStatusPlaceholder}
            value={rolledBackFilter}
            onChange={(val) => {
              setRolledBackFilter(val);
              setPage(1);
            }}
            options={[
              { value: 'false', label: copy.filterActiveOnly },
              { value: 'true', label: copy.filterRolledBackOnly },
            ]}
          />
          <Button icon={<ReloadOutlined />} onClick={() => void loadRevisions()} loading={loading}>
            {copy.refreshBtn}
          </Button>
        </Space>

        <Space size={8} wrap>
          <Button
            loading={runningConsolidate}
            onClick={() => void handleRunConsolidate(true)}
            data-testid="mcrev-dry-run-btn"
          >
            {copy.dryRunBtn}
          </Button>
          <Popconfirm
            title={copy.runLiveConfirmTitle}
            description={copy.runLiveConfirmDesc}
            onConfirm={() => void handleRunConsolidate(false)}
          >
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              loading={runningConsolidate}
              data-testid="mcrev-run-live-btn"
            >
              {copy.runLiveBtn}
            </Button>
          </Popconfirm>
        </Space>
      </div>

      <Table<MemoryConsolidationRevisionListItem>
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={revisions}
        locale={{ emptyText: copy.emptyRevisions }}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          onChange: (nextPage, nextPageSize) => {
            setPage(nextPage);
            setPageSize(nextPageSize);
          },
        }}
      />

      <MemoryConsolidationDiffViewer
        diff={diff}
        loading={diffLoading}
        rollingBack={rollingBackId !== null}
        onRollback={(revId, seq) => void handleRollback(revId, seq)}
      />
    </Drawer>
  );
}
