/**
 * OpenTelemetry `gen_ai.*` Traces & Waterfall (BE-2) + Control-Plane Config
 * Drift & Executor Skew Auditor (BE-11) API client.
 *
 * `client` baseURL already includes `/api`.
 * - OpenTelemetry `gen_ai.*` Traces (BE-2): `/metrics/genai-traces/*` (ADMIN)
 * - Control-Plane Config Drift (BE-11): `/health/config-drift/*` (ADMIN)
 *
 * All interface/type declarations live in
 * `pages/settings/genAiTracesTypes.ts` and are re-exported strictly via
 * `export type { ... }` to keep `check-web-type-drift` at 0.
 */
import { client } from './client';
import {
  CONFIG_DRIFT_DIMENSION_IDS,
  CONFIG_DRIFT_FINDING_SEVERITIES,
  CONFIG_DRIFT_LABEL_MAX_LENGTH,
  CONFIG_DRIFT_REMEDIATION_PRIORITIES,
  CONFIG_DRIFT_SAVED_SNAPSHOT_STORAGE_KEY,
  CONFIG_DRIFT_SEVERITIES,
  GEN_AI_DEFAULT_EXPORT_LIMIT,
  GEN_AI_DEFAULT_LIST_LIMIT,
  GEN_AI_MAX_EXPORT_LIMIT,
  GEN_AI_MAX_LIST_LIMIT,
  GEN_AI_OPERATIONS,
  GEN_AI_SPAN_KINDS,
  GEN_AI_SPAN_STATUSES,
  type CompareConfigDriftRequest,
  type ConfigDriftChangedFinding,
  type ConfigDriftCompareResponseDto,
  type ConfigDriftCompareSummary,
  type ConfigDriftConfigShapeDiffItem,
  type ConfigDriftDimension,
  type ConfigDriftDimensionDelta,
  type ConfigDriftDimensionId,
  type ConfigDriftFinding,
  type ConfigDriftFindingDirection,
  type ConfigDriftFindingSeverity,
  type ConfigDriftRemediationPriority,
  type ConfigDriftRemediationStep,
  type ConfigDriftReportCounts,
  type ConfigDriftReportDto,
  type ConfigDriftSecurityPosture,
  type ConfigDriftSeverity,
  type ExportOtlpJsonRequest,
  type ExportOtlpJsonResponse,
  type GenAiOperation,
  type GenAiOtelConfigResponse,
  type GenAiRedactionPolicy,
  type GenAiSpanAttributes,
  type GenAiSpanAttributeValue,
  type GenAiSpanKind,
  type GenAiSpanStatus,
  type GenAiTraceListResponse,
  type GenAiTracesAndDriftPanelProps,
  type GenAiTracesAndDriftTabKey,
  type GenAiTraceSummary,
  type GenAiTraceWaterfallResponse,
  type GenAiWaterfallNode,
  type GenAiWaterfallSpan,
  type ListGenAiTracesParams,
  type OtlpExportSpan,
  type OtlpKeyValue,
  type OtlpResourceSpan,
  type OtlpScopeSpan,
  type RecordSampleTraceRequest,
  type RecordSampleTraceResponse,
  type RingMeterTone,
  type SavedConfigDriftSnapshot,
  type WaterfallBarGeometry,
} from '../pages/settings/genAiTracesTypes';

export {
  CONFIG_DRIFT_DIMENSION_IDS,
  CONFIG_DRIFT_FINDING_SEVERITIES,
  CONFIG_DRIFT_LABEL_MAX_LENGTH,
  CONFIG_DRIFT_REMEDIATION_PRIORITIES,
  CONFIG_DRIFT_SAVED_SNAPSHOT_STORAGE_KEY,
  CONFIG_DRIFT_SEVERITIES,
  GEN_AI_DEFAULT_EXPORT_LIMIT,
  GEN_AI_DEFAULT_LIST_LIMIT,
  GEN_AI_MAX_EXPORT_LIMIT,
  GEN_AI_MAX_LIST_LIMIT,
  GEN_AI_OPERATIONS,
  GEN_AI_SPAN_KINDS,
  GEN_AI_SPAN_STATUSES,
};

