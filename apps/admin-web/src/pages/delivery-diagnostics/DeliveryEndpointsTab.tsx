// ALLOW: Wave 44–58 功能与测试集中本文件（DeliveryEndpointsTab@L134 函数体 495 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Tab 2 — Per-Destination Endpoint Health Scorecards.
 *
 * Displays per-destination success rate, consecutive failures, dead-letter
 * count, P95 latency, last sanitized error, and actionable root-cause
 * recommendation with status (`failing` / `degraded` / `healthy`) & source
 * filters, plus one-click drill-down into Tab 1 (Failures).
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Alert,
  Badge,
  Button,
  Empty,
  Input,
  Progress,
  Segmented,
  Select,
  Skeleton,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  AppstoreOutlined,
  BulbOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  UnorderedListOutlined,
  WarningOutlined,
} from '@ant-design/icons';

import {
  DELIVERY_ENDPOINT_SOURCES,
  listDeliveryEndpoints,
  type DeliveryEndpointHealthStatus,
  type DeliverySource,
} from '../../api/deliveryDiagnostics';
import StateError from '../../components/StateError';
import { SectionBlock } from '../../components/ui/page-kit';
import { copyText } from '../../utils/clipboard';
import { formatDateTime, formatLatencyMs } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  errorCategoryMeta,
  formatSuccessRate,
  HEALTH_STATUS_TAG_COLOR,
  healthStatusLabel,
  SOURCE_TAG_COLOR,
  sourceLabel,
  sourceShortLabel,
  successRateTone,
} from './deliveryDiagnosticsMeta';
import type {
  BiFn,
  DeliveryDiagnosticsEndpointScorecard,
  DeliveryDiagnosticsEndpointsSummary,
} from './types';

const { Text } = Typography;

type StatusFilterValue = 'all' | DeliveryEndpointHealthStatus;
type ViewMode = 'cards' | 'table';

const EMPTY_ENDPOINTS_SUMMARY: DeliveryDiagnosticsEndpointsSummary = {
  total: 0,
  healthy: 0,
  degraded: 0,
  failing: 0,
};

export interface DeliveryEndpointsTabProps {
  windowHours: number;
  refreshSeq: number;
  externalSource?: DeliverySource;
  onInspectEndpointFailures: (scorecard: DeliveryDiagnosticsEndpointScorecard) => void;
  onSummaryChange?: (summary: DeliveryDiagnosticsEndpointsSummary) => void;
  bi: BiFn;
}

async function copyEndpoint(text: string, bi: BiFn) {
  if (await copyText(text)) {
    message.success(bi('已复制端点地址', 'Endpoint copied'));
  } else {
    message.error(bi('复制失败', 'Failed to copy'));
  }
}

function statusIcon(status: DeliveryEndpointHealthStatus) {
  if (status === 'failing') return <CloseCircleOutlined />;
  if (status === 'degraded') return <ExclamationCircleOutlined />;
  return <CheckCircleOutlined />;
}

const ENDPOINT_COUNT_BADGE_STYLES: Record<'neutral' | 'danger' | 'warning' | 'success', CSSProperties> = {
  neutral: {
    backgroundColor: 'var(--acf-color-neutral-bg)',
    color: 'var(--acf-color-neutral-text)',
    boxShadow: '0 0 0 1px var(--acf-color-neutral-border) inset',
  },
  danger: {
    backgroundColor: 'var(--acf-color-danger-bg)',
    color: 'var(--acf-color-danger-text)',
    boxShadow: '0 0 0 1px var(--acf-color-danger-border) inset',
  },
  warning: {
    backgroundColor: 'var(--acf-color-warning-bg)',
    color: 'var(--acf-color-warning-text)',
    boxShadow: '0 0 0 1px var(--acf-color-warning-border) inset',
  },
  success: {
    backgroundColor: 'var(--acf-color-success-bg)',
    color: 'var(--acf-color-success-text)',
    boxShadow: '0 0 0 1px var(--acf-color-success-border) inset',
  },
};

