// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1000 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash, randomBytes } from "crypto";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  GEN_AI_ALLOWED_ATTRIBUTE_KEYS,
  GEN_AI_DEFAULT_SERVICE_NAME,
  GEN_AI_INSTRUMENTATION_SCOPE_NAME,
  GEN_AI_OPERATIONS,
  GEN_AI_OTLP_SCHEMA_URL,
  GEN_AI_SEMCONV_VERSION,
  GENAI_OTEL_DEFAULT_RING_CAPACITY,
  GENAI_OTEL_MAX_RING_CAPACITY,
  GENAI_OTEL_MIN_RING_CAPACITY,
} from "./genai-otel.types";
import type {
  BuildGenAiSpanAttributesInput,
  BuildOtlpResourceOptions,
  BuiltOtlpTraceResult,
  GenAiOperation,
  GenAiSpanAttributes,
  GenAiSpanAttributeValue,
  GenAiSpanKind,
  GenAiSpanRecord,
  GenAiSpanStatus,
  GenAiTraceSummary,
  GenAiTraceWaterfall,
  GenAiWaterfallNode,
  GenAiWaterfallSpan,
  OtlpAnyValue,
  OtlpKeyValue,
  OtlpSpan,
  OtlpTracePayload,
  SynthesizeSampleTraceOptions,
} from "./genai-otel.types";

const W3C_TRACE_ID_RE = /^[0-9a-f]{32}$/;
const W3C_SPAN_ID_RE = /^[0-9a-f]{16}$/;
const ZERO_TRACE_ID = "0".repeat(32);
const ZERO_SPAN_ID = "0".repeat(16);

const MAX_ATTRIBUTE_STRING_LENGTH = 256;
const MAX_ARRAY_ITEM_LENGTH = 128;
const MAX_ARRAY_ITEMS = 16;
const MAX_ERROR_MESSAGE_LENGTH = 512;
const MAX_SPAN_NAME_LENGTH = 160;
const MAX_EXTRA_ATTRIBUTES = 32;

const ALLOWED_ATTRIBUTE_KEY_SET: ReadonlySet<string> = new Set(
  GEN_AI_ALLOWED_ATTRIBUTE_KEYS,
);

const OPERATION_SET: ReadonlySet<string> = new Set(GEN_AI_OPERATIONS);

const FORBIDDEN_COMPACT_SUBSTRINGS: readonly string[] = [
  "prompt",
  "completion",
  "system_instructions",
  "input_messages",
  "output_messages",
  "tool_call_arguments",
  "tool_call_result",
  "api_key",
  "apikey",
  "authorization",
  "cookie",
  "password",
  "passwd",
  "secret",
  "private_key",
  "privatekey",
  "credential",
  "bearer",
  "access_token",
  "refresh_token",
  "id_token",
  "auth_token",
  "session_token",
  "csrf_token",
  "oauth_token",
  "x_auth",
];

const FORBIDDEN_KEY_SEGMENTS: ReadonlySet<string> = new Set([
  "prompt",
  "prompts",
  "completion",
  "completions",
  "message",
  "messages",
  "content",
  "body",
  "payload",
  "input",
  "output",
  "arguments",
  "args",
  "token",
  "jwt",
  "auth",
  "authorization",
  "cookie",
  "cookies",
  "password",
  "passwd",
  "secret",
  "secrets",
  "apikey",
  "credential",
  "credentials",
  "bearer",
  "key",
]);

const OTLP_SPAN_KIND_CODE: Record<GenAiSpanKind, 1 | 2 | 3 | 4 | 5> = {
  INTERNAL: 1,
  SERVER: 2,
  CLIENT: 3,
  PRODUCER: 4,
  CONSUMER: 5,
};

const OTLP_STATUS_CODE: Record<GenAiSpanStatus, 0 | 1 | 2> = {
  unset: 0,
  ok: 1,
  error: 2,
};

// ── W3C Trace Context ID Helpers ────────────────────────────────────────────

export function isValidW3cTraceId(
  value: string | null | undefined,
): value is string {
  return (
    typeof value === "string" &&
    W3C_TRACE_ID_RE.test(value) &&
    value !== ZERO_TRACE_ID
  );
}

export function isValidW3cSpanId(
  value: string | null | undefined,
): value is string {
  return (
    typeof value === "string" &&
    W3C_SPAN_ID_RE.test(value) &&
    value !== ZERO_SPAN_ID
  );
}

export function generateW3cTraceId(): string {
  let id = randomBytes(16).toString("hex");
  while (id === ZERO_TRACE_ID) {
    id = randomBytes(16).toString("hex");
  }
  return id;
}

