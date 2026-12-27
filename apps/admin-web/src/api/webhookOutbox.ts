/**
 * API client for Outbound Webhook Reliability Outbox, Circuit Breaker & SLO (`/webhook-outbox`).
 *
 * Backend routes (`client` baseURL includes `/api`):
 * - `GET  /webhook-outbox/slo?windowHours=24|168`            (ADMIN, USER)
 * - `GET  /webhook-outbox/deliveries`                        (ADMIN)
 * - `POST /webhook-outbox/enqueue`                           (ADMIN)
 * - `POST /webhook-outbox/deliveries/bulk-replay`            (ADMIN)
 * - `POST /webhook-outbox/deliveries/:id/replay`             (ADMIN)
 * - `POST /webhook-outbox/circuits/:endpointKey/reset`       (ADMIN)
 *
 * All interfaces live in `components/integrations/webhookOutboxTypes.ts` and are re-exported
 * strictly via `export type` so `check-web-type-drift` remains at 0.
 */
import { client } from './client';
import {
  WEBHOOK_CIRCUIT_STATES,
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_OUTBOX_DEFAULT_LIMIT,
  WEBHOOK_OUTBOX_DEFAULT_SLO_TARGET_PCT,
  WEBHOOK_OUTBOX_MAX_BULK_REPLAY,
  type BulkReplayWebhookDeliveriesRequest,
  type BulkReplayWebhookDeliveriesResponse,
  type EnqueueWebhookDeliveryRequest,
  type EnqueueWebhookDeliveryResponse,
  type ReplayWebhookDeliveryResponse,
  type ResetWebhookCircuitResponse,
  type WebhookCircuitState,
  type WebhookDeliverySloMetrics,
  type WebhookDeliveryStatus,
  type WebhookEndpointCircuitView,
  type WebhookOutboxDeliveryListQuery,
  type WebhookOutboxDeliveryListResponse,
  type WebhookOutboxDeliveryView,
  type WebhookOutboxSloResponse,
} from '../components/integrations/webhookOutboxTypes';

export type {
  BulkReplayWebhookDeliveriesRequest,
  BulkReplayWebhookDeliveriesResponse,
  EnqueueWebhookDeliveryRequest,
  EnqueueWebhookDeliveryResponse,
  JsonObjectParseResult,
  ReplayWebhookDeliveryResponse,
  ResetWebhookCircuitResponse,
  SloCardTone,
  WebhookCircuitState,
  WebhookDeliverySloMetrics,
  WebhookDeliveryStatus,
  WebhookDeliveryStatusFilter,
  WebhookEndpointCircuitView,
  WebhookOutboxDeliveryListQuery,
  WebhookOutboxDeliveryListResponse,
  WebhookOutboxDeliveryView,
  WebhookOutboxPanelProps,
  WebhookOutboxSloResponse,
  WebhookSloWindow,
} from '../components/integrations/webhookOutboxTypes';

const STATUS_SET = new Set<string>(WEBHOOK_DELIVERY_STATUSES);
const CIRCUIT_STATE_SET = new Set<string>(WEBHOOK_CIRCUIT_STATES);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asNonNegInt(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.trunc(n));
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
    }
  }
  return out;
}

function normalizeDeliveryStatus(raw: unknown): WebhookDeliveryStatus {
  if (typeof raw === 'string' && STATUS_SET.has(raw)) {
    return raw as WebhookDeliveryStatus;
  }
  return 'pending';
}

function normalizeCircuitState(raw: unknown): WebhookCircuitState {
  if (typeof raw === 'string' && CIRCUIT_STATE_SET.has(raw)) {
    return raw as WebhookCircuitState;
  }
  return 'closed';
}

