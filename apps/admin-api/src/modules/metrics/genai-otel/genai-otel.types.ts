/**
 * OpenTelemetry GenAI Semantic Conventions (`gen_ai.*`) domain types & constants.
 *
 * All span attributes follow a strict metadata-only contract by default:
 * raw prompts, completions, message payloads, API keys, tokens, cookies, and
 * credentials are never stored in the ring buffer or exported in OTLP JSON.
 */

export const GEN_AI_SEMCONV_VERSION = "1.29.0";
export const GEN_AI_OTLP_SCHEMA_URL = `https://opentelemetry.io/schemas/${GEN_AI_SEMCONV_VERSION}`;
export const GEN_AI_INSTRUMENTATION_SCOPE_NAME = "autocodeflow.genai";
export const GEN_AI_DEFAULT_SERVICE_NAME = "autocodeflow-admin-api";

export const GENAI_OTEL_DEFAULT_RING_CAPACITY = 500;
export const GENAI_OTEL_MIN_RING_CAPACITY = 10;
export const GENAI_OTEL_MAX_RING_CAPACITY = 10_000;

export const GEN_AI_OPERATIONS = [
  "chat",
  "execute_tool",
  "embeddings",
  "compaction",
  "roundtable",
] as const;
export type GenAiOperation = (typeof GEN_AI_OPERATIONS)[number];

export const GEN_AI_SPAN_STATUSES = ["ok", "error", "unset"] as const;
export type GenAiSpanStatus = (typeof GEN_AI_SPAN_STATUSES)[number];

export const GEN_AI_SPAN_KINDS = [
  "CLIENT",
  "INTERNAL",
  "SERVER",
  "PRODUCER",
  "CONSUMER",
] as const;
export type GenAiSpanKind = (typeof GEN_AI_SPAN_KINDS)[number];

/** Canonical metadata-only GenAI & AutoCodeFlow semantic attribute keys. */
export const GEN_AI_ALLOWED_ATTRIBUTE_KEYS = [
  "gen_ai.system",
  "gen_ai.operation.name",
  "gen_ai.request.model",
  "gen_ai.response.model",
  "gen_ai.response.finish_reasons",
  "gen_ai.usage.input_tokens",
  "gen_ai.usage.output_tokens",
  "gen_ai.usage.cache_read_input_tokens",
  "gen_ai.usage.cache_creation_input_tokens",
  "acf.session.id",
  "acf.employee.id",
  "acf.tool.name",
  "acf.cost.micro_usd",
  "acf.degraded_modality",
] as const;

export type GenAiAllowedAttributeKey =
  (typeof GEN_AI_ALLOWED_ATTRIBUTE_KEYS)[number];

/** Human-readable patterns enforced by the metadata-only attribute redaction gate. */
export const GEN_AI_BLOCKED_KEY_PATTERNS = [
  "*prompt*",
  "*completion*",
  "*messages*",
  "*system_instructions*",
  "*tool.call.arguments*",
  "*tool.call.result*",
  "*api_key*",
  "*authorization*",
  "*cookie*",
  "*password*",
  "*secret*",
  "*private_key*",
  "*credential*",
  "*bearer*",
  "*_token (except gen_ai.usage.*_tokens)",
] as const;

export type GenAiSpanAttributeValue = string | number | boolean | string[];
export type GenAiSpanAttributes = Record<string, GenAiSpanAttributeValue>;

export interface BuildGenAiSpanAttributesInput {
  system: string;
  operation: GenAiOperation;
  requestModel?: string | null;
  responseModel?: string | null;
  finishReasons?: readonly string[] | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadInputTokens?: number | null;
  cacheCreationInputTokens?: number | null;
  sessionId?: string | null;
  employeeId?: string | null;
  toolName?: string | null;
  costMicroUsd?: number | null;
  degradedModality?: string | null;
  /**
   * Optional additional metadata attributes. Any key matching forbidden
   * raw-content or secret patterns is stripped, and all string values are
   * scrubbed via `sanitizeSecrets`.
   */
  extraAttributes?: Record<string, unknown> | null;
}

