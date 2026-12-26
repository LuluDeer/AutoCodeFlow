/**
 * 入站触发器实时事件流调试台与一键重放 API 客户端（W49-6-LIVE-UI）。
 *
 * 对接后端契约（`client` / `getApiBaseUrl()` 已包含 `/api`，此处统一使用相对路径）：
 * - `GET /api/inbound-triggers/live-stream` → 实时入站事件 SSE 流（经 `createSseClient` 换取短效票据 + 指数退避重连 + 可见性暂停）
 * - `POST /api/inbound-triggers/:id/deliveries/:deliveryId/replay` → 基于存证载荷一键重放投递
 *
 * 遵循 `check-web-type-drift`：本文件不声明任何顶层 `interface` / `type`，
 * 所有契约类型均定义在 `InboundTriggerLiveInspectorDrawer.tsx` 内，在此仅通过 `export type` 重导出。
 */
import { client, getApiBaseUrl } from './client';
import { createSseClient } from './sse-client';
import type { SseClient } from './sse-client';
import type {
  InboundTriggerDeliveryStatus,
  InboundTriggerSourceType,
  InboundTriggerTargetKind,
} from './inboundTriggers';
import type {
  InboundLiveConnectionStatus,
  InboundLiveStatusFilter,
  InboundLiveStreamEvent,
  InboundSignatureStatus,
  InboundTriggerLiveInspectorDrawerProps,
  InboundTriggerReplayResponse,
  SubscribeInboundLiveStreamOptions,
} from '../pages/inbound-triggers/InboundTriggerLiveInspectorDrawer';

export type {
  InboundLiveConnectionStatus,
  InboundLiveStatusFilter,
  InboundLiveStreamEvent,
  InboundSignatureStatus,
  InboundTriggerLiveInspectorDrawerProps,
  InboundTriggerReplayResponse,
  SubscribeInboundLiveStreamOptions,
};

/** 相对 API 基地址的实时入站事件 SSE 路径（完整路径为 `GET /api/inbound-triggers/live-stream`）。 */
export const INBOUND_TRIGGER_LIVE_STREAM_PATH = '/inbound-triggers/live-stream';

/** 兼容服务端可能采用的具名 SSE 帧类型（无 `event:` 头时走默认 `onmessage`）。 */
export const INBOUND_TRIGGER_LIVE_SSE_EVENTS = [
  'inbound.delivery',
  'inbound.event',
  'inbound_event',
  'inbound_trigger.delivery',
  'delivery',
  'event',
  'trigger.delivery',
  'trigger.event',
] as const;

const HEARTBEAT_FRAME_TYPES = new Set([
  'heartbeat',
  'ping',
  'keepalive',
  'connected',
  'ready',
]);

let synthesizedEventCounter = 0;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function pickString(...candidates: unknown[]): string | null {
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

function pickFiniteNumber(...candidates: unknown[]): number | null {
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
      return Math.round(candidate);
    }
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      const parsed = Number(candidate.trim());
      if (Number.isFinite(parsed) && parsed >= 0) {
        return Math.round(parsed);
      }
    }
  }
  return null;
}

function normalizeSourceType(raw: unknown): InboundTriggerSourceType {
  if (typeof raw !== 'string') return 'hmac_generic';
  const lowered = raw.trim().toLowerCase();
  if (lowered === 'github' || lowered.startsWith('github')) return 'github';
  if (lowered === 'gitlab' || lowered.startsWith('gitlab')) return 'gitlab';
  if (lowered === 'alertmanager' || lowered.startsWith('alert')) return 'alertmanager';
  return 'hmac_generic';
}

function normalizeDeliveryStatus(raw: unknown): InboundTriggerDeliveryStatus {
  if (typeof raw !== 'string') return 'accepted';
  const lowered = raw.trim().toLowerCase();
  switch (lowered) {
    case 'dispatched':
    case 'delivered':
    case 'succeeded':
    case 'success':
      return 'dispatched';
    case 'coalesced':
    case 'merged':
      return 'coalesced';
    case 'deduplicated':
    case 'deduped':
    case 'duplicate':
      return 'deduplicated';
    case 'filtered':
    case 'skipped':
    case 'ignored':
      return 'filtered';
    case 'failed':
    case 'error':
    case 'rejected':
    case 'unauthorized':
      return 'failed';
    default:
      return 'accepted';
  }
}

