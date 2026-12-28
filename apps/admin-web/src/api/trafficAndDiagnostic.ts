/**
 * Traffic Lanes Bulkhead & In-Flight Diagnostics (BE-9) +
 * Consistent-Alias Diagnostic Archive & Egress Proxy Validator (BE-8) API client.
 *
 * `client` baseURL already includes `/api`.
 * - Traffic Lanes (BE-9): `/runtime-ops/traffic-lanes/*`
 * - Diagnostic Bundle & Proxy Validator (BE-8): `/health/diagnostic-bundle/*`
 *
 * All interface/type declarations live in
 * `pages/settings/trafficAndDiagnosticTypes.ts` and are re-exported strictly
 * via `export type` to keep `check-web-type-drift` at 0.
 */
import { client } from './client';
import {
  DEFAULT_INFLIGHT_LIMIT,
  DEFAULT_SNAPSHOTS_LIMIT,
  DIAGNOSTIC_MAX_ITEMS_DEFAULT,
  DIAGNOSTIC_MAX_ITEMS_MAX,
  DIAGNOSTIC_MAX_ITEMS_MIN,
  PROXY_MAX_CA_PEM_CHARS,
  PROXY_MAX_URL_LIST_ITEMS,
  SNAPSHOT_REASON_MAX_LENGTH,
  TRAFFIC_LANES,
  type CaptureTrafficSnapshotRequest,
  type CustomCaCertificateSummary,
  type CustomCaValidation,
  type DiagnosticAliasStats,
  type DiagnosticBundleArchiveResponse,
  type DiagnosticBundleFile,
  type DiagnosticBundleFilePath,
  type ExportDiagnosticBundleRequest,
  type GetInFlightRequestsParams,
  type InFlightRequestEntry,
  type InFlightRequestsResponse,
  type LaneMeterTone,
  type ProxyTargetAction,
  type ProxyTargetEvaluation,
  type ProxyTargetListKind,
  type ProxyTargetMatchedRule,
  type ProxyTargetRouting,
  type ProxyUrlValidation,
  type ProxyValidationIssue,
  type ProxyValidationIssueField,
  type ProxyValidationIssueSeverity,
  type TrafficDiagnosticSnapshot,
  type TrafficDiagnosticTabKey,
  type TrafficLane,
  type TrafficLaneStats,
  type TrafficLaneStatusResponse,
  type TrafficLanesAndDiagnosticPanelProps,
  type TrafficSnapshotEventLoopSummary,
  type TrafficSnapshotMemory,
  type TrafficSnapshotsListResponse,
  type ValidateEgressProxyRequest,
  type ValidateEgressProxyResponse,
  type ValidateEgressProxySummary,
} from '../pages/settings/trafficAndDiagnosticTypes';

export {
  DEFAULT_INFLIGHT_LIMIT,
  DEFAULT_SNAPSHOTS_LIMIT,
  DIAGNOSTIC_MAX_ITEMS_DEFAULT,
  DIAGNOSTIC_MAX_ITEMS_MAX,
  DIAGNOSTIC_MAX_ITEMS_MIN,
  PROXY_MAX_CA_PEM_CHARS,
  PROXY_MAX_URL_LIST_ITEMS,
  SNAPSHOT_REASON_MAX_LENGTH,
  TRAFFIC_LANES,
};

export type {
  CaptureTrafficSnapshotRequest,
  CustomCaCertificateSummary,
  CustomCaValidation,
  DiagnosticAliasStats,
  DiagnosticBundleArchiveResponse,
  DiagnosticBundleFile,
  DiagnosticBundleFilePath,
  ExportDiagnosticBundleRequest,
  GetInFlightRequestsParams,
  InFlightRequestEntry,
  InFlightRequestsResponse,
  LaneMeterTone,
  ProxyTargetAction,
  ProxyTargetEvaluation,
  ProxyTargetListKind,
  ProxyTargetMatchedRule,
  ProxyTargetRouting,
  ProxyUrlValidation,
  ProxyValidationIssue,
  ProxyValidationIssueField,
  ProxyValidationIssueSeverity,
  TrafficDiagnosticSnapshot,
  TrafficDiagnosticTabKey,
  TrafficLane,
  TrafficLaneStats,
  TrafficLaneStatusResponse,
  TrafficLanesAndDiagnosticPanelProps,
  TrafficSnapshotEventLoopSummary,
  TrafficSnapshotMemory,
  TrafficSnapshotsListResponse,
  ValidateEgressProxyRequest,
  ValidateEgressProxyResponse,
  ValidateEgressProxySummary,
};

const TRAFFIC_LANES_BASE = '/runtime-ops/traffic-lanes';
const DIAGNOSTIC_BUNDLE_BASE = '/health/diagnostic-bundle';

// ── BE-9: Traffic Lanes Bulkhead & Live In-Flight Diagnostics ───────────────

/** `GET /runtime-ops/traffic-lanes/status` — Live bulkhead lane stats & counters (ADMIN). */
export function getTrafficLanesStatus(
  signal?: AbortSignal,
): Promise<TrafficLaneStatusResponse> {
  return client.get<TrafficLaneStatusResponse>(
    `${TRAFFIC_LANES_BASE}/status`,
    signal ? { signal } : undefined,
  );
}

