// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1703 > 900、WebhookOutboxPanel@L1007 函数体 800 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import './webhook-outbox.css';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Descriptions,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Segmented,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ApiOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  EyeOutlined,
  InboxOutlined,
  LockOutlined,
  RedoOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  bulkReplayWebhookDeliveries,
  enqueueWebhookDelivery,
  getWebhookOutboxSlo,
  listWebhookOutboxDeliveries,
  replayWebhookDelivery,
  resetWebhookCircuit,
} from '../../api/webhookOutbox';
import LoadingState from '../LoadingState';
import StateError from '../StateError';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { useRaceGuard } from '../../utils/raceGuard';
import {
  formatDateTime,
  formatDuration,
  formatLatencyMs,
  formatRelativeTime,
} from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  WEBHOOK_OUTBOX_DEFAULT_LIMIT,
  WEBHOOK_OUTBOX_MAX_BULK_REPLAY,
  deriveSloTone,
  formatPayloadJson,
  formatSuccessRatePct,
  isDeliveryReplayable,
  isHttpUrl,
  parseJsonObjectInput,
  shortDeliveryId,
  shortSha256,
  sloWindowToHours,
  type EnqueueWebhookDeliveryRequest,
  type SloCardTone,
  type WebhookCircuitState,
  type WebhookDeliveryStatus,
  type WebhookDeliveryStatusFilter,
  type WebhookEndpointCircuitView,
  type WebhookOutboxDeliveryView,
  type WebhookOutboxPanelProps,
  type WebhookOutboxSloResponse,
  type WebhookSloWindow,
} from './webhookOutboxTypes';

const { Text } = Typography;

const DEFAULT_TEST_PAYLOAD = JSON.stringify(
  {
    event: 'webhook.test.ping',
    source: 'admin-console',
    dryCheck: true,
  },
  null,
  2,
);

const STATUS_FILTER_OPTIONS: ReadonlyArray<WebhookDeliveryStatusFilter> = [
  'all',
  'dead_letter',
  'circuit_open',
  'retrying',
  'pending',
  'delivered',
];

