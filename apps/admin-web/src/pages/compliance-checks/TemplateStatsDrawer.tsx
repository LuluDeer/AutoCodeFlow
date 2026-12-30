/**
 * W7-9 模板统计抽屉：累计运行数、最近一次结果与最近 20 次已完成运行通过率。
 */
import { useCallback, useEffect, useState } from 'react';
import { Descriptions, Drawer, Empty, Space, Spin, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { formatNumber, formatPercent } from '../../utils/numberFormat';
import { formatDateTime } from '../../utils/timeFormat';
import { getComplianceCheckTemplateStats } from '../../api/complianceChecks';
import { runStatusLabel, RUN_STATUS_COLORS } from './labels';
import type {
  ComplianceCheckRunSummary,
  ComplianceCheckTemplate,
  ComplianceCheckTemplateStats,
} from './types';

const { Text } = Typography;

interface TemplateStatsDrawerProps {
  template: ComplianceCheckTemplate | null;
  onClose: () => void;
}

type LoadState = 'loading' | 'ready' | 'error';

export default function TemplateStatsDrawer({ template, onClose }: TemplateStatsDrawerProps) {
  const { t } = useTranslation();
  const [stats, setStats] = useState<ComplianceCheckTemplateStats | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState<unknown>(null);

  const templateId = template?.id ?? null;

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!templateId) return;
      setState('loading');
      setError(null);
      try {
        const data = await getComplianceCheckTemplateStats(templateId, signal);
        if (signal?.aborted) return;
        setStats(data);
        setState('ready');
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
        setState('error');
      }
    },
    [templateId],
  );

  useEffect(() => {
    if (!templateId) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [templateId, load]);

  const columns: ColumnsType<ComplianceCheckRunSummary> = [
    {
      title: t('complianceChecks.templates.stats.col.runId'),
      dataIndex: 'runId',
      ellipsis: true,
    },
    {
      title: t('complianceChecks.templates.stats.col.completedAt'),
      dataIndex: 'completedAt',
      width: 180,
      render: (value: string | null) =>
        value ? formatDateTime(value) : t('complianceChecks.value.unset'),
    },
    {
      title: t('complianceChecks.templates.stats.col.summary'),
      key: 'summary',
      width: 180,
      render: (_: unknown, row: ComplianceCheckRunSummary) =>
        t('complianceChecks.templates.stats.summary', {
          passed: row.passedItems,
          failed: row.failedItems,
          total: row.totalItems,
        }),
    },
    {
      title: t('complianceChecks.templates.stats.col.passRate'),
      dataIndex: 'passRate',
      width: 110,
      render: (value: number) => formatPercent(value),
    },
  ];

  return (
    <Drawer
      open={template !== null}
      title={t('complianceChecks.templates.statsTitle')}
      onClose={onClose}
      size={680}
      destroyOnHidden
    >
      {state === 'error' ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : state === 'loading' || !stats ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 32 }}>
          <Spin />
        </div>
      ) : (
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Text type="secondary">{template?.name}</Text>
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label={t('complianceChecks.templates.stats.totalRuns')}>
              {formatNumber(stats.totalRuns)}
            </Descriptions.Item>
            <Descriptions.Item label={t('complianceChecks.templates.stats.completedRuns')}>
              {formatNumber(stats.completedRuns)}
            </Descriptions.Item>
            <Descriptions.Item label={t('complianceChecks.templates.stats.lastRun')}>
              {stats.lastRun ? (
                <Space orientation="horizontal" size="small" wrap>
                  <Tag color={RUN_STATUS_COLORS[stats.lastRun.status]}>
                    {runStatusLabel(t, stats.lastRun.status)}
                  </Tag>
                  <Text>{stats.lastRun.runId}</Text>
                  <Text type="secondary">
                    {t('complianceChecks.templates.stats.summary', {
                      passed: stats.lastRun.passedItems,
                      failed: stats.lastRun.failedItems,
                      total: stats.lastRun.totalItems,
                    })}
                  </Text>
                  <Text type="secondary">{formatPercent(stats.lastRun.passRate)}</Text>
                </Space>
              ) : (
                t('complianceChecks.value.unset')
              )}
            </Descriptions.Item>
          </Descriptions>
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <Text strong>{t('complianceChecks.templates.stats.recentRuns')}</Text>
            <Table<ComplianceCheckRunSummary>
              rowKey="runId"
              size="small"
              columns={columns}
              dataSource={stats.recentRuns}
              pagination={{ pageSize: 10, hideOnSinglePage: true }}
              locale={{
                emptyText: <Empty description={t('complianceChecks.templates.stats.empty')} />,
              }}
            />
          </Space>
        </Space>
      )}
    </Drawer>
  );
}
