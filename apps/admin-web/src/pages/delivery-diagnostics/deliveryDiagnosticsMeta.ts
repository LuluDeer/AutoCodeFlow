/**
 * Bilingual metadata, semantic badge descriptors, and formatting helpers for
 * Unified Outbound Delivery Diagnostics & Replay.
 */
import type {
  DeliveryEndpointHealthStatus,
  DeliveryErrorCategory,
  DeliveryLatencyBasis,
  DeliveryReplayItemStatus,
  DeliverySource,
  DeliveryWindowHours,
} from '../../api/deliveryDiagnostics';
import type { BiFn } from './types';

export const WINDOW_OPTIONS: ReadonlyArray<{
  value: DeliveryWindowHours;
  labelZh: string;
  labelEn: string;
}> = [
  { value: 24, labelZh: '近 24 小时', labelEn: '24h' },
  { value: 72, labelZh: '近 72 小时', labelEn: '72h' },
  { value: 168, labelZh: '近 7 天', labelEn: '7d' },
  { value: 720, labelZh: '近 30 天', labelEn: '30d' },
];

export const HTTP_STATUS_PRESETS: ReadonlyArray<{
  value: number;
  labelZh: string;
  labelEn: string;
}> = [
  { value: 400, labelZh: '400 请求错误', labelEn: '400 Bad Request' },
  { value: 401, labelZh: '401 未鉴权', labelEn: '401 Unauthorized' },
  { value: 403, labelZh: '403 拒绝访问', labelEn: '403 Forbidden' },
  { value: 404, labelZh: '404 未找到', labelEn: '404 Not Found' },
  { value: 408, labelZh: '408 请求超时', labelEn: '408 Request Timeout' },
  { value: 429, labelZh: '429 限流', labelEn: '429 Too Many Requests' },
  { value: 500, labelZh: '500 服务内部错误', labelEn: '500 Internal Error' },
  { value: 502, labelZh: '502 网关错误', labelEn: '502 Bad Gateway' },
  { value: 503, labelZh: '503 服务不可用', labelEn: '503 Service Unavailable' },
  { value: 504, labelZh: '504 网关超时', labelEn: '504 Gateway Timeout' },
];

export function sourceLabel(source: DeliverySource | string, bi: BiFn): string {
  switch (source) {
    case 'event_subscription':
      return bi('事件订阅 Webhook', 'Event Subscriptions');
    case 'event_outbox':
      return bi('事件发件箱 Outbox', 'Event Outbox');
    case 'notification':
      return bi('通知渠道', 'Notifications');
    case 'approval_im':
      return bi('审批 IM 卡片', 'Approval IM');
    case 'a2a_callback':
      return bi('A2A 回调', 'A2A Callbacks');
    default:
      return source;
  }
}

export function sourceShortLabel(source: DeliverySource | string, bi: BiFn): string {
  switch (source) {
    case 'event_subscription':
      return bi('事件订阅', 'Subscriptions');
    case 'event_outbox':
      return bi('发件箱', 'Outbox');
    case 'notification':
      return bi('通知渠道', 'Notifications');
    case 'approval_im':
      return bi('审批 IM', 'Approval IM');
    case 'a2a_callback':
      return bi('A2A 回调', 'A2A Callback');
    default:
      return source;
  }
}

export const SOURCE_TAG_COLOR: Record<DeliverySource, string> = {
  event_subscription: 'blue',
  event_outbox: 'geekblue',
  notification: 'purple',
  approval_im: 'cyan',
  a2a_callback: 'magenta',
};

export interface ErrorCategoryDisplay {
  label: string;
  tagColor: string;
  tone: 'danger' | 'warning' | 'neutral';
}

export function errorCategoryMeta(
  category: DeliveryErrorCategory,
  bi: BiFn,
): ErrorCategoryDisplay {
  switch (category) {
    case 'rate_limit':
      return {
        label: bi('限流 (429)', 'Rate Limit'),
        tagColor: 'gold',
        tone: 'warning',
      };
    case 'tls_error':
      return {
        label: bi('TLS / 证书错误', 'TLS Error'),
        tagColor: 'volcano',
        tone: 'danger',
      };
    case 'timeout':
      return {
        label: bi('超时', 'Timeout'),
        tagColor: 'orange',
        tone: 'warning',
      };
    case 'auth_error':
      return {
        label: bi('鉴权失败 (401/403)', 'Auth Error'),
        tagColor: 'magenta',
        tone: 'danger',
      };
    case 'ssrf_blocked':
      return {
        label: bi('SSRF 拦截', 'SSRF Blocked'),
        tagColor: 'red',
        tone: 'danger',
      };
    case 'client_error':
      return {
        label: bi('客户端错误 (4xx)', 'Client Error (4xx)'),
        tagColor: 'orange',
        tone: 'warning',
      };
    case 'server_error':
      return {
        label: bi('服务端错误 (5xx)', 'Server Error (5xx)'),
        tagColor: 'red',
        tone: 'danger',
      };
    case 'network_error':
      return {
        label: bi('网络异常', 'Network Error'),
        tagColor: 'volcano',
        tone: 'danger',
      };
    case 'unknown':
    default:
      return {
        label: bi('未知错误', 'Unknown'),
        tagColor: 'default',
        tone: 'neutral',
      };
  }
}