function normalizeTargetKind(raw: unknown): InboundTriggerTargetKind | null {
  if (typeof raw !== 'string') return null;
  const lowered = raw.trim().toLowerCase();
  if (lowered === 'employee') return 'employee';
  if (lowered === 'task') return 'task';
  return null;
}

function normalizeSignatureStatus(record: Record<string, unknown>): InboundSignatureStatus {
  const rawStatus = pickString(
    record.signatureStatus,
    record.sigStatus,
    record.signatureVerification,
    record.verificationStatus,
  );
  if (rawStatus) {
    const lowered = rawStatus.toLowerCase();
    if (
      lowered === 'valid' ||
      lowered === 'verified' ||
      lowered === 'pass' ||
      lowered === 'passed' ||
      lowered === 'ok'
    ) {
      return 'valid';
    }
    if (
      lowered === 'invalid' ||
      lowered === 'failed' ||
      lowered === 'fail' ||
      lowered === 'rejected' ||
      lowered === 'mismatch'
    ) {
      return 'invalid';
    }
    if (lowered === 'skipped' || lowered === 'bypassed' || lowered === 'none') {
      return 'skipped';
    }
  }

  const boolCandidate =
    typeof record.signatureValid === 'boolean'
      ? record.signatureValid
      : typeof record.signatureVerified === 'boolean'
        ? record.signatureVerified
        : typeof record.sigValid === 'boolean'
          ? record.sigValid
          : null;
  if (boolCandidate === true) return 'valid';
  if (boolCandidate === false) return 'invalid';

  return 'unknown';
}

function normalizeHeadersSummary(raw: unknown): Record<string, string> | null {
  if (!isPlainObject(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim();
    if (!key || v === undefined || v === null) continue;
    out[key] = typeof v === 'string' ? v : String(v);
  }
  return Object.keys(out).length > 0 ? out : null;
}

function extractPayloadPreview(record: Record<string, unknown>): Record<string, unknown> | null {
  for (const candidate of [
    record.redactedPayload,
    record.payloadPreview,
    record.payloadSummary,
    record.sanitizedPayload,
    record.payload,
  ]) {
    if (isPlainObject(candidate)) {
      return candidate;
    }
    if (typeof candidate === 'string' && candidate.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(candidate);
        if (isPlainObject(parsed)) return parsed;
      } catch {
        /* 非 JSON 字符串忽略 */
      }
    }
  }
  return null;
}

function extractEventName(
  record: Record<string, unknown>,
  headersSummary: Record<string, string> | null,
  payloadPreview: Record<string, unknown> | null,
): string | null {
  const direct = pickString(
    record.eventName,
    record.eventType,
    record.eventKey,
    typeof record.event === 'string' ? record.event : null,
  );
  if (direct) return direct;

  if (headersSummary) {
    for (const [k, v] of Object.entries(headersSummary)) {
      const lowered = k.toLowerCase();
      if (
        (lowered === 'x-github-event' ||
          lowered === 'x-gitlab-event' ||
          lowered === 'x-acf-event') &&
        v.trim()
      ) {
        return v.trim();
      }
    }
  }

  if (payloadPreview) {
    const action = pickString(payloadPreview.action);
    const objectKind = pickString(payloadPreview.object_kind);
    const status = pickString(payloadPreview.status);
    const event = pickString(payloadPreview.event, payloadPreview.type);
    if (objectKind && action) return `${objectKind}.${action}`;
    if (event && action && event !== action) return `${event}.${action}`;
    return event ?? objectKind ?? action ?? status;
  }

  return null;
}

/**
 * 将单条 SSE 实时事件载荷归一化为前端标准 `InboundLiveStreamEvent`。
 * 兼容后端嵌套字段与常见别名（`durationMs`/`latencyMs`、`dedupeKey`/`dedupKey` 等）。
 */