export function generateW3cSpanId(): string {
  let id = randomBytes(8).toString("hex");
  while (id === ZERO_SPAN_ID) {
    id = randomBytes(8).toString("hex");
  }
  return id;
}

export function normalizeW3cTraceId(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const lowered = value.trim().toLowerCase();
  return isValidW3cTraceId(lowered) ? lowered : null;
}

export function normalizeW3cSpanId(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const lowered = value.trim().toLowerCase();
  return isValidW3cSpanId(lowered) ? lowered : null;
}

// ── Config & Redaction Helpers ──────────────────────────────────────────────

export function resolveRingCapacity(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") {
    return GENAI_OTEL_DEFAULT_RING_CAPACITY;
  }
  const parsed =
    typeof raw === "number" ? raw : Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed)) {
    return GENAI_OTEL_DEFAULT_RING_CAPACITY;
  }
  const intVal = Math.trunc(parsed);
  return Math.min(
    GENAI_OTEL_MAX_RING_CAPACITY,
    Math.max(GENAI_OTEL_MIN_RING_CAPACITY, intVal),
  );
}

/**
 * Extracts only `hostname[:port]` from an OTLP endpoint URL so credentials,
 * query strings, and internal paths are never disclosed by config endpoints.
 */
export function extractRedactedEndpointHost(
  endpoint: string | null | undefined,
): string | null {
  if (typeof endpoint !== "string") return null;
  const trimmed = endpoint.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.host || null;
  } catch {
    return null;
  }
}

export function isGenAiOperation(value: unknown): value is GenAiOperation {
  return typeof value === "string" && OPERATION_SET.has(value);
}

export function defaultSpanKindForOperation(
  operation: GenAiOperation,
): GenAiSpanKind {
  return operation === "chat" || operation === "embeddings"
    ? "CLIENT"
    : "INTERNAL";
}

export function defaultSpanName(
  operation: GenAiOperation,
  requestModel?: string | null,
  toolName?: string | null,
): string {
  if (operation === "execute_tool" && toolName) {
    return scrubSpanText(`execute_tool ${toolName}`, MAX_SPAN_NAME_LENGTH);
  }
  if (requestModel) {
    return scrubSpanText(`${operation} ${requestModel}`, MAX_SPAN_NAME_LENGTH);
  }
  return operation;
}

/**
 * Scrubs any text string through the repository-wide `sanitizeSecrets` utility
 * and enforces bounded length & single-line control-char hygiene.
 */
export function scrubSpanText(
  raw: string,
  maxLength = MAX_ATTRIBUTE_STRING_LENGTH,
): string {
  const cleaned = raw.replace(/[\r\n\t]+/g, " ").trim();
  if (!cleaned) return "";
  return sanitizeSecrets(cleaned, { maxLength });
}

function toNonNegativeInt(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.trunc(value);
}

/**
 * Metadata-only attribute key gate:
 * - Always permits canonical `GEN_AI_ALLOWED_ATTRIBUTE_KEYS` (including
 *   `gen_ai.usage.*_tokens` numeric counters).
 * - Blocks any key carrying raw prompt/completion/message/payload content or
 *   secret/credential/token/auth/cookie/password semantics.
 */
export function isForbiddenSpanAttributeKey(rawKey: string): boolean {
  const trimmed = rawKey.trim();
  if (!trimmed) return true;
  if (ALLOWED_ATTRIBUTE_KEY_SET.has(trimmed)) return false;

  const snake = trimmed
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!snake) return true;

  for (const sub of FORBIDDEN_COMPACT_SUBSTRINGS) {
    if (snake.includes(sub)) return true;
  }
  const segments = snake.split("_").filter(Boolean);
  for (const seg of segments) {
    if (FORBIDDEN_KEY_SEGMENTS.has(seg)) return true;
  }
  return false;
}

function sanitizeAttributeValue(
  value: unknown,
): GenAiSpanAttributeValue | undefined {
  if (typeof value === "string") {
    const scrubbed = scrubSpanText(value, MAX_ATTRIBUTE_STRING_LENGTH);
    return scrubbed.length > 0 ? scrubbed : undefined;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    const strings: string[] = [];
    for (const item of value) {
      if (typeof item !== "string") continue;
      const scrubbed = scrubSpanText(item, MAX_ARRAY_ITEM_LENGTH);
      if (scrubbed.length > 0) {
        strings.push(scrubbed);
        if (strings.length >= MAX_ARRAY_ITEMS) break;
      }
    }
    return strings.length > 0 ? strings : undefined;
  }
  // Never serialize nested objects/functions into span attributes.
  return undefined;
}

/**
 * Builds strict OpenTelemetry GenAI Semantic Convention (`gen_ai.*`) +
 * AutoCodeFlow (`acf.*`) metadata-only span attributes.
 *
 * Strips all forbidden raw-content and secret keys, and runs every string
 * value through `sanitizeSecrets`.
 */
