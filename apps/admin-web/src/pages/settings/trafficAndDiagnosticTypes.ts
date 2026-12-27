/**
 * Shared TypeScript contracts, constants, and pure formatting/parsing helpers
 * for Traffic Lanes Bulkhead & Live In-Flight Diagnostics (BE-9) and
 * Consistent-Alias Diagnostic Archive & Egress Proxy Validator (BE-8).
 *
 * Kept outside `src/api/*.ts` so `src/api/trafficAndDiagnostic.ts` only uses
 * `export type` re-exports (maintaining zero drift under `check-web-type-drift`).
 */

// ── Panel Props & Tab Types ─────────────────────────────────────────────────

export type TrafficDiagnosticTabKey = 'traffic-lanes' | 'diagnostic-bundle';

export interface TrafficLanesAndDiagnosticPanelProps {
  /**
   * Explicit ADMIN management flag passed by host page.
   * When omitted, falls back to `isAdminUser(useAuthStore((s) => s.user))`.
   * When false, the panel renders a read-only Admin notice without issuing any
   * privileged API requests (avoiding 403 noise).
   */
  canManage?: boolean;
  /** Optional initial active tab key (defaults to `'traffic-lanes'`). */
  defaultTab?: TrafficDiagnosticTabKey;
}

// ── BE-9: Traffic Lanes Bulkhead & In-Flight Diagnostics ────────────────────

export const TRAFFIC_LANES = [
  'control',
  'interactive',
  'background_data',
] as const;

export type TrafficLane = (typeof TRAFFIC_LANES)[number];

export interface TrafficLaneStats {
  lane: TrafficLane;
  inFlight: number;
  cap: number | null;
  reserved: boolean;
  utilizationPct: number;
  peakInFlight: number;
  totalAdmitted: number;
  totalShed: number;
  totalCompleted: number;
  totalErrored: number;
  sheddingActive: boolean;
}

export interface TrafficLaneStatusResponse {
  capturedAt: string;
  windowStartedAt: string;
  lanes: TrafficLaneStats[];
  totalInFlight: number;
  trackedInFlight: number;
  maxTrackedInFlight: number;
  droppedTrackingCount: number;
  slowRequestThresholdMs: number;
  slowInFlightCount: number;
  totalAdmitted: number;
  totalShed: number;
  recentSnapshotsCount: number;
  snapshotRingCapacity: number;
  lastSnapshotAt: string | null;
}

export interface GetInFlightRequestsParams {
  minElapsedMs?: number;
  lane?: TrafficLane;
  limit?: number;
}

export interface InFlightRequestEntry {
  reqId: string;
  lane: TrafficLane;
  method: string;
  routePattern: string;
  startedAt: string;
  elapsedMs: number;
  userId: string | null;
  isSlow: boolean;
}

export interface InFlightRequestsResponse {
  capturedAt: string;
  minElapsedMs: number;
  slowThresholdMs: number;
  totalInFlight: number;
  slowCount: number;
  filteredCount: number;
  maxTracked: number;
  items: InFlightRequestEntry[];
}

export interface CaptureTrafficSnapshotRequest {
  reason?: string;
}

export interface TrafficSnapshotMemory {
  heapUsedMb: number;
  heapTotalMb: number;
  rssMb: number;
  externalMb: number;
}

export interface TrafficSnapshotEventLoopSummary {
  status: string;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  stallCount: number;
  recentStallCount: number;
}

export interface TrafficDiagnosticSnapshot {
  id: string;
  capturedAt: string;
  reason: string;
  triggeredByUserId: string | null;
  uptimeSec: number;
  pid: number;
  nodeVersion: string;
  memory: TrafficSnapshotMemory;
  eventLoop: TrafficSnapshotEventLoopSummary | null;
  lanes: TrafficLaneStats[];
  totalInFlight: number;
  slowInFlightCount: number;
  slowThresholdMs: number;
  topInFlight: InFlightRequestEntry[];
}

export interface TrafficSnapshotsListResponse {
  capturedAt: string;
  capacity: number;
  count: number;
  items: TrafficDiagnosticSnapshot[];
}

export const SNAPSHOT_REASON_MAX_LENGTH = 200;
export const DEFAULT_INFLIGHT_LIMIT = 200;
export const DEFAULT_SNAPSHOTS_LIMIT = 20;

// ── BE-8: Consistent-Alias Diagnostic Archive & Egress Proxy Validator ──────

export interface ExportDiagnosticBundleRequest {
  checks?: string[];
  maxItemsPerSection?: number;
  extraRedactSecrets?: string[];
}

export interface DiagnosticAliasStats {
  secretsAliased: number;
  ipsAliased: number;
  hostsAliased: number;
  emailsAliased: number;
}

export type DiagnosticBundleFilePath =
  | 'doctor-report.json'
  | 'config-shape.json'
  | 'queue-executors-snapshot.json'
  | 'provider-mcp-health.json'
  | 'manifest.json';

export interface DiagnosticBundleFile {
  path: DiagnosticBundleFilePath | string;
  sha256: string;
  bytes: number;
  content: Record<string, unknown>;
}

export interface DiagnosticBundleArchiveResponse {
  format: 'acf-diagnostic-bundle/1' | string;
  generatedAt: string;
  aliasStats: DiagnosticAliasStats;
  files: DiagnosticBundleFile[];
  bundleSha256: string;
}

export interface ValidateEgressProxyRequest {
  proxyUrl: string;
  allowedUrls?: string[];
  deniedUrls?: string[];
  customCaPem?: string;
  allowPrivateNetwork?: boolean;
  noProxyHosts?: string[];
}

export type ProxyValidationIssueSeverity = 'error' | 'warn';