function normalizePayloadPreview(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function normalizeSloMetrics(raw: unknown, fallbackWindowHours: number): WebhookDeliverySloMetrics {
  const rec = asRecord(raw);
  const total = asNonNegInt(rec.total, 0);
  const sloTargetPct = asFiniteNumber(rec.sloTargetPct, WEBHOOK_OUTBOX_DEFAULT_SLO_TARGET_PCT);
  const successRatePct = asFiniteNumber(rec.successRatePct, total === 0 ? 100 : 0);
  const sloBreached =
    typeof rec.sloBreached === 'boolean'
      ? rec.sloBreached
      : total > 0 && successRatePct < sloTargetPct;

  return {
    windowHours: asNonNegInt(rec.windowHours, fallbackWindowHours) || fallbackWindowHours,
    total,
    delivered: asNonNegInt(rec.delivered, 0),
    failedOrDlq: asNonNegInt(rec.failedOrDlq, 0),
    pending: asNonNegInt(rec.pending, 0),
    retrying: asNonNegInt(rec.retrying, 0),
    circuitOpen: asNonNegInt(rec.circuitOpen, 0),
    successRatePct,
    p50LatencyMs: asNullableNumber(rec.p50LatencyMs),
    p95LatencyMs: asNullableNumber(rec.p95LatencyMs),
    dlqDepth: asNonNegInt(rec.dlqDepth, 0),
    sloTargetPct,
    sloBreached,
  };
}

function normalizeCircuitView(raw: unknown): WebhookEndpointCircuitView {
  const rec = asRecord(raw);
  const state = normalizeCircuitState(rec.state);
  const effectiveState =
    typeof rec.effectiveState === 'string' && CIRCUIT_STATE_SET.has(rec.effectiveState)
      ? (rec.effectiveState as WebhookCircuitState)
      : state;

  return {
    endpointKey: asString(rec.endpointKey),
    targetUrl: asString(rec.targetUrl),
    state,
    effectiveState,
    consecutiveFailures: asNonNegInt(rec.consecutiveFailures, 0),
    failureThreshold: Math.max(1, asNonNegInt(rec.failureThreshold, 5)),
    openedAt: asNullableString(rec.openedAt),
    cooldownUntil: asNullableString(rec.cooldownUntil),
    cooldownRemainingMs: asNonNegInt(rec.cooldownRemainingMs, 0),
    lastError: asNullableString(rec.lastError),
    hasSigningSecret: Boolean(rec.hasSigningSecret),
    signingSecretPrefix: asNullableString(rec.signingSecretPrefix),
    updatedAt: asString(rec.updatedAt),
  };
}

function normalizeDeliveryView(raw: unknown): WebhookOutboxDeliveryView {
  const rec = asRecord(raw);
  return {
    id: asString(rec.id),
    endpointKey: asString(rec.endpointKey),
    targetUrl: asString(rec.targetUrl),
    eventType: asString(rec.eventType),
    payloadPreview: normalizePayloadPreview(rec.payloadPreview),
    payloadSha256: asString(rec.payloadSha256),
    status: normalizeDeliveryStatus(rec.status),
    attemptCount: asNonNegInt(rec.attemptCount, 0),
    maxAttempts: Math.max(1, asNonNegInt(rec.maxAttempts, 5)),
    nextAttemptAt: asNullableString(rec.nextAttemptAt),
    lastHttpStatus: asNullableNumber(rec.lastHttpStatus),
    lastLatencyMs: asNullableNumber(rec.lastLatencyMs),
    lastError: asNullableString(rec.lastError),
    hasSigningSecret: Boolean(rec.hasSigningSecret),
    signingSecretPrefix: asNullableString(rec.signingSecretPrefix),
    createdBy: asNullableNumber(rec.createdBy),
    deliveredAt: asNullableString(rec.deliveredAt),
    createdAt: asString(rec.createdAt),
    updatedAt: asString(rec.updatedAt),
  };
}

export async function getWebhookOutboxSlo(
  windowHours = 24,
  signal?: AbortSignal,
): Promise<WebhookOutboxSloResponse> {
  const clampedHours = Math.min(168, Math.max(1, Math.trunc(windowHours)));
  const raw = await client.get<unknown>('/webhook-outbox/slo', {
    params: { windowHours: clampedHours },
    ...(signal ? { signal } : {}),
  });
  const rec = asRecord(raw);
  const circuits = Array.isArray(rec.circuits)
    ? rec.circuits.map(normalizeCircuitView)
    : [];

  return {
    windowHours: asNonNegInt(rec.windowHours, clampedHours) || clampedHours,
    windowStart: asString(rec.windowStart),
    windowEnd: asString(rec.windowEnd),
    slo: normalizeSloMetrics(rec.slo, clampedHours),
    openBreakersCount:
      rec.openBreakersCount !== undefined
        ? asNonNegInt(rec.openBreakersCount, 0)
        : circuits.filter((c) => c.effectiveState === 'open').length,
    halfOpenBreakersCount:
      rec.halfOpenBreakersCount !== undefined
        ? asNonNegInt(rec.halfOpenBreakersCount, 0)
        : circuits.filter((c) => c.effectiveState === 'half_open').length,
    circuits,
  };
}

export async function listWebhookOutboxDeliveries(
  query: WebhookOutboxDeliveryListQuery = {},
  signal?: AbortSignal,
): Promise<WebhookOutboxDeliveryListResponse> {
  const params: Record<string, string | number> = {};
  if (query.status) params.status = query.status;
  if (query.endpointKey && query.endpointKey.trim()) {
    params.endpointKey = query.endpointKey.trim();
  }
  if (query.eventType && query.eventType.trim()) {
    params.eventType = query.eventType.trim();
  }
  if (typeof query.limit === 'number' && Number.isFinite(query.limit)) {
    params.limit = Math.min(200, Math.max(1, Math.trunc(query.limit)));
  }

  const raw = await client.get<unknown>('/webhook-outbox/deliveries', {
    params,
    ...(signal ? { signal } : {}),
  });
  const rec = asRecord(raw);
  const items = Array.isArray(rec.items) ? rec.items.map(normalizeDeliveryView) : [];

  return {
    items,
    total: asNonNegInt(rec.total, items.length),
    limit: asNonNegInt(rec.limit, WEBHOOK_OUTBOX_DEFAULT_LIMIT) || WEBHOOK_OUTBOX_DEFAULT_LIMIT,
  };
}

export async function enqueueWebhookDelivery(
  payload: EnqueueWebhookDeliveryRequest,
): Promise<EnqueueWebhookDeliveryResponse> {
  const raw = await client.post<unknown>('/webhook-outbox/enqueue', payload);
  const rec = asRecord(raw);
  return {
    delivery: normalizeDeliveryView(rec.delivery),
    circuitState: normalizeCircuitState(rec.circuitState),
    enqueuedAsCircuitOpen: Boolean(rec.enqueuedAsCircuitOpen),
  };
}

export async function replayWebhookDelivery(
  deliveryId: string,
): Promise<ReplayWebhookDeliveryResponse> {
  const encodedId = encodeURIComponent(deliveryId);
  const raw = await client.post<unknown>(`/webhook-outbox/deliveries/${encodedId}/replay`, {});
  const rec = asRecord(raw);
  const previousStatus =
    rec.previousStatus === 'circuit_open' ? 'circuit_open' : 'dead_letter';
  return {
    delivery: normalizeDeliveryView(rec.delivery),
    previousStatus,
  };
}

export async function bulkReplayWebhookDeliveries(
  payload: BulkReplayWebhookDeliveriesRequest = {},
): Promise<BulkReplayWebhookDeliveriesResponse> {
  const body: BulkReplayWebhookDeliveriesRequest = {};
  if (payload.endpointKey && payload.endpointKey.trim()) {
    body.endpointKey = payload.endpointKey.trim();
  }
  if (payload.eventType && payload.eventType.trim()) {
    body.eventType = payload.eventType.trim();
  }
  if (typeof payload.limit === 'number' && Number.isFinite(payload.limit)) {
    body.limit = Math.min(
      WEBHOOK_OUTBOX_MAX_BULK_REPLAY,
      Math.max(1, Math.trunc(payload.limit)),
    );
  }

  const raw = await client.post<unknown>('/webhook-outbox/deliveries/bulk-replay', body);
  const rec = asRecord(raw);
  const replayedIds = asStringArray(rec.replayedIds);
  return {
    replayedCount: asNonNegInt(rec.replayedCount, replayedIds.length),
    replayedIds,
    maxBatchLimit:
      asNonNegInt(rec.maxBatchLimit, WEBHOOK_OUTBOX_MAX_BULK_REPLAY) ||
      WEBHOOK_OUTBOX_MAX_BULK_REPLAY,
  };
}

export async function resetWebhookCircuit(
  endpointKey: string,
): Promise<ResetWebhookCircuitResponse> {
  const encodedKey = encodeURIComponent(endpointKey);
  const raw = await client.post<unknown>(`/webhook-outbox/circuits/${encodedKey}/reset`, {});
  const rec = asRecord(raw);
  return {
    circuit: normalizeCircuitView(rec.circuit),
    previousState: normalizeCircuitState(rec.previousState),
  };
}

export const webhookOutboxApi = {
  getSlo: getWebhookOutboxSlo,
  listDeliveries: listWebhookOutboxDeliveries,
  enqueue: enqueueWebhookDelivery,
  replayDelivery: replayWebhookDelivery,
  bulkReplayDlq: bulkReplayWebhookDeliveries,
  resetCircuit: resetWebhookCircuit,
};
