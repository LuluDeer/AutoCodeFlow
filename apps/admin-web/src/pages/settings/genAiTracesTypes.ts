/**
 * Shared TypeScript contracts, constants, and pure formatting/geometry helpers
 * for OpenTelemetry `gen_ai.*` Trace Waterfall (BE-2) and Control-Plane Config
 * Drift & Executor Skew Auditor (BE-11).
 *
 * Kept outside `src/api/*.ts` so `src/api/genAiTraces.ts` uses ONLY
 * `export type { ... }` re-exports (maintaining zero drift under
 * `check-web-type-drift`).
 */

// ── Panel Props & Tab Types ─────────────────────────────────────────────────

export type GenAiTracesAndDriftTabKey = 'genai-traces' | 'config-drift';

export interface GenAiTracesAndDriftPanelProps {
  /**
   * Explicit ADMIN management flag passed by host page.
   * When omitted, falls back to `isAdminUser(useAuthStore((s) => s.user))`.
   * When false, the panel renders a read-only Admin notice without issuing any
   * privileged API requests (avoiding 403 noise).
   */
  canManage?: boolean;
  /** Optional initial active tab key (defaults to `'genai-traces'`). */
  defaultTab?: GenAiTracesAndDriftTabKey;
}

// ── BE-2: OpenTelemetry `gen_ai.*` Traces & Waterfall ───────────────────────

export const GEN_AI_OPERATIONS = [
  'chat',
  'execute_tool',
  'embeddings',
  'compaction',
  'roundtable',
] as const;
export type GenAiOperation = (typeof GEN_AI_OPERATIONS)[number];

export const GEN_AI_SPAN_STATUSES = ['ok', 'error', 'unset'] as const;
export type GenAiSpanStatus = (typeof GEN_AI_SPAN_STATUSES)[number];

export const GEN_AI_SPAN_KINDS = [
  'CLIENT',
  'INTERNAL',
  'SERVER',
  'PRODUCER',
  'CONSUMER',
] as const;
export type GenAiSpanKind = (typeof GEN_AI_SPAN_KINDS)[number];

export const GEN_AI_DEFAULT_LIST_LIMIT = 50;
export const GEN_AI_MAX_LIST_LIMIT = 200;
export const GEN_AI_DEFAULT_EXPORT_LIMIT = 20;
export const GEN_AI_MAX_EXPORT_LIMIT = 100;

export interface GenAiRedactionPolicy {
  metadataOnlyDefault: true;
  rawContentCaptureEnabled: false;
  secretScrubbingEnabled: true;
  allowedAttributeKeys: string[];
  blockedKeyPatterns: string[];
}

export interface GenAiOtelConfigResponse {
  otelEnabled: boolean;
  otlpEndpointConfigured: boolean;
  otlpEndpointHost: string | null;
  serviceName: string;
  specVersion: string;
  ringCapacity: number;
  ringSize: number;
  traceCount: number;
  utilizationPercent: number;
  totalRecordedSpans: number;
  evictedSpans: number;
  redactionPolicy: GenAiRedactionPolicy;
  supportedOperations: GenAiOperation[];
  supportedStatuses: GenAiSpanStatus[];
  supportedSpanKinds: GenAiSpanKind[];
}

export interface ListGenAiTracesParams {
  sessionId?: string;
  model?: string;
  system?: string;
  operation?: GenAiOperation;
  status?: GenAiSpanStatus;
  limit?: number;
}

export interface GenAiTraceSummary {
  traceId: string;
  rootOperation: GenAiOperation;
  rootSpanName: string;
  system: string;
  model: string | null;
  sessionId: string | null;
  employeeId: string | null;
  status: GenAiSpanStatus;
  totalDurationMs: number;
  spanCount: number;
  totalTokensIn: number;
  totalTokensOut: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalCostMicroUsd: number;
  errorCount: number;
  startedAt: string;
  endedAt: string;
}

export interface GenAiTraceListResponse {
  items: GenAiTraceSummary[];
  total: number;
  ringSize: number;
  ringCapacity: number;
  truncated: boolean;
}

export type GenAiSpanAttributeValue = string | number | boolean | string[];
export type GenAiSpanAttributes = Record<string, GenAiSpanAttributeValue>;

export interface GenAiWaterfallSpan {
  spanId: string;
  parentSpanId: string | null;
  traceId: string;
  name: string;
  operation: GenAiOperation;
  kind: GenAiSpanKind;
  status: GenAiSpanStatus;
  system: string;
  requestModel: string | null;
  responseModel: string | null;
  sessionId: string | null;
  employeeId: string | null;
  toolName: string | null;
  errorMessage: string | null;
  startTimeMs: number;
  endTimeMs: number;
  startedAt: string;
  endedAt: string;
  offsetMs: number;
  durationMs: number;
  depth: number;
  selfMs: number;
  criticalPath: boolean;
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costMicroUsd: number;
  attributes: GenAiSpanAttributes;
}

