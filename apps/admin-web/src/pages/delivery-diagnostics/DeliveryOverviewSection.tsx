// ALLOW: Wave 44–58 功能与测试集中本文件（DeliveryOverviewSection@L65 函数体 387 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Overview KPI Row, Degraded Sources Alert, Per-Source Breakdown Pills,
 * and Top Failing Endpoints strip for Delivery Diagnostics.
 */
import {
  Alert,
  Button,
  Collapse,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  ApiOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  FilterOutlined,
  InboxOutlined,
  RightOutlined,
  SendOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';

import type { DeliverySource } from '../../api/deliveryDiagnostics';
import { formatDateTime, formatLatencyMs } from '../../utils/timeFormat';
import {
  buildDrilldownEndpointNeedle,
  formatElapsedAge,
  formatSuccessRate,
  latencyBasisLabel,
  SOURCE_TAG_COLOR,
  sourceLabel,
  sourceShortLabel,
  successRateTone,
} from './deliveryDiagnosticsMeta';
import type {
  BiFn,
  DeliveryDiagnosticsSummaryResponse,
  DeliveryDiagnosticsTopFailing,
} from './types';

const { Text } = Typography;

export interface DeliveryOverviewSectionProps {
  summary: DeliveryDiagnosticsSummaryResponse | null;
  loading: boolean;
  activeSourceFilter?: DeliverySource;
  onSelectSource: (source: DeliverySource | undefined) => void;
  onInspectTopFailing: (item: DeliveryDiagnosticsTopFailing) => void;
  bi: BiFn;
}

export default function DeliveryOverviewSection({
  summary,
  loading,
  activeSourceFilter,
  onSelectSource,
  onInspectTopFailing,
  bi,
}: DeliveryOverviewSectionProps) {
  if (loading && !summary) {
    return (
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <div className="dd-kpi-grid" data-testid="delivery-diagnostics-kpi-skeleton">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div key={idx} className="dd-kpi-card dd-kpi-card--neutral">
              <Skeleton active paragraph={{ rows: 2 }} title={{ width: '55%' }} />
            </div>
          ))}
        </div>
      </Space>
    );
  }

  if (!summary) return null;

  const { totals, latencyMs, deadLetterBacklog, bySource, topFailingEndpoints } = summary;
  const rateTone = successRateTone(totals.successRate);
  const failedTone = totals.failed > 0 ? 'danger' : 'success';
  const deadLetterTone = deadLetterBacklog.total > 0 ? 'warning' : 'success';

  const latencyTooltip = (
    <Space orientation="vertical" size={4}>
      <div>{latencyBasisLabel(latencyMs.basis, bi)}</div>
      <div>
        {bi('A2A HTTP 回调', 'A2A HTTP')}: P50 {formatLatencyMs(latencyMs.bySource.a2aCallback.p50)} / P95{' '}
        {formatLatencyMs(latencyMs.bySource.a2aCallback.p95)} ({latencyMs.bySource.a2aCallback.sampleCount}{' '}
        {bi('样本', 'samples')})
      </div>
      <div>
        {bi('事件发件箱 Outbox', 'Event Outbox')}: P50 {formatLatencyMs(latencyMs.bySource.eventOutbox.p50)} / P95{' '}
        {formatLatencyMs(latencyMs.bySource.eventOutbox.p95)} ({latencyMs.bySource.eventOutbox.sampleCount}{' '}
        {bi('样本', 'samples')})
      </div>
    </Space>
  );

  const deadLetterTooltip = (
    <Space orientation="vertical" size={4}>
      <div>
        {bi('事件订阅死信', 'Event Subscriptions')}: {deadLetterBacklog.eventSubscriptionDeadLetters}
      </div>
      <div>
        {bi('事件发件箱死信', 'Event Outbox')}: {deadLetterBacklog.eventOutboxDeadLetters}
      </div>
      <div>
        {bi('A2A 死信回调', 'A2A Callbacks')}: {deadLetterBacklog.a2aDeadDeliveries}
      </div>
      {deadLetterBacklog.oldestDeadLetterAt ? (
        <div>
          {bi('最早积压时间', 'Oldest Dead Letter')}: {formatDateTime(deadLetterBacklog.oldestDeadLetterAt)}
        </div>
      ) : null}
    </Space>
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      {summary.degraded ? (
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          data-testid="delivery-diagnostics-degraded-alert"
          title={bi(
            '部分出站投递数据源查询降级，以下指标为可用子系统的部分聚合结果',
            'Some outbound delivery sources degraded; metrics reflect available subsystems only',
          )}
          description={
            <Space wrap size={[6, 6]} style={{ marginTop: 4 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {bi('受影响数据源：', 'Degraded sources:')}
              </Text>
              {summary.degradedSources.map((src) => (
                <Tag key={src} color="warning">
                  {sourceLabel(src, bi)} ({src})
                </Tag>
              ))}
            </Space>
          }
        />
      ) : null}

      {/* KPI Overview Row */}
      <div className="dd-kpi-grid" data-testid="delivery-diagnostics-kpi-row">
        {/* 1. Success Rate % */}
        <div
          className={`dd-kpi-card dd-kpi-card--${rateTone}`}
          data-testid="delivery-kpi-success-rate"
        >
          <div className="dd-kpi-head">
            <span className="dd-kpi-label">{bi('窗口投递成功率', 'Success Rate')}</span>
            <span className={`dd-kpi-icon dd-kpi-icon--${rateTone}`} aria-hidden="true">
              {rateTone === 'danger' ? (
                <CloseCircleOutlined />
              ) : rateTone === 'warning' ? (
                <ExclamationCircleOutlined />
              ) : (
                <CheckCircleOutlined />
              )}
            </span>
          </div>
          <div className={`dd-kpi-value dd-kpi-value--${rateTone}`}>
            {formatSuccessRate(totals.successRate)}
          </div>
          <div className="dd-kpi-sub">
            <span>
              {bi('成功', 'OK')} {totals.succeeded}
            </span>
            <span className="dd-kpi-divider">·</span>
            <span>
              {bi('失败', 'Failed')} {totals.failed}
            </span>
          </div>
        </div>

        {/* 2. Total Attempted */}
        <div
          className="dd-kpi-card dd-kpi-card--info"
          data-testid="delivery-kpi-attempted"
        >
          <div className="dd-kpi-head">
            <span className="dd-kpi-label">{bi('总投递尝试', 'Total Attempted')}</span>
            <span className="dd-kpi-icon dd-kpi-icon--info" aria-hidden="true">
              <SendOutlined />
            </span>
          </div>
          <div className="dd-kpi-value">{totals.attempted}</div>
          <div className="dd-kpi-sub">
            <span>
              {bi('在途待投', 'Pending')} {totals.inFlightPending}
            </span>
            <span className="dd-kpi-divider">·</span>
            <span>
              {bi('重试中', 'Retrying')} {totals.inFlightRetrying}
            </span>
          </div>
        </div>

        {/* 3. Failed Count */}
        <div
          className={`dd-kpi-card dd-kpi-card--${failedTone}`}
          data-testid="delivery-kpi-failed"
        >
          <div className="dd-kpi-head">
            <span className="dd-kpi-label">{bi('窗口失败次数', 'Failed Deliveries')}</span>
            <span className={`dd-kpi-icon dd-kpi-icon--${failedTone}`} aria-hidden="true">
              <CloseCircleOutlined />
            </span>
          </div>
          <div className={`dd-kpi-value dd-kpi-value--${failedTone}`}>{totals.failed}</div>
          <div className="dd-kpi-sub">
            {topFailingEndpoints.length > 0 ? (
              <span>
                {bi(
                  `涉及 ${topFailingEndpoints.length} 个异常热点端点`,
                  `${topFailingEndpoints.length} top failing targets`,
                )}
              </span>
            ) : (
              <span>{bi('当前窗口无异常失败', 'No failures in window')}</span>
            )}
          </div>
        </div>

        {/* 4. P50 / P95 Latency */}
        <Tooltip title={latencyTooltip} placement="bottom">
          <div
            className="dd-kpi-card dd-kpi-card--neutral"
            data-testid="delivery-kpi-latency"
          >
            <div className="dd-kpi-head">
              <span className="dd-kpi-label">{bi('P50 / P95 延迟', 'P50 / P95 Latency')}</span>
              <span className="dd-kpi-icon dd-kpi-icon--info" aria-hidden="true">
                <ThunderboltOutlined />
              </span>
            </div>
            <div className="dd-kpi-value dd-kpi-value--latency">
              {formatLatencyMs(latencyMs.p50)} / {formatLatencyMs(latencyMs.p95)}
            </div>
            <div className="dd-kpi-sub">
              <span>
                {latencyMs.sampleCount > 0
                  ? bi(`${latencyMs.sampleCount} 样本`, `${latencyMs.sampleCount} samples`)
                  : bi('暂无样本', 'No samples')}
              </span>
              <span className="dd-kpi-divider">·</span>
              <span>{latencyBasisLabel(latencyMs.basis, bi)}</span>
            </div>
          </div>
        </Tooltip>

        {/* 5. Dead-Letter Backlog */}
        <Tooltip title={deadLetterTooltip} placement="bottom">
          <div
            className={`dd-kpi-card dd-kpi-card--${deadLetterTone}`}
            data-testid="delivery-kpi-dead-letters"
          >
            <div className="dd-kpi-head">
              <span className="dd-kpi-label">{bi('死信积压量', 'Dead-Letter Backlog')}</span>
              <span className={`dd-kpi-icon dd-kpi-icon--${deadLetterTone}`} aria-hidden="true">
                <InboxOutlined />
              </span>
            </div>
            <div className={`dd-kpi-value dd-kpi-value--${deadLetterTone}`}>
              {deadLetterBacklog.total}
            </div>
            <div className="dd-kpi-sub">
              <ClockCircleOutlined />
              {deadLetterBacklog.oldestDeadLetterAt ? (
                <span>
                  {bi('最早滞留', 'Oldest')}{' '}
                  {formatElapsedAge(deadLetterBacklog.oldestDeadLetterAt, bi)}
                </span>
              ) : (
                <span>{bi('无滞留死信', 'No dead-letter backlog')}</span>
              )}
            </div>
          </div>
        </Tooltip>
      </div>

      {/* Per-Source Breakdown Pills */}
      <div className="dd-source-strip" data-testid="delivery-diagnostics-source-pills">
        <div className="dd-source-strip-header">
          <Space size={8}>
            <ApiOutlined />
            <span className="dd-source-strip-title">
              {bi('分通道投递概览', 'Per-Source Delivery Breakdown')}
            </span>
            {activeSourceFilter ? (
              <Tag
                color="processing"
                closable
                onClose={() => onSelectSource(undefined)}
              >
                <FilterOutlined style={{ marginRight: 4 }} />
                {sourceShortLabel(activeSourceFilter, bi)}
              </Tag>
            ) : null}
          </Space>
          <span className="dd-source-strip-hint">
            {bi('点击通道胶囊按来源筛选下方明细', 'Click a source pill to filter tabs below')}
          </span>
        </div>

        <div className="dd-source-pills">
          {bySource.map((item) => {
            const isActive = activeSourceFilter === item.source;
            const tone = successRateTone(item.successRate);
            return (
              <button
                key={item.source}
                type="button"
                className={[
                  'dd-source-pill',
                  isActive ? 'dd-source-pill--active' : '',
                  item.degraded ? 'dd-source-pill--degraded' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-pressed={isActive}
                data-testid={`delivery-source-pill-${item.source}`}
                onClick={() => onSelectSource(isActive ? undefined : item.source)}
              >
                <div className="dd-source-pill-top">
                  <span className="dd-source-pill-name" title={sourceLabel(item.source, bi)}>
                    {sourceShortLabel(item.source, bi)}
                  </span>
                  {item.degraded ? (
                    <Tag color="warning" style={{ margin: 0, fontSize: 10, lineHeight: '16px' }}>
                      {bi('降级', 'Degraded')}
                    </Tag>
                  ) : (
                    <span className={`dd-source-pill-rate dd-source-pill-rate--${tone}`}>
                      {formatSuccessRate(item.successRate)}
                    </span>
                  )}
                </div>
                <div className="dd-source-pill-metrics">
                  <span>
                    {bi('成功', 'OK')} {item.succeeded}
                  </span>
                  <span className={item.failed > 0 ? 'dd-source-pill-fail' : undefined}>
                    {bi('失败', 'Fail')} {item.failed}
                  </span>
                  {item.deadLetters > 0 ? (
                    <span>
                      {bi('死信', 'DLQ')} {item.deadLetters}
                    </span>
                  ) : null}
                  {item.pending > 0 ? (
                    <span>
                      {bi('待投', 'Pend')} {item.pending}
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Top Failing Endpoints Collapsible Strip */}
      {topFailingEndpoints.length > 0 ? (
        <Collapse
          size="small"
          defaultActiveKey={[]}
          items={[
            {
              key: 'top-failing',
              label: (
                <Space size={8}>
                  <WarningOutlined style={{ color: 'var(--acf-color-danger)' }} />
                  <Text strong>
                    {bi(
                      `窗口内高频失败热点端点 (${topFailingEndpoints.length})`,
                      `Top Failing Endpoints in Window (${topFailingEndpoints.length})`,
                    )}
                  </Text>
                </Space>
              ),
              children: (
                <Space orientation="vertical" size="small" style={{ width: '100%' }}>
                  {topFailingEndpoints.map((ep) => (
                    <div
                      key={`${ep.source}:${ep.targetId}`}
                      className="dd-top-failing-row"
                      data-testid="delivery-top-failing-row"
                    >
                      <Space wrap size={[8, 4]} style={{ minWidth: 0, flex: 1 }}>
                        <Tag color={SOURCE_TAG_COLOR[ep.source]} style={{ margin: 0 }}>
                          {sourceShortLabel(ep.source, bi)}
                        </Tag>
                        <Tag style={{ margin: 0 }}>{ep.channel}</Tag>
                        <Tooltip title={ep.endpoint}>
                          <span className="dd-top-failing-endpoint">
                            {buildDrilldownEndpointNeedle(ep.endpoint)}
                          </span>
                        </Tooltip>
                        {ep.lastStatusCode != null ? (
                          <Tag color="red" style={{ margin: 0 }}>
                            HTTP {ep.lastStatusCode}
                          </Tag>
                        ) : null}
                        {ep.lastError ? (
                          <Tooltip title={ep.lastError}>
                            <Text
                              type="danger"
                              ellipsis
                              style={{ maxWidth: 320, fontSize: 12 }}
                            >
                              {ep.lastError}
                            </Text>
                          </Tooltip>
                        ) : null}
                      </Space>
                      <Space size={8}>
                        <Tag color="error" style={{ margin: 0 }}>
                          {bi(`失败 ${ep.failureCount}`, `${ep.failureCount} fails`)}
                        </Tag>
                        {ep.consecutiveFailures > 0 ? (
                          <Tag color="volcano" style={{ margin: 0 }}>
                            {bi(`连败 ${ep.consecutiveFailures}`, `${ep.consecutiveFailures} streak`)}
                          </Tag>
                        ) : null}
                        <Button
                          type="link"
                          size="small"
                          icon={<RightOutlined />}
                          onClick={() => onInspectTopFailing(ep)}
                        >
                          {bi('排查失败', 'Inspect')}
                        </Button>
                      </Space>
                    </div>
                  ))}
                </Space>
              ),
            },
          ]}
        />
      ) : null}
    </Space>
  );
}