export type {
  CompareConfigDriftRequest,
  ConfigDriftChangedFinding,
  ConfigDriftCompareResponseDto,
  ConfigDriftCompareSummary,
  ConfigDriftConfigShapeDiffItem,
  ConfigDriftDimension,
  ConfigDriftDimensionDelta,
  ConfigDriftDimensionId,
  ConfigDriftFinding,
  ConfigDriftFindingDirection,
  ConfigDriftFindingSeverity,
  ConfigDriftRemediationPriority,
  ConfigDriftRemediationStep,
  ConfigDriftReportCounts,
  ConfigDriftReportDto,
  ConfigDriftSecurityPosture,
  ConfigDriftSeverity,
  ExportOtlpJsonRequest,
  ExportOtlpJsonResponse,
  GenAiOperation,
  GenAiOtelConfigResponse,
  GenAiRedactionPolicy,
  GenAiSpanAttributes,
  GenAiSpanAttributeValue,
  GenAiSpanKind,
  GenAiSpanStatus,
  GenAiTraceListResponse,
  GenAiTracesAndDriftPanelProps,
  GenAiTracesAndDriftTabKey,
  GenAiTraceSummary,
  GenAiTraceWaterfallResponse,
  GenAiWaterfallNode,
  GenAiWaterfallSpan,
  ListGenAiTracesParams,
  OtlpExportSpan,
  OtlpKeyValue,
  OtlpResourceSpan,
  OtlpScopeSpan,
  RecordSampleTraceRequest,
  RecordSampleTraceResponse,
  RingMeterTone,
  SavedConfigDriftSnapshot,
  WaterfallBarGeometry,
};

const GENAI_TRACES_BASE = '/metrics/genai-traces';
const CONFIG_DRIFT_BASE = '/health/config-drift';

// ── BE-2: OpenTelemetry `gen_ai.*` Traces & Waterfall ───────────────────────

/** `GET /metrics/genai-traces/config` — OTel spec status, ring fill, and privacy policy (ADMIN). */
export function getGenAiOtelConfig(
  signal?: AbortSignal,
): Promise<GenAiOtelConfigResponse> {
  return client.get<GenAiOtelConfigResponse>(
    `${GENAI_TRACES_BASE}/config`,
    signal ? { signal } : undefined,
  );
}

/** `GET /metrics/genai-traces` — Filterable trace summary list from ring buffer (ADMIN). */
export function listGenAiTraces(
  params: ListGenAiTracesParams = {},
  signal?: AbortSignal,
): Promise<GenAiTraceListResponse> {
  const query: Record<string, string | number> = {};
  if (typeof params.sessionId === 'string' && params.sessionId.trim()) {
    query.sessionId = params.sessionId.trim();
  }
  if (typeof params.model === 'string' && params.model.trim()) {
    query.model = params.model.trim();
  }
  if (typeof params.system === 'string' && params.system.trim()) {
    query.system = params.system.trim();
  }
  if (params.operation) {
    query.operation = params.operation;
  }
  if (params.status) {
    query.status = params.status;
  }
  if (typeof params.limit === 'number' && Number.isFinite(params.limit)) {
    query.limit = Math.max(
      1,
      Math.min(GEN_AI_MAX_LIST_LIMIT, Math.trunc(params.limit)),
    );
  }

  return client.get<GenAiTraceListResponse>(GENAI_TRACES_BASE, {
    params: query,
    ...(signal ? { signal } : {}),
  });
}

/** `GET /metrics/genai-traces/:traceId` — Nested waterfall & critical-path detail for a W3C traceId (ADMIN). */
export function getGenAiTraceWaterfall(
  traceId: string,
  signal?: AbortSignal,
): Promise<GenAiTraceWaterfallResponse> {
  const encodedId = encodeURIComponent(traceId.trim());
  return client.get<GenAiTraceWaterfallResponse>(
    `${GENAI_TRACES_BASE}/${encodedId}`,
    signal ? { signal } : undefined,
  );
}

