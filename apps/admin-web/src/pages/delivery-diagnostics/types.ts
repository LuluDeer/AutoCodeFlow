/**
 * Type contracts for the Unified Outbound Delivery Diagnostics & Replay UI.
 *
 * Defined in the page module and re-exported via `export type` in
 * `apps/admin-web/src/api/deliveryDiagnostics.ts` to remain compliant with
 * `scripts/check-web-type-drift.mjs`.
 *
 * Mirrors `apps/admin-api/src/modules/delivery-diagnostics/dto/delivery-diagnostics.dto.ts`
 * field-for-field.
 */
import type {
  DeliveryEndpointHealthStatus,
  DeliveryErrorCategory,
  DeliveryLatencyBasis,
  DeliveryReplayItemStatus,
  DeliverySource,
  DeliveryWindowHours,
} from '../../api/deliveryDiagnostics';

export type BiFn = (zh: string, en: string) => string;

// ── Query / Request Contracts ────────────────────────────────────────────────

export interface DeliveryDiagnosticsSummaryQuery {
  windowHours?: number;
}

export interface DeliveryDiagnosticsFailuresQuery {
  source?: DeliverySource;
  channel?: string;
  endpoint?: string;
  statusCode?: number;
  windowHours?: number;
  startTime?: string;
  endTime?: string;
  page?: number;
  pageSize?: number;
}

export interface DeliveryDiagnosticsEndpointsQuery {
  source?: DeliverySource;
  status?: DeliveryEndpointHealthStatus;
  windowHours?: number;
}

export interface DeliveryDiagnosticsReplayPayload {
  deliveryIds: string[];
  dryRun?: boolean;
  reason?: string;
}

// ── Summary Response Contracts ───────────────────────────────────────────────

export interface DeliveryDiagnosticsTotals {
  attempted: number;
  succeeded: number;
  failed: number;
  successRate: number | null;
  inFlightPending: number;
  inFlightRetrying: number;
}

export interface DeliveryDiagnosticsSourceLatency {
  p50: number | null;
  p95: number | null;
  sampleCount: number;
}

export interface DeliveryDiagnosticsLatencyBySource {
  a2aCallback: DeliveryDiagnosticsSourceLatency;
  eventOutbox: DeliveryDiagnosticsSourceLatency;
}

export interface DeliveryDiagnosticsLatency {
  p50: number | null;
  p95: number | null;
  sampleCount: number;
  basis: DeliveryLatencyBasis;
  bySource: DeliveryDiagnosticsLatencyBySource;
}

export interface DeliveryDiagnosticsDeadLetterBacklog {
  total: number;
  eventSubscriptionDeadLetters: number;
  eventOutboxDeadLetters: number;
  a2aDeadDeliveries: number;
  oldestDeadLetterAt: string | null;
}

export interface DeliveryDiagnosticsSourceBreakdown {
  source: DeliverySource;
  succeeded: number;
  failed: number;
  pending: number;
  deadLetters: number;
  successRate: number | null;
  degraded: boolean;
}

export interface DeliveryDiagnosticsTopFailing {
  source: DeliverySource;
  targetId: string;
  channel: string;
  endpoint: string;
  failureCount: number;
  consecutiveFailures: number;
  lastStatusCode: number | null;
  lastError: string | null;
  lastFailureAt: string | null;
}

export interface DeliveryDiagnosticsSummaryResponse {
  generatedAt: string;
  windowHours: number;
  windowStart: string;
  degraded: boolean;
  degradedSources: string[];
  totals: DeliveryDiagnosticsTotals;
  latencyMs: DeliveryDiagnosticsLatency;
  deadLetterBacklog: DeliveryDiagnosticsDeadLetterBacklog;
  bySource: DeliveryDiagnosticsSourceBreakdown[];
  topFailingEndpoints: DeliveryDiagnosticsTopFailing[];
}

// ── Failures List Response Contracts ─────────────────────────────────────────

export interface DeliveryDiagnosticsFailureItem {
  id: string;
  source: DeliverySource;
  replayable: boolean;
  targetId: string | null;
  channel: string;
  endpoint: string | null;
  eventType: string | null;
  statusCode: number | null;
  errorCategory: DeliveryErrorCategory;
  error: string | null;
  attempts: number;
  durationMs: number | null;
  failedAt: string;
  payloadPreview: Record<string, unknown> | null;
}

export interface DeliveryDiagnosticsFailuresResponse {
  items: DeliveryDiagnosticsFailureItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  windowHours: number;
  degraded: boolean;
  degradedSources: string[];
}

// ── Endpoints Scorecard Response Contracts ───────────────────────────────────

export interface DeliveryDiagnosticsEndpointsSummary {
  total: number;
  healthy: number;
  degraded: number;
  failing: number;
}

export interface DeliveryDiagnosticsEndpointScorecard {
  source: DeliverySource;
  targetId: string;
  channel: string;
  endpoint: string;
  enabled: boolean;
  status: DeliveryEndpointHealthStatus;
  recommendedAction: DeliveryEndpointHealthStatus;
  recommendation: string;
  successRate: number | null;
  deliveredInWindow: number;
  failedInWindow: number;
  deadLetterCount: number;
  consecutiveFailures: number;
  p95LatencyMs: number | null;
  lastFailureAt: string | null;
  lastError: string | null;
  lastErrorCategory: DeliveryErrorCategory | null;
}

export interface DeliveryDiagnosticsEndpointsResponse {
  generatedAt: string;
  windowHours: number;
  degraded: boolean;
  degradedSources: string[];
  summary: DeliveryDiagnosticsEndpointsSummary;
  items: DeliveryDiagnosticsEndpointScorecard[];
}

// ── Controlled Batch Replay Response Contracts ───────────────────────────────

export interface DeliveryDiagnosticsReplayItem {
  deliveryId: string;
  subscriptionId: string | null;
  eventType: string | null;
  endpoint: string | null;
  subscriptionEnabled: boolean | null;
  status: DeliveryReplayItemStatus;
  error: string | null;
  warnings: string[];
  payloadPreview?: Record<string, unknown> | null;
}

export interface DeliveryDiagnosticsReplayResponse {
  dryRun: boolean;
  requested: number;
  attempted: number;
  succeeded: number;
  failed: number;
  notFound: number;
  skipped: number;
  results: DeliveryDiagnosticsReplayItem[];
}

// ── Cross-Tab Filter Intent ──────────────────────────────────────────────────

export interface FailureFilterPreset {
  source?: DeliverySource;
  channel?: string;
  endpoint?: string;
  statusCode?: number;
  version: number;
}

export type DeliveryWindowPreset = DeliveryWindowHours;
