// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1518 > 900、InboundTriggerLiveInspectorDrawer@L582 函数体 1059 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 入站触发器实时事件调试台与一键重放抽屉（W49-6-LIVE-UI）。
 *
 * 对接后端契约：
 * - `GET /api/inbound-triggers/live-stream`（SSE）：实时监听入站触发器投递事件流；
 * - `POST /api/inbound-triggers/:id/deliveries/:deliveryId/replay`：基于存证载荷一键重放投递。
 *
 * 设计约束：
 * - 内置中英双语（通过 `useTranslation().i18n` 读取当前语言，不引入未注册全局 i18n key）；
 * - 全部颜色取自 Ant Design 6 `theme.useToken()`，亮/暗主题自适应；
 * - 禁用全属性 CSS 过渡，脉冲动效遵循 `prefers-reduced-motion`（hook + 媒体查询双重兜底）；
 * - 实时事件流上限固定保留 200 条（环形截断防内存增长）；
 * - 所有契约类型在此集中定义，供 `src/api/inboundTriggerInspector.ts` 仅以 `export type` 重导出，遵守 `check-web-type-drift`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Drawer,
  Empty,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  AlertOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  ExportOutlined,
  FilterOutlined,
  GithubOutlined,
  GitlabOutlined,
  LockOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  RadarChartOutlined,
  RedoOutlined,
  RightOutlined,
  SafetyCertificateOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import type {
  InboundTriggerDeliveryStatus,
  InboundTriggerSourceType,
  InboundTriggerTargetKind,
  InboundTriggerView,
} from '../../api/inboundTriggers';
import type { SseClientStatus } from '../../api/sse-client';
import {
  replayInboundTriggerDelivery,
  subscribeInboundTriggerLiveStream,
} from '../../api/inboundTriggerInspector';
import { useReducedMotion } from '../../components/feedback/useReducedMotion';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { message } from '../../utils/toast';

const { Text } = Typography;

/** 实时事件流缓冲区默认上限：最多保留 200 条最新记录，防止长时挂机造成内存增长。 */
export const INBOUND_LIVE_INSPECTOR_MAX_EVENTS = 200;

const PULSE_STYLE_ID = 'acf-inbound-live-inspector-motion-style';
const MONO_FONT_FAMILY =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

// ── 契约类型定义（供 src/api/inboundTriggerInspector.ts 仅 export type 重导出） ──

export type InboundSignatureStatus = 'valid' | 'invalid' | 'skipped' | 'unknown';

export type InboundLiveConnectionStatus =
  | 'connecting'
  | 'live'
  | 'paused'
  | 'reconnecting';

export type InboundLiveStatusFilter =
  | 'all'
  | 'dispatched'
  | 'coalesced'
  | 'filtered'
  | 'failed';

export interface InboundLiveStreamEvent {
  /** 事件唯一标识（用于列表 key 与重连去重） */
  id: string;
  /** 投递流水记录 UUID（用于调用 `/deliveries/:deliveryId/replay` 路径参数） */
  deliveryRecordId: string | null;
  /** 外部 Webhook 投递 ID（如 X-GitHub-Delivery） */
  deliveryId: string | null;
  triggerId: string;
  triggerName: string | null;
  sourceType: InboundTriggerSourceType;
  signatureStatus: InboundSignatureStatus;
  eventName: string | null;
  status: InboundTriggerDeliveryStatus;
  dedupKey: string | null;
  latencyMs: number | null;
  sessionId: string | null;
  executionId: string | null;
  targetKind: InboundTriggerTargetKind | null;
  targetId: string | null;
  steered: boolean;
  errorMessage: string | null;
  redactedPayload: Record<string, unknown> | null;
  headersSummary: Record<string, string> | null;
  receivedAt: string;
  replayedFromDeliveryId: string | null;
}

export interface InboundTriggerReplayResponse {
  newDeliveryId: string;
  sourceDeliveryId: string;
  triggerId: string;
  status: InboundTriggerDeliveryStatus;
  sessionId: string | null;
  executionId: string | null;
  steered: boolean;
  replayedAt: string;
  message: string | null;
}

export interface SubscribeInboundLiveStreamOptions {
  /** 可选：限定仅监听单个入站触发器；省略时监听全部入站触发器 */
  triggerId?: string;
  /** 收到归一化事件时的回调 */
  onEvent: (event: InboundLiveStreamEvent) => void;
  /** SSE 连接生命周期状态变化回调 */
  onStatus?: (status: SseClientStatus) => void;
  /** 可选：测试或自定义环境注入的 SSE 换票函数 */
  fetchTicket?: () => Promise<string>;
  /** 断线是否自动退避重连，默认 true */
  reconnect?: boolean;
  /** 退避起步 ms */
  base?: number;
  /** 退避上限 ms */
  cap?: number;
}

export interface InboundTriggerLiveInspectorDrawerProps {
  /** 控制实时调试台抽屉显隐 */
  open: boolean;
  /** 关闭抽屉回调 */
  onClose: () => void;
  /** 可选：绑定单个触发器上下文（不传时全局监听所有入站触发器） */
  trigger?: InboundTriggerView | null;
  /** 可选：直接按 triggerId 过滤流（当调用方未持有完整 trigger 对象时可用） */
  triggerId?: string | null;
  /** 可选：点击事件卡片内路由目标会话链接时的回调 */
  onOpenSession?: (sessionId: string) => void;
  /** 可选：事件缓冲区上限（默认 200，上限最小为 1） */
  maxEvents?: number;
  /** 可选：一键重放成功后的回调 */
  onReplayed?: (
    result: InboundTriggerReplayResponse,
    sourceEvent: InboundLiveStreamEvent,
  ) => void;
}

// ── 内置中英双语文案（零未注册全局 i18n key） ─────────────────────────────────

