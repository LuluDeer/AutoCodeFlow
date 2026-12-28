/**
 * W4-7：巡检账本抽屉。
 *
 * 展示某 charter 的分页运行账本：状态、命中条数、摘要、单位消耗、错误与时间。
 * 打开时按 charterId 拉取，可按状态过滤。
 */
import { useEffect, useState } from 'react';
import { Drawer, Select, Space, Table, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { employeeDutyApi } from './api';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { RUN_STATUS_LABELS, TRIGGER_SOURCE_LABELS } from './labels';
import type { DutyRunStatus, EmployeeDutyCharter, EmployeeDutyRun } from './types';

interface RunsDrawerProps {
  charter: EmployeeDutyCharter | null;
  onClose: () => void;
}

const STATUS_TAG_COLOR: Record<DutyRunStatus, string> = {
  running: 'processing',
  succeeded: 'success',
  skipped_cooldown: 'default',
  skipped_budget: 'warning',
  failed: 'error',
  missed: 'volcano',
};

export default function RunsDrawer({ charter, onClose }: RunsDrawerProps) {
  const { t } = useTranslation();
  const [runs, setRuns] = useState<EmployeeDutyRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<DutyRunStatus | undefined>(undefined);

  useEffect(() => {
    if (!charter) return;
    let cancelled = false;
    setLoading(true);
    employeeDutyApi
      .runs(charter.id, { status, page: 1, pageSize: 50 })
      .then((page) => {
        if (cancelled) return;
        setRuns(page.items ?? []);
      })
      .catch((err) => showApiError(err, t('employeeDuty.msg.loadFailed')))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [charter, status, t]);

  const statusOptions = (
    ['running', 'succeeded', 'skipped_cooldown', 'skipped_budget', 'failed', 'missed'] as const
  ).map((value) => ({
    value,
    label: t(RUN_STATUS_LABELS[value], {
      defaultValue: value === 'missed' ? 'Missed' : value,
    }),
  }));

  return (
    <Drawer
      open={!!charter}
      title={charter ? `${t('employeeDuty.runs.title')} · ${charter.name}` : t('employeeDuty.runs.title')}
      onClose={onClose}
      size="large"
      destroyOnHidden
    >
      <Space orientation="vertical" style={{ width: '100%' }} size="middle">
        <Select
          allowClear
          placeholder={t('employeeDuty.runs.status')}
          options={statusOptions}
          value={status}
          onChange={(v) => setStatus(v)}
          style={{ minWidth: 180 }}
        />
        <Table<EmployeeDutyRun>
          rowKey="id"
          loading={loading}
          dataSource={runs}
          locale={{ emptyText: t('employeeDuty.runs.empty') }}
          pagination={false}
          columns={[
            {
              title: t('employeeDuty.runs.status'),
              dataIndex: 'status',
              render: (value: DutyRunStatus) => (
                <Tag color={STATUS_TAG_COLOR[value]}>
                  {t(RUN_STATUS_LABELS[value], {
                    defaultValue: value === 'missed' ? 'Missed' : value,
                  })}
                </Tag>
              ),
            },
            {
              title: t('employeeDuty.source.title'),
              dataIndex: 'triggerSource',
              render: (value: 'cron' | 'manual') => t(TRIGGER_SOURCE_LABELS[value]),
            },
            {
              title: t('employeeDuty.runs.matchedCount'),
              dataIndex: 'matchedCount',
              width: 90,
            },
            {
              title: t('employeeDuty.runs.summary'),
              dataIndex: 'summary',
              render: (value: string | null) => value ?? '-',
            },
            {
              title: t('employeeDuty.runs.unitUsage'),
              dataIndex: 'unitUsage',
              width: 90,
            },
            {
              title: t('employeeDuty.runs.error'),
              dataIndex: 'error',
              render: (value: string | null) =>
                value ? <Typography.Text type="danger">{value}</Typography.Text> : '-',
            },
            {
              title: t('employeeDuty.runs.startedAt'),
              dataIndex: 'startedAt',
              render: (value: string) => formatDateTime(value),
            },
            {
              title: t('employeeDuty.runs.finishedAt'),
              dataIndex: 'finishedAt',
              render: (value: string | null) => (value ? formatDateTime(value) : '-'),
            },
          ]}
        />
      </Space>
    </Drawer>
  );
}
