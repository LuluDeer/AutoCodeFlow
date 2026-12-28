import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Select, Space, Table, Tag, Tooltip } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { showApiError } from '../../../utils/error';
import { groupDigits } from '../../../utils/number-format';
import { formatDateTime } from '../../../utils/timeFormat';
import { gatewayApi } from './api';
import { LLM_LOG_STATUSES } from './constants';
import { statusColor, statusLabel } from './status';
import type { GatewayLogEntry } from './types';

const PAGE_SIZE = 20;

type GatewayLogRow = GatewayLogEntry & {
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  cacheSavingsMicroUsd?: number;
};

function formatUsdFromMicro(microUsd: number): string {
  const usd = microUsd / 1_000_000;
  if (usd >= 0.01) {
    return `$${usd.toFixed(4).replace(/(\.\d{2,}?)0+$/, '$1')}`;
  }
  return `$${usd.toFixed(6).replace(/(\.\d{4,}?)0+$/, '$1')}`;
}

/**
 * W4-1：调用台账卡片。
 * 只读展示网关调用归因：请求 / 解析模型、状态、tokens、延迟与错误码；可按状态过滤。
 */
export default function LogsCard({ compact = false }: { compact?: boolean }) {
  const { t, i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const bi = (zhText: string, enText: string) => (isEn ? enText : zhText);
  const [logs, setLogs] = useState<GatewayLogRow[]>([]);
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
        <Table<GatewayLogRow>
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
              render: (_: unknown, row) => {
                const cachedInput = row.cachedInputTokens ?? 0;
                const cacheWrite = row.cacheWriteTokens ?? 0;
                const reasoning = row.reasoningTokens ?? 0;
                const cacheSavings = row.cacheSavingsMicroUsd ?? 0;
                const hasCache = cachedInput > 0 || cacheSavings > 0;
                const hasCacheWrite = cacheWrite > 0;
                const hasReasoning = reasoning > 0;

                if (!hasCache && !hasCacheWrite && !hasReasoning) {
                  return `${row.promptTokens}+${row.completionTokens}`;
                }

                const cacheTooltipParts: string[] = [];
                if (cachedInput > 0) {
                  cacheTooltipParts.push(
                    bi(
                      `缓存命中输入：${groupDigits(cachedInput)} tokens`,
                      `Cached input: ${groupDigits(cachedInput)} tokens`,
                    ),
                  );
                }
                if (cacheWrite > 0) {
                  cacheTooltipParts.push(
                    bi(
                      `缓存写入：${groupDigits(cacheWrite)} tokens`,
                      `Cache write: ${groupDigits(cacheWrite)} tokens`,
                    ),
                  );
                }
                if (cacheSavings > 0) {
                  cacheTooltipParts.push(
                    bi(
                      `缓存节省：${formatUsdFromMicro(cacheSavings)}（${groupDigits(cacheSavings)} 微美元）`,
                      `Cache savings: ${formatUsdFromMicro(cacheSavings)} (${groupDigits(cacheSavings)} micro USD)`,
                    ),
                  );
                }

                return (
                  <Space size={4} wrap>
                    <span>{`${row.promptTokens}+${row.completionTokens}`}</span>
                    {hasCache ? (
                      <Tooltip title={cacheTooltipParts.join(' · ')}>
                        <Tag color="green" style={{ marginInlineEnd: 0 }}>
                          {cachedInput > 0
                            ? bi(
                                `缓存 ${groupDigits(cachedInput)}`,
                                `Cache ${groupDigits(cachedInput)}`,
                              )
                            : bi('缓存节省', 'Cache saved')}
                          {cacheSavings > 0
                            ? ` (-${formatUsdFromMicro(cacheSavings)})`
                            : ''}
                        </Tag>
                      </Tooltip>
                    ) : null}
                    {!hasCache && hasCacheWrite ? (
                      <Tooltip title={cacheTooltipParts.join(' · ')}>
                        <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                          {bi(
                            `写缓存 ${groupDigits(cacheWrite)}`,
                            `Cache W ${groupDigits(cacheWrite)}`,
                          )}
                        </Tag>
                      </Tooltip>
                    ) : null}
                    {hasReasoning ? (
                      <Tooltip
                        title={bi(
                          `推理 / 思考 Token：${groupDigits(reasoning)}`,
                          `Reasoning tokens: ${groupDigits(reasoning)}`,
                        )}
                      >
                        <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                          {bi(
                            `推理 ${groupDigits(reasoning)}`,
                            `Reasoning ${groupDigits(reasoning)}`,
                          )}
                        </Tag>
                      </Tooltip>
                    ) : null}
                  </Space>
                );
              },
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