interface InspectorCopy {
  drawerTitle: string;
  scopeAllTag: string;
  connectionStatusLabels: Record<InboundLiveConnectionStatus, string>;
  pauseBtn: string;
  resumeBtn: string;
  clearBtn: string;
  bufferTooltip: (limit: number) => string;
  bufferCounter: (count: number, limit: number) => string;
  filterAriaLabel: string;
  filterLabels: Record<InboundLiveStatusFilter, string>;
  sourceLabels: Record<InboundTriggerSourceType, string>;
  deliveryStatusLabels: Record<InboundTriggerDeliveryStatus, string>;
  signatureStatusLabels: Record<InboundSignatureStatus, string>;
  reconnectingTitle: string;
  reconnectingDesc: string;
  pausedBannerTitle: string;
  pausedBannerDesc: string;
  emptyConnectingTitle: string;
  emptyLiveTitle: string;
  emptyLiveHint: string;
  emptyPausedTitle: string;
  emptyFilteredTitle: string;
  resetFilterBtn: string;
  fieldEventName: string;
  fieldDedupKey: string;
  fieldLatency: string;
  fieldSession: string;
  noValue: string;
  noSession: string;
  openSessionLabel: string;
  steerTag: string;
  replayedTag: string;
  latencyFmt: (ms: number) => string;
  expandPayloadBtn: string;
  collapsePayloadBtn: string;
  redactedBadge: string;
  redactedHeadersLabel: string;
  redactedPayloadLabel: string;
  emptyPayloadHint: string;
  copyPayloadBtn: string;
  copyBtn: string;
  copiedSuccess: string;
  copiedFailed: string;
  replayBtn: string;
  replayDisabledTooltip: string;
  replayConfirmTitle: string;
  replayConfirmDesc: string;
  replayConfirmOk: string;
  replayConfirmCancel: string;
  replaySuccessToast: (newDeliveryId: string) => string;
  replaySuccessNoIdToast: string;
  replayInlineBanner: (newDeliveryId: string) => string;
  replayInlineNoIdBanner: string;
  replayFailedFallback: string;
  streamLogAriaLabel: string;
  deliveryIdPrefix: (id: string) => string;
}

