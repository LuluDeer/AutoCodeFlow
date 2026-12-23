import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Button,
  Empty,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';

import {
  getTriggerRun,
  listTriggerRuns,
  type TriggerRunItem,
  type TriggerRunStatus,
} from './api';
import { useRaceGuard } from '../../../utils/raceGuard';
import { formatDateTime, formatDuration } from '../../../utils/timeFormat';
import StateError from '../../../components/StateError';
import PageSkeleton from '../../../components/PageSkeleton';
import { showApiError } from '../../../utils/error';

const { Text } = Typography;

/** 单页条数（与既有最近运行表同口径，后端上限 100）。 */
const RUN_PAGE_SIZE = 20;

/** 运行状态标签配色。 */
const STATUS_TONE: Record<TriggerRunStatus, string> = {
  running: 'blue',
  succeeded: 'green',
  failed: 'red',
  skipped: 'default',
};

/** 状态本地化：逐字面量 t()，避免动态键。 */
function statusLabel(t: TFunction, status: TriggerRunStatus): string {
  switch (status) {
    case 'running':
      return t('triggerRuns.status.running');
    case 'succeeded':
      return t('triggerRuns.status.succeeded');
    case 'failed':
      return t('triggerRuns.status.failed');
    case 'skipped':
      return t('triggerRuns.status.skipped');
    default:
      return status;
  }
}

/** 来源本地化：逐字面量 t()，避免动态键。 */
function sourceLabel(t: TFunction, source: string): string {
  switch (source) {
    case 'cron':
      return t('triggerRuns.source.cron');
    case 'manual':
      return t('triggerRuns.source.manual');
    case 'event':
      return t('triggerRuns.source.event');
    default:
      return source;
  }
}

/** 供历史区块选择的触发器行（取既有面板触发器字段的本地子集）。 */
export interface TriggerRunTriggerOption {
  id: string;
  cronExpression: string;
  enabled: boolean;
  consecutiveFailures?: number;
  lastFailureAt?: string | null;
  autoPausedReason?: string | null;
}

interface TriggerRunHistoryProps {
  employeeId: string;
  /** 面板当前触发器列表（用于选择查看哪条计划的历史）。 */
  triggers: TriggerRunTriggerOption[];
}

/**
 * R40-S2 · 值守运行记录区块（只读）。
 *
 * 按所选定时计划拉取 `employee_trigger_runs`：状态筛选 + 分页表格（开始时间 /
 * 来源 / 状态 / 耗时 / 跳过或失败原因 / 摘要）；行点开详情 Modal（调单条 GET）。
 * 无触发器时不渲染选择器与表格。本区块不改任何触发器状态，不写后端。
 */