/** `GET /runtime-ops/traffic-lanes/inflight` — Live tracked in-flight requests sorted slowest first (ADMIN). */
export function listInFlightRequests(
  params: GetInFlightRequestsParams = {},
  signal?: AbortSignal,
): Promise<InFlightRequestsResponse> {
  const query: Record<string, string | number> = {};
  if (
    typeof params.minElapsedMs === 'number' &&
    Number.isFinite(params.minElapsedMs)
  ) {
    query.minElapsedMs = Math.max(
      0,
      Math.min(86_400_000, Math.trunc(params.minElapsedMs)),
    );
  }
  if (params.lane) {
    query.lane = params.lane;
  }
  if (typeof params.limit === 'number' && Number.isFinite(params.limit)) {
    query.limit = Math.max(1, Math.min(500, Math.trunc(params.limit)));
  }

  return client.get<InFlightRequestsResponse>(
    `${TRAFFIC_LANES_BASE}/inflight`,
    {
      params: query,
      ...(signal ? { signal } : {}),
    },
  );
}

/** `POST /runtime-ops/traffic-lanes/snapshot` — Capture a hang diagnostic snapshot into the ring buffer (ADMIN). */
export function captureTrafficSnapshot(
  payload: CaptureTrafficSnapshotRequest = {},
  signal?: AbortSignal,
): Promise<TrafficDiagnosticSnapshot> {
  const body: CaptureTrafficSnapshotRequest = {};
  if (typeof payload.reason === 'string') {
    const trimmed = payload.reason.trim().slice(0, SNAPSHOT_REASON_MAX_LENGTH);
    if (trimmed.length > 0) {
      body.reason = trimmed;
    }
  }
  return client.post<TrafficDiagnosticSnapshot>(
    `${TRAFFIC_LANES_BASE}/snapshot`,
    body,
    signal ? { signal } : undefined,
  );
}

/** `GET /runtime-ops/traffic-lanes/snapshots` — List ring-buffered hang diagnostic snapshots (ADMIN). */
export function listTrafficSnapshots(
  limit?: number,
  signal?: AbortSignal,
): Promise<TrafficSnapshotsListResponse> {
  const query: Record<string, number> = {};
  if (typeof limit === 'number' && Number.isFinite(limit)) {
    query.limit = Math.max(1, Math.min(20, Math.trunc(limit)));
  }
  return client.get<TrafficSnapshotsListResponse>(
    `${TRAFFIC_LANES_BASE}/snapshots`,
    {
      params: query,
      ...(signal ? { signal } : {}),
    },
  );
}

// ── BE-8: Consistent-Alias Diagnostic Archive & Egress Proxy Validator ──────

/** `POST /health/diagnostic-bundle/export` — Generate redacted diagnostic archive with consistent aliases (ADMIN). */
export function exportDiagnosticBundle(
  payload: ExportDiagnosticBundleRequest = {},
  signal?: AbortSignal,
): Promise<DiagnosticBundleArchiveResponse> {
  const body: ExportDiagnosticBundleRequest = {};
  if (payload.checks && payload.checks.length > 0) {
    body.checks = payload.checks;
  }
  if (
    typeof payload.maxItemsPerSection === 'number' &&
    Number.isFinite(payload.maxItemsPerSection)
  ) {
    body.maxItemsPerSection = Math.max(
      DIAGNOSTIC_MAX_ITEMS_MIN,
      Math.min(DIAGNOSTIC_MAX_ITEMS_MAX, Math.trunc(payload.maxItemsPerSection)),
    );
  }
  if (payload.extraRedactSecrets && payload.extraRedactSecrets.length > 0) {
    body.extraRedactSecrets = payload.extraRedactSecrets
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .slice(0, 32);
  }
  return client.post<DiagnosticBundleArchiveResponse>(
    `${DIAGNOSTIC_BUNDLE_BASE}/export`,
    body,
    signal ? { signal } : undefined,
  );
}

/** `POST /health/diagnostic-bundle/validate-proxy` — Dry-run pre-deploy egress proxy & custom CA PEM validator (ADMIN). */
export function validateEgressProxy(
  payload: ValidateEgressProxyRequest,
  signal?: AbortSignal,
): Promise<ValidateEgressProxyResponse> {
  const body: ValidateEgressProxyRequest = {
    proxyUrl: payload.proxyUrl.trim(),
  };
  if (payload.allowedUrls && payload.allowedUrls.length > 0) {
    body.allowedUrls = payload.allowedUrls.slice(0, PROXY_MAX_URL_LIST_ITEMS);
  }
  if (payload.deniedUrls && payload.deniedUrls.length > 0) {
    body.deniedUrls = payload.deniedUrls.slice(0, PROXY_MAX_URL_LIST_ITEMS);
  }
  if (payload.noProxyHosts && payload.noProxyHosts.length > 0) {
    body.noProxyHosts = payload.noProxyHosts.slice(0, PROXY_MAX_URL_LIST_ITEMS);
  }
  if (typeof payload.customCaPem === 'string' && payload.customCaPem.trim()) {
    body.customCaPem = payload.customCaPem
      .trim()
      .slice(0, PROXY_MAX_CA_PEM_CHARS);
  }
  if (typeof payload.allowPrivateNetwork === 'boolean') {
    body.allowPrivateNetwork = payload.allowPrivateNetwork;
  }
  return client.post<ValidateEgressProxyResponse>(
    `${DIAGNOSTIC_BUNDLE_BASE}/validate-proxy`,
    body,
    signal ? { signal } : undefined,
  );
}

export const trafficAndDiagnosticApi = {
  getTrafficLanesStatus,
  listInFlightRequests,
  captureTrafficSnapshot,
  listTrafficSnapshots,
  exportDiagnosticBundle,
  validateEgressProxy,
};