const COPY: Record<'zh' | 'en', InspectorCopy> = {
  zh: {
    drawerTitle: '入站触发器实时事件调试台',
    scopeAllTag: '全部触发器',
    connectionStatusLabels: {
      connecting: '连接中',
      live: '实时监听中',
      paused: '已暂停',
      reconnecting: '断线重连',
    },
    pauseBtn: '暂停',
    resumeBtn: '继续',
    clearBtn: '清空',
    bufferTooltip: (limit) =>
      `实时流采用环形缓冲，最多保留最新 ${limit} 条事件以防止内存持续增长。`,
    bufferCounter: (count, limit) => `${count} / ${limit}`,
    filterAriaLabel: '按投递状态过滤实时事件',
    filterLabels: {
      all: '全部',
      dispatched: '已派发',
      coalesced: '合并',
      filtered: '过滤',
      failed: '失败',
    },
    sourceLabels: {
      github: 'GitHub',
      gitlab: 'GitLab',
      alertmanager: 'Alertmanager',
      hmac_generic: 'HMAC 通用',
    },
    deliveryStatusLabels: {
      accepted: '已接收',
      deduplicated: '幂等去重',
      coalesced: '合并',
      filtered: '过滤',
      dispatched: '已派发',
      failed: '失败',
    },
    signatureStatusLabels: {
      valid: '验签通过',
      invalid: '验签失败',
      skipped: '跳过验签',
      unknown: '验签未知',
    },
    reconnectingTitle: '实时事件流连接中断，正在断线重连',
    reconnectingDesc:
      '系统正在按指数退避策略自动重建 SSE 连接，历史已捕获事件将保留在当前面板中。',
    pausedBannerTitle: '实时监听已暂停',
    pausedBannerDesc:
      '当前已断开实时推送以冻结列表，方便逐条核查载荷；点击「继续」立即恢复监听。',
    emptyConnectingTitle: '正在建立入站事件实时监听连接…',
    emptyLiveTitle: '实时监听中，等待新的入站触发器事件',
    emptyLiveHint:
      '当外部系统向入站端点投递 Webhook 或告警时，事件将按到达时间实时呈现在此处。',
    emptyPausedTitle: '实时监听已暂停，当前尚无已捕获事件',
    emptyFilteredTitle: '当前状态过滤条件下暂无匹配事件',
    resetFilterBtn: '查看全部事件',
    fieldEventName: '事件名',
    fieldDedupKey: '去重键',
    fieldLatency: '耗时',
    fieldSession: '目标会话',
    noValue: '—',
    noSession: '未路由会话',
    openSessionLabel: '打开会话',
    steerTag: 'Steer',
    replayedTag: '重放',
    latencyFmt: (ms) => `${ms} ms`,
    expandPayloadBtn: '展开脱敏 Payload',
    collapsePayloadBtn: '收起脱敏 Payload',
    redactedBadge: '已脱敏预览',
    redactedHeadersLabel: '脱敏请求头摘要',
    redactedPayloadLabel: '脱敏载荷 JSON',
    emptyPayloadHint: '该事件未附带可展示的脱敏 Payload 摘要。',
    copyPayloadBtn: '复制 JSON',
    copyBtn: '复制',
    copiedSuccess: '已复制到剪贴板',
    copiedFailed: '复制失败，请手动复制',
    replayBtn: '一键重放',
    replayDisabledTooltip: '缺少触发器 ID 或投递记录 ID，无法执行重放',
    replayConfirmTitle: '确认一键重放该入站投递？',
    replayConfirmDesc:
      '将使用该投递存证重新执行路由与派发流程，并生成一条全新的投递记录。',
    replayConfirmOk: '确认重放',
    replayConfirmCancel: '取消',
    replaySuccessToast: (newDeliveryId) =>
      `重放已触发，新投递 ID: ${newDeliveryId}`,
    replaySuccessNoIdToast: '重放已触发',
    replayInlineBanner: (newDeliveryId) => `重放成功 · 新投递 ID: ${newDeliveryId}`,
    replayInlineNoIdBanner: '重放请求已受理',
    replayFailedFallback: '重放投递失败，请稍后重试',
    streamLogAriaLabel: '入站触发器实时事件流',
    deliveryIdPrefix: (id) => `投递 ID: ${id}`,
  },
  en: {
    drawerTitle: 'Inbound Trigger Live Inspector',
    scopeAllTag: 'All Triggers',
    connectionStatusLabels: {
      connecting: 'Connecting',
      live: 'Live Listening',
      paused: 'Paused',
      reconnecting: 'Reconnecting',
    },
    pauseBtn: 'Pause',
    resumeBtn: 'Resume',
    clearBtn: 'Clear',
    bufferTooltip: (limit) =>
      `Ring buffer retains up to the latest ${limit} events to bound memory usage.`,
    bufferCounter: (count, limit) => `${count} / ${limit}`,
    filterAriaLabel: 'Filter live events by delivery status',
    filterLabels: {
      all: 'All',
      dispatched: 'Dispatched',
      coalesced: 'Coalesced',
      filtered: 'Filtered',
      failed: 'Failed',
    },
    sourceLabels: {
      github: 'GitHub',
      gitlab: 'GitLab',
      alertmanager: 'Alertmanager',
      hmac_generic: 'HMAC Generic',
    },
    deliveryStatusLabels: {
      accepted: 'Accepted',
      deduplicated: 'Deduplicated',
      coalesced: 'Coalesced',
      filtered: 'Filtered',
      dispatched: 'Dispatched',
      failed: 'Failed',
    },
    signatureStatusLabels: {
      valid: 'Sig Verified',
      invalid: 'Sig Invalid',
      skipped: 'Sig Skipped',
      unknown: 'Sig Unknown',
    },
    reconnectingTitle: 'Live stream disconnected — reconnecting',
    reconnectingDesc:
      'Automatically re-establishing SSE connection with exponential backoff. Captured events remain visible below.',
    pausedBannerTitle: 'Live stream paused',
    pausedBannerDesc:
      'Incoming updates are frozen so you can inspect payloads cleanly. Click Resume to reconnect.',
    emptyConnectingTitle: 'Connecting to inbound trigger live event stream…',
    emptyLiveTitle: 'Listening live for inbound trigger events',
    emptyLiveHint:
      'Incoming webhooks and alerts will appear here in real time as they arrive.',
    emptyPausedTitle: 'Live listening is paused with no captured events yet',
    emptyFilteredTitle: 'No events match the current status filter',
    resetFilterBtn: 'Show All Events',
    fieldEventName: 'Event',
    fieldDedupKey: 'Dedup Key',
    fieldLatency: 'Latency',
    fieldSession: 'Target Session',
    noValue: '—',
    noSession: 'No session routed',
    openSessionLabel: 'Open Session',
    steerTag: 'Steer',
    replayedTag: 'Replayed',
    latencyFmt: (ms) => `${ms} ms`,
    expandPayloadBtn: 'Preview Redacted Payload',
    collapsePayloadBtn: 'Hide Redacted Payload',
    redactedBadge: 'Redacted Preview',
    redactedHeadersLabel: 'Sanitized Headers',
    redactedPayloadLabel: 'Redacted Payload JSON',
    emptyPayloadHint: 'No redacted payload preview is attached to this event.',
    copyPayloadBtn: 'Copy JSON',
    copyBtn: 'Copy',
    copiedSuccess: 'Copied to clipboard',
    copiedFailed: 'Failed to copy to clipboard',
    replayBtn: 'Replay',
    replayDisabledTooltip:
      'Trigger ID or delivery record ID is missing; replay unavailable',
    replayConfirmTitle: 'Replay this inbound delivery?',
    replayConfirmDesc:
      'This will re-run routing and dispatch for this delivery and create a new delivery record.',
    replayConfirmOk: 'Confirm Replay',
    replayConfirmCancel: 'Cancel',
    replaySuccessToast: (newDeliveryId) =>
      `Replay dispatched — New Delivery ID: ${newDeliveryId}`,
    replaySuccessNoIdToast: 'Replay dispatched',
    replayInlineBanner: (newDeliveryId) =>
      `Replayed · New Delivery ID: ${newDeliveryId}`,
    replayInlineNoIdBanner: 'Replay accepted',
    replayFailedFallback: 'Failed to replay delivery',
    streamLogAriaLabel: 'Inbound trigger live event stream',
    deliveryIdPrefix: (id) => `Delivery: ${id}`,
  },
};

const STATUS_FILTER_ORDER: readonly InboundLiveStatusFilter[] = [
  'all',
  'dispatched',
  'coalesced',
  'filtered',
  'failed',
];

const DELIVERY_STATUS_TAG_COLORS: Record<InboundTriggerDeliveryStatus, string> = {
  accepted: 'processing',
  deduplicated: 'cyan',
  coalesced: 'purple',
  filtered: 'gold',
  dispatched: 'success',
  failed: 'error',
};

/** 注入一次脉冲动画关键帧，严格遵守 `prefers-reduced-motion` 且不改全局样式表。 */
function useLiveDotPulseStyle(): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (document.getElementById(PULSE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = PULSE_STYLE_ID;
    style.textContent = `
      @keyframes acfInboundLiveDotPulse {
        0% {
          box-shadow: 0 0 0 0 color-mix(in srgb, var(--acf-live-dot-color, currentColor) 55%, transparent);
        }
        70% {
          box-shadow: 0 0 0 6px color-mix(in srgb, var(--acf-live-dot-color, currentColor) 0%, transparent);
        }
        100% {
          box-shadow: 0 0 0 0 color-mix(in srgb, var(--acf-live-dot-color, currentColor) 0%, transparent);
        }
      }
      .acf-inbound-live-dot-pulse {
        animation: acfInboundLiveDotPulse 1.8s cubic-bezier(0.22, 1, 0.36, 1) infinite;
      }
      @media (prefers-reduced-motion: reduce) {
        .acf-inbound-live-dot-pulse {
          animation: none !important;
        }
      }
    `;
    document.head.appendChild(style);
  }, []);
}