const COPY = {
  zh: {
    title: '出站 Webhook 可靠发件箱、熔断与 SLO',
    subtitle:
      '监控 24 小时 / 7 天投递 SLO 达标率、按端点熔断器状态与冷却倒计时，并对死信队列执行单条或受控批量重放',
    window24h: '近 24 小时',
    window7d: '近 7 天',
    updatedLabel: '统计截止',
    refreshBtn: '刷新',
    enqueueBtn: '入队测试投递',
    readOnlyTip: '当前账号仅具备只读权限，需管理员权限方可执行写操作',
    // KPI Cards
    kpiSuccessLabel: '投递成功率 vs SLO 目标',
    kpiSloTarget: (target: number) => `目标 >= ${target}%`,
    kpiSloBreach: 'SLO 违约',
    kpiSloHealthy: 'SLO 达标',
    kpiSloNoTraffic: '暂无流量',
    kpiDeliveredOfTotal: (delivered: number, total: number) =>
      `成功 ${groupDigits(delivered)} / 总计 ${groupDigits(total)}`,
    kpiLatencyLabel: 'P50 / P95 投递延迟',
    kpiLatencySub: (retrying: number, pending: number) =>
      `重试中 ${groupDigits(retrying)} · 待投递 ${groupDigits(pending)}`,
    kpiDlqLabel: '死信队列深度 (DLQ)',
    kpiDlqSub: (failedOrDlq: number, circuitOpen: number) =>
      `异常/死信 ${groupDigits(failedOrDlq)} · 熔断挂起 ${groupDigits(circuitOpen)}`,
    kpiDlqJump: '查看死信',
    kpiBreakersLabel: '开启中熔断器',
    kpiHalfOpenBadge: (n: number) => `半开试探 ${groupDigits(n)}`,
    kpiBreakersSub: (total: number) => `已跟踪端点 ${groupDigits(total)} 个`,
    // Circuit Breakers
    circuitsTitle: '端点熔断器状态带',
    circuitsDesc: '连续失败达到阈值自动熔断并在冷却结束后进入半开试探态，管理员可手动复位',
    circuitsEmpty: '当前窗口暂无已登记的 Webhook 端点熔断状态',
    circuitStates: {
      closed: '闭合正常',
      half_open: '半开试探',
      open: '熔断开启',
    } as Record<WebhookCircuitState, string>,
    circuitCooldownExpiredHint: '冷却已满 - 等待半开探测',
    circuitFailuresLabel: '连续失败',
    circuitCooldownLabel: '剩余冷却',
    circuitCooldownNone: '无冷却',
    circuitCooldownUntil: '冷却截止',
    circuitUpdatedLabel: '最近变更',
    circuitSigningBadge: (prefix: string) => `签名 ${prefix}`,
    circuitFilterBtn: '筛选投递',
    resetBreakerBtn: '复位熔断器',
    resetBreakerAlreadyClean: '熔断器当前处于健康闭合状态',
    resetBreakerConfirmTitle: '确认复位端点熔断器',
    resetBreakerConfirmDesc: (endpointKey: string) =>
      `将端点 ${endpointKey} 的熔断状态重置为闭合，连续失败计数清零并恢复正常投递`,
    confirmResetOk: '确认复位',
    cancelBtn: '取消',
    resetBreakerSuccess: (endpointKey: string) => `已复位端点 ${endpointKey} 的熔断器`,
    resetBreakerFailed: '复位熔断器失败',
    // Deliveries & DLQ
    deliveriesTitle: '发件箱投递与死信队列',
    deliveriesDesc: '支持按状态与端点筛选，查看脱敏载荷预览与 SHA-256 摘要，并执行单条或批量 DLQ 重放',
    deliveriesCount: (shown: number, total: number) =>
      `显示 ${groupDigits(shown)} / 共 ${groupDigits(total)} 条`,
    statusLabels: {
      all: '全部',
      dead_letter: '死信 (DLQ)',
      circuit_open: '熔断挂起',
      retrying: '重试中',
      pending: '待投递',
      delivered: '已送达',
    } as Record<WebhookDeliveryStatusFilter, string>,
    endpointFilterPlaceholder: '按 endpointKey 精确筛选',
    clearEndpointBtn: '清除端点筛选',
    bulkReplayBtn: '批量重放 DLQ',
    bulkReplayEmptyTip: '当前暂无可重放的死信记录',
    bulkReplayConfirmTitle: '确认批量重放死信队列',
    bulkReplayConfirmDesc: (endpointKey: string | null, limit: number) =>
      endpointKey
        ? `将重新入队端点 ${endpointKey} 下最多 ${limit} 条死信记录`
        : `将重新入队最多 ${limit} 条死信记录（按创建时间优先）`,
    confirmReplayOk: '确认重放',
    bulkReplaySuccess: (count: number) => `已重新入队 ${groupDigits(count)} 条死信投递`,
    bulkReplayZero: '没有符合条件的死信记录需要重放',
    bulkReplayFailed: '批量重放死信失败',
    readOnlyDeliveriesTitle: '需要管理员权限查看投递明细',
    readOnlyDeliveriesDesc:
      'SLO 指标与端点熔断状态对当前账号可见；查看投递明细、载荷摘要以及执行复位/重放/入队操作需要 ADMIN 权限。',
    deliveriesEmpty: '当前筛选条件下暂无发件箱投递记录',
    // Table Columns
    colStatus: '状态 / ID',
    colEndpoint: '端点与事件',
    colAttempts: '尝试 / HTTP / 延迟',
    colSha256: '载荷 SHA-256',
    colTiming: '时间信息',
    colActions: '操作',
    nextAttemptPrefix: '下次重试',
    deliveredAtPrefix: '送达',
    inspectBtn: '详情',
    replayBtn: '重放',
    replayNotEligibleTip: '仅死信 (dead_letter) 或熔断挂起 (circuit_open) 状态支持重放',
    replaySuccess: (id: string) => `已重新入队投递 ${shortDeliveryId(id)}`,
    replayFailed: '重放投递失败',
    copiedSuccess: '已复制到剪贴板',
    copiedFail: '复制失败',
    // Inspector Drawer
    inspectorTitle: '投递详情与脱敏载荷检查器',
    fieldDeliveryId: '投递 ID',
    fieldStatus: '当前状态',
    fieldEndpointKey: '端点标识 (endpointKey)',
    fieldEventType: '事件类型',
    fieldTargetUrl: '目标 URL (脱敏)',
    fieldAttempts: '投递尝试',
    fieldHttpStatus: '最近 HTTP 状态码',
    fieldLatency: '最近延迟',
    fieldSigningSecret: '签名密钥',
    fieldSigningNone: '未配置签名密钥',
    fieldCreatedAt: '创建时间',
    fieldUpdatedAt: '更新时间',
    fieldNextAttemptAt: '下次重试时间',
    fieldDeliveredAt: '送达时间',
    shaHeading: '载荷 SHA-256 完整性摘要',
    copyShaBtn: '复制 SHA-256',
    lastErrorHeading: '最近脱敏错误信息',
    payloadHeading: '服务端脱敏载荷预览',
    payloadSecurityNote: '敏感字段与凭据已在服务端脱敏裁剪，原始密钥永不回传前端',
    copyPayloadBtn: '复制 JSON',
    closeBtn: '关闭',
    // Enqueue Test Modal
    enqueueModalTitle: '入队测试 Webhook 投递',
    enqueueModalOk: '确认入队',
    enqueueEndpointKeyLabel: '端点标识 (endpointKey)',
    enqueueEndpointKeyPlaceholder: '例如 billing-webhook',
    enqueueTargetUrlLabel: '目标 URL (仅限公网 http/https)',
    enqueueTargetUrlPlaceholder: 'https://hooks.example.com/webhooks/events',
    enqueueEventTypeLabel: '事件类型 (eventType)',
    enqueueEventTypePlaceholder: '例如 webhook.test.ping',
    enqueuePayloadLabel: '测试载荷 (JSON 对象)',
    enqueueMaxAttemptsLabel: '最大尝试次数 (1-20)',
    enqueueFailureThresholdLabel: '熔断失败阈值 (1-50)',
    enqueueSigningSecretLabel: '签名密钥 (可选，仅用于出站 HMAC，永不明文回显)',
    enqueueSigningSecretPlaceholder: '留空则不启用签名',
    errEndpointRequired: '请填写端点标识 (endpointKey)',
    errTargetUrlInvalid: '请输入合法的 http:// 或 https:// 目标 URL',
    errEventTypeRequired: '请填写事件类型 (eventType)',
    errPayloadEmpty: '请填写 JSON 对象格式的测试载荷',
    errPayloadInvalidJson: '载荷 JSON 语法不合法',
    errPayloadNotObject: '载荷必须为 JSON 对象（不能为数组或原始值）',
    enqueueSuccess: (id: string) => `已入队测试投递 ${shortDeliveryId(id)}`,
    enqueueCircuitOpenWarn: (id: string) =>
      `测试投递 ${shortDeliveryId(id)} 已按 circuit_open 挂起（该端点熔断器当前处于开启态）`,
    enqueueFailed: '入队测试投递失败',
  },
  en: {
    title: 'Outbound Webhook Reliability Outbox, Circuit Breaker & SLO',
    subtitle:
      'Monitor 24h / 7d delivery SLO compliance, per-endpoint circuit breaker states and cooldowns, and replay dead-letter items safely',
    window24h: '24h',
    window7d: '7d',
    updatedLabel: 'Window End',
    refreshBtn: 'Refresh',
    enqueueBtn: 'Enqueue Test Delivery',
    readOnlyTip: 'Read-only access: ADMIN permission is required for write actions',
    // KPI Cards
    kpiSuccessLabel: 'Success Rate vs SLO Target',
    kpiSloTarget: (target: number) => `Target >= ${target}%`,
    kpiSloBreach: 'SLO Breached',
    kpiSloHealthy: 'SLO Met',
    kpiSloNoTraffic: 'No Traffic',
    kpiDeliveredOfTotal: (delivered: number, total: number) =>
      `${groupDigits(delivered)} delivered / ${groupDigits(total)} total`,
    kpiLatencyLabel: 'P50 / P95 Latency',
    kpiLatencySub: (retrying: number, pending: number) =>
      `Retrying ${groupDigits(retrying)} · Pending ${groupDigits(pending)}`,
    kpiDlqLabel: 'Dead-Letter Queue Depth',
    kpiDlqSub: (failedOrDlq: number, circuitOpen: number) =>
      `Failed/DLQ ${groupDigits(failedOrDlq)} · Circuit Open ${groupDigits(circuitOpen)}`,
    kpiDlqJump: 'Inspect DLQ',
    kpiBreakersLabel: 'Open Circuit Breakers',
    kpiHalfOpenBadge: (n: number) => `${groupDigits(n)} Half-Open`,
    kpiBreakersSub: (total: number) => `${groupDigits(total)} tracked endpoints`,
    // Circuit Breakers
    circuitsTitle: 'Per-Endpoint Circuit Breaker Strip',
    circuitsDesc:
      'Endpoints trip open after consecutive failures reach threshold and probe in half-open once cooldown expires',
    circuitsEmpty: 'No webhook endpoint circuits tracked in this window',
    circuitStates: {
      closed: 'Closed',
      half_open: 'Half-Open',
      open: 'Open',
    } as Record<WebhookCircuitState, string>,
    circuitCooldownExpiredHint: 'Cooldown elapsed - ready to probe',
    circuitFailuresLabel: 'Consecutive Failures',
    circuitCooldownLabel: 'Cooldown Remaining',
    circuitCooldownNone: 'None',
    circuitCooldownUntil: 'Cooldown Until',
    circuitUpdatedLabel: 'Updated',
    circuitSigningBadge: (prefix: string) => `HMAC ${prefix}`,
    circuitFilterBtn: 'Filter',
    resetBreakerBtn: 'Reset Breaker',
    resetBreakerAlreadyClean: 'Breaker is already closed with zero failures',
    resetBreakerConfirmTitle: 'Reset Endpoint Circuit Breaker',
    resetBreakerConfirmDesc: (endpointKey: string) =>
      `Reset ${endpointKey} back to closed state, clearing consecutive failure count and resuming deliveries?`,
    confirmResetOk: 'Reset Breaker',
    cancelBtn: 'Cancel',
    resetBreakerSuccess: (endpointKey: string) => `Circuit breaker reset for ${endpointKey}`,
    resetBreakerFailed: 'Failed to reset circuit breaker',
    // Deliveries & DLQ
    deliveriesTitle: 'Deliveries & Dead-Letter Queue',
    deliveriesDesc:
      'Filter by status or endpoint, inspect SHA-256 digests and sanitized payload previews, and replay dead-letter items',
    deliveriesCount: (shown: number, total: number) =>
      `Showing ${groupDigits(shown)} of ${groupDigits(total)}`,
    statusLabels: {
      all: 'All',
      dead_letter: 'Dead Letter',
      circuit_open: 'Circuit Open',
      retrying: 'Retrying',
      pending: 'Pending',
      delivered: 'Delivered',
    } as Record<WebhookDeliveryStatusFilter, string>,
    endpointFilterPlaceholder: 'Filter by exact endpointKey',
    clearEndpointBtn: 'Clear Endpoint',
    bulkReplayBtn: 'Bulk Replay DLQ',
    bulkReplayEmptyTip: 'No dead-letter deliveries available to replay',
    bulkReplayConfirmTitle: 'Confirm Bulk DLQ Replay',
    bulkReplayConfirmDesc: (endpointKey: string | null, limit: number) =>
      endpointKey
        ? `Re-enqueue up to ${limit} dead-letter deliveries for endpoint ${endpointKey}?`
        : `Re-enqueue up to ${limit} dead-letter deliveries (oldest first)?`,
    confirmReplayOk: 'Replay DLQ',
    bulkReplaySuccess: (count: number) =>
      `Re-enqueued ${groupDigits(count)} dead-letter deliveries`,
    bulkReplayZero: 'No eligible dead-letter deliveries found to replay',
    bulkReplayFailed: 'Failed to bulk replay DLQ',
    readOnlyDeliveriesTitle: 'ADMIN permission required for delivery log inspection',
    readOnlyDeliveriesDesc:
      'SLO metrics and circuit breaker states are visible in read-only mode. Inspecting delivery records, sanitized payloads, or running replay/reset/enqueue actions requires ADMIN access.',
    deliveriesEmpty: 'No webhook outbox deliveries match the current filters',
    // Table Columns
    colStatus: 'Status / ID',
    colEndpoint: 'Endpoint & Event',
    colAttempts: 'Attempts / HTTP / Latency',
    colSha256: 'Payload SHA-256',
    colTiming: 'Timestamps',
    colActions: 'Actions',
    nextAttemptPrefix: 'Next',
    deliveredAtPrefix: 'Delivered',
    inspectBtn: 'Inspect',
    replayBtn: 'Replay',
    replayNotEligibleTip: 'Only dead_letter or circuit_open deliveries can be replayed',
    replaySuccess: (id: string) => `Re-enqueued delivery ${shortDeliveryId(id)}`,
    replayFailed: 'Failed to replay delivery',
    copiedSuccess: 'Copied to clipboard',
    copiedFail: 'Failed to copy',
    // Inspector Drawer
    inspectorTitle: 'Delivery & Sanitized Payload Inspector',
    fieldDeliveryId: 'Delivery ID',
    fieldStatus: 'Status',
    fieldEndpointKey: 'Endpoint Key',
    fieldEventType: 'Event Type',
    fieldTargetUrl: 'Sanitized Target URL',
    fieldAttempts: 'Attempts',
    fieldHttpStatus: 'Last HTTP Status',
    fieldLatency: 'Last Latency',
    fieldSigningSecret: 'Signing Secret',
    fieldSigningNone: 'None configured',
    fieldCreatedAt: 'Created At',
    fieldUpdatedAt: 'Updated At',
    fieldNextAttemptAt: 'Next Attempt At',
    fieldDeliveredAt: 'Delivered At',
    shaHeading: 'Payload SHA-256 Digest',
    copyShaBtn: 'Copy SHA-256',
    lastErrorHeading: 'Last Sanitized Error',
    payloadHeading: 'Sanitized Payload Preview',
    payloadSecurityNote:
      'Sensitive tokens and secrets are scrubbed server-side. Raw signing secrets are never returned.',
    copyPayloadBtn: 'Copy JSON',
    closeBtn: 'Close',
    // Enqueue Test Modal
    enqueueModalTitle: 'Enqueue Test Webhook Delivery',
    enqueueModalOk: 'Enqueue Delivery',
    enqueueEndpointKeyLabel: 'Endpoint Key',
    enqueueEndpointKeyPlaceholder: 'e.g. billing-webhook',
    enqueueTargetUrlLabel: 'Target URL (public http/https)',
    enqueueTargetUrlPlaceholder: 'https://hooks.example.com/webhooks/events',
    enqueueEventTypeLabel: 'Event Type',
    enqueueEventTypePlaceholder: 'e.g. webhook.test.ping',
    enqueuePayloadLabel: 'Payload (JSON Object)',
    enqueueMaxAttemptsLabel: 'Max Attempts (1-20)',
    enqueueFailureThresholdLabel: 'Circuit Failure Threshold (1-50)',
    enqueueSigningSecretLabel: 'Signing Secret (optional, write-only HMAC)',
    enqueueSigningSecretPlaceholder: 'Leave blank for unsigned delivery',
    errEndpointRequired: 'Endpoint key is required',
    errTargetUrlInvalid: 'Enter a valid http:// or https:// target URL',
    errEventTypeRequired: 'Event type is required',
    errPayloadEmpty: 'JSON object payload is required',
    errPayloadInvalidJson: 'Payload is not valid JSON',
    errPayloadNotObject: 'Payload must be a JSON object',
    enqueueSuccess: (id: string) => `Enqueued test delivery ${shortDeliveryId(id)}`,
    enqueueCircuitOpenWarn: (id: string) =>
      `Test delivery ${shortDeliveryId(id)} queued as circuit_open because the endpoint circuit is open`,
    enqueueFailed: 'Failed to enqueue test delivery',
  },
} as const;

