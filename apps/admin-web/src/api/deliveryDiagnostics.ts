/**
 * Unified Outbound Delivery Diagnostics & Replay API client.
 *
 * Backend prefix is `/api/delivery-diagnostics` (`client` already configures
 * `/api` as baseURL, so relative `/delivery-diagnostics/*` paths are passed).
 * Response/query interfaces live in `pages/delivery-diagnostics/types.ts` and
 * are re-exported via `export type` to match the `check-web-type-drift` guard.
 */
import { client } from './client';
import type {
  DeliveryDiagnosticsDeadLetterBacklog,
  DeliveryDiagnosticsEndpointScorecard,
  DeliveryDiagnosticsEndpointsQuery,
  DeliveryDiagnosticsEndpointsResponse,
  DeliveryDiagnosticsEndpointsSummary,
  DeliveryDiagnosticsFailureItem,
  DeliveryDiagnosticsFailuresQuery,
  DeliveryDiagnosticsFailuresResponse,
  DeliveryDiagnosticsLatency,
  DeliveryDiagnosticsLatencyBySource,
  DeliveryDiagnosticsReplayItem,
  DeliveryDiagnosticsReplayPayload,
  DeliveryDiagnosticsReplayResponse,
  DeliveryDiagnosticsSourceBreakdown,
  DeliveryDiagnosticsSourceLatency,
  DeliveryDiagnosticsSummaryQuery,
  DeliveryDiagnosticsSummaryResponse,
  DeliveryDiagnosticsTopFailing,
  DeliveryDiagnosticsTotals,
} from '../pages/delivery-diagnostics/types';

export const DELIVERY_SOURCES = [
  'event_subscription',
  'event_outbox',
  'notification',
  'approval_im',
  'a2a_callback',
] as const;
export type DeliverySource = (typeof DELIVERY_SOURCES)[number];

/** Subsystems that expose per-destination scorecards on `/endpoints`. */
export const DELIVERY_ENDPOINT_SOURCES = [
  'event_subscription',
  'notification',
  'approval_im',
  'a2a_callback',
] as const;
export type DeliveryEndpointSource = (typeof DELIVERY_ENDPOINT_SOURCES)[number];

export const DELIVERY_HEALTH_STATUSES = [
  'healthy',
  'degraded',
  'failing',
] as const;
export type DeliveryEndpointHealthStatus =
  (typeof DELIVERY_HEALTH_STATUSES)[number];

export const DELIVERY_ERROR_CATEGORIES = [
  'rate_limit',
  'tls_error',
  'timeout',
  'auth_error',
  'ssrf_blocked',
  'client_error',
  'server_error',
  'network_error',
  'unknown',
] as const;
export type DeliveryErrorCategory = (typeof DELIVERY_ERROR_CATEGORIES)[number];

export const DELIVERY_REPLAY_ITEM_STATUSES = [
  'replayed',
  'failed',
  'would_replay',
  'not_found',
  'skipped',
] as const;
export type DeliveryReplayItemStatus =
  (typeof DELIVERY_REPLAY_ITEM_STATUSES)[number];

export const DELIVERY_LATENCY_BASES = [
  'http_and_outbox',
  'http_only',
  'outbox_only',
  'unavailable',
] as const;
export type DeliveryLatencyBasis = (typeof DELIVERY_LATENCY_BASES)[number];

export const DELIVERY_WINDOW_PRESETS = [24, 72, 168, 720] as const;
export type DeliveryWindowHours = (typeof DELIVERY_WINDOW_PRESETS)[number];

export const MAX_REPLAY_BATCH_SIZE = 50;

export type {
  DeliveryDiagnosticsDeadLetterBacklog,
  DeliveryDiagnosticsEndpointScorecard,
  DeliveryDiagnosticsEndpointsQuery,
  DeliveryDiagnosticsEndpointsResponse,
  DeliveryDiagnosticsEndpointsSummary,
  DeliveryDiagnosticsFailureItem,
  DeliveryDiagnosticsFailuresQuery,
  DeliveryDiagnosticsFailuresResponse,
  DeliveryDiagnosticsLatency,
  DeliveryDiagnosticsLatencyBySource,
  DeliveryDiagnosticsReplayItem,
  DeliveryDiagnosticsReplayPayload,
  DeliveryDiagnosticsReplayResponse,
  DeliveryDiagnosticsSourceBreakdown,
  DeliveryDiagnosticsSourceLatency,
  DeliveryDiagnosticsSummaryQuery,
  DeliveryDiagnosticsSummaryResponse,
  DeliveryDiagnosticsTopFailing,
  DeliveryDiagnosticsTotals,
};