export interface GenAiWaterfallNode extends GenAiWaterfallSpan {
  children: GenAiWaterfallNode[];
}

export interface GenAiTraceWaterfallResponse {
  traceId: string;
  rootOperation: GenAiOperation;
  rootSpanName: string;
  system: string;
  model: string | null;
  sessionId: string | null;
  employeeId: string | null;
  status: GenAiSpanStatus;
  startedAt: string;
  endedAt: string;
  totalDurationMs: number;
  spanCount: number;
  maxDepth: number;
  criticalPathSpanIds: string[];
  criticalPathDurationMs: number;
  totalTokensIn: number;
  totalTokensOut: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalCostMicroUsd: number;
  errorCount: number;
  roots: GenAiWaterfallNode[];
  spans: GenAiWaterfallSpan[];
}

export interface RecordSampleTraceRequest {
  sessionId?: string;
  employeeId?: string;
  system?: string;
  model?: string;
  includeError?: boolean;
}

export interface RecordSampleTraceResponse {
  traceId: string;
  spanCount: number;
  recordedAt: string;
  summary: GenAiTraceSummary;
  waterfall: GenAiTraceWaterfallResponse;
}

export interface ExportOtlpJsonRequest {
  traceId?: string;
  limit?: number;
  includeSampleWhenEmpty?: boolean;
  serviceName?: string;
  serviceVersion?: string;
  deploymentEnv?: string;
}

export interface OtlpKeyValue {
  key: string;
  value: Record<string, unknown>;
}

export interface OtlpExportSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpKeyValue[];
  status: {
    code: number;
    message?: string;
  };
}

export interface OtlpScopeSpan {
  scope: {
    name: string;
    version: string;
  };
  spans: OtlpExportSpan[];
}

export interface OtlpResourceSpan {
  resource: {
    attributes: OtlpKeyValue[];
  };
  scopeSpans: OtlpScopeSpan[];
  schemaUrl: string;
}

export interface ExportOtlpJsonResponse {
  format: 'otlp/json';
  specVersion: string;
  exportedAt: string;
  traceCount: number;
  spanCount: number;
  synthesizedSample: boolean;
  payloadSha256: string;
  payload: {
    resourceSpans: OtlpResourceSpan[];
  };
}

// ── BE-11: Control-Plane Config Drift & Executor Skew Auditor ───────────────

export const CONFIG_DRIFT_DIMENSION_IDS = [
  'executor_skew',
  'migration_parity',
  'mcp_health_drift',
  'cron_queue_health',
  'security_posture',
  'config_fingerprint',
] as const;
export type ConfigDriftDimensionId =
  (typeof CONFIG_DRIFT_DIMENSION_IDS)[number];

export const CONFIG_DRIFT_SEVERITIES = ['clean', 'watch', 'drifted'] as const;
export type ConfigDriftSeverity = (typeof CONFIG_DRIFT_SEVERITIES)[number];

export const CONFIG_DRIFT_FINDING_SEVERITIES = [
  'info',
  'warn',
  'critical',
] as const;
export type ConfigDriftFindingSeverity =
  (typeof CONFIG_DRIFT_FINDING_SEVERITIES)[number];

export const CONFIG_DRIFT_REMEDIATION_PRIORITIES = ['p0', 'p1', 'p2'] as const;
export type ConfigDriftRemediationPriority =
  (typeof CONFIG_DRIFT_REMEDIATION_PRIORITIES)[number];

export const CONFIG_DRIFT_LABEL_MAX_LENGTH = 120;
export const CONFIG_DRIFT_SAVED_SNAPSHOT_STORAGE_KEY =
  'acf.runtimeOps.configDrift.savedBaseline.v1';

export interface ConfigDriftSecurityPosture {
  jwtSecretStrong: boolean;
  metricsAuthEnabled: boolean;
  ssrfStrict: boolean;
  allowPrivateNetworkDisabled: boolean;
  corsRestricted: boolean;
  secretsEncryptionConfigured: boolean;
  dbSynchronizeDisabled: boolean;
}

export interface ConfigDriftFinding {
  key: string;
  dimension: ConfigDriftDimensionId;
  code: string;
  severity: ConfigDriftFindingSeverity;
  target: string;
  title: string;
  detail: string;
  remediation: string;
  metadata: Record<string, string | number | boolean | null>;
}

export interface ConfigDriftDimension {
  id: ConfigDriftDimensionId;
  title: string;
  status: ConfigDriftSeverity;
  score: number;
  degraded: boolean;
  degradedReason: string | null;
  summary: string;
  findingCount: number;
  criticalCount: number;
  warnCount: number;
  metrics: Record<string, unknown>;
}