export interface GenAiSpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  operation: GenAiOperation;
  kind: GenAiSpanKind;
  status: GenAiSpanStatus;
  system: string;
  requestModel: string | null;
  responseModel: string | null;
  finishReasons: string[];
  sessionId: string | null;
  employeeId: string | null;
  toolName: string | null;
  degradedModality: string | null;
  errorMessage: string | null;
  startTimeMs: number;
  endTimeMs: number;
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costMicroUsd: number;
  attributes: GenAiSpanAttributes;
}

export interface RecordGenAiSpanInput extends BuildGenAiSpanAttributesInput {
  traceId?: string | null;
  spanId?: string | null;
  parentSpanId?: string | null;
  name?: string | null;
  kind?: GenAiSpanKind;
  status?: GenAiSpanStatus;
  errorMessage?: string | null;
  startTimeMs?: number;
  endTimeMs?: number;
}

export interface StartGenAiSpanInput extends BuildGenAiSpanAttributesInput {
  traceId?: string | null;
  parentSpanId?: string | null;
  name?: string | null;
  kind?: GenAiSpanKind;
  startTimeMs?: number;
}

export interface FinishGenAiSpanInput {
  status?: GenAiSpanStatus;
  errorMessage?: string | null;
  responseModel?: string | null;
  finishReasons?: readonly string[] | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadInputTokens?: number | null;
  cacheCreationInputTokens?: number | null;
  costMicroUsd?: number | null;
  degradedModality?: string | null;
  extraAttributes?: Record<string, unknown> | null;
  endTimeMs?: number;
}

export interface StartGenAiSpanHandle {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly startedAtMs: number;
  end(finish?: FinishGenAiSpanInput): GenAiSpanRecord;
}

// ── OTLP/JSON wire structures (OpenTelemetry Protobuf JSON mapping) ─────────

export type OtlpAnyValue =
  | { stringValue: string }
  | { intValue: string }
  | { doubleValue: number }
  | { boolValue: boolean }
  | { arrayValue: { values: OtlpAnyValue[] } };

export interface OtlpKeyValue {
  key: string;
  value: OtlpAnyValue;
}

export interface OtlpSpanStatus {
  code: 0 | 1 | 2;
  message?: string;
}

export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: 1 | 2 | 3 | 4 | 5;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpKeyValue[];
  status: OtlpSpanStatus;
}

export interface OtlpScopeSpans {
  scope: {
    name: string;
    version: string;
  };
  spans: OtlpSpan[];
}

export interface OtlpResourceSpans {
  resource: {
    attributes: OtlpKeyValue[];
  };
  scopeSpans: OtlpScopeSpans[];
  schemaUrl: string;
}

export interface OtlpTracePayload {
  resourceSpans: OtlpResourceSpans[];
}

export interface BuildOtlpResourceOptions {
  serviceName?: string;
  serviceVersion?: string;
  deploymentEnv?: string;
  scopeName?: string;
  scopeVersion?: string;
}

export interface BuiltOtlpTraceResult {
  payload: OtlpTracePayload;
  payloadSha256: string;
  spanCount: number;
  traceCount: number;
}

// ── Trace Summary, Waterfall & Config Shapes ────────────────────────────────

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

export interface GenAiTraceWaterfall {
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

export interface GenAiOtelRedactionPolicy {
  metadataOnlyDefault: true;
  rawContentCaptureEnabled: false;
  secretScrubbingEnabled: true;
  allowedAttributeKeys: string[];
  blockedKeyPatterns: string[];
}

export interface GenAiOtelConfigSummary {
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
  redactionPolicy: GenAiOtelRedactionPolicy;
  supportedOperations: GenAiOperation[];
  supportedStatuses: GenAiSpanStatus[];
  supportedSpanKinds: GenAiSpanKind[];
}

export interface SynthesizeSampleTraceOptions {
  traceId?: string;
  sessionId?: string;
  employeeId?: string;
  system?: string;
  model?: string;
  includeError?: boolean;
  baseTimeMs?: number;
}