/**
 * Fetch aggregated outbound delivery health summary across all subsystems.
 * Accepts an optional `windowHours` (1..720, defaults to 24 on server).
 */
export function getDeliveryDiagnosticsSummary(
  windowHours?: number,
  signal?: AbortSignal,
): Promise<DeliveryDiagnosticsSummaryResponse> {
  const params: Record<string, number> = {};
  if (typeof windowHours === 'number' && Number.isFinite(windowHours)) {
    params.windowHours = Math.trunc(windowHours);
  }
  return client.get<DeliveryDiagnosticsSummaryResponse>(
    '/delivery-diagnostics/summary',
    { params, signal },
  );
}

/**
 * Fetch paginated, filterable recent failed outbound deliveries with
 * server-side secret-scrubbed URLs, errors, and payload previews.
 */
export function listDeliveryFailures(
  params: DeliveryDiagnosticsFailuresQuery = {},
  signal?: AbortSignal,
): Promise<DeliveryDiagnosticsFailuresResponse> {
  const cleanParams: Record<string, string | number> = {};
  if (params.source) cleanParams.source = params.source;
  if (params.channel?.trim()) cleanParams.channel = params.channel.trim();
  if (params.endpoint?.trim()) cleanParams.endpoint = params.endpoint.trim();
  if (
    typeof params.statusCode === 'number' &&
    Number.isInteger(params.statusCode) &&
    params.statusCode >= 100 &&
    params.statusCode <= 599
  ) {
    cleanParams.statusCode = params.statusCode;
  }
  if (typeof params.windowHours === 'number' && Number.isFinite(params.windowHours)) {
    cleanParams.windowHours = Math.trunc(params.windowHours);
  }
  if (params.startTime?.trim()) cleanParams.startTime = params.startTime.trim();
  if (params.endTime?.trim()) cleanParams.endTime = params.endTime.trim();
  if (typeof params.page === 'number' && Number.isFinite(params.page)) {
    cleanParams.page = Math.max(1, Math.trunc(params.page));
  }
  if (typeof params.pageSize === 'number' && Number.isFinite(params.pageSize)) {
    cleanParams.pageSize = Math.min(100, Math.max(1, Math.trunc(params.pageSize)));
  }

  return client.get<DeliveryDiagnosticsFailuresResponse>(
    '/delivery-diagnostics/failures',
    { params: cleanParams, signal },
  );
}

/**
 * Fetch per-destination outbound delivery health scorecards (`healthy`,
 * `degraded`, `failing`) with actionable remediation guidance.
 */
export function listDeliveryEndpoints(
  params: DeliveryDiagnosticsEndpointsQuery = {},
  signal?: AbortSignal,
): Promise<DeliveryDiagnosticsEndpointsResponse> {
  const cleanParams: Record<string, string | number> = {};
  if (params.source) cleanParams.source = params.source;
  if (params.status) cleanParams.status = params.status;
  if (typeof params.windowHours === 'number' && Number.isFinite(params.windowHours)) {
    cleanParams.windowHours = Math.trunc(params.windowHours);
  }

  return client.get<DeliveryDiagnosticsEndpointsResponse>(
    '/delivery-diagnostics/endpoints',
    { params: cleanParams, signal },
  );
}

/**
 * Trigger controlled batch replay (or dry-run validation preview) for up to 50
 * selected event-subscription dead-letter delivery UUIDs.
 */
export function replayDeliveryFailures(
  payload: DeliveryDiagnosticsReplayPayload,
  signal?: AbortSignal,
): Promise<DeliveryDiagnosticsReplayResponse> {
  const body: DeliveryDiagnosticsReplayPayload = {
    deliveryIds: payload.deliveryIds,
    ...(typeof payload.dryRun === 'boolean' ? { dryRun: payload.dryRun } : {}),
    ...(payload.reason?.trim() ? { reason: payload.reason.trim() } : {}),
  };

  return client.post<DeliveryDiagnosticsReplayResponse>(
    '/delivery-diagnostics/replay',
    body,
    { signal },
  );
}

export const deliveryDiagnosticsApi = {
  getSummary: getDeliveryDiagnosticsSummary,
  listFailures: listDeliveryFailures,
  listEndpoints: listDeliveryEndpoints,
  replayFailures: replayDeliveryFailures,
};