export default function DeliveryEndpointsTab({
  windowHours,
  refreshSeq,
  externalSource,
  onInspectEndpointFailures,
  onSummaryChange,
  bi,
}: DeliveryEndpointsTabProps) {
  const [sourceFilter, setSourceFilter] = useState<DeliverySource | undefined>(undefined);
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('all');
  const [keyword, setKeyword] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('cards');
  const [localReloadSeq, setLocalReloadSeq] = useState(0);

  const [items, setItems] = useState<DeliveryDiagnosticsEndpointScorecard[]>([]);
  const [summary, setSummary] = useState<DeliveryDiagnosticsEndpointsSummary>(
    EMPTY_ENDPOINTS_SUMMARY,
  );
  const [degraded, setDegraded] = useState(false);
  const [degradedSources, setDegradedSources] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);

  useEffect(() => {
    if (externalSource === undefined) {
      setSourceFilter(undefined);
    } else if (
      (DELIVERY_ENDPOINT_SOURCES as readonly string[]).includes(externalSource)
    ) {
      setSourceFilter(externalSource);
    }
  }, [externalSource]);

  const fetchEndpoints = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await listDeliveryEndpoints(
          {
            windowHours,
            ...(sourceFilter ? { source: sourceFilter } : {}),
            ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
          },
          signal,
        );
        if (signal?.aborted) return;
        setItems(res.items);
        setSummary(res.summary);
        setDegraded(res.degraded);
        setDegradedSources(res.degradedSources);
        onSummaryChange?.(res.summary);
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setLoadError(err);
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [windowHours, sourceFilter, statusFilter, onSummaryChange],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchEndpoints(controller.signal);
    return () => controller.abort();
  }, [fetchEndpoints, refreshSeq, localReloadSeq]);

  const visibleItems = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    if (!needle) return items;
    return items.filter(
      (item) =>
        item.endpoint.toLowerCase().includes(needle) ||
        item.channel.toLowerCase().includes(needle) ||
        item.targetId.toLowerCase().includes(needle) ||
        (item.lastError ?? '').toLowerCase().includes(needle) ||
        item.recommendation.toLowerCase().includes(needle),
    );
  }, [items, keyword]);

  const resetFilters = () => {
    setSourceFilter(undefined);
    setStatusFilter('all');
    setKeyword('');
  };

  const tableColumns = useMemo<ColumnsType<DeliveryDiagnosticsEndpointScorecard>>(
    () => [
      {
        title: bi('健康状态', 'Health'),
        dataIndex: 'status',
        width: 120,
        render: (status: DeliveryEndpointHealthStatus, row) => (
          <Space orientation="vertical" size={4}>
            <Tag icon={statusIcon(status)} color={HEALTH_STATUS_TAG_COLOR[status]} style={{ margin: 0 }}>
              {healthStatusLabel(status, bi)}
            </Tag>
            {!row.enabled ? (
              <Tag color="default" style={{ margin: 0, fontSize: 10 }}>
                {bi('已停用', 'Disabled')}
              </Tag>
            ) : null}
          </Space>
        ),
      },
      {
        title: bi('来源 / 端点', 'Source & Endpoint'),
        key: 'endpoint',
        width: 280,
        render: (_: unknown, row) => (
          <div className="dd-endpoint-cell">
            <Space size={6} wrap>
              <Tag color={SOURCE_TAG_COLOR[row.source]} style={{ margin: 0 }}>
                {sourceShortLabel(row.source, bi)}
              </Tag>
              <Tag style={{ margin: 0 }}>{row.channel}</Tag>
            </Space>
            <Tooltip title={row.endpoint}>
              <span className="dd-endpoint-url">{row.endpoint}</span>
            </Tooltip>
          </div>
        ),
      },
      {
        title: bi('成功率 / 窗口统计', 'Success Rate'),
        key: 'rate',
        width: 155,
        render: (_: unknown, row) => {
          const tone = successRateTone(row.successRate);
          return (
            <Space orientation="vertical" size={0}>
              <Text strong className={`dd-scorecard-stat-val--${tone}`}>
                {formatSuccessRate(row.successRate)}
              </Text>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {bi('成功', 'OK')} {row.deliveredInWindow} / {bi('失败', 'Fail')} {row.failedInWindow}
              </Text>
            </Space>
          );
        },
      },
      {
        title: bi('连败 / 死信 / P95', 'Streak / DLQ / P95'),
        key: 'metrics',
        width: 165,
        render: (_: unknown, row) => (
          <Space orientation="vertical" size={2}>
            <Text style={{ fontSize: 12 }}>
              {bi('连败', 'Streak')}:{' '}
              <Text strong type={row.consecutiveFailures >= 3 ? 'danger' : undefined}>
                {row.consecutiveFailures}
              </Text>{' '}
              · {bi('死信', 'DLQ')}: <Text strong>{row.deadLetterCount}</Text>
            </Text>
            <Text type="secondary" style={{ fontSize: 11 }}>
              P95: {formatLatencyMs(row.p95LatencyMs)}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('最近错误与处置建议', 'Last Error & Recommendation'),
        key: 'rec',
        width: 340,
        render: (_: unknown, row) => (
          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            {row.lastError ? (
              <Tooltip title={row.lastError}>
                <span className="dd-error-excerpt">{row.lastError}</span>
              </Tooltip>
            ) : null}
            <Text style={{ fontSize: 12 }}>{row.recommendation}</Text>
          </Space>
        ),
      },
      {
        title: bi('操作', 'Actions'),
        key: 'actions',
        fixed: 'right',
        width: 115,
        render: (_: unknown, row) => (
          <Button
            type="link"
            size="small"
            icon={<RightOutlined />}
            onClick={() => onInspectEndpointFailures(row)}
          >
            {bi('查失败', 'Failures')}
          </Button>
        ),
      },
    ],
    [bi, onInspectEndpointFailures],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      {degraded ? (
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          title={bi(
            `部分来源的端点评分读取降级：${degradedSources.map((s) => sourceLabel(s, bi)).join(' · ')}`,
            `Endpoint scorecards degraded for sources: ${degradedSources.map((s) => sourceLabel(s, bi)).join(', ')}`,
          )}
        />
      ) : null}

      {/* Filter & Status Summary Bar */}
      <SectionBlock>
        <div className="dd-filter-bar">
          <Segmented<StatusFilterValue>
            value={statusFilter}
            onChange={(val) => setStatusFilter(val)}
            data-testid="delivery-endpoints-status-filter"
            options={[
              {
                value: 'all',
                label: (
                  <Space size={6}>
                    <span>{bi('全部端点', 'All')}</span>
                    <Badge count={summary.total} showZero style={ENDPOINT_COUNT_BADGE_STYLES.neutral} />
                  </Space>
                ),
              },
              {
                value: 'failing',
                label: (
                  <Space size={6}>
                    <span>{bi('异常故障', 'Failing')}</span>
                    <Badge count={summary.failing} showZero style={ENDPOINT_COUNT_BADGE_STYLES.danger} />
                  </Space>
                ),
              },
              {
                value: 'degraded',
                label: (
                  <Space size={6}>
                    <span>{bi('降级', 'Degraded')}</span>
                    <Badge count={summary.degraded} showZero style={ENDPOINT_COUNT_BADGE_STYLES.warning} />
                  </Space>
                ),
              },
              {
                value: 'healthy',
                label: (
                  <Space size={6}>
                    <span>{bi('健康', 'Healthy')}</span>
                    <Badge count={summary.healthy} showZero style={ENDPOINT_COUNT_BADGE_STYLES.success} />
                  </Space>
                ),
              },
            ]}
          />

          <Space wrap size="small">
            <Select<DeliverySource>
              allowClear
              value={sourceFilter}
              onChange={(val) => setSourceFilter(val)}
              placeholder={bi('按来源筛选', 'Filter by Source')}
              style={{ width: 185 }}
              options={DELIVERY_ENDPOINT_SOURCES.map((s) => ({
                value: s,
                label: sourceLabel(s, bi),
              }))}
              data-testid="delivery-endpoints-source-filter"
            />
            <Input
              allowClear
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              prefix={<SearchOutlined />}
              placeholder={bi('搜索端点 / 渠道 / 错误…', 'Search endpoint, channel, error…')}
              style={{ width: 225 }}
            />
            <Segmented<ViewMode>
              value={viewMode}
              onChange={(val) => setViewMode(val)}
              options={[
                {
                  value: 'cards',
                  icon: <AppstoreOutlined />,
                  label: bi('评分卡', 'Cards'),
                },
                {
                  value: 'table',
                  icon: <UnorderedListOutlined />,
                  label: bi('列表', 'Table'),
                },
              ]}
            />
            <Button icon={<ClearOutlined />} onClick={resetFilters}>
              {bi('重置', 'Reset')}
            </Button>
            <Button
              icon={<ReloadOutlined />}
              onClick={() => setLocalReloadSeq((n) => n + 1)}
            >
              {bi('刷新', 'Refresh')}
            </Button>
          </Space>
        </div>
      </SectionBlock>

      {/* Scorecards Content */}
      {loadError ? (
        <StateError error={loadError} onRetry={() => setLocalReloadSeq((n) => n + 1)} />
      ) : loading && visibleItems.length === 0 ? (
        <div className="dd-scorecard-grid">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div key={idx} className="dd-scorecard">
              <Skeleton active paragraph={{ rows: 3 }} />
            </div>
          ))}
        </div>
      ) : visibleItems.length === 0 ? (
        <SectionBlock>
          <Empty
            description={bi(
              '当前筛选条件下暂无目标端点评分卡',
              'No destination endpoint scorecards match the current filters',
            )}
          />
        </SectionBlock>
      ) : viewMode === 'table' ? (
        <SectionBlock>
          <Table<DeliveryDiagnosticsEndpointScorecard>
            rowKey={(r) => `${r.source}:${r.targetId}`}
            loading={loading}
            dataSource={visibleItems}
            columns={tableColumns}
            scroll={{ x: 1180 }}
            pagination={{ pageSize: 20, showSizeChanger: true }}
          />
        </SectionBlock>
      ) : (
        <div className="dd-scorecard-grid" data-testid="delivery-endpoints-scorecard-grid">
          {visibleItems.map((card) => {
            const rateTone = successRateTone(card.successRate);
            const errMeta = card.lastErrorCategory
              ? errorCategoryMeta(card.lastErrorCategory, bi)
              : null;

            return (
              <article
                key={`${card.source}:${card.targetId}`}
                className={`dd-scorecard dd-scorecard--${card.status}`}
                data-testid="delivery-endpoint-scorecard"
              >
                {/* Header */}
                <div className="dd-scorecard-head">
                  <Space orientation="vertical" size={6} style={{ minWidth: 0, flex: 1 }}>
                    <Space wrap size={[6, 4]}>
                      <Tag
                        icon={statusIcon(card.status)}
                        color={HEALTH_STATUS_TAG_COLOR[card.status]}
                        style={{ margin: 0 }}
                      >
                        {healthStatusLabel(card.status, bi)}
                      </Tag>
                      <Tag color={SOURCE_TAG_COLOR[card.source]} style={{ margin: 0 }}>
                        {sourceShortLabel(card.source, bi)}
                      </Tag>
                      <Tag style={{ margin: 0 }}>{card.channel}</Tag>
                      {!card.enabled ? (
                        <Tag color="default" style={{ margin: 0 }}>
                          {bi('已停用', 'Disabled')}
                        </Tag>
                      ) : null}
                    </Space>
                    <Space size={4} align="start">
                      <span className="dd-scorecard-endpoint">{card.endpoint}</span>
                      <Button
                        type="text"
                        size="small"
                        aria-label={bi('复制端点', 'Copy endpoint')}
                        icon={<CopyOutlined />}
                        onClick={() => void copyEndpoint(card.endpoint, bi)}
                      />
                    </Space>
                  </Space>
                </div>

                {/* Metrics Row */}
                <div className="dd-scorecard-metrics">
                  <div className="dd-scorecard-stat">
                    <span className="dd-scorecard-stat-label">{bi('成功率', 'Success Rate')}</span>
                    <span className={`dd-scorecard-stat-val dd-scorecard-stat-val--${rateTone}`}>
                      {formatSuccessRate(card.successRate)}
                    </span>
                    {card.successRate !== null ? (
                      <Progress
                        percent={Math.round(card.successRate)}
                        showInfo={false}
                        size="small"
                        status={
                          card.status === 'failing'
                            ? 'exception'
                            : card.status === 'healthy'
                              ? 'success'
                              : 'normal'
                        }
                        style={{ margin: 0 }}
                      />
                    ) : null}
                  </div>
                  <div className="dd-scorecard-stat">
                    <span className="dd-scorecard-stat-label">{bi('连续失败', 'Consecutive')}</span>
                    <span
                      className={`dd-scorecard-stat-val ${
                        card.consecutiveFailures >= 3
                          ? 'dd-scorecard-stat-val--danger'
                          : card.consecutiveFailures > 0
                            ? 'dd-scorecard-stat-val--warning'
                            : ''
                      }`}
                    >
                      {card.consecutiveFailures}
                    </span>
                  </div>
                  <div className="dd-scorecard-stat">
                    <span className="dd-scorecard-stat-label">{bi('死信积压', 'Dead Letters')}</span>
                    <span
                      className={`dd-scorecard-stat-val ${
                        card.deadLetterCount > 0 ? 'dd-scorecard-stat-val--warning' : ''
                      }`}
                    >
                      {card.deadLetterCount}
                    </span>
                  </div>
                  <div className="dd-scorecard-stat">
                    <span className="dd-scorecard-stat-label">{bi('P95 延迟', 'P95 Latency')}</span>
                    <span className="dd-scorecard-stat-val">
                      {formatLatencyMs(card.p95LatencyMs)}
                    </span>
                  </div>
                </div>

                {/* Last Sanitized Error */}
                {card.lastError ? (
                  <div className="dd-scorecard-error-box">
                    <Space wrap size={[6, 4]} style={{ marginBottom: 4 }}>
                      <Text strong style={{ fontSize: 11, color: 'inherit' }}>
                        {bi('最近错误', 'Last Error')}
                      </Text>
                      {errMeta ? (
                        <Tag color={errMeta.tagColor} style={{ margin: 0, fontSize: 10 }}>
                          {errMeta.label}
                        </Tag>
                      ) : null}
                      {card.lastFailureAt ? (
                        <Text style={{ fontSize: 11, color: 'inherit', opacity: 0.85 }}>
                          {formatDateTime(card.lastFailureAt)}
                        </Text>
                      ) : null}
                    </Space>
                    <div className="dd-mono">{card.lastError}</div>
                  </div>
                ) : null}

                {/* Actionable Root-Cause Recommendation */}
                <div className={`dd-scorecard-rec dd-scorecard-rec--${card.recommendedAction}`}>
                  <BulbOutlined style={{ marginTop: 2, flexShrink: 0 }} />
                  <div>
                    <Text strong style={{ fontSize: 12, color: 'inherit', marginRight: 6 }}>
                      {bi('根因建议：', 'Recommendation:')}
                    </Text>
                    <span>{card.recommendation}</span>
                  </div>
                </div>

                {/* Card Footer */}
                <div className="dd-scorecard-footer">
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {bi(
                      `窗口成功 ${card.deliveredInWindow} · 失败 ${card.failedInWindow}`,
                      `Window OK ${card.deliveredInWindow} · Failed ${card.failedInWindow}`,
                    )}
                  </Text>
                  <Button
                    type="link"
                    size="small"
                    icon={<RightOutlined />}
                    onClick={() => onInspectEndpointFailures(card)}
                  >
                    {bi('查看失败明细', 'Inspect Failures')}
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </Space>
  );
}