export function buildGenAiSpanAttributes(
  input: BuildGenAiSpanAttributesInput,
): GenAiSpanAttributes {
  const attrs: GenAiSpanAttributes = {};

  const system = scrubSpanText(input.system || "unknown", 64) || "unknown";
  const operation: GenAiOperation = isGenAiOperation(input.operation)
    ? input.operation
    : "chat";

  attrs["gen_ai.system"] = system;
  attrs["gen_ai.operation.name"] = operation;

  if (input.requestModel) {
    const val = scrubSpanText(input.requestModel, 128);
    if (val) attrs["gen_ai.request.model"] = val;
  }
  if (input.responseModel) {
    const val = scrubSpanText(input.responseModel, 128);
    if (val) attrs["gen_ai.response.model"] = val;
  }
  if (Array.isArray(input.finishReasons) && input.finishReasons.length > 0) {
    const reasons: string[] = [];
    for (const r of input.finishReasons) {
      if (typeof r !== "string") continue;
      const scrubbed = scrubSpanText(r, 64);
      if (scrubbed && !reasons.includes(scrubbed)) {
        reasons.push(scrubbed);
        if (reasons.length >= MAX_ARRAY_ITEMS) break;
      }
    }
    if (reasons.length > 0) {
      attrs["gen_ai.response.finish_reasons"] = reasons;
    }
  }

  const inputTokens = toNonNegativeInt(input.inputTokens);
  if (inputTokens !== null) {
    attrs["gen_ai.usage.input_tokens"] = inputTokens;
  }
  const outputTokens = toNonNegativeInt(input.outputTokens);
  if (outputTokens !== null) {
    attrs["gen_ai.usage.output_tokens"] = outputTokens;
  }
  const cacheReadTokens = toNonNegativeInt(input.cacheReadInputTokens);
  if (cacheReadTokens !== null) {
    attrs["gen_ai.usage.cache_read_input_tokens"] = cacheReadTokens;
  }
  const cacheCreationTokens = toNonNegativeInt(input.cacheCreationInputTokens);
  if (cacheCreationTokens !== null) {
    attrs["gen_ai.usage.cache_creation_input_tokens"] = cacheCreationTokens;
  }

  if (input.sessionId) {
    const val = scrubSpanText(input.sessionId, 128);
    if (val) attrs["acf.session.id"] = val;
  }
  if (input.employeeId) {
    const val = scrubSpanText(input.employeeId, 128);
    if (val) attrs["acf.employee.id"] = val;
  }
  if (input.toolName) {
    const val = scrubSpanText(input.toolName, 128);
    if (val) attrs["acf.tool.name"] = val;
  }
  const costMicroUsd = toNonNegativeInt(input.costMicroUsd);
  if (costMicroUsd !== null) {
    attrs["acf.cost.micro_usd"] = costMicroUsd;
  }
  if (input.degradedModality) {
    const val = scrubSpanText(input.degradedModality, 64);
    if (val) attrs["acf.degraded_modality"] = val;
  }

  if (input.extraAttributes && typeof input.extraAttributes === "object") {
    let added = 0;
    const keys = Object.keys(input.extraAttributes).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const rawKey of keys) {
      if (added >= MAX_EXTRA_ATTRIBUTES) break;
      const key = rawKey.trim();
      if (!key || key.length > 128) continue;
      if (key in attrs) continue;
      if (isForbiddenSpanAttributeKey(key)) continue;
      const cleanVal = sanitizeAttributeValue(input.extraAttributes[rawKey]);
      if (cleanVal !== undefined) {
        attrs[key] = cleanVal;
        added += 1;
      }
    }
  }

  return attrs;
}

/**
 * Defense-in-depth sanitizer for an existing attribute dictionary prior to OTLP
 * serialization or display.
 */
export function sanitizeSpanAttributesRecord(
  attributes: Record<string, unknown>,
): GenAiSpanAttributes {
  const out: GenAiSpanAttributes = {};
  const keys = Object.keys(attributes).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  for (const rawKey of keys) {
    const key = rawKey.trim();
    if (!key || isForbiddenSpanAttributeKey(key)) continue;
    const cleanVal = sanitizeAttributeValue(attributes[rawKey]);
    if (cleanVal !== undefined) {
      out[key] = cleanVal;
    }
  }
  return out;
}

// ── Deterministic Canonical JSON & OTLP/JSON Builder ────────────────────────