export type ProxyValidationIssueField =
  | 'proxyUrl'
  | 'customCaPem'
  | 'allowedUrls'
  | 'deniedUrls'
  | 'noProxyHosts';

export interface ProxyValidationIssue {
  code: string;
  severity: ProxyValidationIssueSeverity;
  field: ProxyValidationIssueField | string;
  message: string;
}

export interface ProxyUrlValidation {
  valid: boolean;
  sanitizedUrl: string;
  protocol: string | null;
  host: string | null;
  port: number | null;
  hasCredentials: boolean;
  addressRisk: string | null;
  isMetadata: boolean;
  ssrfBlocked: boolean;
}

export interface CustomCaCertificateSummary {
  index: number;
  subject: string;
  issuer: string;
  fingerprint256: string;
  validFrom: string;
  validTo: string;
  isCa: boolean;
  expired: boolean;
  notYetValid: boolean;
}

export interface CustomCaValidation {
  provided: boolean;
  valid: boolean;
  certificateCount: number;
  certificates: CustomCaCertificateSummary[];
  errors: string[];
  warnings: string[];
}

export type ProxyTargetListKind = 'allowedUrls' | 'deniedUrls';
export type ProxyTargetAction = 'allow' | 'deny';
export type ProxyTargetRouting = 'via_proxy' | 'direct_bypass' | 'blocked';
export type ProxyTargetMatchedRule =
  | 'allow_list'
  | 'explicit_deny_rule'
  | 'deny_list_conflict'
  | 'ssrf_metadata_guard'
  | 'ssrf_address_policy'
  | 'unsupported_protocol'
  | 'invalid_url';

export interface ProxyTargetEvaluation {
  inputIndex: number;
  list: ProxyTargetListKind;
  sanitizedUrl: string;
  host: string | null;
  protocol: string | null;
  addressRisk: string | null;
  isMetadata: boolean;
  ssrfBlocked: boolean;
  expectedAction: ProxyTargetAction;
  effectiveAction: ProxyTargetAction;
  routing: ProxyTargetRouting;
  matchedRule: ProxyTargetMatchedRule | string;
  passed: boolean;
  reason: string;
}

export interface ValidateEgressProxySummary {
  totalEvaluated: number;
  passed: number;
  failed: number;
  ssrfBlocked: number;
  errorCount: number;
  warningCount: number;
}

export interface ValidateEgressProxyResponse {
  valid: boolean;
  checkedAt: string;
  allowPrivateNetwork: boolean;
  proxy: ProxyUrlValidation;
  customCa: CustomCaValidation;
  evaluations: ProxyTargetEvaluation[];
  summary: ValidateEgressProxySummary;
  issues: ProxyValidationIssue[];
}

export const DIAGNOSTIC_MAX_ITEMS_DEFAULT = 100;
export const DIAGNOSTIC_MAX_ITEMS_MIN = 1;
export const DIAGNOSTIC_MAX_ITEMS_MAX = 200;
export const PROXY_MAX_URL_LIST_ITEMS = 100;
export const PROXY_MAX_CA_PEM_CHARS = 65536;

// ── Pure Formatting & Parsing Helpers ───────────────────────────────────────

export type LaneMeterTone = 'healthy' | 'warning' | 'danger';

/** Clamp utilization percentage into a 0..1 ratio for CSS `scaleX(...)` fill. */
export function computeLaneFillRatio(lane: TrafficLaneStats): number {
  if (lane.cap === null || lane.cap <= 0) {
    return lane.inFlight > 0 ? Math.min(1, lane.inFlight / 32) : 0;
  }
  const pct = Number.isFinite(lane.utilizationPct)
    ? lane.utilizationPct
    : (lane.inFlight / lane.cap) * 100;
  return Math.max(0, Math.min(1, pct / 100));
}

/** Semantic severity tone for a traffic lane based on shedding and utilization. */
export function computeLaneTone(lane: TrafficLaneStats): LaneMeterTone {
  if (lane.sheddingActive || lane.utilizationPct >= 90) return 'danger';
  if (lane.utilizationPct >= 70 || lane.totalShed > 0) return 'warning';
  return 'healthy';
}

/** Format byte size into a compact human-readable label. */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

/** Parse newline- or comma-separated URL/host inputs, trimming blanks and capping length. */
export function parseLineSeparatedList(
  raw: string,
  maxItems = PROXY_MAX_URL_LIST_ITEMS,
): string[] {
  if (!raw.trim()) return [];
  const items = raw
    .split(/[\r\n,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return items.slice(0, maxItems);
}

/** Truncate SHA-256 hex string for compact table rendering while keeping prefix + suffix. */
export function shortenSha256(hash: string): string {
  const clean = hash.trim();
  if (clean.length <= 20) return clean;
  return `${clean.slice(0, 12)}...${clean.slice(-8)}`;
}

/** Build a deterministic filename for downloading a redacted diagnostic archive. */
export function buildDiagnosticBundleFilename(generatedAt: string): string {
  const safeStamp = generatedAt
    .replace(/[:.]/g, '-')
    .replace(/[^0-9A-Za-z_-]/g, '')
    .slice(0, 24);
  return `acf-diagnostic-bundle-${safeStamp || 'export'}.json`;
}

/** Format integer counters with grouping separators using an explicit locale. */
export function formatCount(value: number, locale = 'en-US'): string {
  if (!Number.isFinite(value)) return '0';
  return new Intl.NumberFormat(locale).format(Math.trunc(value));
}

/** Format uptime seconds into a concise duration label. */
export function formatUptimeSeconds(uptimeSec: number): string {
  if (!Number.isFinite(uptimeSec) || uptimeSec < 0) return '0s';
  const total = Math.floor(uptimeSec);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}