type PanelCopy = (typeof COPY)['zh'] | (typeof COPY)['en'];

const DELIVERY_STATUS_TAG_COLOR: Record<WebhookDeliveryStatus, string> = {
  delivered: 'success',
  pending: 'processing',
  retrying: 'warning',
  circuit_open: 'orange',
  dead_letter: 'error',
};

const CIRCUIT_STATE_TAG_COLOR: Record<WebhookCircuitState, string> = {
  closed: 'success',
  half_open: 'warning',
  open: 'error',
};

function isForbiddenError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
  };
  return (
    rec.status === 403 ||
    rec.statusCode === 403 ||
    rec.response?.status === 403
  );
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; name?: unknown };
  return rec.code === 'ERR_CANCELED' || rec.name === 'AbortError';
}

function kpiValueToneClass(tone: SloCardTone): string {
  if (tone === 'success') return 'wo-kpi-value wo-kpi-value--success';
  if (tone === 'warning') return 'wo-kpi-value wo-kpi-value--warning';
  if (tone === 'danger') return 'wo-kpi-value wo-kpi-value--danger';
  return 'wo-kpi-value';
}

interface CircuitBreakerCardProps {
  circuit: WebhookEndpointCircuitView;
  canManage: boolean;
  resetting: boolean;
  copy: PanelCopy;
  onReset: (endpointKey: string) => void;
  onFilterEndpoint: (endpointKey: string) => void;
}