export interface ConfigDriftRemediationStep {
  id: string;
  order: number;
  priority: ConfigDriftRemediationPriority;
  dimension: ConfigDriftDimensionId;
  severity: ConfigDriftFindingSeverity;
  title: string;
  action: string;
  findingCodes: string[];
  affectedCount: number;
}

export interface ConfigDriftReportCounts {
  totalFindings: number;
  critical: number;
  warn: number;
  info: number;
  cleanDimensions: number;
  watchDimensions: number;
  driftedDimensions: number;
  degradedDimensions: number;
}

export interface ConfigDriftReportDto {
  schemaVersion: 'acf-config-drift/1';
  generatedAt: string;
  replicaId: string;
  fingerprintSha256: string;
  severity: ConfigDriftSeverity;
  driftScore: number;
  counts: ConfigDriftReportCounts;
  dimensions: ConfigDriftDimension[];
  findings: ConfigDriftFinding[];
  remediationPlan: ConfigDriftRemediationStep[];
  degradedSources: string[];
  snapshot: Record<string, unknown>;
}

export interface CompareConfigDriftRequest {
  baseline: Record<string, unknown>;
  current?: Record<string, unknown>;
  baselineLabel?: string;
  currentLabel?: string;
}

export type ConfigDriftFindingDirection =
  | 'regressed'
  | 'improved'
  | 'modified';

export interface ConfigDriftChangedFinding {
  key: string;
  dimension: ConfigDriftDimensionId;
  code: string;
  target: string;
  previousSeverity: ConfigDriftFindingSeverity;
  currentSeverity: ConfigDriftFindingSeverity;
  direction: ConfigDriftFindingDirection;
  before: ConfigDriftFinding;
  after: ConfigDriftFinding;
  changedFields: string[];
}

export interface ConfigDriftDimensionDelta {
  id: ConfigDriftDimensionId;
  title: string;
  baselineStatus: ConfigDriftSeverity;
  currentStatus: ConfigDriftSeverity;
  baselineScore: number;
  currentScore: number;
  scoreDelta: number;
  addedCount: number;
  removedCount: number;
  changedCount: number;
}

export interface ConfigDriftConfigShapeDiffItem {
  path: string;
  baseline: string | number | boolean | null;
  current: string | number | boolean | null;
}

export interface ConfigDriftCompareSummary {
  addedCount: number;
  removedCount: number;
  changedCount: number;
  unchangedCount: number;
  regressedCount: number;
  improvedCount: number;
  configShapeDiffCount: number;
}

export interface ConfigDriftCompareResponseDto {
  schemaVersion: 'acf-config-drift/1';
  comparedAt: string;
  comparedAgainstLive: boolean;
  baselineLabel: string;
  currentLabel: string;
  baselineGeneratedAt: string | null;
  currentGeneratedAt: string;
  baselineFingerprintSha256: string;
  currentFingerprintSha256: string;
  fingerprintChanged: boolean;
  severity: ConfigDriftSeverity;
  driftScore: number;
  baselineDriftScore: number;
  currentDriftScore: number;
  scoreDelta: number;
  summary: ConfigDriftCompareSummary;
  addedFindings: ConfigDriftFinding[];
  removedFindings: ConfigDriftFinding[];
  changedFindings: ConfigDriftChangedFinding[];
  dimensionDeltas: ConfigDriftDimensionDelta[];
  configShapeDiffs: ConfigDriftConfigShapeDiffItem[];
  remediationPlan: ConfigDriftRemediationStep[];
  degradedSources: string[];
}

export interface SavedConfigDriftSnapshot {
  label: string;
  savedAt: string;
  generatedAt: string;
  fingerprintSha256: string;
  driftScore: number;
  severity: ConfigDriftSeverity;
  payload: Record<string, unknown>;
}

// ── Pure Formatting, Geometry & Parsing Helpers ─────────────────────────────

export type RingMeterTone = 'healthy' | 'warning' | 'danger';

export function computeRingFillRatio(
  ringSize: number,
  ringCapacity: number,
): number {
  if (
    !Number.isFinite(ringSize) ||
    !Number.isFinite(ringCapacity) ||
    ringCapacity <= 0
  ) {
    return 0;
  }
  return Math.max(0, Math.min(1, ringSize / ringCapacity));
}

export function computeRingTone(utilizationPercent: number): RingMeterTone {
  if (!Number.isFinite(utilizationPercent) || utilizationPercent < 70) {
    return 'healthy';
  }
  if (utilizationPercent < 90) return 'warning';
  return 'danger';
}

export function shortenSha256(sha256: string | null | undefined): string {
  if (!sha256) return '—';
  const trimmed = sha256.trim();
  if (trimmed.length <= 20) return trimmed;
  return `${trimmed.slice(0, 12)}...${trimmed.slice(-8)}`;
}