export default function TriggerRunHistory({
  employeeId,
  triggers,
}: TriggerRunHistoryProps) {
  const { t } = useTranslation();
  const raceGuard = useRaceGuard();

  const [selectedTriggerId, setSelectedTriggerId] = useState<string>('');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<TriggerRunStatus | undefined>(undefined);
  const [rows, setRows] = useState<TriggerRunItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [detail, setDetail] = useState<TriggerRunItem | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const triggerIds = useMemo(() => triggers.map((item) => item.id), [triggers]);

  // 触发器集合变化（启用/停用/重拉）后，选中项失效则回落到第一条。
  useEffect(() => {
    if (triggerIds.length === 0) {
      if (selectedTriggerId !== '') setSelectedTriggerId('');
      return;
    }
    if (!triggerIds.includes(selectedTriggerId)) {
      setSelectedTriggerId(triggerIds[0]);
    }
  }, [triggerIds, selectedTriggerId]);

  const load = useCallback(
    async (targetPage: number) => {
      if (!selectedTriggerId) return;
      const seq = raceGuard.next();
      setLoading(true);
      setLoadError(null);
      try {
        const res = await listTriggerRuns(employeeId, selectedTriggerId, {
          page: targetPage,
          pageSize: RUN_PAGE_SIZE,
          status,
        });
        if (!raceGuard.isLatest(seq)) return;
        setRows(res.data ?? []);
        setTotal(res.total ?? 0);
      } catch (err: unknown) {
        if (!raceGuard.isLatest(seq)) return;
        setLoadError(err);
      } finally {
        if (raceGuard.isLatest(seq)) setLoading(false);
      }
    },
    [employeeId, selectedTriggerId, status, raceGuard],
  );

  useEffect(() => {
    void load(page);
  }, [load, page]);

  // 切换计划 / 状态筛选时回到第一页。
  const handleSelectTrigger = (id: string) => {
    setSelectedTriggerId(id);
    setPage(1);
  };
  const handleStatusChange = (value: TriggerRunStatus | undefined) => {
    setStatus(value);
    setPage(1);
  };

  const openDetail = async (record: TriggerRunItem) => {
    setDetail(record);
    setDetailLoading(true);
    try {
      const full = await getTriggerRun(record.id);
      setDetail(full);
    } catch (err: unknown) {
      showApiError(err, t('triggerRuns.detail.errorSummary'));
    } finally {
      setDetailLoading(false);
    }
  };

  const reasonText = (row: TriggerRunItem) =>
    row.skipReason ?? row.errorSummary ?? null;

  const columns: TableProps<TriggerRunItem>['columns'] = [
    {
      title: t('triggerRuns.col.startedAt'),
      dataIndex: 'startedAt',
      key: 'startedAt',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('triggerRuns.col.source'),
      dataIndex: 'triggerSource',
      key: 'triggerSource',
      width: 100,
      render: (value: string) => <Text code>{sourceLabel(t, value)}</Text>,
    },
    {
      title: t('triggerRuns.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (value: TriggerRunStatus) => (
        <Tag color={STATUS_TONE[value] ?? 'default'} data-status={value}>
          {statusLabel(t, value)}
        </Tag>
      ),
    },
    {
      title: t('triggerRuns.col.durationMs'),
      dataIndex: 'durationMs',
      key: 'durationMs',
      width: 100,
      render: (value: number | null) =>
        value == null ? (
          <Text type="secondary">—</Text>
        ) : (
          formatDuration(value, t)
        ),
    },
    {
      title: t('triggerRuns.col.reason'),
      key: 'reason',
      width: 220,
      render: (_: unknown, row: TriggerRunItem) => {
        const reason = reasonText(row);
        return reason ? (
          <Text
            type={row.status === 'failed' ? 'danger' : 'secondary'}
            ellipsis={{ tooltip: reason }}
          >
            {reason}
          </Text>
        ) : (
          <Text type="secondary">—</Text>
        );
      },
    },
    {
      title: t('triggerRuns.col.summary'),
      dataIndex: 'summaryText',
      key: 'summaryText',
      ellipsis: true,
      render: (value: string | null) =>
        value ? (
          <Text ellipsis={{ tooltip: value }}>{value}</Text>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
  ];

  if (triggers.length === 0) return null;

  return (
    <div
      data-testid="employee-trigger-run-history"
      style={{ marginBottom: 24 }}
    >
      <Space style={{ marginBottom: 12 }} wrap>
        <Select
          style={{ minWidth: 240 }}
          value={selectedTriggerId || undefined}
          onChange={handleSelectTrigger}
          data-testid="trigger-run-history-trigger-select"
          options={triggers.map((item) => ({
            value: item.id,
            // 标签带上 id，避免与主表 cron 文本在精确匹配测试中重复命中。
            label: `${item.cronExpression} · ${item.id}`,
          }))}
        />
        <Select
          allowClear
          style={{ minWidth: 140 }}
          placeholder={t('triggerRuns.filter.status')}
          value={status}
          onChange={handleStatusChange}
          data-testid="trigger-run-history-status-select"
          options={(
            ['running', 'succeeded', 'failed', 'skipped'] as TriggerRunStatus[]
          ).map((value) => ({
            value,
            label: statusLabel(t, value),
          }))}
        />
        <Button
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => void load(page)}
        >
          {t('empDetail.triggers.retry')}
        </Button>
      </Space>

      {loadError !== null ? (
        <StateError
          error={loadError}
          title={t('triggerRuns.sectionTitle')}
          onRetry={() => void load(page)}
        />
      ) : loading && rows.length === 0 ? (
        <PageSkeleton variant="table" rows={4} />
      ) : (
        <Table<TriggerRunItem>
          rowKey="id"
          size="middle"
          dataSource={rows}
          columns={columns}
          loading={loading}
          scroll={{ x: 880 }}
          onRow={(record) => ({
            onClick: () => void openDetail(record),
            style: { cursor: 'pointer' },
            'data-testid': `trigger-run-row-${record.id}`,
          })}
          pagination={{
            current: page,
            pageSize: RUN_PAGE_SIZE,
            total,
            showSizeChanger: false,
            showTotal: (totalCount) =>
              t('triggerRuns.total', { total: totalCount }),
            onChange: (nextPage) => setPage(nextPage),
          }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('triggerRuns.empty')}
              />
            ),
          }}
        />
      )}

      <Modal
        open={detail !== null}
        title={t('triggerRuns.detail.title')}
        onCancel={() => setDetail(null)}
        footer={null}
        width={520}
      >
        {detail && (
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            <DetailRow label={t('triggerRuns.detail.status')}>
              <Tag color={STATUS_TONE[detail.status] ?? 'default'}>
                {statusLabel(t, detail.status)}
              </Tag>
            </DetailRow>
            <DetailRow label={t('triggerRuns.detail.source')}>
              <Text code>{sourceLabel(t, detail.triggerSource)}</Text>
            </DetailRow>
            <DetailRow label={t('triggerRuns.col.startedAt')}>
              {formatDateTime(detail.startedAt)}
            </DetailRow>
            <DetailRow label={t('triggerRuns.detail.endedAt')}>
              {detail.endedAt ? (
                formatDateTime(detail.endedAt)
              ) : (
                <Text type="secondary">—</Text>
              )}
            </DetailRow>
            <DetailRow label={t('triggerRuns.col.durationMs')}>
              {detail.durationMs == null ? (
                <Text type="secondary">—</Text>
              ) : (
                formatDuration(detail.durationMs, t)
              )}
            </DetailRow>
            <DetailRow label={t('triggerRuns.detail.resultRef')}>
              {detail.resultRef ? (
                <Text copyable={{ text: detail.resultRef }} code>
                  {detail.resultRef}
                </Text>
              ) : (
                <Text type="secondary">—</Text>
              )}
            </DetailRow>
            {detail.skipReason && (
              <DetailRow label={t('triggerRuns.detail.skipReason')}>
                <Text type="secondary">{detail.skipReason}</Text>
              </DetailRow>
            )}
            {detail.errorSummary && (
              <DetailRow label={t('triggerRuns.detail.errorSummary')}>
                <Text type="danger">{detail.errorSummary}</Text>
              </DetailRow>
            )}
            {detail.summaryText && (
              <DetailRow label={t('triggerRuns.detail.summaryText')}>
                <Text>{detail.summaryText}</Text>
              </DetailRow>
            )}
            {detailLoading && <Text type="secondary">…</Text>}
          </Space>
        )}
      </Modal>
    </div>
  );
}

/** 详情 Modal 的键值行。 */
function DetailRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div style={{ display: 'flex', gap: 12 }}>
      <Text type="secondary" style={{ width: 110, flexShrink: 0 }}>
        {label}
      </Text>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  );
}