function CircuitBreakerCard({
  circuit,
  canManage,
  resetting,
  copy,
  onReset,
  onFilterEndpoint,
}: CircuitBreakerCardProps) {
  const effectiveState = circuit.effectiveState;
  const failRatioPct = Math.min(
    100,
    Math.round((circuit.consecutiveFailures / Math.max(1, circuit.failureThreshold)) * 100),
  );
  const progressStatus =
    effectiveState === 'open'
      ? 'exception'
      : effectiveState === 'half_open'
        ? 'active'
        : 'normal';
  const canResetNow =
    canManage && (effectiveState !== 'closed' || circuit.consecutiveFailures > 0);
  const cooldownText =
    circuit.cooldownRemainingMs > 0
      ? formatDuration(circuit.cooldownRemainingMs)
      : copy.circuitCooldownNone;

  const resetButton = (
    <Button
      size="small"
      danger={effectiveState !== 'closed'}
      icon={<RedoOutlined />}
      loading={resetting}
      disabled={!canResetNow}
      data-testid={`webhook-outbox-reset-breaker-${circuit.endpointKey}`}
    >
      {copy.resetBreakerBtn}
    </Button>
  );

  return (
    <div
      className={`wo-circuit-card wo-circuit-card--${effectiveState}`}
      data-testid={`webhook-outbox-circuit-${circuit.endpointKey}`}
    >
      <div>
        <div className="wo-circuit-top">
          <span className="wo-circuit-key">{circuit.endpointKey}</span>
          <Tag color={CIRCUIT_STATE_TAG_COLOR[effectiveState]}>
            {copy.circuitStates[effectiveState]}
          </Tag>
        </div>
        <div className="wo-circuit-url" title={circuit.targetUrl}>
          {circuit.targetUrl}
        </div>
      </div>

      <div>
        <div className="wo-circuit-metrics">
          <span>
            {copy.circuitFailuresLabel}{' '}
            <span className="wo-circuit-metric-strong">
              {groupDigits(circuit.consecutiveFailures)} / {groupDigits(circuit.failureThreshold)}
            </span>
          </span>
          <span>
            {copy.circuitCooldownLabel}{' '}
            <Tooltip
              title={
                circuit.cooldownUntil
                  ? `${copy.circuitCooldownUntil} ${formatDateTime(circuit.cooldownUntil)}`
                  : undefined
              }
            >
              <span className="wo-circuit-metric-strong">{cooldownText}</span>
            </Tooltip>
          </span>
        </div>
        <Progress
          percent={failRatioPct}
          size="small"
          showInfo={false}
          status={progressStatus}
        />
        {circuit.state === 'open' && effectiveState === 'half_open' ? (
          <Text type="warning" style={{ fontSize: 12 }}>
            {copy.circuitCooldownExpiredHint}
          </Text>
        ) : null}
        {circuit.hasSigningSecret && circuit.signingSecretPrefix ? (
          <div style={{ marginTop: 4 }}>
            <Tag icon={<SafetyCertificateOutlined />} color="blue">
              {copy.circuitSigningBadge(circuit.signingSecretPrefix)}
            </Tag>
          </div>
        ) : null}
      </div>

      {circuit.lastError ? (
        <div className="wo-circuit-error" title={circuit.lastError}>
          {circuit.lastError}
        </div>
      ) : null}

      <div className="wo-circuit-footer">
        <span
          className="wo-circuit-updated"
          title={circuit.updatedAt ? formatDateTime(circuit.updatedAt) : undefined}
        >
          {copy.circuitUpdatedLabel} {formatRelativeTime(circuit.updatedAt)}
        </span>
        <Space size={6}>
          {canManage ? (
            <Button
              size="small"
              onClick={() => onFilterEndpoint(circuit.endpointKey)}
              data-testid={`webhook-outbox-filter-circuit-${circuit.endpointKey}`}
            >
              {copy.circuitFilterBtn}
            </Button>
          ) : null}
          {canResetNow ? (
            <Popconfirm
              title={copy.resetBreakerConfirmTitle}
              description={copy.resetBreakerConfirmDesc(circuit.endpointKey)}
              okText={copy.confirmResetOk}
              cancelText={copy.cancelBtn}
              onConfirm={() => onReset(circuit.endpointKey)}
            >
              {resetButton}
            </Popconfirm>
          ) : (
            <Tooltip
              title={!canManage ? copy.readOnlyTip : copy.resetBreakerAlreadyClean}
            >
              <span>{resetButton}</span>
            </Tooltip>
          )}
        </Space>
      </div>
    </div>
  );
}

interface DeliveryInspectorDrawerProps {
  delivery: WebhookOutboxDeliveryView | null;
  canManage: boolean;
  replaying: boolean;
  copy: PanelCopy;
  onClose: () => void;
  onReplay: (deliveryId: string) => void;
  onCopy: (text: string) => void;
}

function DeliveryInspectorDrawer({
  delivery,
  canManage,
  replaying,
  copy,
  onClose,
  onReplay,
  onCopy,
}: DeliveryInspectorDrawerProps) {
  const replayable = delivery ? isDeliveryReplayable(delivery.status) : false;
  const formattedPayload = useMemo(
    () => (delivery ? formatPayloadJson(delivery.payloadPreview) : '{}'),
    [delivery],
  );

  return (
    <Drawer
      open={delivery !== null}
      onClose={onClose}
      title={copy.inspectorTitle}
      size={620}
      destroyOnHidden
      data-testid="webhook-outbox-inspector-drawer"
      extra={
        delivery ? (
          <Space size={8}>
            {replayable ? (
              <Tooltip title={!canManage ? copy.readOnlyTip : undefined}>
                <span>
                  <Button
                    type="primary"
                    size="small"
                    icon={<RedoOutlined />}
                    loading={replaying}
                    disabled={!canManage}
                    onClick={() => onReplay(delivery.id)}
                    data-testid="webhook-outbox-inspector-replay-btn"
                  >
                    {copy.replayBtn}
                  </Button>
                </span>
              </Tooltip>
            ) : null}
            <Button size="small" onClick={onClose}>
              {copy.closeBtn}
            </Button>
          </Space>
        ) : null
      }
    >
      {delivery ? (
        <div>
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label={copy.fieldDeliveryId}>
              <Space size={6}>
                <span className="wo-mono">{delivery.id}</span>
                <Button
                  type="text"
                  size="small"
                  icon={<CopyOutlined />}
                  onClick={() => onCopy(delivery.id)}
                  aria-label={copy.fieldDeliveryId}
                />
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label={copy.fieldStatus}>
              <Tag color={DELIVERY_STATUS_TAG_COLOR[delivery.status]}>
                {copy.statusLabels[delivery.status]}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label={copy.fieldEndpointKey}>
              <span className="wo-mono">{delivery.endpointKey}</span>
            </Descriptions.Item>
            <Descriptions.Item label={copy.fieldEventType}>
              <Tag>{delivery.eventType}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label={copy.fieldTargetUrl}>
              <Space size={6}>
                <span className="wo-mono" style={{ wordBreak: 'break-all' }}>
                  {delivery.targetUrl}
                </span>
                <Button
                  type="text"
                  size="small"
                  icon={<CopyOutlined />}
                  onClick={() => onCopy(delivery.targetUrl)}
                  aria-label={copy.fieldTargetUrl}
                />
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label={copy.fieldAttempts}>
              {groupDigits(delivery.attemptCount)} / {groupDigits(delivery.maxAttempts)}
            </Descriptions.Item>
            <Descriptions.Item label={copy.fieldHttpStatus}>
              {delivery.lastHttpStatus !== null ? (
                <Tag color={delivery.lastHttpStatus >= 200 && delivery.lastHttpStatus < 300 ? 'success' : 'error'}>
                  HTTP {delivery.lastHttpStatus}
                </Tag>
              ) : (
                '—'
              )}
            </Descriptions.Item>
            <Descriptions.Item label={copy.fieldLatency}>
              {formatLatencyMs(delivery.lastLatencyMs)}
            </Descriptions.Item>
            <Descriptions.Item label={copy.fieldSigningSecret}>
              {delivery.hasSigningSecret && delivery.signingSecretPrefix ? (
                <Tag icon={<SafetyCertificateOutlined />} color="blue">
                  {delivery.signingSecretPrefix}
                </Tag>
              ) : (
                copy.fieldSigningNone
              )}
            </Descriptions.Item>
            <Descriptions.Item label={copy.fieldCreatedAt}>
              {formatDateTime(delivery.createdAt)}
            </Descriptions.Item>
            <Descriptions.Item label={copy.fieldUpdatedAt}>
              {formatDateTime(delivery.updatedAt)}
            </Descriptions.Item>
            {delivery.nextAttemptAt ? (
              <Descriptions.Item label={copy.fieldNextAttemptAt}>
                {formatDateTime(delivery.nextAttemptAt)}
              </Descriptions.Item>
            ) : null}
            {delivery.deliveredAt ? (
              <Descriptions.Item label={copy.fieldDeliveredAt}>
                {formatDateTime(delivery.deliveredAt)}
              </Descriptions.Item>
            ) : null}
          </Descriptions>

          <div className="wo-drawer-section">
            <div className="wo-drawer-heading">
              <span>{copy.shaHeading}</span>
              <Button
                size="small"
                icon={<CopyOutlined />}
                onClick={() => onCopy(delivery.payloadSha256)}
              >
                {copy.copyShaBtn}
              </Button>
            </div>
            <div className="wo-sha-chip" data-testid="webhook-outbox-inspector-sha256">
              {delivery.payloadSha256 || '—'}
            </div>
          </div>

          {delivery.lastError ? (
            <div className="wo-drawer-section">
              <div className="wo-drawer-heading">
                <span>{copy.lastErrorHeading}</span>
              </div>
              <Alert type="error" showIcon title={delivery.lastError} />
            </div>
          ) : null}

          <div className="wo-drawer-section">
            <div className="wo-drawer-heading">
              <span>{copy.payloadHeading}</span>
              <Button
                size="small"
                icon={<CopyOutlined />}
                onClick={() => onCopy(formattedPayload)}
              >
                {copy.copyPayloadBtn}
              </Button>
            </div>
            <Alert
              type="info"
              showIcon
              icon={<LockOutlined />}
              title={copy.payloadSecurityNote}
            />
            <pre
              className="wo-code-block"
              data-testid="webhook-outbox-inspector-payload"
            >
              {formattedPayload}
            </pre>
          </div>
        </div>
      ) : null}
    </Drawer>
  );
}

