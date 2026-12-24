/**
 * W6-3「入职清单」Tab：我的 / 我管理的实例列表 + 新建 + 详情抽屉。
 *
 * 视角与状态过滤全部下推给后端（GET /onboarding/runs?mine=&status=），前端不
 * 在本地二次过滤：ADMIN 缺省看到全量，普通用户看到「我作为员工 + 我作为主管」
 * 的并集，两种口径都由服务层决定。列表进度用行内 items 现算，抽屉里的权威
 * 进度走 /progress 端点（含逾期统计）。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Select, Space, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { formatDateTime } from '../../utils/timeFormat';
import { listOnboardingRuns } from '../../api/onboarding';
import RunCreateModal from './RunCreateModal';
import RunDetailDrawer from './RunDetailDrawer';
import {
  RUN_SCOPE_LABEL_KEYS,
  RUN_STATUS_COLORS,
  RUN_STATUS_LABEL_KEYS,
  RUN_STATUS_OPTIONS,
} from './labels';
import type {
  OnboardingRunScope,
  OnboardingRunStatus,
  OnboardingRunView,
} from './types';

const { Text } = Typography;

type LoadState = 'loading' | 'ready' | 'error';
type ScopeFilter = 'all' | OnboardingRunScope;
type StatusFilter = OnboardingRunStatus | 'all';

export default function RunsTab() {
  const { t } = useTranslation();
  const [scope, setScope] = useState<ScopeFilter>('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [rows, setRows] = useState<OnboardingRunView[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState<unknown>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setState('loading');
      setError(null);
      try {
        const data = await listOnboardingRuns(
          {
            mine: scope === 'all' ? undefined : scope,
            status: status === 'all' ? undefined : status,
          },
          signal,
        );
        if (signal?.aborted) return;
        setRows(data.items);
        setState('ready');
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
        setState('error');
      }
    },
    [scope, status],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const scopeOptions: Array<{ value: ScopeFilter; label: string }> = (
    ['all', 'employee', 'manager'] as const
  ).map((value) => ({ value, label: t(RUN_SCOPE_LABEL_KEYS[value]) }));

  const statusOptions: Array<{ value: StatusFilter; label: string }> = [
    { value: 'all', label: t('onboarding.status.all') },
    ...RUN_STATUS_OPTIONS.map((value) => ({
      value: value as StatusFilter,
      label: t(RUN_STATUS_LABEL_KEYS[value]),
    })),
  ];

  const columns: ColumnsType<OnboardingRunView> = [
    {
      title: t('onboarding.runs.col.employee'),
      dataIndex: 'employeeUserId',
      width: 150,
    },
    {
      title: t('onboarding.runs.col.manager'),
      dataIndex: 'managerUserId',
      width: 150,
      render: (value: string | null) => value || t('onboarding.value.unset'),
    },
    {
      title: t('onboarding.runs.col.status'),
      dataIndex: 'status',
      width: 110,
      render: (value: OnboardingRunStatus) => (
        <Tag color={RUN_STATUS_COLORS[value]}>{t(RUN_STATUS_LABEL_KEYS[value])}</Tag>
      ),
    },
    {
      title: t('onboarding.runs.col.progress'),
      key: 'progress',
      width: 160,
      render: (_: unknown, row: OnboardingRunView) => {
        const done = row.items.filter((item) => item.done).length;
        return (
          <Text type="secondary">
            {t('onboarding.runs.progressSummary', {
              done,
              total: row.items.length,
            })}
          </Text>
        );
      },
    },
    {
      title: t('onboarding.runs.col.dueAt'),
      dataIndex: 'dueAt',
      width: 180,
      render: (value: string | null) =>
        value ? formatDateTime(value) : t('onboarding.value.unset'),
    },
    {
      title: t('onboarding.runs.col.actions'),
      key: 'actions',
      width: 110,
      render: (_: unknown, row: OnboardingRunView) => (
        <Button size="small" onClick={() => setDetailId(row.id)}>
          {t('onboarding.runs.open')}
        </Button>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space orientation="horizontal" size="middle" wrap style={{ width: '100%', justifyContent: 'space-between' }}>
        <Space orientation="horizontal" size="middle" wrap>
          <Select<ScopeFilter>
            value={scope}
            onChange={setScope}
            options={scopeOptions}
            style={{ width: 150 }}
            aria-label={t('onboarding.runs.scope')}
          />
          <Select<StatusFilter>
            value={status}
            onChange={setStatus}
            options={statusOptions}
            style={{ width: 140 }}
            aria-label={t('onboarding.runs.statusFilter')}
          />
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            {t('onboarding.action.refresh')}
          </Button>
        </Space>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
          {t('onboarding.runs.create')}
        </Button>
      </Space>

      {state === 'error' ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : (
        <Table<OnboardingRunView>
          rowKey="id"
          size="middle"
          columns={columns}
          dataSource={rows}
          loading={state === 'loading'}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          locale={{ emptyText: t('onboarding.runs.empty') }}
          onRow={(row) => ({
            onClick: () => setDetailId(row.id),
          })}
        />
      )}

      <RunCreateModal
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