function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function shortId(value: string, head = 10, tail = 4): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function buildSessionHref(sessionId: string): string {
  return `/agent-sessions?session=${encodeURIComponent(sessionId)}`;
}

function renderSourceTag(
  sourceType: InboundTriggerSourceType,
  labels: Record<InboundTriggerSourceType, string>,
) {
  switch (sourceType) {
    case 'github':
      return (
        <Tag icon={<GithubOutlined />} color="geekblue" style={{ marginInlineEnd: 0 }}>
          {labels.github}
        </Tag>
      );
    case 'gitlab':
      return (
        <Tag icon={<GitlabOutlined />} color="orange" style={{ marginInlineEnd: 0 }}>
          {labels.gitlab}
        </Tag>
      );
    case 'alertmanager':
      return (
        <Tag icon={<AlertOutlined />} color="volcano" style={{ marginInlineEnd: 0 }}>
          {labels.alertmanager}
        </Tag>
      );
    case 'hmac_generic':
      return (
        <Tag
          icon={<SafetyCertificateOutlined />}
          color="blue"
          style={{ marginInlineEnd: 0 }}
        >
          {labels.hmac_generic}
        </Tag>
      );
  }
}

function renderSignatureTag(
  sigStatus: InboundSignatureStatus,
  labels: Record<InboundSignatureStatus, string>,
) {
  switch (sigStatus) {
    case 'valid':
      return (
        <Tag
          icon={<CheckCircleOutlined />}
          color="success"
          style={{ marginInlineEnd: 0 }}
        >
          {labels.valid}
        </Tag>
      );
    case 'invalid':
      return (
        <Tag
          icon={<CloseCircleOutlined />}
          color="error"
          style={{ marginInlineEnd: 0 }}
        >
          {labels.invalid}
        </Tag>
      );
    case 'skipped':
      return (
        <Tag
          icon={<ExclamationCircleOutlined />}
          color="warning"
          style={{ marginInlineEnd: 0 }}
        >
          {labels.skipped}
        </Tag>
      );
    default:
      return (
        <Tag color="default" style={{ marginInlineEnd: 0 }}>
          {labels.unknown}
        </Tag>
      );
  }
}

