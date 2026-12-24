/**
 * W14-3：个人自动化 cron 调度计划面板。
 *
 * 数据来自 `/api/personal-automation-schedules`（分页，后端按 JWT 隔离），
 * 并行拉取 `/api/personal-automations` 按 `automationId` 关联规则名称；
 * 关联不到时展示截断的 automationId 与「未找到对应规则」标记。
 * 所有文案走 i18n（unit `personalAutomationSchedules`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Empty,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  listPersonalAutomationSchedules,
  runPersonalAutomationSchedule,
} from '../../api/personalAutomationSchedules';
import { listPersonalAutomations } from '../../api/personalAutomations';
import type { PersonalAutomation } from '../personal-automations/types';
import { runStatusColor, runStatusLabel, shortId } from './labels';
import type {
  PersonalAutomationSchedule,
  PersonalAutomationScheduleRunStatus,
} from './types';

const DEFAULT_PAGE_SIZE = 20;

export default function PersonalAutomationSchedulesPanel() {
  const { t } = useTranslation();

  const [rows, setRows] = useState<PersonalAutomationSchedule[]>([]);
  const [rules, setRules] = useState<PersonalAutomation[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [runningId, setRunningId] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const [scheduleData, ruleData] = await Promise.all([
          listPersonalAutomationSchedules({ page, pageSize }, signal),
          listPersonalAutomations(signal),
        ]);
        if (signal?.aborted) return;
        setRows(scheduleData.items);
        setTotal(scheduleData.total);
        setRules(ruleData.items ?? []);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const ruleById = useMemo(() => {
    const map = new Map<string, PersonalAutomation>();
    for (const rule of rules) map.set(rule.id, rule);
    return map;
  }, [rules]);

  const handleRunNow = useCallback(
    async (record: PersonalAutomationSchedule) => {
      setRunningId(record.id);
      try {
        const result = await runPersonalAutomationSchedule(record.id);
        if (result.status === 'failed') {
          message.warning(
            t('personalAutomationSchedules.runRecordedFailed', {
              detail: result.lastError ?? t('personalAutomationSchedules.noLastError'),
            }),
          );
        } else if (result.matched === 0) {
          message.info(t('personalAutomationSchedules.cooldownMerged'));
        } else {
          message.success(t('personalAutomationSchedules.runSuccess'));
        }
        await load();
      } catch (error: unknown) {
        showApiError(error, t('personalAutomationSchedules.runFailed'));
      } finally {
        setRunningId(null);
      }
    },
    [load, t],
  );

  const columns = useMemo<ColumnsType<PersonalAutomationSchedule>>(
    () => [
      {
        title: t('personalAutomationSchedules.columns.automation'),
        key: 'automation',
        width: 240,
        render: (_: unknown, record: PersonalAutomationSchedule) => {
          const rule = ruleById.get(record.automationId);
          if (rule) {
            return (
              <Space orientation="vertical" size={2}>
                <Typography.Text strong>{rule.name}</Typography.Text>
                <Space size={4} wrap>
                  <Tag color={rule.enabled ? 'blue' : 'default'}>
                    {t('personalAutomationSchedules.ruleLinked')}
                  </Tag>
                </Space>
              </Space>
            );
          }
          return (
            <Space orientation="vertical" size={2}>
              <Typography.Text code title={record.automationId}>
                {shortId(record.automationId)}
              </Typography.Text>
              <Tag color="warning">{t('personalAutomationSchedules.ruleMissing')}</Tag>
            </Space>
          );
        },
      },
      {
        title: t('personalAutomationSchedules.columns.cron'),
        dataIndex: 'cron',
        width: 170,
        render: (value: string) => (
          <Typography.Text code style={{ fontFamily: 'monospace' }}>
            {value}
          </Typography.Text>
        ),
      },
      {
        title: t('personalAutomationSchedules.columns.enabled'),
        dataIndex: 'enabled',
        width: 110,
        render: (value: boolean) =>
          value ? (
            <Tag color="green">{t('personalAutomationSchedules.enabled')}</Tag>
          ) : (
            <Tag>{t('personalAutomationSchedules.disabled')}</Tag>
          ),
      },
      {
        title: t('personalAutomationSchedules.columns.nextRunAt'),
        dataIndex: 'nextRunAt',
        width: 190,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('personalAutomationSchedules.columns.lastRunAt'),
        dataIndex: 'lastRunAt',
        width: 190,
        render: (value: string | null) => formatDateTime(value),
      },
      {
        title: t('personalAutomationSchedules.columns.lastStatus'),
        dataIndex: 'lastStatus',
        width: 200,
        render: (
          value: PersonalAutomationScheduleRunStatus | null,
          record: PersonalAutomationSchedule,
        ) => {
          if (!value) return <span>—</span>;
          return (
            <Space orientation="vertical" size={2}>
              <Tag color={runStatusColor(value)}>{runStatusLabel(t, value)}</Tag>
              {value === 'failed' && record.lastError ? (
                <Typography.Text
                  type="danger"
                  ellipsis
                  style={{ maxWidth: 200, fontSize: 12 }}
                  title={record.lastError}
                >
                  {record.lastError}
                </Typography.Text>
              ) : null}
            </Space>
          );
        },
      },
      {
        title: t('personalAutomationSchedules.columns.actions'),
        key: 'actions',
        width: 130,
        render: (_: unknown, record: PersonalAutomationSchedule) => (
          <Button
            size="small"
            type="primary"
            ghost
            data-testid={`schedule-run-now-${record.id}`}
            loading={runningId === record.id}
            onClick={() => void handleRunNow(record)}
          >
            {t('personalAutomationSchedules.runNow')}
          </Button>
        ),
      },
    ],
    [t, ruleById, runningId, handleRunNow],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap size="middle" style={{ width: '100%', justifyContent: 'space-between' }}>
        <Space wrap size="middle">
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void load()}
          >
            {t('personalAutomationSchedules.refreshLabel')}
          </Button>
          <Typography.Text
            type="secondary"
            data-testid="personal-automation-schedules-total"
          >
            {t('personalAutomationSchedules.total', { total })}
          </Typography.Text>
        </Space>
        <Typography.Text type="secondary">
          {t('personalAutomationSchedules.cronHint')}
        </Typography.Text>
      </Space>

      {loadError ? (
        <StateError
          error={loadError}
          title={t('personalAutomationSchedules.loadFailed')}
          onRetry={() => void load()}
        />
      ) : (
        <Table<PersonalAutomationSchedule>
          data-testid="personal-automation-schedules-table"
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          scroll={{ x: 1180 }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('personalAutomationSchedules.empty')}
              />
            ),
          }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: [10, 20, 50],
            showTotal: (count) => t('personalAutomationSchedules.total', { total: count }),
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPageSize !== pageSize ? 1 : nextPage);
              setPageSize(nextPageSize);
            },
          }}
        />
      )}
    </Space>
  );
}