/**
 * Deterministic canonical JSON serializer:
 * - Recursive object key sort (ASCII code-unit order)
 * - Omits `undefined` object properties; maps `undefined` array items to `null`
 * - Zero extra whitespace
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value
      .map((item) => (item === undefined ? "null" : canonicalJson(item)))
      .join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(",")}}`;
}

function toOtlpAnyValue(value: GenAiSpanAttributeValue): OtlpAnyValue {
  if (typeof value === "string") {
    return { stringValue: value };
  }
  if (typeof value === "boolean") {
    return { boolValue: value };
  }
  if (typeof value === "number") {
    if (Number.isInteger(value)) {
      return { intValue: String(value) };
    }
    return { doubleValue: value };
  }
  return {
    arrayValue: {
      values: value.map((item) => ({ stringValue: item })),
    },
  };
}

function toOtlpAttributes(attrs: GenAiSpanAttributes): OtlpKeyValue[] {
  return Object.keys(attrs)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((key) => ({
      key,
      value: toOtlpAnyValue(attrs[key]),
    }));
}

function msToUnixNanoString(ms: number): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, Math.trunc(ms)) : 0;
  return (BigInt(safeMs) * 1_000_000n).toString();
}

/**
 * Builds a standards-compliant OTLP/JSON `ExportTraceServiceRequest` envelope
 * (`resourceSpans[0].scopeSpans[0].spans[]`) with strict W3C `traceId` (32 hex)
 * and `spanId` (16 hex) validation and a deterministic SHA-256 digest.
 */
export function buildOtlpTracePayload(
  spans: readonly GenAiSpanRecord[],
  options: BuildOtlpResourceOptions = {},
): BuiltOtlpTraceResult {
  const serviceName =
    scrubSpanText(options.serviceName || GEN_AI_DEFAULT_SERVICE_NAME, 128) ||
    GEN_AI_DEFAULT_SERVICE_NAME;
  const serviceVersion =
    scrubSpanText(options.serviceVersion || "1.0.0", 64) || "1.0.0";
  const deploymentEnv =
    scrubSpanText(options.deploymentEnv || "development", 64) || "development";
  const scopeName =
    scrubSpanText(
      options.scopeName || GEN_AI_INSTRUMENTATION_SCOPE_NAME,
      128,
    ) || GEN_AI_INSTRUMENTATION_SCOPE_NAME;
  const scopeVersion =
    scrubSpanText(options.scopeVersion || GEN_AI_SEMCONV_VERSION, 64) ||
    GEN_AI_SEMCONV_VERSION;

  const sortedSpans = [...spans].sort((a, b) => {
    if (a.startTimeMs !== b.startTimeMs) return a.startTimeMs - b.startTimeMs;
    if (a.traceId !== b.traceId) return a.traceId < b.traceId ? -1 : 1;
    return a.spanId < b.spanId ? -1 : a.spanId > b.spanId ? 1 : 0;
  });

  const traceIds = new Set<string>();
  const otlpSpans: OtlpSpan[] = sortedSpans.map((span) => {
    const traceId = normalizeW3cTraceId(span.traceId);
    if (!traceId) {
      throw new Error(
        `Invalid W3C traceId "${String(span.traceId)}" (must be 32 non-zero hex chars)`,
      );
    }
    const spanId = normalizeW3cSpanId(span.spanId);
    if (!spanId) {
      throw new Error(
        `Invalid W3C spanId "${String(span.spanId)}" (must be 16 non-zero hex chars)`,
      );
    }
    let parentSpanId: string | undefined;
    if (span.parentSpanId !== null && span.parentSpanId !== undefined) {
      const normalizedParent = normalizeW3cSpanId(span.parentSpanId);
      if (!normalizedParent) {
        throw new Error(
          `Invalid W3C parentSpanId "${String(span.parentSpanId)}" (must be 16 non-zero hex chars)`,
        );
      }
      parentSpanId = normalizedParent;
    }

    traceIds.add(traceId);

    const sanitizedAttrs = sanitizeSpanAttributesRecord(span.attributes);
    const startMs = Math.max(0, Math.trunc(span.startTimeMs));
    const endMs = Math.max(startMs, Math.trunc(span.endTimeMs));
    const safeName =
      scrubSpanText(span.name, MAX_SPAN_NAME_LENGTH) || span.operation;
    const statusCode = OTLP_STATUS_CODE[span.status] ?? 0;
    const safeError = span.errorMessage
      ? scrubSpanText(span.errorMessage, MAX_ERROR_MESSAGE_LENGTH)
      : "";

    const otlpSpan: OtlpSpan = {
      traceId,
      spanId,
      ...(parentSpanId ? { parentSpanId } : {}),
      name: safeName,
      kind: OTLP_SPAN_KIND_CODE[span.kind] ?? 1,
      startTimeUnixNano: msToUnixNanoString(startMs),
      endTimeUnixNano: msToUnixNanoString(endMs),
      attributes: toOtlpAttributes(sanitizedAttrs),
      status: safeError
        ? { code: statusCode, message: safeError }
        : { code: statusCode },
    };
    return otlpSpan;
  });

  const resourceAttributes: OtlpKeyValue[] = [
    { key: "deployment.environment", value: { stringValue: deploymentEnv } },
    { key: "service.name", value: { stringValue: serviceName } },
    { key: "service.version", value: { stringValue: serviceVersion } },
    { key: "telemetry.sdk.language", value: { stringValue: "nodejs" } },
    {
      key: "telemetry.sdk.name",
      value: { stringValue: "autocodeflow-genai-otel" },
    },
    {
      key: "telemetry.sdk.version",
      value: { stringValue: GEN_AI_SEMCONV_VERSION },
    },
  ];

  const payload: OtlpTracePayload = {
    resourceSpans: [
      {
        resource: {
          attributes: resourceAttributes,
        },
        scopeSpans: [
          {
            scope: {
              name: scopeName,
              version: scopeVersion,
            },
            spans: otlpSpans,
          },
        ],
        schemaUrl: GEN_AI_OTLP_SCHEMA_URL,
      },
    ],
  };

  const payloadSha256 = createHash("sha256")
    .update(canonicalJson(payload), "utf8")
    .digest("hex");

  return {
    payload,
    payloadSha256,
    spanCount: otlpSpans.length,
    traceCount: traceIds.size,
  };
}

