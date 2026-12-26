/**
 * W7-10：个人自动化运行记录抽屉（单规则 / 当前用户全部规则）。
 *
 * 数据来自 `/api/personal-automations/:id/runs` 或 `/api/personal-automations/runs`；
 * 后端按当前 JWT 用户隔离，非本人规则 404。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import { Drawer, Empty, Select, Space, Table, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import StateError from '../../components/StateError';
import { formatDateTime } from '../../utils/timeFormat';
import {
  listPersonalAutomationRuns,
  listRunsForAutomation,
} from '../../api/personalAutomations';
import {
  RUN_STATUS_OPTIONS,
  actionTypeLabel,
  runStatusLabel,
  triggerTypeLabel,
} from './labels';
import type {
  PersonalAutomation,
  PersonalAutomationRun,
  PersonalAutomationRunStatus,
} from './types';

interface AutomationRunsDrawerProps {
  open: boolean;
  /** null = 当前用户全部规则的运行记录；非 null = 该规则的运行记录。 */
  automation: PersonalAutomation | null;
  onClose: () => void;
}

type StatusFilter = PersonalAutomationRunStatus | 'all';

function runStatusColor(status: PersonalAutomationRunStatus): string {
  if (status === 'ok') return 'green';
  if (status === 'failed') return 'red';
  return 'default';
}

export default function AutomationRunsDrawer({
  open,
  automation,
  onClose,
}: AutomationRunsDrawerProps) {
  const { t } = useTranslation();

  const [rows, setRows] = useState<PersonalAutomationRun[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [status, setStatus] = useState<PersonalAutomationRunStatus | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  useEffect(() => {
    if (!open) return;
    setPage(1);
    setStatus(undefined);
  }, [open, automation?.id]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const query = { page, pageSize, status };
        const data = automation
          ? await listRunsForAutomation(automation.id, query, signal)
          : await listPersonalAutomationRuns(query, signal);
        setRows(data.items);
        setTotal(data.total);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [automation, page, pageSize, status],
  );

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [open, load]);

  const columns = useMemo<ColumnsType<PersonalAutomationRun>>(
    () => [
      {
        title: t('personalAutomations.runs.column.status'),
        dataIndex: 'status',
        width: 100,
        render: (value: PersonalAutomationRunStatus) => (
          <Tag color={runStatusColor(value)}>{runStatusLabel(t, value)}</Tag>
        ),
      },
      {
        title: t('personalAutomations.runs.column.detail'),
        dataIndex: 'detail',
        ellipsis: true,
        render: (value: string | null) =>
          value || t('personalAutomations.runs.noDetail'),
      },
      {
        title: t('personalAutomations.runs.column.triggerType'),
        dataIndex: 'triggerType',
        width: 120,
        render: (value: string) => triggerTypeLabel(t, value),
      },
      {
        title: t('personalAutomations.runs.column.actionType'),
        dataIndex: 'actionType',
        width: 120,
        render: (value: string) => actionTypeLabel(t, value),
      },
      {
        title: t('personalAutomations.runs.column.session'),
        key: 'session',
        width: 130,
        render: (_: unknown, record: PersonalAutomationRun) =>
          record.sessionId ? (
            <Link
              to={`/agent-sessions?sessionId=${encodeURIComponent(record.sessionId)}`}
              aria-label={t('personalAutomations.runs.openSession')}
            >
              {t('personalAutomations.runs.openSession')}
            </Link>
          ) : null,
      },
      {
        title: t('personalAutomations.runs.column.createdAt'),
        dataIndex: 'createdAt',
        width: 190,
        render: (value: string) => formatDateTime(value),
      },
    ],
    [t],
  );

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={720}
      keyboard
      destroyOnHidden
      title={
        automation
          ? t('personalAutomations.runs.titleForRule', { name: automation.name })
          : t('personalAutomations.runs.title')
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Space wrap size="middle">
          <Select<StatusFilter>
            value={status ?? 'all'}
            onChange={(value) => {
              setStatus(value === 'all' ? undefined : value);
              setPage(1);
            }}
            style={{ minWidth: 150 }}
            aria-label={t('personalAutomations.runs.filterStatus')}
            options={[
              { value: 'all', label: t('personalAutomations.runs.allStatus') },
              ...RUN_STATUS_OPTIONS.map((item) => ({
                value: item,
                label: runStatusLabel(t, item),
              })),
            ]}
          />
          <Typography.Text type="secondary">
            {t('personalAutomations.runs.total', { total })}
          </Typography.Text>
        </Space>

        {loadError ? (
          <StateError error={loadError} onRetry={() => void load()} />
        ) : (
          <Table<PersonalAutomationRun>
            rowKey="id"
            columns={columns}
            dataSource={rows}
            loading={loading}
            scroll={{ x: 640 }}
            locale={{ emptyText: <Empty description={t('personalAutomations.runs.empty')} /> }}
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
        )}
      </Space>
    </Drawer>
  );
}