interface EnqueueTestModalProps {
  open: boolean;
  submitting: boolean;
  knownEndpoints: ReadonlyArray<string>;
  copy: PanelCopy;
  onCancel: () => void;
  onSubmit: (request: EnqueueWebhookDeliveryRequest) => Promise<void>;
}

function EnqueueTestDeliveryModal({
  open,
  submitting,
  knownEndpoints,
  copy,
  onCancel,
  onSubmit,
}: EnqueueTestModalProps) {
  const [endpointKey, setEndpointKey] = useState('test-webhook-endpoint');
  const [targetUrl, setTargetUrl] = useState('https://hooks.example.com/webhooks/test');
  const [eventType, setEventType] = useState('webhook.test.ping');
  const [payloadText, setPayloadText] = useState(DEFAULT_TEST_PAYLOAD);
  const [maxAttempts, setMaxAttempts] = useState<number>(5);
  const [failureThreshold, setFailureThreshold] = useState<number>(5);
  const [signingSecret, setSigningSecret] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setValidationError(null);
      if (knownEndpoints.length > 0 && endpointKey === 'test-webhook-endpoint') {
        setEndpointKey(knownEndpoints[0]);
      }
    }
  }, [open, knownEndpoints, endpointKey]);

  const handleConfirm = async () => {
    const trimmedKey = endpointKey.trim();
    const trimmedUrl = targetUrl.trim();
    const trimmedEvent = eventType.trim();

    if (!trimmedKey) {
      setValidationError(copy.errEndpointRequired);
      return;
    }
    if (!isHttpUrl(trimmedUrl)) {
      setValidationError(copy.errTargetUrlInvalid);
      return;
    }
    if (!trimmedEvent) {
      setValidationError(copy.errEventTypeRequired);
      return;
    }

    const parsedPayload = parseJsonObjectInput(payloadText);
    if (!parsedPayload.ok) {
      if (parsedPayload.error === 'empty') {
        setValidationError(copy.errPayloadEmpty);
      } else if (parsedPayload.error === 'not_object') {
        setValidationError(copy.errPayloadNotObject);
      } else {
        setValidationError(copy.errPayloadInvalidJson);
      }
      return;
    }

    setValidationError(null);
    const body: EnqueueWebhookDeliveryRequest = {
      endpointKey: trimmedKey,
      targetUrl: trimmedUrl,
      eventType: trimmedEvent,
      payload: parsedPayload.value,
      maxAttempts: Math.min(20, Math.max(1, Math.trunc(maxAttempts || 5))),
      failureThreshold: Math.min(50, Math.max(1, Math.trunc(failureThreshold || 5))),
      ...(signingSecret.trim() ? { signingSecret: signingSecret.trim() } : {}),
    };

    await onSubmit(body);
    setSigningSecret('');
  };

  return (
    <Modal
      open={open}
      title={copy.enqueueModalTitle}
      okText={copy.enqueueModalOk}
      cancelText={copy.cancelBtn}
      confirmLoading={submitting}
      onCancel={onCancel}
      onOk={() => void handleConfirm()}
      destroyOnHidden
      width={600}
      okButtonProps={{ 'data-testid': 'webhook-outbox-enqueue-submit-btn' } as Record<string, string>}
    >
      <div
        data-testid="webhook-outbox-enqueue-modal"
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        {validationError ? (
          <Alert
            type="error"
            showIcon
            title={validationError}
            data-testid="webhook-outbox-enqueue-error"
          />
        ) : null}

        <div className="wo-modal-form-grid">
          <div>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>
              {copy.enqueueEndpointKeyLabel}
            </Text>
            <Input
              value={endpointKey}
              maxLength={160}
              placeholder={copy.enqueueEndpointKeyPlaceholder}
              onChange={(e) => setEndpointKey(e.target.value)}
              data-testid="webhook-outbox-enqueue-endpoint-key"
            />
          </div>
          <div>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>
              {copy.enqueueEventTypeLabel}
            </Text>
            <Input
              value={eventType}
              maxLength={120}
              placeholder={copy.enqueueEventTypePlaceholder}
              onChange={(e) => setEventType(e.target.value)}
              data-testid="webhook-outbox-enqueue-event-type"
            />
          </div>
        </div>

        <div>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            {copy.enqueueTargetUrlLabel}
          </Text>
          <Input
            value={targetUrl}
            placeholder={copy.enqueueTargetUrlPlaceholder}
            onChange={(e) => setTargetUrl(e.target.value)}
            data-testid="webhook-outbox-enqueue-target-url"
          />
        </div>

        <div>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            {copy.enqueuePayloadLabel}
          </Text>
          <Input.TextArea
            rows={5}
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            className="wo-mono"
            data-testid="webhook-outbox-enqueue-payload"
          />
        </div>

        <div className="wo-modal-form-grid">
          <div>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>
              {copy.enqueueMaxAttemptsLabel}
            </Text>
            <InputNumber
              min={1}
              max={20}
              value={maxAttempts}
              onChange={(v) => setMaxAttempts(typeof v === 'number' ? v : 5)}
              style={{ width: '100%' }}
              data-testid="webhook-outbox-enqueue-max-attempts"
            />
          </div>
          <div>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>
              {copy.enqueueFailureThresholdLabel}
            </Text>
            <InputNumber
              min={1}
              max={50}
              value={failureThreshold}
              onChange={(v) => setFailureThreshold(typeof v === 'number' ? v : 5)}
              style={{ width: '100%' }}
              data-testid="webhook-outbox-enqueue-failure-threshold"
            />
          </div>
        </div>

        <div>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            {copy.enqueueSigningSecretLabel}
          </Text>
          <Input.Password
            value={signingSecret}
            maxLength={256}
            placeholder={copy.enqueueSigningSecretPlaceholder}
            onChange={(e) => setSigningSecret(e.target.value)}
            data-testid="webhook-outbox-enqueue-signing-secret"
          />
        </div>
      </div>
    </Modal>
  );
}