export function healthStatusLabel(
  status: DeliveryEndpointHealthStatus,
  bi: BiFn,
): string {
  switch (status) {
    case 'healthy':
      return bi('健康', 'Healthy');
    case 'degraded':
      return bi('降级', 'Degraded');
    case 'failing':
      return bi('异常故障', 'Failing');
  }
}

export const HEALTH_STATUS_TAG_COLOR: Record<DeliveryEndpointHealthStatus, string> = {
  healthy: 'success',
  degraded: 'warning',
  failing: 'error',
};

export function replayItemStatusMeta(
  status: DeliveryReplayItemStatus,
  bi: BiFn,
): { label: string; tagColor: string } {
  switch (status) {
    case 'replayed':
      return { label: bi('重放成功', 'Replayed'), tagColor: 'success' };
    case 'would_replay':
      return { label: bi('预检通过', 'Would Replay'), tagColor: 'processing' };
    case 'failed':
      return { label: bi('重放失败', 'Failed'), tagColor: 'error' };
    case 'not_found':
      return { label: bi('记录不存在', 'Not Found'), tagColor: 'default' };
    case 'skipped':
      return { label: bi('已跳过', 'Skipped'), tagColor: 'warning' };
  }
}

export function replayWarningLabel(code: string, bi: BiFn): string {
  switch (code) {
    case 'subscription_disabled':
      return bi('所属订阅当前已停用', 'Parent subscription is disabled');
    case 'subscription_missing':
      return bi('所属订阅已删除', 'Parent subscription no longer exists');
    default:
      return code;
  }
}

export function latencyBasisLabel(basis: DeliveryLatencyBasis, bi: BiFn): string {
  switch (basis) {
    case 'http_and_outbox':
      return bi('基于 A2A HTTP + Outbox 投递样本', 'A2A HTTP + Outbox samples');
    case 'http_only':
      return bi('基于 A2A HTTP 实测样本', 'A2A HTTP samples');
    case 'outbox_only':
      return bi('基于 Outbox 派发耗时样本', 'Outbox dispatch samples');
    case 'unavailable':
    default:
      return bi('窗口内暂无延迟样本', 'No latency samples in window');
  }
}

export function formatSuccessRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '—';
  const rounded = Math.round(rate * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

export function successRateTone(
  rate: number | null,
): 'success' | 'warning' | 'danger' | 'neutral' {
  if (rate === null || !Number.isFinite(rate)) return 'neutral';
  if (rate >= 95) return 'success';
  if (rate >= 50) return 'warning';
  return 'danger';
}

/**
 * Format elapsed age from an ISO timestamp to a concise human-readable duration
 * (e.g. `12m`, `3h 20m`, `4d 6h`). Avoids `toLocale*` direct calls.
 */
export function formatElapsedAge(
  iso: string | null | undefined,
  bi: BiFn,
  nowMs: number = Date.now(),
): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  const diffMs = Math.max(0, nowMs - ts);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return bi('刚刚 (<1分钟)', '<1m');
  if (mins < 60) return bi(`${mins} 分钟`, `${mins}m`);
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins > 0
      ? bi(`${hours} 小时 ${remMins} 分`, `${hours}h ${remMins}m`)
      : bi(`${hours} 小时`, `${hours}h`);
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0
    ? bi(`${days} 天 ${remHours} 小时`, `${days}d ${remHours}h`)
    : bi(`${days} 天`, `${days}d`);
}

export function shortId(id: string | null | undefined): string {
  if (!id) return '—';
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

/**
 * Derive a clean filter needle when drilling from an endpoint scorecard into
 * the Failures tab. Strips query strings from HTTP URLs so SQL `ILIKE` on the
 * raw URL still matches even if query secrets were scrubbed to `***`.
 */
export function buildDrilldownEndpointNeedle(endpoint: string): string {
  const trimmed = endpoint.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const qIdx = trimmed.indexOf('?');
    return qIdx > 0 ? trimmed.slice(0, qIdx) : trimmed;
  }
  return trimmed;
}