export function normalizeLiveStreamEvent(raw: unknown): InboundLiveStreamEvent | null {
  if (!isPlainObject(raw)) return null;

  const frameType = pickString(raw.type, raw.kind)?.toLowerCase();
  if (frameType && HEARTBEAT_FRAME_TYPES.has(frameType) && !raw.triggerId && !raw.deliveryId) {
    return null;
  }

  const record = isPlainObject(raw.delivery)
    ? { ...raw, ...raw.delivery }
    : isPlainObject(raw.event)
      ? { ...raw, ...raw.event }
      : isPlainObject(raw.data)
        ? { ...raw, ...raw.data }
        : raw;

  const triggerObj = isPlainObject(record.trigger) ? record.trigger : null;
  const dispatchObj = isPlainObject(record.dispatch) ? record.dispatch : null;

  const triggerId = pickString(record.triggerId, triggerObj?.id) ?? '';
  const triggerName = pickString(record.triggerName, triggerObj?.name);

  const deliveryRecordId = pickString(
    record.deliveryRecordId,
    record.recordId,
    record.deliveryUuid,
    record.id,
    record.deliveryId,
  );
  const deliveryId = pickString(
    record.externalDeliveryId,
    record.deliveryId,
    deliveryRecordId,
  );

  // 至少具备触发器标识、投递标识或状态之一，避免把无关控制帧误当事件渲染
  if (!triggerId && !deliveryRecordId && !record.status && !record.sourceType) {
    return null;
  }

  const receivedAt =
    pickString(record.receivedAt, record.timestamp, record.createdAt, record.occurredAt) ??
    new Date().toISOString();

  const stableId =
    pickString(record.eventId, record.id, deliveryRecordId, deliveryId) ??
    `live-evt-${Date.now()}-${(synthesizedEventCounter += 1)}`;

  const headersSummary = normalizeHeadersSummary(
    record.headersSummary ?? record.redactedHeaders ?? record.headers,
  );
  const redactedPayload = extractPayloadPreview(record);
  const eventName = extractEventName(record, headersSummary, redactedPayload);

  const sourceType = normalizeSourceType(
    record.sourceType ?? triggerObj?.sourceType ?? record.source,
  );
  const status = normalizeDeliveryStatus(record.status ?? record.outcome ?? record.result);
  const signatureStatus = normalizeSignatureStatus(record);

  const dedupKey = pickString(
    record.dedupKey,
    record.dedupeKey,
    record.computedDedupeKey,
    record.coalesceKey,
  );
  const latencyMs = pickFiniteNumber(
    record.latencyMs,
    record.durationMs,
    record.elapsedMs,
    record.processingMs,
  );

  const sessionId = pickString(
    record.sessionId,
    record.targetSessionId,
    record.routedSessionId,
    dispatchObj?.sessionId,
  );
  const executionId = pickString(record.executionId, dispatchObj?.executionId);
  const targetKind = normalizeTargetKind(record.targetKind ?? triggerObj?.targetKind);
  const targetId = pickString(record.targetId, triggerObj?.targetId);
  const steered = Boolean(record.steered ?? dispatchObj?.steered);
  const errorMessage = pickString(record.errorMessage, record.error, record.failureReason);
  const replayedFromDeliveryId = pickString(
    record.replayedFromDeliveryId,
    record.replayedFromId,
    record.originalDeliveryId,
  );

  return {
    id: stableId,
    deliveryRecordId,
    deliveryId,
    triggerId,
    triggerName,
    sourceType,
    signatureStatus,
    eventName,
    status,
    dedupKey,
    latencyMs,
    sessionId,
    executionId,
    targetKind,
    targetId,
    steered,
    errorMessage,
    redactedPayload,
    headersSummary,
    receivedAt,
    replayedFromDeliveryId,
  };
}

/**
 * 解析一条原始 SSE 文本帧（支持单对象、数组快照与 `{ items / events / deliveries }` 包装）。
 * 心跳帧或畸形 JSON 静默返回空数组，不打断实时流消费。
 */
export function parseLiveStreamFrameData(rawData: unknown): InboundLiveStreamEvent[] {
  if (rawData === null || rawData === undefined) return [];
  let parsed: unknown = rawData;
  if (typeof rawData === 'string') {
    const trimmed = rawData.trim();
    if (!trimmed) return [];
    if (HEARTBEAT_FRAME_TYPES.has(trimmed.toLowerCase())) return [];
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }

  if (Array.isArray(parsed)) {
    return parsed
      .map((item) => normalizeLiveStreamEvent(item))
      .filter((item): item is InboundLiveStreamEvent => item !== null);
  }

  if (isPlainObject(parsed)) {
    for (const listKey of ['items', 'events', 'deliveries'] as const) {
      const candidate = parsed[listKey];
      if (Array.isArray(candidate)) {
        return candidate
          .map((item) => normalizeLiveStreamEvent(item))
          .filter((item): item is InboundLiveStreamEvent => item !== null);
      }
    }
    const single = normalizeLiveStreamEvent(parsed);
    return single ? [single] : [];
  }

  return [];
}