/** `POST /metrics/genai-traces/record-sample` — Record a 3-span diagnostic sample (`chat` -> `execute_tool` -> `chat`) (ADMIN). */
export function recordGenAiSampleTrace(
  payload: RecordSampleTraceRequest = {},
  signal?: AbortSignal,
): Promise<RecordSampleTraceResponse> {
  const body: RecordSampleTraceRequest = {};
  if (typeof payload.sessionId === 'string' && payload.sessionId.trim()) {
    body.sessionId = payload.sessionId.trim();
  }
  if (typeof payload.employeeId === 'string' && payload.employeeId.trim()) {
    body.employeeId = payload.employeeId.trim();
  }
  if (typeof payload.system === 'string' && payload.system.trim()) {
    body.system = payload.system.trim();
  }
  if (typeof payload.model === 'string' && payload.model.trim()) {
    body.model = payload.model.trim();
  }
  if (typeof payload.includeError === 'boolean') {
    body.includeError = payload.includeError;
  }

  return client.post<RecordSampleTraceResponse>(
    `${GENAI_TRACES_BASE}/record-sample`,
    body,
    signal ? { signal } : undefined,
  );
}

/** `POST /metrics/genai-traces/export-otlp` — Export OTLP/JSON payload with deterministic SHA-256 checksum (ADMIN). */
export function exportGenAiOtlpJson(
  payload: ExportOtlpJsonRequest = {},
  signal?: AbortSignal,
): Promise<ExportOtlpJsonResponse> {
  const body: ExportOtlpJsonRequest = {};
  if (typeof payload.traceId === 'string' && payload.traceId.trim()) {
    body.traceId = payload.traceId.trim();
  }
  if (typeof payload.limit === 'number' && Number.isFinite(payload.limit)) {
    body.limit = Math.max(
      1,
      Math.min(GEN_AI_MAX_EXPORT_LIMIT, Math.trunc(payload.limit)),
    );
  }
  if (typeof payload.includeSampleWhenEmpty === 'boolean') {
    body.includeSampleWhenEmpty = payload.includeSampleWhenEmpty;
  }
  if (typeof payload.serviceName === 'string' && payload.serviceName.trim()) {
    body.serviceName = payload.serviceName.trim();
  }
  if (
    typeof payload.serviceVersion === 'string' &&
    payload.serviceVersion.trim()
  ) {
    body.serviceVersion = payload.serviceVersion.trim();
  }
  if (
    typeof payload.deploymentEnv === 'string' &&
    payload.deploymentEnv.trim()
  ) {
    body.deploymentEnv = payload.deploymentEnv.trim();
  }

  return client.post<ExportOtlpJsonResponse>(
    `${GENAI_TRACES_BASE}/export-otlp`,
    body,
    signal ? { signal } : undefined,
  );
}

// ── BE-11: Control-Plane Config Drift & Executor Skew Auditor ───────────────

/** `GET /health/config-drift/report` — Live fail-open 6-dimension drift & skew report (ADMIN). */
export function getConfigDriftReport(
  signal?: AbortSignal,
): Promise<ConfigDriftReportDto> {
  return client.get<ConfigDriftReportDto>(
    `${CONFIG_DRIFT_BASE}/report`,
    signal ? { signal } : undefined,
  );
}

/** `POST /health/config-drift/compare` — Compare a baseline snapshot against live or provided current snapshot (ADMIN). */
export function compareConfigDrift(
  payload: CompareConfigDriftRequest,
  signal?: AbortSignal,
): Promise<ConfigDriftCompareResponseDto> {
  const body: CompareConfigDriftRequest = {
    baseline: payload.baseline,
  };
  if (payload.current) {
    body.current = payload.current;
  }
  if (
    typeof payload.baselineLabel === 'string' &&
    payload.baselineLabel.trim()
  ) {
    body.baselineLabel = payload.baselineLabel
      .trim()
      .slice(0, CONFIG_DRIFT_LABEL_MAX_LENGTH);
  }
  if (typeof payload.currentLabel === 'string' && payload.currentLabel.trim()) {
    body.currentLabel = payload.currentLabel
      .trim()
      .slice(0, CONFIG_DRIFT_LABEL_MAX_LENGTH);
  }

  return client.post<ConfigDriftCompareResponseDto>(
    `${CONFIG_DRIFT_BASE}/compare`,
    body,
    signal ? { signal } : undefined,
  );
}

export const genAiTracesApi = {
  getGenAiOtelConfig,
  listGenAiTraces,
  getGenAiTraceWaterfall,
  recordGenAiSampleTrace,
  exportGenAiOtlpJson,
  getConfigDriftReport,
  compareConfigDrift,
};
