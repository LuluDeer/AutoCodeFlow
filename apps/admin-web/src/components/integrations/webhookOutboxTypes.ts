/**
 * Outbound Webhook Reliability Outbox, Circuit Breaker & SLO types and pure helpers.
 *
 * All DTO interfaces live here and are re-exported from `src/api/webhookOutbox.ts`
 * strictly via `export type` so `check-web-type-drift` stays clean.
 */

export const WEBHOOK_DELIVERY_STATUSES = [
  'pending',
  'delivered',
  'retrying',
  'dead_letter',
  'circuit_open',
] as const;

export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];
export type WebhookDeliveryStatusFilter = 'all' | WebhookDeliveryStatus;

export const WEBHOOK_CIRCUIT_STATES = ['closed', 'half_open', 'open'] as const;
export type WebhookCircuitState = (typeof WEBHOOK_CIRCUIT_STATES)[number];

export const WEBHOOK_SLO_WINDOWS = ['24h', '7d'] as const;
export type WebhookSloWindow = (typeof WEBHOOK_SLO_WINDOWS)[number];

export const WEBHOOK_OUTBOX_MAX_BULK_REPLAY = 50;
export const WEBHOOK_OUTBOX_DEFAULT_LIMIT = 50;
export const WEBHOOK_OUTBOX_DEFAULT_SLO_TARGET_PCT = 99;

export interface WebhookDeliverySloMetrics {
  windowHours: number;
  total: number;
  delivered: number;
  failedOrDlq: number;
  pending: number;
  retrying: number;
  circuitOpen: number;
  successRatePct: number;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  dlqDepth: number;
  sloTargetPct: number;
  sloBreached: boolean;
}

export interface WebhookEndpointCircuitView {
  endpointKey: string;
  targetUrl: string;
  state: WebhookCircuitState;
  effectiveState: WebhookCircuitState;
  consecutiveFailures: number;
  failureThreshold: number;
  openedAt: string | null;
  cooldownUntil: string | null;
  cooldownRemainingMs: number;
  lastError: string | null;
  hasSigningSecret: boolean;
  signingSecretPrefix: string | null;
  updatedAt: string;
}

export interface WebhookOutboxSloResponse {
  windowHours: number;
  windowStart: string;
  windowEnd: string;
  slo: WebhookDeliverySloMetrics;
  openBreakersCount: number;
  halfOpenBreakersCount: number;
  circuits: WebhookEndpointCircuitView[];
}

export interface WebhookOutboxDeliveryView {
  id: string;
  endpointKey: string;
  targetUrl: string;
  eventType: string;
  payloadPreview: Record<string, unknown> | null;
  payloadSha256: string;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  lastHttpStatus: number | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  hasSigningSecret: boolean;
  signingSecretPrefix: string | null;
  createdBy: number | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookOutboxDeliveryListQuery {
  status?: WebhookDeliveryStatus;
  endpointKey?: string;
  eventType?: string;
  limit?: number;
}

export interface WebhookOutboxDeliveryListResponse {
  items: WebhookOutboxDeliveryView[];
  total: number;
  limit: number;
}

export interface EnqueueWebhookDeliveryRequest {
  endpointKey: string;
  targetUrl: string;
  eventType: string;
  payload: Record<string, unknown>;
  maxAttempts?: number;
  signingSecret?: string;
  failureThreshold?: number;
}

export interface EnqueueWebhookDeliveryResponse {
  delivery: WebhookOutboxDeliveryView;
  circuitState: WebhookCircuitState;
  enqueuedAsCircuitOpen: boolean;
}

export interface BulkReplayWebhookDeliveriesRequest {
  endpointKey?: string;
  eventType?: string;
  limit?: number;
}

export interface BulkReplayWebhookDeliveriesResponse {
  replayedCount: number;
  replayedIds: string[];
  maxBatchLimit: number;
}

export interface ReplayWebhookDeliveryResponse {
  delivery: WebhookOutboxDeliveryView;
  previousStatus: 'dead_letter' | 'circuit_open';
}

export interface ResetWebhookCircuitResponse {
  circuit: WebhookEndpointCircuitView;
  previousState: WebhookCircuitState;
}

export interface WebhookOutboxPanelProps {
  /** Whether ADMIN mutations (reset breaker, replay, bulk replay, enqueue test) and delivery inspection are enabled. */
  canManage?: boolean;
  /** Initial SLO aggregation window (defaults to '24h'). */
  defaultWindow?: WebhookSloWindow;
}

export type SloCardTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export function sloWindowToHours(windowKey: WebhookSloWindow): 24 | 168 {
  return windowKey === '7d' ? 168 : 24;
}

export function isDeliveryReplayable(status: WebhookDeliveryStatus): boolean {
  return status === 'dead_letter' || status === 'circuit_open';
}

export function formatSuccessRatePct(rate: number | null | undefined): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '—';
  const clamped = Math.min(100, Math.max(0, rate));
  return `${clamped.toFixed(2)}%`;
}

export function deriveSloTone(slo: WebhookDeliverySloMetrics | null): SloCardTone {
  if (!slo || slo.total === 0) return 'neutral';
  if (slo.sloBreached) return 'danger';
  if (slo.successRatePct < slo.sloTargetPct + 0.5) return 'warning';
  return 'success';
}

export function shortSha256(hash: string | null | undefined): string {
  if (!hash) return '—';
  const trimmed = hash.trim();
  if (trimmed.length <= 18) return trimmed;
  return `${trimmed.slice(0, 12)}…${trimmed.slice(-6)}`;
}

export function shortDeliveryId(id: string | null | undefined): string {
  if (!id) return '—';
  const trimmed = id.trim();
  if (trimmed.length <= 14) return trimmed;
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-4)}`;
}

export type JsonObjectParseResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: 'empty' | 'invalid_json' | 'not_object' };

export function parseJsonObjectInput(raw: string): JsonObjectParseResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'empty' };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'not_object' };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
}

export function formatPayloadJson(payload: Record<string, unknown> | null): string {
  if (!payload) return '{}';
  try {
    return JSON.stringify(payload, null, 2);
  } catch {
    return '{}';
  }
}

export function isHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