/**
 * 将 `POST /api/inbound-triggers/:id/deliveries/:deliveryId/replay` 的响应归一化。
 */
export function normalizeReplayResponse(
  raw: unknown,
  fallbackTriggerId: string,
  fallbackSourceDeliveryId: string,
): InboundTriggerReplayResponse {
  const root = isPlainObject(raw) ? raw : {};
  const nestedDelivery = isPlainObject(root.delivery) ? root.delivery : null;

  const newDeliveryId =
    pickString(
      root.newDeliveryId,
      root.replayedDeliveryId,
      nestedDelivery?.id,
      root.deliveryRecordId,
      root.deliveryId,
      root.id,
    ) ?? '';

  const sourceDeliveryId =
    pickString(
      root.originalDeliveryId,
      root.sourceDeliveryId,
      root.replayedFromDeliveryId,
      root.replayedFromId,
    ) ?? fallbackSourceDeliveryId;

  const triggerId =
    pickString(root.triggerId, nestedDelivery?.triggerId) ?? fallbackTriggerId;

  const status = normalizeDeliveryStatus(root.status ?? nestedDelivery?.status);
  const sessionId = pickString(
    root.sessionId,
    root.targetSessionId,
    nestedDelivery?.sessionId,
  );
  const executionId = pickString(root.executionId, nestedDelivery?.executionId);
  const steered = Boolean(root.steered ?? nestedDelivery?.steered);
  const replayedAt =
    pickString(root.replayedAt, nestedDelivery?.receivedAt, root.createdAt) ??
    new Date().toISOString();
  const message = pickString(root.message);

  return {
    newDeliveryId,
    sourceDeliveryId,
    triggerId,
    status,
    sessionId,
    executionId,
    steered,
    replayedAt,
    message,
  };
}

/**
 * 订阅入站触发器实时事件 SSE 流（`GET /api/inbound-triggers/live-stream`）。
 *
 * 复用全站 `createSseClient`：自动经 `POST /auth/sse-ticket` 换票、断线指数退避重连、
 * 页面隐藏停流与卸载清理；支持按 `triggerId` 过滤以及消费默认/具名 SSE 帧。
 */
export function subscribeInboundTriggerLiveStream(
  options: SubscribeInboundLiveStreamOptions,
): SseClient {
  const { triggerId, onEvent, onStatus, fetchTicket, reconnect = true, base, cap } = options;

  const handleMessage = (event: MessageEvent) => {
    const parsedEvents = parseLiveStreamFrameData(event.data);
    for (const item of parsedEvents) {
      onEvent(item);
    }
  };

  const events: Record<string, (e: MessageEvent) => void> = {};
  for (const eventName of INBOUND_TRIGGER_LIVE_SSE_EVENTS) {
    events[eventName] = handleMessage;
  }

  return createSseClient({
    baseUrl: getApiBaseUrl(),
    path: INBOUND_TRIGGER_LIVE_STREAM_PATH,
    ...(triggerId ? { query: { triggerId } } : {}),
    ...(fetchTicket ? { fetchTicket } : {}),
    onMessage: handleMessage,
    events,
    onStatus,
    reconnect,
    ...(typeof base === 'number' ? { base } : {}),
    ...(typeof cap === 'number' ? { cap } : {}),
  });
}

/**
 * 对指定入站触发器的历史/实时投递执行一键重放（`POST /api/inbound-triggers/:id/deliveries/:deliveryId/replay`）。
 */
export async function replayInboundTriggerDelivery(
  triggerId: string,
  deliveryId: string,
  signal?: AbortSignal,
): Promise<InboundTriggerReplayResponse> {
  const url = `/inbound-triggers/${encodeURIComponent(triggerId)}/deliveries/${encodeURIComponent(deliveryId)}/replay`;
  const raw = await (signal
    ? client.post<unknown>(url, undefined, { signal })
    : client.post<unknown>(url));
  return normalizeReplayResponse(raw, triggerId, deliveryId);
}

export const inboundTriggerInspectorApi = {
  subscribeLiveStream: subscribeInboundTriggerLiveStream,
  replayDelivery: replayInboundTriggerDelivery,
};