// ── Waterfall Computation & Trace Summarization ─────────────────────────────

function computeMergedIntervalDuration(
  intervals: ReadonlyArray<readonly [number, number]>,
  clampStart: number,
  clampEnd: number,
): number {
  const clipped: Array<[number, number]> = [];
  for (const [rawStart, rawEnd] of intervals) {
    const s = Math.max(clampStart, rawStart);
    const e = Math.min(clampEnd, rawEnd);
    if (e > s) clipped.push([s, e]);
  }
  if (clipped.length === 0) return 0;

  clipped.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  let total = 0;
  let [curStart, curEnd] = clipped[0];
  for (let i = 1; i < clipped.length; i += 1) {
    const [nextStart, nextEnd] = clipped[i];
    if (nextStart <= curEnd) {
      if (nextEnd > curEnd) curEnd = nextEnd;
    } else {
      total += curEnd - curStart;
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  total += curEnd - curStart;
  return total;
}

function compareSpansByStart(a: GenAiSpanRecord, b: GenAiSpanRecord): number {
  if (a.startTimeMs !== b.startTimeMs) return a.startTimeMs - b.startTimeMs;
  if (a.endTimeMs !== b.endTimeMs) return a.endTimeMs - b.endTimeMs;
  return a.spanId < b.spanId ? -1 : a.spanId > b.spanId ? 1 : 0;
}

function aggregateTraceStatus(
  spans: readonly GenAiSpanRecord[],
): GenAiSpanStatus {
  let hasOk = false;
  for (const span of spans) {
    if (span.status === "error") return "error";
    if (span.status === "ok") hasOk = true;
  }
  return hasOk ? "ok" : "unset";
}

function pickPrimaryRootSpan(
  spans: readonly GenAiSpanRecord[],
): GenAiSpanRecord {
  const byId = new Set(spans.map((s) => s.spanId));
  const roots = spans
    .filter((s) => !s.parentSpanId || !byId.has(s.parentSpanId))
    .sort(compareSpansByStart);
  if (roots.length > 0) return roots[0];
  return [...spans].sort(compareSpansByStart)[0];
}

function pickPrimaryModel(
  root: GenAiSpanRecord,
  spans: readonly GenAiSpanRecord[],
): string | null {
  if (root.responseModel) return root.responseModel;
  if (root.requestModel) return root.requestModel;
  for (const span of spans) {
    if (span.responseModel) return span.responseModel;
    if (span.requestModel) return span.requestModel;
  }
  return null;
}

/**
 * Builds a grouped trace summary across all spans sharing a `traceId`.
 */
export function summarizeTraceSpans(
  spans: readonly GenAiSpanRecord[],
): GenAiTraceSummary {
  if (spans.length === 0) {
    throw new Error("Cannot summarize an empty span list");
  }
  const sorted = [...spans].sort(compareSpansByStart);
  const root = pickPrimaryRootSpan(sorted);

  let minStart = sorted[0].startTimeMs;
  let maxEnd = sorted[0].endTimeMs;
  let totalTokensIn = 0;
  let totalTokensOut = 0;
  let cacheReadTokens = 0;
  let cacheCreationTokens = 0;
  let totalCostMicroUsd = 0;
  let errorCount = 0;
  let sessionId: string | null = root.sessionId;
  let employeeId: string | null = root.employeeId;

  for (const s of sorted) {
    if (s.startTimeMs < minStart) minStart = s.startTimeMs;
    if (s.endTimeMs > maxEnd) maxEnd = s.endTimeMs;
    totalTokensIn += s.tokensIn;
    totalTokensOut += s.tokensOut;
    cacheReadTokens += s.cacheReadTokens;
    cacheCreationTokens += s.cacheCreationTokens;
    totalCostMicroUsd += s.costMicroUsd;
    if (s.status === "error") errorCount += 1;
    if (!sessionId && s.sessionId) sessionId = s.sessionId;
    if (!employeeId && s.employeeId) employeeId = s.employeeId;
  }

  return {
    traceId: root.traceId,
    rootOperation: root.operation,
    rootSpanName: root.name,
    system: root.system,
    model: pickPrimaryModel(root, sorted),
    sessionId,
    employeeId,
    status: aggregateTraceStatus(sorted),
    totalDurationMs: Math.max(0, maxEnd - minStart),
    spanCount: sorted.length,
    totalTokensIn,
    totalTokensOut,
    cacheReadTokens,
    cacheCreationTokens,
    totalCostMicroUsd,
    errorCount,
    startedAt: new Date(minStart).toISOString(),
    endedAt: new Date(maxEnd).toISOString(),
  };
}

/**
 * Computes a nested parent -> child waterfall timeline (`offsetMs`,
 * `durationMs`, `depth`, `selfMs`, `criticalPath`, plus token/cost/error
 * totals) from all spans belonging to a trace.
 *
 * Gracefully handles out-of-order spans, missing parent spans (promoted to
 * roots), and cyclic `parentSpanId` links without infinite recursion.
 */
export function computeTraceWaterfall(
  spans: readonly GenAiSpanRecord[],
): GenAiTraceWaterfall {
  if (spans.length === 0) {
    const nowIso = new Date(0).toISOString();
    return {
      traceId: "",
      rootOperation: "chat",
      rootSpanName: "",
      system: "unknown",
      model: null,
      sessionId: null,
      employeeId: null,
      status: "unset",
      startedAt: nowIso,
      endedAt: nowIso,
      totalDurationMs: 0,
      spanCount: 0,
      maxDepth: 0,
      criticalPathSpanIds: [],
      criticalPathDurationMs: 0,
      totalTokensIn: 0,
      totalTokensOut: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalCostMicroUsd: 0,
      errorCount: 0,
      roots: [],
      spans: [],
    };
  }

  const sorted = [...spans].sort(compareSpansByStart);
  const summary = summarizeTraceSpans(sorted);
  const traceStartMs = Math.min(...sorted.map((s) => s.startTimeMs));

  const spanById = new Map<string, GenAiSpanRecord>();
  for (const s of sorted) {
    spanById.set(s.spanId, s);
  }

  const childrenMap = new Map<string, GenAiSpanRecord[]>();
  const rootRecords: GenAiSpanRecord[] = [];

  for (const s of sorted) {
    if (
      s.parentSpanId &&
      s.parentSpanId !== s.spanId &&
      spanById.has(s.parentSpanId)
    ) {
      const siblings = childrenMap.get(s.parentSpanId) ?? [];
      siblings.push(s);
      childrenMap.set(s.parentSpanId, siblings);
    } else {
      rootRecords.push(s);
    }
  }

  const visited = new Set<string>();
  let maxDepth = 0;

  const buildNode = (
    record: GenAiSpanRecord,
    depth: number,
  ): GenAiWaterfallNode => {
    visited.add(record.spanId);
    if (depth > maxDepth) maxDepth = depth;

    const childRecords = (childrenMap.get(record.spanId) ?? [])
      .filter((child) => !visited.has(child.spanId))
      .sort(compareSpansByStart);

    const children = childRecords.map((child) => buildNode(child, depth + 1));

    const startMs = Math.trunc(record.startTimeMs);
    const endMs = Math.max(startMs, Math.trunc(record.endTimeMs));
    const durationMs = Math.max(0, endMs - startMs);
    const childIntervals = children.map(
      (c) => [c.startTimeMs, c.endTimeMs] as const,
    );
    const childCoveredMs = computeMergedIntervalDuration(
      childIntervals,
      startMs,
      endMs,
    );
    const selfMs = Math.max(0, durationMs - childCoveredMs);

    return {
      spanId: record.spanId,
      parentSpanId: record.parentSpanId,
      traceId: record.traceId,
      name: record.name,
      operation: record.operation,
      kind: record.kind,
      status: record.status,
      system: record.system,
      requestModel: record.requestModel,
      responseModel: record.responseModel,
      sessionId: record.sessionId,
      employeeId: record.employeeId,
      toolName: record.toolName,
      errorMessage: record.errorMessage,
      startTimeMs: startMs,
      endTimeMs: endMs,
      startedAt: new Date(startMs).toISOString(),
      endedAt: new Date(endMs).toISOString(),
      offsetMs: Math.max(0, startMs - traceStartMs),
      durationMs,
      depth,
      selfMs,
      criticalPath: false,
      tokensIn: record.tokensIn,
      tokensOut: record.tokensOut,
      cacheReadTokens: record.cacheReadTokens,
      cacheCreationTokens: record.cacheCreationTokens,
      costMicroUsd: record.costMicroUsd,
      attributes: { ...record.attributes },
      children,
    };
  };

  const roots: GenAiWaterfallNode[] = [];
  for (const rootRec of rootRecords.sort(compareSpansByStart)) {
    if (!visited.has(rootRec.spanId)) {
      roots.push(buildNode(rootRec, 0));
    }
  }
  // Any disconnected cyclic components get promoted as roots so no span is lost.
  for (const rec of sorted) {
    if (!visited.has(rec.spanId)) {
      roots.push(buildNode(rec, 0));
    }
  }

  // Critical path computation: bottom-up effective subtree duration.
  const effectiveDuration = new Map<string, number>();
  const computeSubtreeWeight = (node: GenAiWaterfallNode): number => {
    let bestChild = 0;
    for (const child of node.children) {
      const w = computeSubtreeWeight(child);
      if (w > bestChild) bestChild = w;
    }
    const weight = Math.max(node.durationMs, bestChild);
    effectiveDuration.set(node.spanId, weight);
    return weight;
  };
  for (const root of roots) {
    computeSubtreeWeight(root);
  }

  const pickHeaviest = (
    candidates: readonly GenAiWaterfallNode[],
  ): GenAiWaterfallNode | null => {
    if (candidates.length === 0) return null;
    return [...candidates].sort((a, b) => {
      const wa = effectiveDuration.get(a.spanId) ?? a.durationMs;
      const wb = effectiveDuration.get(b.spanId) ?? b.durationMs;
      if (wb !== wa) return wb - wa;
      if (b.endTimeMs !== a.endTimeMs) return b.endTimeMs - a.endTimeMs;
      return a.spanId < b.spanId ? -1 : a.spanId > b.spanId ? 1 : 0;
    })[0];
  };

  const criticalNodes: GenAiWaterfallNode[] = [];
  let cursor = pickHeaviest(roots);
  while (cursor) {
    cursor.criticalPath = true;
    criticalNodes.push(cursor);
    cursor = pickHeaviest(cursor.children);
  }

  const criticalPathSpanIds = criticalNodes.map((n) => n.spanId);
  const criticalPathDurationMs =
    criticalNodes.length > 0
      ? Math.max(
          0,
          Math.max(...criticalNodes.map((n) => n.endTimeMs)) -
            Math.min(...criticalNodes.map((n) => n.startTimeMs)),
        )
      : 0;

  // Flatten in pre-order DFS so table & Gantt waterfall views render directly.
  const flatSpans: GenAiWaterfallSpan[] = [];
  const flatten = (node: GenAiWaterfallNode): void => {
    const { children, ...flat } = node;
    flatSpans.push(flat);
    for (const child of children) {
      flatten(child);
    }
  };
  for (const root of roots) {
    flatten(root);
  }

  return {
    traceId: summary.traceId,
    rootOperation: summary.rootOperation,
    rootSpanName: summary.rootSpanName,
    system: summary.system,
    model: summary.model,
    sessionId: summary.sessionId,
    employeeId: summary.employeeId,
    status: summary.status,
    startedAt: summary.startedAt,
    endedAt: summary.endedAt,
    totalDurationMs: summary.totalDurationMs,
    spanCount: summary.spanCount,
    maxDepth,
    criticalPathSpanIds,
    criticalPathDurationMs,
    totalTokensIn: summary.totalTokensIn,
    totalTokensOut: summary.totalTokensOut,
    cacheReadTokens: summary.cacheReadTokens,
    cacheCreationTokens: summary.cacheCreationTokens,
    totalCostMicroUsd: summary.totalCostMicroUsd,
    errorCount: summary.errorCount,
    roots,
    spans: flatSpans,
  };
}

// ── Synthetic Diagnostic Sample Generator ───────────────────────────────────

/**
 * Generates a realistic 3-span diagnostic GenAI trace (`chat` -> `execute_tool`
 * -> `chat`) with strict metadata-only `gen_ai.*` attributes so operators can
 * immediately verify the trace waterfall & OTLP/JSON export pipeline.
 */
export function synthesizeDiagnosticSampleSpans(
  options: SynthesizeSampleTraceOptions = {},
): GenAiSpanRecord[] {
  const traceId = normalizeW3cTraceId(options.traceId) ?? generateW3cTraceId();
  const rootSpanId = generateW3cSpanId();
  const toolSpanId = generateW3cSpanId();
  const followUpSpanId = generateW3cSpanId();

  const system =
    scrubSpanText(options.system || "anthropic", 64) || "anthropic";
  const model =
    scrubSpanText(options.model || "claude-sonnet-4-5", 128) ||
    "claude-sonnet-4-5";
  const sessionId =
    scrubSpanText(options.sessionId || `diag-${traceId.slice(0, 8)}`, 128) ||
    `diag-${traceId.slice(0, 8)}`;
  const employeeId = options.employeeId
    ? scrubSpanText(options.employeeId, 128) || null
    : "emp-diagnostic-ops";
  const includeError = Boolean(options.includeError);

  const baseMs =
    typeof options.baseTimeMs === "number" &&
    Number.isFinite(options.baseTimeMs)
      ? Math.trunc(options.baseTimeMs)
      : Date.now() - 1_450;

  // Span 1 (Root): initial agent turn chat orchestration (0..1420ms)
  const rootAttrs = buildGenAiSpanAttributes({
    system,
    operation: "chat",
    requestModel: model,
    responseModel: model,
    finishReasons: ["tool_calls"],
    inputTokens: 1_240,
    outputTokens: 185,
    cacheReadInputTokens: 640,
    cacheCreationInputTokens: 120,
    sessionId,
    employeeId,
    costMicroUsd: 5_420,
  });

  const rootSpan: GenAiSpanRecord = {
    traceId,
    spanId: rootSpanId,
    parentSpanId: null,
    name: `chat ${model}`,
    operation: "chat",
    kind: "CLIENT",
    status: "ok",
    system,
    requestModel: model,
    responseModel: model,
    finishReasons: ["tool_calls"],
    sessionId,
    employeeId,
    toolName: null,
    degradedModality: null,
    errorMessage: null,
    startTimeMs: baseMs,
    endTimeMs: baseMs + 1_420,
    tokensIn: 1_240,
    tokensOut: 185,
    cacheReadTokens: 640,
    cacheCreationTokens: 120,
    costMicroUsd: 5_420,
    attributes: rootAttrs,
  };

  // Span 2 (Child): tool execution inside the agent turn (320..760ms)
  const toolError = includeError
    ? "Tool diagnostic probe simulated transient timeout (code=ETIMEDOUT)"
    : null;
  const toolAttrs = buildGenAiSpanAttributes({
    system,
    operation: "execute_tool",
    sessionId,
    employeeId,
    toolName: "kb.search_runbooks",
    costMicroUsd: 0,
  });

  const toolSpan: GenAiSpanRecord = {
    traceId,
    spanId: toolSpanId,
    parentSpanId: rootSpanId,
    name: "execute_tool kb.search_runbooks",
    operation: "execute_tool",
    kind: "INTERNAL",
    status: includeError ? "error" : "ok",
    system,
    requestModel: null,
    responseModel: null,
    finishReasons: [],
    sessionId,
    employeeId,
    toolName: "kb.search_runbooks",
    degradedModality: null,
    errorMessage: toolError,
    startTimeMs: baseMs + 320,
    endTimeMs: baseMs + 760,
    tokensIn: 0,
    tokensOut: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costMicroUsd: 0,
    attributes: toolAttrs,
  };

  // Span 3 (Child): synthesis follow-up chat call (780..1390ms)
  const followUpAttrs = buildGenAiSpanAttributes({
    system,
    operation: "chat",
    requestModel: model,
    responseModel: model,
    finishReasons: ["stop"],
    inputTokens: 1_680,
    outputTokens: 310,
    cacheReadInputTokens: 1_120,
    cacheCreationInputTokens: 0,
    sessionId,
    employeeId,
    costMicroUsd: 6_890,
  });

  const followUpSpan: GenAiSpanRecord = {
    traceId,
    spanId: followUpSpanId,
    parentSpanId: rootSpanId,
    name: `chat ${model} (synthesis)`,
    operation: "chat",
    kind: "CLIENT",
    status: "ok",
    system,
    requestModel: model,
    responseModel: model,
    finishReasons: ["stop"],
    sessionId,
    employeeId,
    toolName: null,
    degradedModality: null,
    errorMessage: null,
    startTimeMs: baseMs + 780,
    endTimeMs: baseMs + 1_390,
    tokensIn: 1_680,
    tokensOut: 310,
    cacheReadTokens: 1_120,
    cacheCreationTokens: 0,
    costMicroUsd: 6_890,
    attributes: followUpAttrs,
  };

  return [rootSpan, toolSpan, followUpSpan];
}