export function InboundTriggerLiveInspectorDrawer({
  open,
  onClose,
  trigger = null,
  triggerId = null,
  onOpenSession,
  maxEvents = INBOUND_LIVE_INSPECTOR_MAX_EVENTS,
  onReplayed,
}: InboundTriggerLiveInspectorDrawerProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const L = isZh ? COPY.zh : COPY.en;
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const reducedMotion = useReducedMotion();

  useLiveDotPulseStyle();

  const effectiveMaxEvents = Math.max(1, Math.floor(maxEvents));
  const scopedTriggerId = trigger?.id ?? triggerId ?? undefined;

  const [connectionStatus, setConnectionStatus] =
    useState<InboundLiveConnectionStatus>('connecting');
  const [paused, setPaused] = useState(false);
  const [statusFilter, setStatusFilter] =
    useState<InboundLiveStatusFilter>('all');
  const [events, setEvents] = useState<InboundLiveStreamEvent[]>([]);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [replayingIds, setReplayingIds] = useState<Record<string, boolean>>({});
  const [replayResults, setReplayResults] = useState<
    Record<string, InboundTriggerReplayResponse>
  >({});

  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 切换绑定触发器作用域时清空旧流并重置过滤/展开态，避免跨触发器串显
  const prevScopeRef = useRef<string | undefined>(scopedTriggerId);
  useEffect(() => {
    if (prevScopeRef.current !== scopedTriggerId) {
      prevScopeRef.current = scopedTriggerId;
      setEvents([]);
      setExpandedIds({});
      setReplayResults({});
      setStatusFilter('all');
    }
  }, [scopedTriggerId]);

  // 订阅 / 暂停 / 关闭 SSE 实时流
  useEffect(() => {
    if (!open) {
      return undefined;
    }

    if (paused) {
      setConnectionStatus('paused');
      return undefined;
    }

    setConnectionStatus('connecting');
    const sse = subscribeInboundTriggerLiveStream({
      ...(scopedTriggerId ? { triggerId: scopedTriggerId } : {}),
      onStatus: (nextStatus) => {
        if (!mountedRef.current || pausedRef.current) return;
        setConnectionStatus(nextStatus);
      },
      onEvent: (incoming) => {
        if (!mountedRef.current || pausedRef.current) return;
        setEvents((prev) => {
          const deduped = prev.filter((item) => item.id !== incoming.id);
          const merged = [incoming, ...deduped];
          return merged.length > effectiveMaxEvents
            ? merged.slice(0, effectiveMaxEvents)
            : merged;
        });
      },
    });

    return () => {
      sse.close();
    };
  }, [open, paused, scopedTriggerId, effectiveMaxEvents]);

  const handleTogglePause = useCallback(() => {
    setPaused((prev) => !prev);
  }, []);

  const handleClear = useCallback(() => {
    setEvents([]);
    setExpandedIds({});
    setReplayResults({});
  }, []);

  const handleTogglePayload = useCallback((eventId: string) => {
    setExpandedIds((prev) => ({
      ...prev,
      [eventId]: !prev[eventId],
    }));
  }, []);

  const handleCopy = useCallback(
    async (text: string) => {
      const ok = await copyText(text);
      if (ok) {
        message.success(L.copiedSuccess);
      } else {
        message.error(L.copiedFailed);
      }
    },
    [L.copiedFailed, L.copiedSuccess],
  );

  const handleSessionClick = useCallback(
    (e: MouseEvent<HTMLAnchorElement>, sessionId: string) => {
      if (onOpenSession) {
        e.preventDefault();
        onOpenSession(sessionId);
      }
    },
    [onOpenSession],
  );

  const handleReplay = useCallback(
    async (event: InboundLiveStreamEvent) => {
      const targetTriggerId = event.triggerId || scopedTriggerId || '';
      const targetDeliveryId = event.deliveryRecordId || event.deliveryId || '';
      if (!targetTriggerId || !targetDeliveryId) {
        message.error(L.replayDisabledTooltip);
        return;
      }

      setReplayingIds((prev) => ({ ...prev, [event.id]: true }));
      try {
        const res = await replayInboundTriggerDelivery(
          targetTriggerId,
          targetDeliveryId,
        );
        if (!mountedRef.current) return;

        setReplayResults((prev) => ({ ...prev, [event.id]: res }));
        if (res.newDeliveryId) {
          message.success(L.replaySuccessToast(res.newDeliveryId));
        } else {
          message.success(L.replaySuccessNoIdToast);
        }
        onReplayed?.(res, event);
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        message.error(getErrMsg(err, L.replayFailedFallback));
      } finally {
        if (mountedRef.current) {
          setReplayingIds((prev) => {
            const next = { ...prev };
            delete next[event.id];
            return next;
          });
        }
      }
    },
    [
      scopedTriggerId,
      L,
      onReplayed,
    ],
  );

  const filterCounts = useMemo(() => {
    const counts: Record<InboundLiveStatusFilter, number> = {
      all: events.length,
      dispatched: 0,
      coalesced: 0,
      filtered: 0,
      failed: 0,
    };
    for (const item of events) {
      if (item.status === 'dispatched') counts.dispatched += 1;
      else if (item.status === 'coalesced') counts.coalesced += 1;
      else if (item.status === 'filtered') counts.filtered += 1;
      else if (item.status === 'failed') counts.failed += 1;
    }
    return counts;
  }, [events]);

  const filteredEvents = useMemo(() => {
    if (statusFilter === 'all') return events;
    return events.filter((item) => item.status === statusFilter);
  }, [events, statusFilter]);

  const indicatorMeta = useMemo(() => {
    switch (connectionStatus) {
      case 'live':
        return {
          color: token.colorSuccess,
          bg: token.colorSuccessBg,
          border: token.colorSuccessBorder,
          pulse: !reducedMotion,
          label: L.connectionStatusLabels.live,
        };
      case 'paused':
        return {
          color: token.colorWarning,
          bg: token.colorWarningBg,
          border: token.colorWarningBorder,
          pulse: false,
          label: L.connectionStatusLabels.paused,
        };
      case 'reconnecting':
        return {
          color: token.colorError,
          bg: token.colorErrorBg,
          border: token.colorErrorBorder,
          pulse: !reducedMotion,
          label: L.connectionStatusLabels.reconnecting,
        };
      case 'connecting':
      default:
        return {
          color: token.colorPrimary,
          bg: token.colorInfoBg,
          border: token.colorInfoBorder,
          pulse: !reducedMotion,
          label: L.connectionStatusLabels.connecting,
        };
    }
  }, [connectionStatus, token, reducedMotion, L.connectionStatusLabels]);

  const subtleTransition = reducedMotion
    ? 'none'
    : 'border-color 0.15s ease, background-color 0.15s ease';

  return (
    <Drawer
      title={
        <Space size={8} wrap>
          <RadarChartOutlined style={{ color: token.colorPrimary }} />
          <span>{L.drawerTitle}</span>
          {trigger ? (
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {trigger.name}
            </Tag>
          ) : scopedTriggerId ? (
            <Tag
              color="blue"
              style={{ fontFamily: MONO_FONT_FAMILY, marginInlineEnd: 0 }}
            >
              {shortId(scopedTriggerId, 8, 4)}
            </Tag>
          ) : (
            <Tag style={{ marginInlineEnd: 0 }}>{L.scopeAllTag}</Tag>
          )}
        </Space>
      }
      open={open}
      onClose={onClose}
      size={isMobile ? 'default' : 'large'}
      styles={{
        wrapper: { width: isMobile ? '100%' : 860 },
        body: {
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          padding: isMobile ? 12 : 16,
          overflow: 'hidden',
        },
      }}
      destroyOnHidden={false}
    >
      {/* 1. 顶部实时连接状态栏 + 暂停 / 继续 / 清空操作 */}
      <div
        style={{
          display: 'flex',
          alignItems: isMobile ? 'flex-start' : 'center',
          justifyContent: 'space-between',
          flexDirection: isMobile ? 'column' : 'row',
          gap: 10,
          padding: '10px 12px',
          borderRadius: token.borderRadiusLG,
          background: token.colorFillAlter,
          border: `1px solid ${token.colorBorderSecondary}`,
          flexShrink: 0,
        }}
      >
        <Space size={10} wrap align="center">
          <span
            role="status"
            aria-live="polite"
            data-testid="live-inspector-connection-status"
            data-status={connectionStatus}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '3px 10px',
              borderRadius: 999,
              background: indicatorMeta.bg,
              border: `1px solid ${indicatorMeta.border}`,
              color: token.colorText,
              fontSize: 12,
              fontWeight: 500,
              transition: subtleTransition,
            }}
          >
            <span
              aria-hidden="true"
              className={
                indicatorMeta.pulse ? 'acf-inbound-live-dot-pulse' : undefined
              }
              style={
                {
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: indicatorMeta.color,
                  display: 'inline-block',
                  flexShrink: 0,
                  '--acf-live-dot-color': indicatorMeta.color,
                } as React.CSSProperties
              }
            />
            <span>{indicatorMeta.label}</span>
          </span>

          <Tooltip title={L.bufferTooltip(effectiveMaxEvents)}>
            <Tag
              data-testid="live-inspector-buffer-count"
              style={{
                fontFamily: MONO_FONT_FAMILY,
                marginInlineEnd: 0,
              }}
            >
              {L.bufferCounter(events.length, effectiveMaxEvents)}
            </Tag>
          </Tooltip>
        </Space>

        <Space size={8} wrap>
          <Button
            size="small"
            type={paused ? 'primary' : 'default'}
            icon={paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
            onClick={handleTogglePause}
            data-testid="live-inspector-pause-btn"
          >
            {paused ? L.resumeBtn : L.pauseBtn}
          </Button>
          <Button
            size="small"
            icon={<ClearOutlined />}
            disabled={events.length === 0}
            onClick={handleClear}
            data-testid="live-inspector-clear-btn"
          >
            {L.clearBtn}
          </Button>
        </Space>
      </div>

      {/* 2. 状态过滤器栏（全部 / 已派发 / 合并 / 过滤 / 失败） */}
      <div
        role="group"
        aria-label={L.filterAriaLabel}
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 6,
          flexShrink: 0,
        }}
      >
        <FilterOutlined style={{ color: token.colorTextSecondary, marginRight: 2 }} />
        {STATUS_FILTER_ORDER.map((filterKey) => {
          const active = statusFilter === filterKey;
          const count = filterCounts[filterKey];
          return (
            <Button
              key={filterKey}
              size="small"
              type={active ? 'primary' : 'default'}
              aria-pressed={active}
              data-testid={`live-inspector-filter-${filterKey}`}
              onClick={() => setStatusFilter(filterKey)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <span>{L.filterLabels[filterKey]}</span>
              <Badge
                count={count}
                showZero
                overflowCount={999}
                size="small"
                color={active ? token.colorBgContainer : token.colorFillSecondary}
                style={{
                  color: active ? token.colorPrimary : token.colorTextSecondary,
                  boxShadow: 'none',
                }}
              />
            </Button>
          );
        })}
      </div>

      {/* 3. 断线重连 / 暂停态非阻塞提示 */}
      {connectionStatus === 'reconnecting' ? (
        <Alert
          type="warning"
          showIcon
          title={L.reconnectingTitle}
          description={L.reconnectingDesc}
          data-testid="live-inspector-reconnecting-alert"
          style={{ flexShrink: 0 }}
        />
      ) : null}

      {connectionStatus === 'paused' && events.length > 0 ? (
        <Alert
          type="info"
          showIcon
          title={L.pausedBannerTitle}
          description={L.pausedBannerDesc}
          data-testid="live-inspector-paused-alert"
          style={{ flexShrink: 0 }}
        />
      ) : null}

      {/* 4. 实时滚动事件流区域（最多保留 200 条） */}
      <div
        role="log"
        aria-label={L.streamLogAriaLabel}
        aria-live="polite"
        data-testid="live-inspector-event-list"
        style={{
          flex: 1,
          minHeight: 240,
          overflowY: 'auto',
          paddingRight: 4,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        {filteredEvents.length === 0 ? (
          <div
            data-testid="live-inspector-empty-state"
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '36px 16px',
              borderRadius: token.borderRadiusLG,
              border: `1px dashed ${token.colorBorderSecondary}`,
              background: token.colorBgContainer,
              textAlign: 'center',
            }}
          >
            {events.length > 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={L.emptyFilteredTitle}
              >
                <Button
                  size="small"
                  onClick={() => setStatusFilter('all')}
                  data-testid="live-inspector-reset-filter-btn"
                >
                  {L.resetFilterBtn}
                </Button>
              </Empty>
            ) : connectionStatus === 'connecting' ? (
              <Space orientation="vertical" align="center" size={12}>
                <Spin />
                <Text type="secondary">{L.emptyConnectingTitle}</Text>
              </Space>
            ) : connectionStatus === 'paused' ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={L.emptyPausedTitle}
              >
                <Button
                  size="small"
                  type="primary"
                  icon={<PlayCircleOutlined />}
                  onClick={handleTogglePause}
                >
                  {L.resumeBtn}
                </Button>
              </Empty>
            ) : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <Space orientation="vertical" size={4}>
                    <Text strong>{L.emptyLiveTitle}</Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {L.emptyLiveHint}
                    </Text>
                  </Space>
                }
              />
            )}
          </div>
        ) : (
          filteredEvents.map((item) => {
            const isExpanded = Boolean(expandedIds[item.id]);
            const isReplaying = Boolean(replayingIds[item.id]);
            const replayResult = replayResults[item.id] ?? null;
            const canReplay = Boolean(
              (item.triggerId || scopedTriggerId) &&
                (item.deliveryRecordId || item.deliveryId),
            );
            const hasPayload =
              item.redactedPayload !== null &&
              Object.keys(item.redactedPayload).length > 0;
            const payloadJson = hasPayload
              ? JSON.stringify(item.redactedPayload, null, 2)
              : '';

            return (
              <Card
                key={item.id}
                size="small"
                data-testid={`live-event-card-${item.id}`}
                style={{
                  borderColor:
                    item.status === 'failed' || item.signatureStatus === 'invalid'
                      ? token.colorErrorBorder
                      : token.colorBorderSecondary,
                  background: token.colorBgContainer,
                  transition: subtleTransition,
                  flexShrink: 0,
                }}
                styles={{ body: { padding: 12 } }}
              >
                <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                  {/* 卡片首行：来源类型 + 投递状态 + 验签状态 + 事件名 + 到达时间 */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <Space size={6} wrap align="center">
                      {renderSourceTag(item.sourceType, L.sourceLabels)}
                      <Tag
                        color={DELIVERY_STATUS_TAG_COLORS[item.status]}
                        style={{ marginInlineEnd: 0 }}
                      >
                        {L.deliveryStatusLabels[item.status]}
                      </Tag>
                      {renderSignatureTag(
                        item.signatureStatus,
                        L.signatureStatusLabels,
                      )}
                      {item.replayedFromDeliveryId ? (
                        <Tag
                          icon={<RedoOutlined />}
                          color="cyan"
                          style={{ marginInlineEnd: 0 }}
                        >
                          {L.replayedTag}
                        </Tag>
                      ) : null}
                      {item.triggerName && !trigger ? (
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {item.triggerName}
                        </Tag>
                      ) : null}
                    </Space>

                    <Tooltip title={item.receivedAt}>
                      <Space size={4}>
                        <ClockCircleOutlined
                          style={{
                            fontSize: 12,
                            color: token.colorTextSecondary,
                          }}
                        />
                        <Text
                          type="secondary"
                          style={{
                            fontSize: 12,
                            fontFamily: MONO_FONT_FAMILY,
                          }}
                        >
                          {formatClockTime(item.receivedAt)}
                        </Text>
                      </Space>
                    </Tooltip>
                  </div>

                  {/* 卡片关键指标网格：事件名 / 去重键 / 耗时 / 路由目标会话链接 */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: isMobile
                        ? '1fr'
                        : 'repeat(2, minmax(0, 1fr))',
                      gap: '6px 16px',
                      padding: '8px 10px',
                      borderRadius: token.borderRadius,
                      background: token.colorFillAlter,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    {/* 事件名 */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <Text
                        type="secondary"
                        style={{ fontSize: 12, flexShrink: 0 }}
                      >
                        {L.fieldEventName}
                      </Text>
                      <Text
                        strong
                        ellipsis={{ tooltip: item.eventName ?? undefined }}
                        style={{
                          fontSize: 12,
                          fontFamily: MONO_FONT_FAMILY,
                          minWidth: 0,
                        }}
                      >
                        {item.eventName ?? L.noValue}
                      </Text>
                    </div>

                    {/* 耗时 */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <Text
                        type="secondary"
                        style={{ fontSize: 12, flexShrink: 0 }}
                      >
                        {L.fieldLatency}
                      </Text>
                      <Text
                        style={{
                          fontSize: 12,
                          fontFamily: MONO_FONT_FAMILY,
                          color:
                            item.latencyMs !== null && item.latencyMs >= 1000
                              ? token.colorWarningText
                              : token.colorText,
                        }}
                      >
                        {item.latencyMs !== null
                          ? L.latencyFmt(item.latencyMs)
                          : L.noValue}
                      </Text>
                    </div>

                    {/* 去重键 */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <Text
                        type="secondary"
                        style={{ fontSize: 12, flexShrink: 0 }}
                      >
                        {L.fieldDedupKey}
                      </Text>
                      {item.dedupKey ? (
                        <>
                          <Text
                            ellipsis={{ tooltip: item.dedupKey }}
                            style={{
                              fontSize: 12,
                              fontFamily: MONO_FONT_FAMILY,
                              minWidth: 0,
                            }}
                          >
                            {item.dedupKey}
                          </Text>
                          <Button
                            size="small"
                            type="text"
                            icon={<CopyOutlined />}
                            aria-label={L.copyBtn}
                            onClick={() => void handleCopy(item.dedupKey ?? '')}
                          />
                        </>
                      ) : (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {L.noValue}
                        </Text>
                      )}
                    </div>

                    {/* 路由目标会话链接 */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <Text
                        type="secondary"
                        style={{ fontSize: 12, flexShrink: 0 }}
                      >
                        {L.fieldSession}
                      </Text>
                      {item.sessionId ? (
                        <Space size={4} wrap={false} style={{ minWidth: 0 }}>
                          <Tooltip title={item.sessionId}>
                            <a
                              href={buildSessionHref(item.sessionId)}
                              onClick={(e) =>
                                handleSessionClick(e, item.sessionId ?? '')
                              }
                              data-testid={`live-event-session-link-${item.id}`}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontSize: 12,
                                fontFamily: MONO_FONT_FAMILY,
                                color: token.colorLink,
                              }}
                            >
                              <ExportOutlined />
                              <span>{shortId(item.sessionId)}</span>
                            </a>
                          </Tooltip>
                          {item.steered ? (
                            <Tag
                              icon={<SwapOutlined />}
                              color="purple"
                              style={{
                                fontSize: 11,
                                lineHeight: '16px',
                                marginInlineEnd: 0,
                              }}
                            >
                              {L.steerTag}
                            </Tag>
                          ) : null}
                          <Button
                            size="small"
                            type="text"
                            icon={<CopyOutlined />}
                            aria-label={L.copyBtn}
                            onClick={() =>
                              void handleCopy(item.sessionId ?? '')
                            }
                          />
                        </Space>
                      ) : (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {L.noSession}
                        </Text>
                      )}
                    </div>
                  </div>

                  {/* 错误信息（如有） */}
                  {item.errorMessage ? (
                    <div
                      style={{
                        padding: '6px 10px',
                        borderRadius: token.borderRadius,
                        background: token.colorErrorBg,
                        border: `1px solid ${token.colorErrorBorder}`,
                        color: token.colorErrorText,
                        fontSize: 12,
                        wordBreak: 'break-word',
                      }}
                    >
                      {item.errorMessage}
                    </div>
                  ) : null}

                  {/* 重放成功反馈条（显示新投递 ID 与可选新会话链接） */}
                  {replayResult ? (
                    <div
                      data-testid={`live-event-replay-result-${item.id}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 8,
                        padding: '6px 10px',
                        borderRadius: token.borderRadius,
                        background: token.colorSuccessBg,
                        border: `1px solid ${token.colorSuccessBorder}`,
                      }}
                    >
                      <Space size={6} wrap align="center">
                        <CheckCircleOutlined
                          style={{ color: token.colorSuccess }}
                        />
                        <Text
                          style={{
                            fontSize: 12,
                            color: token.colorSuccessText,
                            fontFamily: MONO_FONT_FAMILY,
                          }}
                        >
                          {replayResult.newDeliveryId
                            ? L.replayInlineBanner(replayResult.newDeliveryId)
                            : L.replayInlineNoIdBanner}
                        </Text>
                      </Space>
                      <Space size={4}>
                        {replayResult.newDeliveryId ? (
                          <Button
                            size="small"
                            type="text"
                            icon={<CopyOutlined />}
                            aria-label={L.copyBtn}
                            onClick={() =>
                              void handleCopy(replayResult.newDeliveryId)
                            }
                          />
                        ) : null}
                        {replayResult.sessionId ? (
                          <a
                            href={buildSessionHref(replayResult.sessionId)}
                            onClick={(e) =>
                              handleSessionClick(
                                e,
                                replayResult.sessionId ?? '',
                              )
                            }
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: 12,
                              color: token.colorLink,
                            }}
                          >
                            <ExportOutlined />
                            <span>{L.openSessionLabel}</span>
                          </a>
                        ) : null}
                      </Space>
                    </div>
                  ) : null}

                  {/* 操作栏：展开脱敏 Payload + 投递 ID + 一键重放 Popconfirm */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <Space size={8} wrap align="center">
                      <Button
                        size="small"
                        type="link"
                        icon={isExpanded ? <DownOutlined /> : <RightOutlined />}
                        aria-expanded={isExpanded}
                        data-testid={`live-event-payload-toggle-${item.id}`}
                        style={{ paddingInline: 0 }}
                        onClick={() => handleTogglePayload(item.id)}
                      >
                        {isExpanded
                          ? L.collapsePayloadBtn
                          : L.expandPayloadBtn}
                      </Button>

                      {item.deliveryRecordId || item.deliveryId ? (
                        <Text
                          type="secondary"
                          style={{
                            fontSize: 11,
                            fontFamily: MONO_FONT_FAMILY,
                          }}
                        >
                          {L.deliveryIdPrefix(
                            shortId(
                              item.deliveryRecordId ?? item.deliveryId ?? '',
                              12,
                              4,
                            ),
                          )}
                        </Text>
                      ) : null}
                    </Space>

                    {canReplay ? (
                      <Popconfirm
                        title={L.replayConfirmTitle}
                        description={L.replayConfirmDesc}
                        okText={L.replayConfirmOk}
                        cancelText={L.replayConfirmCancel}
                        onConfirm={() => void handleReplay(item)}
                      >
                        <Button
                          size="small"
                          icon={<RedoOutlined />}
                          loading={isReplaying}
                          data-testid={`live-event-replay-btn-${item.id}`}
                        >
                          {L.replayBtn}
                        </Button>
                      </Popconfirm>
                    ) : (
                      <Tooltip title={L.replayDisabledTooltip}>
                        <Button
                          size="small"
                          icon={<RedoOutlined />}
                          disabled
                          data-testid={`live-event-replay-btn-${item.id}`}
                        >
                          {L.replayBtn}
                        </Button>
                      </Tooltip>
                    )}
                  </div>

                  {/* 展开区：脱敏 Payload（及可选脱敏请求头）预览 */}
                  {isExpanded ? (
                    <div
                      data-testid={`live-event-payload-preview-${item.id}`}
                      style={{
                        padding: 10,
                        borderRadius: token.borderRadius,
                        background: token.colorFillAlter,
                        border: `1px solid ${token.colorBorderSecondary}`,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 8,
                          marginBottom: 8,
                        }}
                      >
                        <Space size={6} align="center">
                          <CodeOutlined
                            style={{ color: token.colorTextSecondary }}
                          />
                          <Text strong style={{ fontSize: 12 }}>
                            {L.redactedPayloadLabel}
                          </Text>
                          <Tag
                            icon={<LockOutlined />}
                            color="cyan"
                            style={{ marginInlineEnd: 0 }}
                          >
                            {L.redactedBadge}
                          </Tag>
                        </Space>
                        {hasPayload ? (
                          <Button
                            size="small"
                            type="text"
                            icon={<CopyOutlined />}
                            onClick={() => void handleCopy(payloadJson)}
                          >
                            {L.copyPayloadBtn}
                          </Button>
                        ) : null}
                      </div>

                      {item.headersSummary ? (
                        <div style={{ marginBottom: 8 }}>
                          <Text
                            type="secondary"
                            style={{
                              fontSize: 11,
                              display: 'block',
                              marginBottom: 4,
                            }}
                          >
                            {L.redactedHeadersLabel}
                          </Text>
                          <pre
                            style={{
                              margin: 0,
                              padding: 8,
                              borderRadius: token.borderRadiusSM,
                              background: token.colorBgContainer,
                              border: `1px solid ${token.colorBorderSecondary}`,
                              fontFamily: MONO_FONT_FAMILY,
                              fontSize: 11,
                              lineHeight: 1.5,
                              maxHeight: 120,
                              overflow: 'auto',
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                            }}
                          >
                            {JSON.stringify(item.headersSummary, null, 2)}
                          </pre>
                        </div>
                      ) : null}

                      {hasPayload ? (
                        <pre
                          style={{
                            margin: 0,
                            padding: 10,
                            borderRadius: token.borderRadiusSM,
                            background: token.colorBgContainer,
                            border: `1px solid ${token.colorBorderSecondary}`,
                            fontFamily: MONO_FONT_FAMILY,
                            fontSize: 12,
                            lineHeight: 1.55,
                            maxHeight: 260,
                            overflow: 'auto',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                          }}
                        >
                          {payloadJson}
                        </pre>
                      ) : (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {L.emptyPayloadHint}
                        </Text>
                      )}
                    </div>
                  ) : null}
                </Space>
              </Card>
            );
          })
        )}
      </div>
    </Drawer>
  );
}

export default InboundTriggerLiveInspectorDrawer;
