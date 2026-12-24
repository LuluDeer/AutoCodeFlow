/**
 * W7-9「巡检运行」Tab：运行列表 + 发起巡检 + 详情抽屉。
 *
 * 普通用户后端只返回自己发起的运行；ADMIN 看全部。状态过滤下推给后端
 * （GET /compliance-checks/runs?status=），前端不在本地二次过滤。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Select, Space, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { formatDateTime } from '../../utils/timeFormat';
import { listComplianceCheckRuns } from '../../api/complianceChecks';
import StartRunModal from './StartRunModal';
import RunDetailDrawer from './RunDetailDrawer';
import { runStatusLabel, RUN_STATUS_COLORS } from './labels';
import type { ComplianceCheckRun, ComplianceCheckRunStatus } from './types';

const { Text } = Typography;

type LoadState = 'loading' | 'ready' | 'error';
type StatusFilter = ComplianceCheckRunStatus | 'all';

export default function RunsTab() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<StatusFilter>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [rows, setRows] = useState<ComplianceCheckRun[]>([]);
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState<unknown>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setState('loading');
      setError(null);
      try {
        const data = await listComplianceCheckRuns(
          {
            page,
            pageSize,
            status: status === 'all' ? undefined : status,
          },
          signal,
        );
        if (signal?.aborted) return;
        setRows(data.items);
        setTotal(data.total);
        setState('ready');
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
        setState('error');
      }
    },
    [page, pageSize, status],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const statusOptions: Array<{ value: StatusFilter; label: string }> = [
    { value: 'all', label: t('complianceChecks.status.all') },
    { value: 'in_progress', label: t('complianceChecks.status.inProgress') },
    { value: 'completed', label: t('complianceChecks.status.completed') },
  ];

  const columns: ColumnsType<ComplianceCheckRun> = [
    {
      title: t('complianceChecks.runs.col.template'),
      dataIndex: 'templateName',
      ellipsis: true,
    },
    {
      title: t('complianceChecks.runs.col.status'),
      dataIndex: 'status',
      width: 120,
      render: (value: ComplianceCheckRunStatus) => (
        <Tag color={RUN_STATUS_COLORS[value]}>{runStatusLabel(t, value)}</Tag>
      ),
    },
    {
      title: t('complianceChecks.runs.col.result'),
      key: 'result',
      width: 210,
      render: (_: unknown, row: ComplianceCheckRun) => (
        <Text type="secondary">
          {t('complianceChecks.runs.summary', {
            passed: row.passedItems,
            failed: row.failedItems,
            total: row.totalItems,
          })}
        </Text>
      ),
    },
    {
      title: t('complianceChecks.runs.col.startedAt'),
      dataIndex: 'startedAt',
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('complianceChecks.runs.col.startedBy'),
      dataIndex: 'startedByUserId',
      width: 140,
      render: (value: string) => '#' + value,
    },
    {
      title: t('complianceChecks.runs.col.actions'),
      key: 'actions',
      width: 100,
      render: (_: unknown, row: ComplianceCheckRun) => (
        <Button size="small" onClick={() => setDetailId(row.id)}>
          {t('complianceChecks.runs.open')}
        </Button>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space
        orientation="horizontal"
        size="middle"
        wrap
        style={{ width: '100%', justifyContent: 'space-between' }}
      >
        <Space orientation="horizontal" size="middle" wrap>
          <Select<StatusFilter>
            value={status}
            onChange={(value) => {
              setStatus(value);
              setPage(1);
            }}
            options={statusOptions}
            style={{ width: 150 }}
            aria-label={t('complianceChecks.runs.statusFilter')}
          />
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            {t('complianceChecks.action.refresh')}
          </Button>
        </Space>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
          {t('complianceChecks.runs.create')}
        </Button>
      </Space>

      {state === 'error' ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : (
        <Table<ComplianceCheckRun>
          rowKey="id"
          size="middle"
          columns={columns}
          dataSource={rows}
          loading={state === 'loading'}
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
          locale={{ emptyText: t('complianceChecks.runs.empty') }}
          onRow={(row) => ({
            onClick: () => setDetailId(row.id),
          })}
        />
      )}

      <StartRunModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(run) => {
          setCreateOpen(false);
          setDetailId(run.id);
          void load();
        }}
      />

      <RunDetailDrawer
        runId={detailId}
        onClose={() => setDetailId(null)}
        onChanged={() => void load()}
      />
    </Space>
  );
}