export function WebhookOutboxPanel({
  canManage = true,
  defaultWindow = '24h',
}: WebhookOutboxPanelProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const sloRace = useRaceGuard();
  const deliveriesRace = useRaceGuard();

  const [windowKey, setWindowKey] = useState<WebhookSloWindow>(defaultWindow);
  const [refreshTick, setRefreshTick] = useState(0);

  // SLO + Circuit Breakers state
  const [sloData, setSloData] = useState<WebhookOutboxSloResponse | null>(null);
  const [sloLoading, setSloLoading] = useState(true);
  const [sloError, setSloError] = useState<unknown>(null);

  // Deliveries & DLQ state (ADMIN only)
  const [statusFilter, setStatusFilter] = useState<WebhookDeliveryStatusFilter>('all');
  const [endpointFilter, setEndpointFilter] = useState('');
  const [deliveries, setDeliveries] = useState<WebhookOutboxDeliveryView[]>([]);
  const [deliveriesTotal, setDeliveriesTotal] = useState(0);
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);
  const [deliveriesError, setDeliveriesError] = useState<unknown>(null);
  const [deliveriesForbidden, setDeliveriesForbidden] = useState(false);

  // Mutations & overlays state
  const [resettingKey, setResettingKey] = useState<string | null>(null);
  const [replayingId, setReplayingId] = useState<string | null>(null);
  const [bulkReplaying, setBulkReplaying] = useState(false);
  const [enqueueModalOpen, setEnqueueModalOpen] = useState(false);
  const [enqueuing, setEnqueuing] = useState(false);
  const [inspectedDelivery, setInspectedDelivery] =
    useState<WebhookOutboxDeliveryView | null>(null);

  const handleRefresh = useCallback(() => {
    setRefreshTick((n) => n + 1);
  }, []);

  // Load SLO & Circuit Breakers (ADMIN + USER)
  useEffect(() => {
    const controller = new AbortController();
    const seq = sloRace.next();
    setSloLoading(true);
    setSloError(null);

    void getWebhookOutboxSlo(sloWindowToHours(windowKey), controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !sloRace.isLatest(seq)) return;
        setSloData(res);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortLikeError(err) || !sloRace.isLatest(seq)) {
          return;
        }
        setSloError(err);
      })
      .finally(() => {
        if (!controller.signal.aborted && sloRace.isLatest(seq)) {
          setSloLoading(false);
        }
      });

    return () => controller.abort();
  }, [windowKey, refreshTick, sloRace]);

  // Load Deliveries / DLQ (strictly ADMIN only)
  useEffect(() => {
    if (!canManage) {
      setDeliveries([]);
      setDeliveriesTotal(0);
      setDeliveriesLoading(false);
      setDeliveriesError(null);
      setDeliveriesForbidden(false);
      return;
    }

    const controller = new AbortController();
    const seq = deliveriesRace.next();
    setDeliveriesLoading(true);
    setDeliveriesError(null);
    setDeliveriesForbidden(false);

    const trimmedEndpoint = endpointFilter.trim();
    void listWebhookOutboxDeliveries(
      {
        status: statusFilter === 'all' ? undefined : statusFilter,
        endpointKey: trimmedEndpoint || undefined,
        limit: WEBHOOK_OUTBOX_DEFAULT_LIMIT,
      },
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted || !deliveriesRace.isLatest(seq)) return;
        setDeliveries(res.items);
        setDeliveriesTotal(res.total);
        setInspectedDelivery((prev) =>
          prev ? res.items.find((item) => item.id === prev.id) ?? prev : null,
        );
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          isAbortLikeError(err) ||
          !deliveriesRace.isLatest(seq)
        ) {
          return;
        }
        if (isForbiddenError(err)) {
          setDeliveriesForbidden(true);
          setDeliveries([]);
          setDeliveriesTotal(0);
          return;
        }
        setDeliveriesError(err);
      })
      .finally(() => {
        if (!controller.signal.aborted && deliveriesRace.isLatest(seq)) {
          setDeliveriesLoading(false);
        }
      });

    return () => controller.abort();
  }, [canManage, statusFilter, endpointFilter, refreshTick, deliveriesRace]);

  const handleCopy = useCallback(
    async (text: string) => {
      if (await copyText(text)) {
        message.success(copy.copiedSuccess);
      } else {
        message.error(copy.copiedFail);
      }
    },
    [copy.copiedFail, copy.copiedSuccess],
  );

  const handleResetBreaker = useCallback(
    async (endpointKey: string) => {
      if (!canManage) return;
      setResettingKey(endpointKey);
      try {
        await resetWebhookCircuit(endpointKey);
        message.success(copy.resetBreakerSuccess(endpointKey));
        handleRefresh();
      } catch (err: unknown) {
        showApiError(err, copy.resetBreakerFailed);
      } finally {
        setResettingKey(null);
      }
    },
    [canManage, copy, handleRefresh],
  );

  const handleReplaySingle = useCallback(
    async (deliveryId: string) => {
      if (!canManage) return;
      setReplayingId(deliveryId);
      try {
        const res = await replayWebhookDelivery(deliveryId);
        message.success(copy.replaySuccess(res.delivery.id || deliveryId));
        setInspectedDelivery((prev) =>
          prev && prev.id === deliveryId ? res.delivery : prev,
        );
        handleRefresh();
      } catch (err: unknown) {
        showApiError(err, copy.replayFailed);
      } finally {
        setReplayingId(null);
      }
    },
    [canManage, copy, handleRefresh],
  );

  const handleBulkReplayDlq = useCallback(async () => {
    if (!canManage) return;
    setBulkReplaying(true);
    try {
      const trimmedEndpoint = endpointFilter.trim();
      const res = await bulkReplayWebhookDeliveries({
        endpointKey: trimmedEndpoint || undefined,
        limit: WEBHOOK_OUTBOX_MAX_BULK_REPLAY,
      });
      if (res.replayedCount > 0) {
        message.success(copy.bulkReplaySuccess(res.replayedCount));
      } else {
        message.info(copy.bulkReplayZero);
      }
      handleRefresh();
    } catch (err: unknown) {
      showApiError(err, copy.bulkReplayFailed);
    } finally {
      setBulkReplaying(false);
    }
  }, [canManage, copy, endpointFilter, handleRefresh]);

  const handleEnqueueTest = useCallback(
    async (req: EnqueueWebhookDeliveryRequest) => {
      if (!canManage) return;
      setEnqueuing(true);
      try {
        const res = await enqueueWebhookDelivery(req);
        if (res.enqueuedAsCircuitOpen) {
          message.warning(copy.enqueueCircuitOpenWarn(res.delivery.id));
        } else {
          message.success(copy.enqueueSuccess(res.delivery.id));
        }
        setEnqueueModalOpen(false);
        handleRefresh();
      } catch (err: unknown) {
        showApiError(err, copy.enqueueFailed);
      } finally {
        setEnqueuing(false);
      }
    },
    [canManage, copy, handleRefresh],
  );

  const knownEndpoints = useMemo(
    () => (sloData?.circuits ?? []).map((c) => c.endpointKey),
    [sloData],
  );

  const slo = sloData?.slo ?? null;
  const sloTone = deriveSloTone(slo);
  const dlqDepth = slo?.dlqDepth ?? 0;
  const openBreakersCount = sloData?.openBreakersCount ?? 0;
  const halfOpenBreakersCount = sloData?.halfOpenBreakersCount ?? 0;
  const deadLetterInTable = useMemo(
    () => deliveries.filter((d) => d.status === 'dead_letter').length,
    [deliveries],
  );
  const canBulkReplayNow = canManage && !deliveriesForbidden && (dlqDepth > 0 || deadLetterInTable > 0);
  const activeEndpointScope = endpointFilter.trim() || null;

  const columns = useMemo<ColumnsType<WebhookOutboxDeliveryView>>(
    () => [
      {
        title: copy.colStatus,
        dataIndex: 'status',
        key: 'status',
        width: 150,
        render: (status: WebhookDeliveryStatus, record) => (
          <div className="wo-cell-stack">
            <Tag color={DELIVERY_STATUS_TAG_COLOR[status]} style={{ width: 'fit-content' }}>
              {copy.statusLabels[status]}
            </Tag>
            <span className="wo-mono" title={record.id}>
              {shortDeliveryId(record.id)}
            </span>
          </div>
        ),
      },
      {
        title: copy.colEndpoint,
        dataIndex: 'endpointKey',
        key: 'endpointKey',
        width: 280,
        render: (_: unknown, record) => (
          <div className="wo-cell-stack">
            <Space size={6} wrap>
              <Text strong className="wo-mono">
                {record.endpointKey}
              </Text>
              <Tag>{record.eventType}</Tag>
            </Space>
            <Tooltip title={record.targetUrl}>
              <span className="wo-url-truncate">{record.targetUrl}</span>
            </Tooltip>
            {record.hasSigningSecret && record.signingSecretPrefix ? (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {copy.circuitSigningBadge(record.signingSecretPrefix)}
              </Text>
            ) : null}
          </div>
        ),
      },
      {
        title: copy.colAttempts,
        key: 'attempts',
        width: 170,
        render: (_: unknown, record) => (
          <div className="wo-cell-stack">
            <span>
              {groupDigits(record.attemptCount)} / {groupDigits(record.maxAttempts)}
              {record.lastHttpStatus !== null ? (
                <Tag
                  color={
                    record.lastHttpStatus >= 200 && record.lastHttpStatus < 300
                      ? 'success'
                      : 'error'
                  }
                  style={{ marginInlineStart: 6 }}
                >
                  {record.lastHttpStatus}
                </Tag>
              ) : null}
            </span>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {formatLatencyMs(record.lastLatencyMs)}
            </Text>
          </div>
        ),
      },
      {
        title: copy.colSha256,
        dataIndex: 'payloadSha256',
        key: 'payloadSha256',
        width: 195,
        render: (sha: string) => (
          <div className="wo-sha-row">
            <Tooltip title={sha}>
              <span className="wo-sha-chip">{shortSha256(sha)}</span>
            </Tooltip>
            {sha ? (
              <Button
                type="text"
                size="small"
                icon={<CopyOutlined />}
                onClick={() => void handleCopy(sha)}
                aria-label={copy.copyShaBtn}
              />
            ) : null}
          </div>
        ),
      },
      {
        title: copy.colTiming,
        key: 'timing',
        width: 190,
        render: (_: unknown, record) => (
          <div className="wo-cell-stack">
            <span style={{ fontSize: 12 }}>{formatDateTime(record.createdAt)}</span>
            {record.deliveredAt ? (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {copy.deliveredAtPrefix} {formatDateTime(record.deliveredAt)}
              </Text>
            ) : record.nextAttemptAt ? (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {copy.nextAttemptPrefix} {formatDateTime(record.nextAttemptAt)}
              </Text>
            ) : null}
          </div>
        ),
      },
      {
        title: copy.colActions,
        key: 'actions',
        width: 165,
        fixed: 'right',
        render: (_: unknown, record) => {
          const replayable = isDeliveryReplayable(record.status);
          const replayDisabled = !canManage || !replayable;
          return (
            <Space size={6}>
              <Button
                size="small"
                icon={<EyeOutlined />}
                onClick={() => setInspectedDelivery(record)}
                data-testid={`webhook-outbox-inspect-${record.id}`}
              >
                {copy.inspectBtn}
              </Button>
              <Tooltip
                title={
                  !canManage
                    ? copy.readOnlyTip
                    : !replayable
                      ? copy.replayNotEligibleTip
                      : undefined
                }
              >
                <span>
                  <Button
                    size="small"
                    type={replayable && canManage ? 'primary' : 'default'}
                    icon={<RedoOutlined />}
                    disabled={replayDisabled}
                    loading={replayingId === record.id}
                    onClick={() => void handleReplaySingle(record.id)}
                    data-testid={`webhook-outbox-replay-${record.id}`}
                  >
                    {copy.replayBtn}
                  </Button>
                </span>
              </Tooltip>
            </Space>
          );
        },
      },
    ],
    [canManage, copy, handleCopy, handleReplaySingle, replayingId],
  );

  const bulkReplayButton = (
    <Button
      type="primary"
      danger={canBulkReplayNow}
      icon={<RedoOutlined />}
      loading={bulkReplaying}
      disabled={!canBulkReplayNow}
      data-testid="webhook-outbox-bulk-replay-btn"
    >
      {copy.bulkReplayBtn}
    </Button>
  );

  const enqueueButton = (
    <Button
      type="primary"
      icon={<SendOutlined />}
      disabled={!canManage}
      onClick={() => setEnqueueModalOpen(true)}
      data-testid="webhook-outbox-enqueue-btn"
    >
      {copy.enqueueBtn}
    </Button>
  );

  return (
    <div className="wo-panel" data-testid="webhook-outbox-panel">
      {/* Header Toolbar */}
      <div className="wo-header">
        <div className="wo-header-copy">
          <div className="wo-header-title-row">
            <ApiOutlined />
            <h2 className="wo-header-title">{copy.title}</h2>
          </div>
          <p className="wo-header-subtitle">{copy.subtitle}</p>
        </div>

        <div className="wo-header-controls">
          <Segmented<WebhookSloWindow>
            value={windowKey}
            onChange={(val) => setWindowKey(val)}
            data-testid="webhook-outbox-window-switcher"
            options={[
              { value: '24h', label: copy.window24h },
              { value: '7d', label: copy.window7d },
            ]}
          />
          {sloData?.windowEnd ? (
            <span className="wo-updated-stamp">
              {copy.updatedLabel} {formatDateTime(sloData.windowEnd)}
            </span>
          ) : null}
          <Button
            icon={<ReloadOutlined />}
            loading={sloLoading || deliveriesLoading}
            onClick={handleRefresh}
            data-testid="webhook-outbox-refresh-btn"
          >
            {copy.refreshBtn}
          </Button>
          {canManage ? (
            enqueueButton
          ) : (
            <Tooltip title={copy.readOnlyTip}>
              <span>{enqueueButton}</span>
            </Tooltip>
          )}
        </div>
      </div>

      {/* 1. SLO Dashboard KPI Grid */}
      {sloError && !sloData ? (
        <StateError error={sloError} onRetry={handleRefresh} />
      ) : sloLoading && !sloData ? (
        <LoadingState />
      ) : (
        <>
          <div className="wo-slo-grid" data-testid="webhook-outbox-slo-grid">
            {/* Card 1: Success Rate vs 99% SLO */}
            <div
              className={`wo-kpi-card wo-kpi-card--${sloTone}`}
              data-testid="webhook-outbox-kpi-success-rate"
            >
              <div className="wo-kpi-head">
                <span className="wo-kpi-label">{copy.kpiSuccessLabel}</span>
                <span className={`wo-kpi-icon wo-kpi-icon--${sloTone === 'neutral' ? 'info' : sloTone}`}>
                  {slo?.sloBreached ? <WarningOutlined /> : <CheckCircleOutlined />}
                </span>
              </div>
              <div className="wo-kpi-value-row">
                <span className={kpiValueToneClass(sloTone)}>
                  {formatSuccessRatePct(slo?.successRatePct)}
                </span>
                {slo && slo.total > 0 ? (
                  slo.sloBreached ? (
                    <span
                      className="wo-slo-pill wo-slo-pill--breach"
                      data-testid="webhook-outbox-slo-breach-badge"
                    >
                      <WarningOutlined />
                      {copy.kpiSloBreach}
                    </span>
                  ) : (
                    <span
                      className="wo-slo-pill wo-slo-pill--healthy"
                      data-testid="webhook-outbox-slo-healthy-badge"
                    >
                      <CheckCircleOutlined />
                      {copy.kpiSloHealthy}
                    </span>
                  )
                ) : (
                  <span className="wo-slo-pill wo-slo-pill--neutral">
                    {copy.kpiSloNoTraffic}
                  </span>
                )}
              </div>
              <div className="wo-kpi-sub">
                <span>{copy.kpiSloTarget(slo?.sloTargetPct ?? 99)}</span>
                <span>·</span>
                <span>
                  {copy.kpiDeliveredOfTotal(slo?.delivered ?? 0, slo?.total ?? 0)}
                </span>
              </div>
            </div>

            {/* Card 2: P50 / P95 Latency */}
            <div
              className="wo-kpi-card wo-kpi-card--info"
              data-testid="webhook-outbox-kpi-latency"
            >
              <div className="wo-kpi-head">
                <span className="wo-kpi-label">{copy.kpiLatencyLabel}</span>
                <span className="wo-kpi-icon wo-kpi-icon--info">
                  <ClockCircleOutlined />
                </span>
              </div>
              <div className="wo-kpi-value-row">
                <span className="wo-kpi-value wo-kpi-value--latency">
                  P50 {formatLatencyMs(slo?.p50LatencyMs)} / P95{' '}
                  {formatLatencyMs(slo?.p95LatencyMs)}
                </span>
              </div>
              <div className="wo-kpi-sub">
                <span>
                  {copy.kpiLatencySub(slo?.retrying ?? 0, slo?.pending ?? 0)}
                </span>
              </div>
            </div>

            {/* Card 3: Dead-Letter Queue Depth */}
            <div
              className={`wo-kpi-card wo-kpi-card--${dlqDepth > 0 ? 'danger' : 'success'}`}
              data-testid="webhook-outbox-kpi-dlq"
            >
              <div className="wo-kpi-head">
                <span className="wo-kpi-label">{copy.kpiDlqLabel}</span>
                <span
                  className={`wo-kpi-icon wo-kpi-icon--${dlqDepth > 0 ? 'danger' : 'success'}`}
                >
                  <InboxOutlined />
                </span>
              </div>
              <div className="wo-kpi-value-row">
                <span className={kpiValueToneClass(dlqDepth > 0 ? 'danger' : 'success')}>
                  {groupDigits(dlqDepth)}
                </span>
                {canManage && dlqDepth > 0 ? (
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0, height: 'auto' }}
                    onClick={() => setStatusFilter('dead_letter')}
                  >
                    {copy.kpiDlqJump}
                  </Button>
                ) : null}
              </div>
              <div className="wo-kpi-sub">
                <span>
                  {copy.kpiDlqSub(slo?.failedOrDlq ?? 0, slo?.circuitOpen ?? 0)}
                </span>
              </div>
            </div>

            {/* Card 4: Open Circuit Breakers */}
            <div
              className={`wo-kpi-card wo-kpi-card--${
                openBreakersCount > 0
                  ? 'danger'
                  : halfOpenBreakersCount > 0
                    ? 'warning'
                    : 'success'
              }`}
              data-testid="webhook-outbox-kpi-breakers"
            >
              <div className="wo-kpi-head">
                <span className="wo-kpi-label">{copy.kpiBreakersLabel}</span>
                <span
                  className={`wo-kpi-icon wo-kpi-icon--${
                    openBreakersCount > 0
                      ? 'danger'
                      : halfOpenBreakersCount > 0
                        ? 'warning'
                        : 'success'
                  }`}
                >
                  <ThunderboltOutlined />
                </span>
              </div>
              <div className="wo-kpi-value-row">
                <span
                  className={kpiValueToneClass(
                    openBreakersCount > 0
                      ? 'danger'
                      : halfOpenBreakersCount > 0
                        ? 'warning'
                        : 'success',
                  )}
                >
                  {groupDigits(openBreakersCount)}
                </span>
                {halfOpenBreakersCount > 0 ? (
                  <Tag color="warning">{copy.kpiHalfOpenBadge(halfOpenBreakersCount)}</Tag>
                ) : null}
              </div>
              <div className="wo-kpi-sub">
                <span>{copy.kpiBreakersSub(sloData?.circuits.length ?? 0)}</span>
              </div>
            </div>
          </div>

          {/* 2. Per-Endpoint Circuit Breaker Strip */}
          <section className="wo-section" data-testid="webhook-outbox-circuit-strip">
            <div className="wo-section-head">
              <div className="wo-section-title-group">
                <h3 className="wo-section-title">
                  <ThunderboltOutlined />
                  <span>{copy.circuitsTitle}</span>
                  <Badge count={sloData?.circuits.length ?? 0} showZero color="blue" />
                </h3>
                <p className="wo-section-desc">{copy.circuitsDesc}</p>
              </div>
            </div>

            {sloData && sloData.circuits.length > 0 ? (
              <div className="wo-circuit-grid">
                {sloData.circuits.map((circuit) => (
                  <CircuitBreakerCard
                    key={circuit.endpointKey}
                    circuit={circuit}
                    canManage={canManage}
                    resetting={resettingKey === circuit.endpointKey}
                    copy={copy}
                    onReset={(key) => void handleResetBreaker(key)}
                    onFilterEndpoint={(key) => setEndpointFilter(key)}
                  />
                ))}
              </div>
            ) : (
              <Empty description={copy.circuitsEmpty} image={Empty.PRESENTED_IMAGE_SIMPLE} />
            )}
          </section>
        </>
      )}

      {/* 3. Deliveries & Dead-Letter Queue Table + Inspector */}
      <section className="wo-section" data-testid="webhook-outbox-deliveries-section">
        <div className="wo-section-head">
          <div className="wo-section-title-group">
            <h3 className="wo-section-title">
              <InboxOutlined />
              <span>{copy.deliveriesTitle}</span>
              {canManage && !deliveriesForbidden ? (
                <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
                  {copy.deliveriesCount(deliveries.length, deliveriesTotal)}
                </Text>
              ) : null}
            </h3>
            <p className="wo-section-desc">{copy.deliveriesDesc}</p>
          </div>

          <Space size={8} wrap>
            {canBulkReplayNow ? (
              <Popconfirm
                title={copy.bulkReplayConfirmTitle}
                description={copy.bulkReplayConfirmDesc(
                  activeEndpointScope,
                  WEBHOOK_OUTBOX_MAX_BULK_REPLAY,
                )}
                okText={copy.confirmReplayOk}
                cancelText={copy.cancelBtn}
                onConfirm={() => void handleBulkReplayDlq()}
              >
                {bulkReplayButton}
              </Popconfirm>
            ) : (
              <Tooltip
                title={!canManage ? copy.readOnlyTip : copy.bulkReplayEmptyTip}
              >
                <span>{bulkReplayButton}</span>
              </Tooltip>
            )}
          </Space>
        </div>

        <div className="wo-toolbar">
          <div className="wo-filter-group">
            <div
              className="wo-status-pills"
              role="group"
              aria-label={copy.colStatus}
              data-testid="webhook-outbox-status-filter"
            >
              {STATUS_FILTER_OPTIONS.map((opt) => {
                const active = statusFilter === opt;
                return (
                  <Button
                    key={opt}
                    size="small"
                    type={active ? 'primary' : 'default'}
                    aria-pressed={active}
                    disabled={!canManage || deliveriesForbidden}
                    className="wo-status-pill"
                    onClick={() => setStatusFilter(opt)}
                    data-testid={`webhook-outbox-status-${opt}`}
                  >
                    {copy.statusLabels[opt]}
                  </Button>
                );
              })}
            </div>

            <Input
              allowClear
              size="small"
              className="wo-endpoint-input"
              value={endpointFilter}
              disabled={!canManage || deliveriesForbidden}
              placeholder={copy.endpointFilterPlaceholder}
              onChange={(e) => setEndpointFilter(e.target.value)}
              data-testid="webhook-outbox-endpoint-filter"
            />

            {canManage && activeEndpointScope ? (
              <Button size="small" onClick={() => setEndpointFilter('')}>
                {copy.clearEndpointBtn}
              </Button>
            ) : null}
          </div>
        </div>

        {!canManage || deliveriesForbidden ? (
          <Alert
            type="info"
            showIcon
            icon={<LockOutlined />}
            title={copy.readOnlyDeliveriesTitle}
            description={copy.readOnlyDeliveriesDesc}
            data-testid="webhook-outbox-readonly-notice"
          />
        ) : deliveriesError ? (
          <StateError error={deliveriesError} onRetry={handleRefresh} />
        ) : (
          <Table<WebhookOutboxDeliveryView>
            rowKey="id"
            size="small"
            loading={deliveriesLoading}
            columns={columns}
            dataSource={deliveries}
            scroll={{ x: 1080 }}
            pagination={{ pageSize: 15, showSizeChanger: false }}
            locale={{
              emptyText: (
                <Empty
                  description={copy.deliveriesEmpty}
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                />
              ),
            }}
            data-testid="webhook-outbox-deliveries-table"
          />
        )}
      </section>

      <DeliveryInspectorDrawer
        delivery={inspectedDelivery}
        canManage={canManage}
        replaying={inspectedDelivery !== null && replayingId === inspectedDelivery.id}
        copy={copy}
        onClose={() => setInspectedDelivery(null)}
        onReplay={(id) => void handleReplaySingle(id)}
        onCopy={(text) => void handleCopy(text)}
      />

      <EnqueueTestDeliveryModal
        open={enqueueModalOpen}
        submitting={enqueuing}
        knownEndpoints={knownEndpoints}
        copy={copy}
        onCancel={() => setEnqueueModalOpen(false)}
        onSubmit={handleEnqueueTest}
      />
    </div>
  );
}

export default WebhookOutboxPanel;
