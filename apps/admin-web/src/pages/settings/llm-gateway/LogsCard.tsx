import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Select, Space, Table, Tag } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { showApiError } from '../../../utils/error';
import { formatDateTime } from '../../../utils/timeFormat';
import { gatewayApi } from './api';
import { LLM_LOG_STATUSES } from './constants';
import { statusColor, statusLabel } from './status';
import type { GatewayLogEntry } from './types';

const PAGE_SIZE = 20;

/**
 * W4-1：调用台账卡片。
 * 只读展示网关调用归因：请求 / 解析模型、状态、tokens、延迟与错误码；可按状态过滤。
 */
export default function LogsCard({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const [logs, setLogs] = useState<GatewayLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const pageData = await gatewayApi.listLogs(page, PAGE_SIZE, status);
      setLogs(pageData.rows);
      setTotal(pageData.total);
    } catch (err) {
      setLoadError(err);
      showApiError(err);
    } finally {
      setLoading(false);
    }
  }, [page, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const statusOptions = LLM_LOG_STATUSES.map((s) => ({
    value: s,
    label: statusLabel(t, s),
  }));

  return (
    <Card size={compact ? 'small' : 'default'} title={t('llmGateway.tab.logs')}>
      {loadError ? (
        <Alert type="error" showIcon title={t('llmGateway.common.loadFailed')} />
      ) : null}
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Space wrap>
          <Select
            allowClear
            style={{ minWidth: 180 }}
            value={status ?? undefined}
            placeholder={t('llmGateway.logs.filter.status')}
            options={statusOptions}
            onChange={(v: string | undefined) => setStatus(v ?? null)}
          />
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            {t('llmGateway.logs.refresh')}
          </Button>
        </Space>
        <Table<GatewayLogEntry>
          size="small"
          rowKey={(r) => r.id}
          loading={loading}
          dataSource={logs}
          locale={{ emptyText: t('llmGateway.logs.empty') }}
          pagination={{
            pageSize: PAGE_SIZE,
            current: page,
            total,
            onChange: (p) => setPage(p),
          }}
          columns={[
            {
              title: t('llmGateway.logs.col.time'),
              render: (_: unknown, row) => formatDateTime(row.createdAt),
            },
            {
              title: t('llmGateway.logs.col.requested'),
              dataIndex: 'modelRequested',
            },
            {
              title: t('llmGateway.logs.col.resolved'),
              render: (_: unknown, row) => row.modelResolved ?? '—',
            },
            {
              title: t('llmGateway.logs.col.status'),
              render: (_: unknown, row) => (
                <Tag color={statusColor(row.status)}>
                  {statusLabel(t, row.status)}
                </Tag>
              ),
            },
            {
              title: t('llmGateway.logs.col.tokens'),
              render: (_: unknown, row) =>
                `${row.promptTokens}+${row.completionTokens}`,
            },
            {
              title: t('llmGateway.logs.col.latency'),
              render: (_: unknown, row) => `${row.latencyMs}ms`,
            },
            {
              title: t('llmGateway.logs.col.error'),
              render: (_: unknown, row) => row.errorCode ?? '—',
            },
          ]}
        />
      </Space>
    </Card>
  );
}
