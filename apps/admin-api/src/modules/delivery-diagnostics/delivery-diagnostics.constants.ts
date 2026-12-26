/**
 * Unified Outbound Delivery Diagnostics & Replay constants.
 *
 * Covers five real outbound delivery subsystems without introducing any new DB tables:
 * - `event_subscription` (`event_subscriptions` + `event_subscription_dead_letters`)
 * - `event_outbox` (`event_outbox` + `event_outbox_dead_letters`)
 * - `notification` (`audit_logs` where `action = 'NOTIFICATION_FAILED'` + `notification_channel_configs`)
 * - `approval_im` (`approval_im_cards`)
 * - `a2a_callback` (`a2a_callback_deliveries` + `a2a_task_callbacks`)
 */

export const DELIVERY_SOURCES = [
  "event_subscription",
  "event_outbox",
  "notification",
  "approval_im",
  "a2a_callback",
] as const;

export type DeliverySource = (typeof DELIVERY_SOURCES)[number];

export const DELIVERY_HEALTH_STATUSES = [
  "healthy",
  "degraded",
  "failing",
] as const;

export type DeliveryEndpointHealthStatus =
  (typeof DELIVERY_HEALTH_STATUSES)[number];

export const DELIVERY_ERROR_CATEGORIES = [
  "rate_limit",
  "tls_error",
  "timeout",
  "auth_error",
  "ssrf_blocked",
  "client_error",
  "server_error",
  "network_error",
  "unknown",
] as const;

export type DeliveryErrorCategory = (typeof DELIVERY_ERROR_CATEGORIES)[number];

export const DELIVERY_REPLAY_ITEM_STATUSES = [
  "replayed",
  "failed",
  "would_replay",
  "not_found",
  "skipped",
] as const;

export type DeliveryReplayItemStatus =
  (typeof DELIVERY_REPLAY_ITEM_STATUSES)[number];

export const DELIVERY_LATENCY_BASES = [
  "http_and_outbox",
  "http_only",
  "outbox_only",
  "unavailable",
] as const;

export type DeliveryLatencyBasis = (typeof DELIVERY_LATENCY_BASES)[number];

/** Default lookback window in hours. */
export const DEFAULT_WINDOW_HOURS = 24;
/** Minimum allowed lookback window in hours. */
export const MIN_WINDOW_HOURS = 1;
/** Maximum allowed lookback window in hours (30 days). */
export const MAX_WINDOW_HOURS = 720;

export const MS_PER_HOUR = 60 * 60 * 1000;

/** Hard cap on batch replay size per request (enforced in DTO + service). */
export const MAX_REPLAY_BATCH_SIZE = 50;
/** Bounded concurrency for batch replay execution to avoid downstream thundering herd. */
export const REPLAY_CONCURRENCY = 3;

/** Summary top failing endpoints cap. */
export const MAX_TOP_FAILING_ENDPOINTS = 10;
/** Per-source failure fetch cap for cross-source merge pagination. */
export const MAX_FAILURE_FETCH_PER_SOURCE = 500;
/** Per-source endpoint scorecard cap. */
export const MAX_ENDPOINT_ROWS_PER_SOURCE = 500;
/** Bounded notification audit scan cap for summary/endpoints aggregation. */
export const MAX_NOTIFICATION_AUDIT_SCAN = 1000;

/** Endpoint health classification thresholds (aligned with EventSubscriptionHealthService). */
export const FAILING_CONSECUTIVE_FAILURE_THRESHOLD = 3;
export const FAILING_WINDOW_FAILURE_THRESHOLD = 3;
export const FAILING_SUCCESS_RATE_THRESHOLD = 50;
export const DEGRADED_SUCCESS_RATE_THRESHOLD = 95;

/** Audit action recorded on batch replay (uppercase form consistent with NOTIFICATION_FAILED). */
export const DELIVERY_DIAGNOSTICS_REPLAY_AUDIT_ACTION =
  "DELIVERY_DIAGNOSTICS_REPLAY";
export const DELIVERY_DIAGNOSTICS_AUDIT_RESOURCE = "delivery_diagnostics";
/** Existing notification failure audit action written by NotificationService. */
export const NOTIFICATION_FAILED_AUDIT_ACTION = "NOTIFICATION_FAILED";