export function shortenTraceId(traceId: string | null | undefined): string {
  if (!traceId) return '—';
  const trimmed = traceId.trim();
  if (trimmed.length <= 16) return trimmed;
  return `${trimmed.slice(0, 8)}...${trimmed.slice(-8)}`;
}

export function formatCount(
  value: number | null | undefined,
  locale: string,
): string {
  if (value == null || !Number.isFinite(value)) return '0';
  try {
    return new Intl.NumberFormat(locale).format(Math.trunc(value));
  } catch {
    return String(Math.trunc(value));
  }
}

export function formatMicroUsd(microUsd: number | null | undefined): string {
  if (microUsd == null || !Number.isFinite(microUsd) || microUsd <= 0) {
    return '$0.0000';
  }
  const usd = microUsd / 1_000_000;
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export interface WaterfallBarGeometry {
  leftPct: number;
  widthPct: number;
}

/**
 * Computes percentage horizontal placement of a span bar inside the trace
 * waterfall timeline, guaranteeing a minimum visible width for zero/tiny spans.
 */
export function computeWaterfallBarGeometry(
  span: Pick<GenAiWaterfallSpan, 'offsetMs' | 'durationMs'>,
  totalDurationMs: number,
): WaterfallBarGeometry {
  const safeTotal =
    Number.isFinite(totalDurationMs) && totalDurationMs > 0
      ? totalDurationMs
      : 1;
  const safeOffset =
    Number.isFinite(span.offsetMs) && span.offsetMs > 0 ? span.offsetMs : 0;
  const safeDuration =
    Number.isFinite(span.durationMs) && span.durationMs > 0
      ? span.durationMs
      : 0;

  const rawLeft = Math.min(98.5, Math.max(0, (safeOffset / safeTotal) * 100));
  const rawWidth = (safeDuration / safeTotal) * 100;
  const minVisibleWidth = 1.5;
  const widthPct = Math.min(
    100 - rawLeft,
    Math.max(minVisibleWidth, rawWidth),
  );

  return {
    leftPct: Number(rawLeft.toFixed(2)),
    widthPct: Number(widthPct.toFixed(2)),
  };
}

export function formatWaterfallTickMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function buildWaterfallTicks(
  totalDurationMs: number,
): [string, string, string, string, string] {
  const safeTotal =
    Number.isFinite(totalDurationMs) && totalDurationMs > 0
      ? totalDurationMs
      : 0;
  return [
    '0ms',
    formatWaterfallTickMs(safeTotal * 0.25),
    formatWaterfallTickMs(safeTotal * 0.5),
    formatWaterfallTickMs(safeTotal * 0.75),
    formatWaterfallTickMs(safeTotal),
  ];
}

export function formatAttributeValue(value: GenAiSpanAttributeValue): string {
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

export function buildOtlpExportFilename(
  exportedAt: string,
  traceId?: string | null,
): string {
  const safeStamp = exportedAt
    .replace(/[:.]/g, '-')
    .replace(/[^0-9A-Za-zT_-]/g, '');
  const suffix = traceId ? `-${traceId.slice(0, 12)}` : '';
  return `acf-genai-otlp${suffix}-${safeStamp || 'export'}.json`;
}

export function buildDriftSnapshotFilename(generatedAt: string): string {
  const safeStamp = generatedAt
    .replace(/[:.]/g, '-')
    .replace(/[^0-9A-Za-zT_-]/g, '');
  return `acf-config-drift-snapshot-${safeStamp || 'snapshot'}.json`;
}

export type ParseDriftSnapshotResult =
  | {
      ok: true;
      baseline: Record<string, unknown>;
      inferredLabel: string | null;
    }
  | {
      ok: false;
      error: 'empty' | 'invalid_json' | 'not_object';
    };

export function parseDriftSnapshotJson(raw: string): ParseDriftSnapshotResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'empty' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'not_object' };
  }
  const obj = parsed as Record<string, unknown>;
  const generatedAt =
    typeof obj.generatedAt === 'string' && obj.generatedAt.trim()
      ? obj.generatedAt.trim()
      : null;
  const replicaId =
    typeof obj.replicaId === 'string' && obj.replicaId.trim()
      ? obj.replicaId.trim()
      : null;
  const inferredLabel =
    replicaId && generatedAt
      ? `${replicaId} @ ${generatedAt}`
      : generatedAt ?? replicaId;
  return {
    ok: true,
    baseline: obj,
    inferredLabel,
  };
}

export function computeDriftScoreDeltaText(scoreDelta: number): string {
  if (!Number.isFinite(scoreDelta) || scoreDelta === 0) return '0';
  const rounded = Math.round(scoreDelta);
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

export function formatPrimitiveValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '—';
  }
  if (typeof value === 'string') return value || '—';
  if (Array.isArray(value)) {
    return value.map((item) => formatPrimitiveValue(item)).join(', ') || '[]';
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
