// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1302 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "crypto";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import {
  AUTOMATION_ACTION_KINDS,
  AUTOMATION_CONDITION_OPS,
  AUTOMATION_EVENT_SOURCES,
  type AutomationActionConfig,
  type AutomationActionKind,
  type AutomationCondition,
  type AutomationConditionOp,
  type AutomationConditionPrimitive,
  type AutomationConditionValue,
  type AutomationEventSource,
} from "./entities/automation-event-rule.entity";
import type { AutomationEvaluationOutcome } from "./entities/automation-rule-evaluation.entity";

export const AUTOMATION_MAX_NAME_LENGTH = 160;
export const AUTOMATION_MAX_DESCRIPTION_LENGTH = 2_000;
export const AUTOMATION_MAX_PATTERN_LENGTH = 160;
export const AUTOMATION_MAX_EVENT_KEY_LENGTH = 160;
export const AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH = 160;
export const AUTOMATION_MAX_CONDITIONS = 12;
export const AUTOMATION_MAX_CONDITION_FIELD_LENGTH = 128;
export const AUTOMATION_MAX_FIELD_DEPTH = 6;
export const AUTOMATION_MAX_IN_VALUES = 50;
export const AUTOMATION_MAX_CONDITION_STRING_LENGTH = 256;
export const AUTOMATION_DEFAULT_COOLDOWN_SECONDS = 300;
export const AUTOMATION_MAX_COOLDOWN_SECONDS = 86_400;
export const AUTOMATION_DEFAULT_MAX_FIRES_PER_HOUR = 12;
export const AUTOMATION_MIN_FIRES_PER_HOUR = 1;
export const AUTOMATION_MAX_FIRES_PER_HOUR = 3_600;
export const AUTOMATION_RATE_WINDOW_MS = 3_600_000;
export const AUTOMATION_MAX_PAYLOAD_BYTES = 256 * 1024;
export const AUTOMATION_MAX_ACTION_CONFIG_BYTES = 16 * 1024;
export const AUTOMATION_MAX_ACTION_CONFIG_KEYS = 20;
export const AUTOMATION_MAX_ACTION_CONFIG_DEPTH = 4;
export const AUTOMATION_MAX_REASON_LENGTH = 500;
export const AUTOMATION_MAX_SIMULATE_HISTORY_ITEMS = 500;

const MAX_TRACE_PREVIEW_LENGTH = 160;
const MAX_REDACT_DEPTH = 6;
const MAX_REDACT_KEYS = 50;
const MAX_REDACT_ARRAY_ITEMS = 50;

const EVENT_SOURCE_SET: ReadonlySet<string> = new Set(AUTOMATION_EVENT_SOURCES);
const CONDITION_OP_SET: ReadonlySet<string> = new Set(AUTOMATION_CONDITION_OPS);
const ACTION_KIND_SET: ReadonlySet<string> = new Set(AUTOMATION_ACTION_KINDS);

const WAR_ROOM_SEVERITIES: ReadonlySet<string> = new Set([
  "sev1",
  "sev2",
  "sev3",
  "sev4",
  "critical",
  "high",
  "medium",
  "low",
]);

const WAKE_SESSION_STRATEGIES: ReadonlySet<string> = new Set([
  "new",
  "reuse_or_steer",
]);

/** Prototype-chain keys that must never be traversed or persisted in rules/paths. */
export const FORBIDDEN_FIELD_SEGMENTS: ReadonlySet<string> = new Set([
  "__proto__",
  "prototype",
  "constructor",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

const SENSITIVE_KEY_SUFFIXES: readonly string[] = [
  "password",
  "passwd",
  "pass",
  "secret",
  "token",
  "apikey",
  "api_key",
  "access_key",
  "private_key",
  "authorization",
  "credential",
  "cookie",
  "client_secret",
  "signing_key",
  "dsn",
];

// ─── Character Helpers (Zero-Regex) ──────────────────────────────────────────

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isAsciiAlphaNum(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) || // 0-9
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) // a-z
  );
}

function isAllowedPatternChar(code: number): boolean {
  if (isAsciiAlphaNum(code)) return true;
  // . _ : / @ ? * + -
  return (
    code === 0x2e ||
    code === 0x5f ||
    code === 0x3a ||
    code === 0x2f ||
    code === 0x40 ||
    code === 0x3f ||
    code === 0x2a ||
    code === 0x2b ||
    code === 0x2d
  );
}

function isAllowedFieldSegmentChar(code: number): boolean {
  // a-z A-Z 0-9 _ -
  return isAsciiAlphaNum(code) || code === 0x5f || code === 0x2d;
}

function isAllowedTopicChar(code: number): boolean {
  // a-z A-Z 0-9 . _ : -
  return (
    isAsciiAlphaNum(code) ||
    code === 0x2e ||
    code === 0x5f ||
    code === 0x3a ||
    code === 0x2d
  );
}

function isLowerOrUpperHex64(value: string): boolean {
  if (value.length !== 64) return false;
  for (let i = 0; i < 64; i += 1) {
    const c = value.charCodeAt(i);
    const isHex =
      (c >= 0x30 && c <= 0x39) ||
      (c >= 0x41 && c <= 0x46) ||
      (c >= 0x61 && c <= 0x66);
    if (!isHex) return false;
  }
  return true;
}

function isCanonicalArrayIndex(seg: string): boolean {
  if (seg.length === 0 || seg.length > 10) return false;
  if (seg.length > 1 && seg.charCodeAt(0) === 0x30) return false;
  for (let i = 0; i < seg.length; i += 1) {
    const c = seg.charCodeAt(i);
    if (c < 0x30 || c > 0x39) return false;
  }
  return true;
}

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// ─── Sensitive Key Folding & Redaction ───────────────────────────────────────

/**
 * Checks whether a field/key name represents a secret/credential (e.g. `apiKey`,
 * `access_token`, `clientSecret`, `password`), while leaving benign counters
 * such as `tokenCount` unredacted.
 */
export function isSensitiveFieldKey(key: string): boolean {
  if (typeof key !== "string" || key.length === 0) return false;
  // Fold camelCase -> snake_case iteratively without regex backtracking.
  let folded = "";
  for (let i = 0; i < key.length; i += 1) {
    const ch = key[i];
    const code = ch.charCodeAt(0);
    const isUpper = code >= 0x41 && code <= 0x5a;
    if (isUpper && i > 0) {
      const prevCode = key.charCodeAt(i - 1);
      const prevIsLowerOrDigit =
        (prevCode >= 0x61 && prevCode <= 0x7a) ||
        (prevCode >= 0x30 && prevCode <= 0x39);
      const nextIsLower =
        i + 1 < key.length &&
        key.charCodeAt(i + 1) >= 0x61 &&
        key.charCodeAt(i + 1) <= 0x7a;
      const prevIsUpper = prevCode >= 0x41 && prevCode <= 0x5a;
      if (prevIsLowerOrDigit || (prevIsUpper && nextIsLower)) {
        folded += "_";
      }
    }
    folded += ch.toLowerCase();
  }

  const normalized = folded.replace(/-/g, "_");
  for (const suffix of SENSITIVE_KEY_SUFFIXES) {
    if (
      normalized === suffix ||
      normalized === `${suffix}s` ||
      normalized.endsWith(`_${suffix}`) ||
      normalized.endsWith(`_${suffix}s`)
    ) {
      return true;
    }
  }
  return false;
}

export function redactSensitiveObject(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return sanitizeSecrets(value, { maxLength: AUTOMATION_MAX_REASON_LENGTH });
  }
  if (typeof value !== "object") return value;
  if (depth >= MAX_REDACT_DEPTH) return "[Truncated]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    const limit = Math.min(value.length, MAX_REDACT_ARRAY_ITEMS);
    const out: unknown[] = [];
    for (let i = 0; i < limit; i += 1) {
      out.push(redactSensitiveObject(value[i], depth + 1, seen));
    }
    if (value.length > limit) {
      out.push(`[+${value.length - limit} more]`);
    }
    return out;
  }

  const out: Record<string, unknown> = {};
  const keys = Object.keys(value as Record<string, unknown>);
  const limit = Math.min(keys.length, MAX_REDACT_KEYS);
  for (let i = 0; i < limit; i += 1) {
    const key = keys[i];
    if (FORBIDDEN_FIELD_SEGMENTS.has(key)) continue;
    if (isSensitiveFieldKey(key)) {
      out[key] = "[REDACTED]";
      continue;
    }
    out[key] = redactSensitiveObject(
      (value as Record<string, unknown>)[key],
      depth + 1,
      seen,
    );
  }
  if (keys.length > limit) {
    out._truncatedKeys = keys.length - limit;
  }
  return out;
}

// ─── Pattern & Key Validation + Iterative Linear Glob Matcher ────────────────

export function isValidEventSource(
  value: unknown,
): value is AutomationEventSource {
  return typeof value === "string" && EVENT_SOURCE_SET.has(value);
}

export function isValidActionKind(
  value: unknown,
): value is AutomationActionKind {
  return typeof value === "string" && ACTION_KIND_SET.has(value);
}

export function isValidEventPattern(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  if (raw.length === 0 || raw.length > AUTOMATION_MAX_PATTERN_LENGTH) {
    return false;
  }
  if (raw !== raw.trim()) return false;
  for (let i = 0; i < raw.length; i += 1) {
    if (!isAllowedPatternChar(raw.charCodeAt(i))) {
      return false;
    }
  }
  return true;
}

export function isValidEventKey(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  if (raw.length === 0 || raw.length > AUTOMATION_MAX_EVENT_KEY_LENGTH) {
    return false;
  }
  if (raw !== raw.trim()) return false;
  return !hasControlChars(raw);
}

/**
 * Iterative ReDoS-free glob matcher supporting `*` (0 or more characters)
 * and `?` (any single character). Zero regular expressions, zero recursion,
 * zero catastrophic backtracking.
 */
export function matchGlobPattern(pattern: string, eventKey: string): boolean {
  if (!isValidEventPattern(pattern) || !isValidEventKey(eventKey)) {
    return false;
  }

  // Collapse consecutive `*` characters into a single `*` so pathological
  // inputs like `*****...` execute in linear time.
  let collapsed = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (
      ch === "*" &&
      collapsed.length > 0 &&
      collapsed[collapsed.length - 1] === "*"
    ) {
      continue;
    }
    collapsed += ch;
  }

  let pi = 0;
  let ti = 0;
  let starPi = -1;
  let starTi = -1;

  while (ti < eventKey.length) {
    if (
      pi < collapsed.length &&
      (collapsed[pi] === "?" || collapsed[pi] === eventKey[ti])
    ) {
      pi += 1;
      ti += 1;
    } else if (pi < collapsed.length && collapsed[pi] === "*") {
      starPi = pi;
      starTi = ti;
      pi += 1;
    } else if (starPi !== -1) {
      pi = starPi + 1;
      starTi += 1;
      ti = starTi;
    } else {
      return false;
    }
  }

  while (pi < collapsed.length && collapsed[pi] === "*") {
    pi += 1;
  }

  return pi === collapsed.length;
}

// ─── Prototype-Safe Dot-Path Field Lookup (Max Depth 6) ──────────────────────

/**
 * Parses a dot-delimited field path (e.g. `deploy.region`, `alerts.0.severity`)
 * into safe segments. Blocks `__proto__`, `constructor`, `prototype`, and all
 * Object.prototype methods; enforces max depth 6.
 */
export function parseSafeFieldPath(rawField: unknown): string[] | null {
  if (typeof rawField !== "string") return null;
  const trimmed = rawField.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > AUTOMATION_MAX_CONDITION_FIELD_LENGTH
  ) {
    return null;
  }

  const segments = trimmed.split(".");
  if (segments.length === 0 || segments.length > AUTOMATION_MAX_FIELD_DEPTH) {
    return null;
  }

  for (const seg of segments) {
    if (seg.length === 0 || FORBIDDEN_FIELD_SEGMENTS.has(seg)) {
      return null;
    }
    for (let i = 0; i < seg.length; i += 1) {
      if (!isAllowedFieldSegmentChar(seg.charCodeAt(i))) {
        return null;
      }
    }
  }

  return segments;
}

/**
 * Prototype-safe nested field lookup using own-property checks only.
 */
export function lookupSafeField(
  payload: unknown,
  rawField: string,
): { found: boolean; value: unknown } {
  if (
    payload === null ||
    payload === undefined ||
    typeof payload !== "object"
  ) {
    return { found: false, value: undefined };
  }
  const segments = parseSafeFieldPath(rawField);
  if (!segments) {
    return { found: false, value: undefined };
  }

  let current: unknown = payload;
  for (const seg of segments) {
    if (current === null || current === undefined) {
      return { found: false, value: undefined };
    }
    if (Array.isArray(current)) {
      if (!isCanonicalArrayIndex(seg)) {
        return { found: false, value: undefined };
      }
      const idx = Number(seg);
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= current.length) {
        return { found: false, value: undefined };
      }
      current = current[idx];
      continue;
    }
    if (typeof current !== "object") {
      return { found: false, value: undefined };
    }
    if (!Object.prototype.hasOwnProperty.call(current, seg)) {
      return { found: false, value: undefined };
    }
    current = (current as Record<string, unknown>)[seg];
  }

  return { found: true, value: current };
}

// ─── Structured Condition Validation & Evaluation ────────────────────────────

export interface AutomationConditionTrace {
  field: string;
  op: AutomationConditionOp;
  expected: AutomationConditionValue;
  actual: AutomationConditionPrimitive | null;
  passed: boolean;
}

export interface AutomationConditionsEvalResult {
  passed: boolean;
  traces: AutomationConditionTrace[];
}

function toPrimitiveString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return null;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function isValidConditionPrimitive(
  value: unknown,
): value is AutomationConditionPrimitive {
  if (typeof value === "string") {
    return value.length <= AUTOMATION_MAX_CONDITION_STRING_LENGTH;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  return typeof value === "boolean";
}

function normalizeInCandidates(
  value: AutomationConditionValue,
): string[] | null {
  if (Array.isArray(value)) {
    if (value.length === 0 || value.length > AUTOMATION_MAX_IN_VALUES) {
      return null;
    }
    const out: string[] = [];
    for (const item of value) {
      if (!isValidConditionPrimitive(item)) return null;
      const prim = toPrimitiveString(item);
      if (prim === null) return null;
      out.push(prim);
    }
    return out;
  }
  if (typeof value === "string") {
    const parts = value
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (parts.length === 0 || parts.length > AUTOMATION_MAX_IN_VALUES) {
      return null;
    }
    if (parts.some((p) => p.length > AUTOMATION_MAX_CONDITION_STRING_LENGTH)) {
      return null;
    }
    return parts;
  }
  return null;
}

function sanitizeActualForTrace(
  actual: unknown,
  segments: readonly string[] | null,
): AutomationConditionPrimitive | null {
  if (actual === undefined || actual === null) return null;
  if (segments && segments.some((seg) => isSensitiveFieldKey(seg))) {
    return "[REDACTED]";
  }
  if (typeof actual === "string") {
    return sanitizeSecrets(actual, { maxLength: MAX_TRACE_PREVIEW_LENGTH });
  }
  if (typeof actual === "number" && Number.isFinite(actual)) {
    return actual;
  }
  if (typeof actual === "boolean") {
    return actual;
  }
  try {
    const redacted = redactSensitiveObject(actual);
    const json = JSON.stringify(redacted);
    if (!json) return null;
    return sanitizeSecrets(json, { maxLength: MAX_TRACE_PREVIEW_LENGTH });
  } catch {
    return null;
  }
}

function sanitizeExpectedForTrace(
  expected: AutomationConditionValue,
  segments: readonly string[] | null,
): AutomationConditionValue {
  const isSensitive = Boolean(
    segments && segments.some((seg) => isSensitiveFieldKey(seg)),
  );
  if (Array.isArray(expected)) {
    return expected.map((item) => {
      if (isSensitive) return "[REDACTED]";
      if (typeof item === "string") {
        return sanitizeSecrets(item, {
          maxLength: AUTOMATION_MAX_CONDITION_STRING_LENGTH,
        });
      }
      return item;
    });
  }
  if (isSensitive) return "[REDACTED]";
  if (typeof expected === "string") {
    return sanitizeSecrets(expected, {
      maxLength: AUTOMATION_MAX_CONDITION_STRING_LENGTH,
    });
  }
  return expected;
}

/**
 * Validates structured AST predicates prior to persistence.
 * Returns an error string when invalid, or `null` when valid.
 */
export function validateConditions(conditions: unknown): string | null {
  if (!Array.isArray(conditions)) {
    return "conditions must be an array";
  }
  if (conditions.length > AUTOMATION_MAX_CONDITIONS) {
    return `conditions exceeds maximum count (${AUTOMATION_MAX_CONDITIONS})`;
  }

  for (let i = 0; i < conditions.length; i += 1) {
    const cond = conditions[i] as
      Partial<AutomationCondition> | null | undefined;
    if (!cond || typeof cond !== "object" || Array.isArray(cond)) {
      return `conditions[${i}] must be an object`;
    }
    if (!parseSafeFieldPath(cond.field)) {
      return `conditions[${i}].field is invalid, exceeds max depth (${AUTOMATION_MAX_FIELD_DEPTH}), or uses a forbidden segment`;
    }
    if (typeof cond.op !== "string" || !CONDITION_OP_SET.has(cond.op)) {
      return `conditions[${i}].op "${String(cond.op)}" is unsupported`;
    }

    const op = cond.op as AutomationConditionOp;
    const val = cond.value;

    if (op === "gt" || op === "gte" || op === "lt" || op === "lte") {
      if (toFiniteNumber(val) === null) {
        return `conditions[${i}].value must be a finite number for op "${op}"`;
      }
      continue;
    }

    if (op === "in") {
      if (val === undefined || val === null) {
        return `conditions[${i}].value must be a non-empty array or comma-separated string for op "in"`;
      }
      if (normalizeInCandidates(val) === null) {
        return `conditions[${i}].value must be a non-empty array of up to ${AUTOMATION_MAX_IN_VALUES} primitives (or comma-separated string) for op "in"`;
      }
      continue;
    }

    if (!isValidConditionPrimitive(val)) {
      return `conditions[${i}].value must be a string (<= ${AUTOMATION_MAX_CONDITION_STRING_LENGTH} chars), finite number, or boolean for op "${op}"`;
    }
  }

  return null;
}

/**
 * Evaluates a single structured predicate against an event payload and returns
 * a secret-scrubbed `{ field, op, expected, actual, passed }` trace.
 */
export function evaluateCondition(
  payload: unknown,
  condition: AutomationCondition,
): AutomationConditionTrace {
  const field =
    typeof condition.field === "string" ? condition.field.trim() : "";
  const segments = parseSafeFieldPath(field);
  const safeExpected = sanitizeExpectedForTrace(condition.value, segments);

  if (!segments) {
    return {
      field,
      op: condition.op,
      expected: safeExpected,
      actual: null,
      passed: false,
    };
  }

  const { found, value: rawActual } = lookupSafeField(payload, field);
  const safeActual = found ? sanitizeActualForTrace(rawActual, segments) : null;
  const expectedPrim = toPrimitiveString(condition.value);

  let passed = false;

  switch (condition.op) {
    case "eq": {
      const actualPrim = toPrimitiveString(rawActual);
      passed =
        found &&
        actualPrim !== null &&
        expectedPrim !== null &&
        actualPrim === expectedPrim;
      break;
    }
    case "neq": {
      if (expectedPrim === null) {
        passed = false;
      } else if (!found || rawActual === undefined || rawActual === null) {
        passed = true;
      } else {
        const actualPrim = toPrimitiveString(rawActual);
        passed = actualPrim !== null && actualPrim !== expectedPrim;
      }
      break;
    }
    case "contains": {
      if (!found || expectedPrim === null) {
        passed = false;
      } else if (typeof rawActual === "string") {
        passed = rawActual.includes(expectedPrim);
      } else if (Array.isArray(rawActual)) {
        passed = rawActual.some((el) => {
          const itemStr = toPrimitiveString(el);
          return itemStr !== null && itemStr === expectedPrim;
        });
      } else {
        const actualPrim = toPrimitiveString(rawActual);
        passed = actualPrim !== null && actualPrim.includes(expectedPrim);
      }
      break;
    }
    case "starts_with": {
      const actualPrim = toPrimitiveString(rawActual);
      passed =
        found &&
        actualPrim !== null &&
        expectedPrim !== null &&
        actualPrim.startsWith(expectedPrim);
      break;
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const actualNum = found ? toFiniteNumber(rawActual) : null;
      const expectedNum = toFiniteNumber(condition.value);
      if (actualNum === null || expectedNum === null) {
        passed = false;
      } else if (condition.op === "gt") {
        passed = actualNum > expectedNum;
      } else if (condition.op === "gte") {
        passed = actualNum >= expectedNum;
      } else if (condition.op === "lt") {
        passed = actualNum < expectedNum;
      } else {
        passed = actualNum <= expectedNum;
      }
      break;
    }
    case "in": {
      const actualPrim = found ? toPrimitiveString(rawActual) : null;
      const candidates = normalizeInCandidates(condition.value);
      passed =
        actualPrim !== null &&
        candidates !== null &&
        candidates.includes(actualPrim);
      break;
    }
    default: {
      passed = false;
    }
  }

  return {
    field,
    op: condition.op,
    expected: safeExpected,
    actual: safeActual,
    passed,
  };
}

/**
 * Evaluates all conditions with AND semantics without short-circuiting trace
 * generation, so callers receive complete per-condition pass/fail diagnostics.
 */
export function evaluateAllConditions(
  payload: unknown,
  conditions: readonly AutomationCondition[],
): AutomationConditionsEvalResult {
  const traces: AutomationConditionTrace[] = [];
  let passed = true;

  for (const cond of conditions) {
    const trace = evaluateCondition(payload, cond);
    traces.push(trace);
    if (!trace.passed) {
      passed = false;
    }
  }

  return { passed, traces };
}

// ─── Action Config Validation ────────────────────────────────────────────────

function checkSafeObjectTree(value: unknown, depth: number): string | null {
  if (depth > AUTOMATION_MAX_ACTION_CONFIG_DEPTH) {
    return `actionConfig exceeds maximum nesting depth (${AUTOMATION_MAX_ACTION_CONFIG_DEPTH})`;
  }
  if (value === null || value === undefined || typeof value !== "object") {
    return null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const err = checkSafeObjectTree(value[i], depth + 1);
      if (err) return err;
    }
    return null;
  }
  if (!isPlainObject(value)) {
    return "actionConfig must contain only plain JSON objects, arrays, and primitives";
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_FIELD_SEGMENTS.has(key)) {
      return `actionConfig contains forbidden key "${key}"`;
    }
    const err = checkSafeObjectTree(value[key], depth + 1);
    if (err) return err;
  }
  return null;
}

function isValidTopicName(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > AUTOMATION_MAX_PATTERN_LENGTH) {
    return false;
  }
  if (trimmed !== raw) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (!isAllowedTopicChar(trimmed.charCodeAt(i))) {
      return false;
    }
  }
  return true;
}

/**
 * Validates `actionConfig` against the selected `actionKind` schema and
 * enforces prototype-safety, depth, key-count, and payload size bounds.
 */
export function validateActionConfig(
  actionKind: AutomationActionKind,
  config: unknown,
): string | null {
  if (!isValidActionKind(actionKind)) {
    return `actionKind must be one of: ${AUTOMATION_ACTION_KINDS.join(", ")}`;
  }
  if (!isPlainObject(config)) {
    return "actionConfig must be a plain JSON object";
  }

  const keys = Object.keys(config);
  if (keys.length > AUTOMATION_MAX_ACTION_CONFIG_KEYS) {
    return `actionConfig exceeds maximum key count (${AUTOMATION_MAX_ACTION_CONFIG_KEYS})`;
  }

  const treeErr = checkSafeObjectTree(config, 0);
  if (treeErr) return treeErr;

  let bytes = 0;
  try {
    bytes = Buffer.byteLength(JSON.stringify(config), "utf8");
  } catch {
    return "actionConfig must be JSON-serializable";
  }
  if (bytes > AUTOMATION_MAX_ACTION_CONFIG_BYTES) {
    return `actionConfig exceeds maximum size (${AUTOMATION_MAX_ACTION_CONFIG_BYTES} bytes)`;
  }

  switch (actionKind) {
    case "trigger_sop": {
      if (!isUuidShape(config.sopId)) {
        return 'actionConfig.sopId must be a valid UUID for actionKind "trigger_sop"';
      }
      if (
        config.inputs !== undefined &&
        config.inputs !== null &&
        !isPlainObject(config.inputs)
      ) {
        return "actionConfig.inputs must be a plain object";
      }
      if (
        config.projectId !== undefined &&
        config.projectId !== null &&
        !isUuidShape(config.projectId)
      ) {
        return "actionConfig.projectId must be a valid UUID";
      }
      return null;
    }

    case "wake_employee": {
      if (!isUuidShape(config.employeeId)) {
        return 'actionConfig.employeeId must be a valid UUID for actionKind "wake_employee"';
      }
      if (
        config.messageTemplate !== undefined &&
        config.messageTemplate !== null &&
        (typeof config.messageTemplate !== "string" ||
          config.messageTemplate.length > AUTOMATION_MAX_DESCRIPTION_LENGTH)
      ) {
        return `actionConfig.messageTemplate must be a string up to ${AUTOMATION_MAX_DESCRIPTION_LENGTH} characters`;
      }
      if (
        config.sessionStrategy !== undefined &&
        config.sessionStrategy !== null &&
        (typeof config.sessionStrategy !== "string" ||
          !WAKE_SESSION_STRATEGIES.has(config.sessionStrategy))
      ) {
        return 'actionConfig.sessionStrategy must be "new" or "reuse_or_steer"';
      }
      return null;
    }

    case "open_war_room": {
      if (
        config.titleTemplate !== undefined &&
        config.titleTemplate !== null &&
        (typeof config.titleTemplate !== "string" ||
          config.titleTemplate.trim().length === 0 ||
          config.titleTemplate.length > 200)
      ) {
        return "actionConfig.titleTemplate must be a non-empty string up to 200 characters";
      }
      if (
        config.severity !== undefined &&
        config.severity !== null &&
        (typeof config.severity !== "string" ||
          !WAR_ROOM_SEVERITIES.has(config.severity))
      ) {
        return `actionConfig.severity must be one of: ${Array.from(WAR_ROOM_SEVERITIES).join(", ")}`;
      }
      if (
        config.commanderEmployeeId !== undefined &&
        config.commanderEmployeeId !== null &&
        !isUuidShape(config.commanderEmployeeId)
      ) {
        return "actionConfig.commanderEmployeeId must be a valid UUID";
      }
      if (
        config.participantEmployeeIds !== undefined &&
        config.participantEmployeeIds !== null
      ) {
        if (
          !Array.isArray(config.participantEmployeeIds) ||
          config.participantEmployeeIds.length > 10 ||
          !config.participantEmployeeIds.every((id) => isUuidShape(id))
        ) {
          return "actionConfig.participantEmployeeIds must be an array of up to 10 valid UUIDs";
        }
      }
      return null;
    }

    case "emit_topic": {
      if (!isValidTopicName(config.topic)) {
        return 'actionConfig.topic must be a valid non-empty topic name (<= 160 chars) for actionKind "emit_topic"';
      }
      if (
        config.payloadTemplate !== undefined &&
        config.payloadTemplate !== null &&
        !isPlainObject(config.payloadTemplate)
      ) {
        return "actionConfig.payloadTemplate must be a plain object";
      }
      if (
        config.maxCascadeDepth !== undefined &&
        config.maxCascadeDepth !== null &&
        (typeof config.maxCascadeDepth !== "number" ||
          !Number.isInteger(config.maxCascadeDepth) ||
          config.maxCascadeDepth < 1 ||
          config.maxCascadeDepth > 8)
      ) {
        return "actionConfig.maxCascadeDepth must be an integer between 1 and 8";
      }
      return null;
    }

    case "send_briefing": {
      if (
        config.channel !== undefined &&
        config.channel !== null &&
        (typeof config.channel !== "string" ||
          config.channel.trim().length === 0 ||
          config.channel.length > 64)
      ) {
        return "actionConfig.channel must be a non-empty string up to 64 characters";
      }
      if (
        config.recipientUserIds !== undefined &&
        config.recipientUserIds !== null
      ) {
        if (
          !Array.isArray(config.recipientUserIds) ||
          config.recipientUserIds.length > 50 ||
          !config.recipientUserIds.every(
            (id) => typeof id === "number" && Number.isInteger(id) && id > 0,
          )
        ) {
          return "actionConfig.recipientUserIds must be an array of up to 50 positive integers";
        }
      }
      if (
        config.recipientEmployeeIds !== undefined &&
        config.recipientEmployeeIds !== null
      ) {
        if (
          !Array.isArray(config.recipientEmployeeIds) ||
          config.recipientEmployeeIds.length > 20 ||
          !config.recipientEmployeeIds.every((id) => isUuidShape(id))
        ) {
          return "actionConfig.recipientEmployeeIds must be an array of up to 20 valid UUIDs";
        }
      }
      if (
        config.titleTemplate !== undefined &&
        config.titleTemplate !== null &&
        (typeof config.titleTemplate !== "string" ||
          config.titleTemplate.length > 200)
      ) {
        return "actionConfig.titleTemplate must be a string up to 200 characters";
      }
      if (
        config.messageTemplate !== undefined &&
        config.messageTemplate !== null &&
        (typeof config.messageTemplate !== "string" ||
          config.messageTemplate.length > AUTOMATION_MAX_DESCRIPTION_LENGTH)
      ) {
        return `actionConfig.messageTemplate must be a string up to ${AUTOMATION_MAX_DESCRIPTION_LENGTH} characters`;
      }
      return null;
    }
  }
}

export function sanitizeActionConfigForOutput(
  config: AutomationActionConfig | null | undefined,
): AutomationActionConfig {
  if (!isPlainObject(config)) return {};
  return redactSensitiveObject(config) as AutomationActionConfig;
}

// ─── Dedup Key Template & SHA-256 Fingerprint ────────────────────────────────

function extractPayloadPathExpr(rawExpr: string): string | null {
  const expr = rawExpr.trim();
  if (expr === "eventSource" || expr === "eventKey") {
    return expr;
  }
  const withoutPrefix = expr.startsWith("payload.")
    ? expr.slice("payload.".length)
    : expr;
  return parseSafeFieldPath(withoutPrefix) ? withoutPrefix : null;
}

/**
 * Single-pass zero-regex validator for `dedupKeyTemplate`.
 * Returns error message string or `null` when valid.
 */
export function validateDedupKeyTemplate(template: unknown): string | null {
  if (template === undefined || template === null) return null;
  if (typeof template !== "string") {
    return "dedupKeyTemplate must be a string or null";
  }
  const trimmed = template.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH) {
    return `dedupKeyTemplate must not exceed ${AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH} characters`;
  }
  if (hasControlChars(trimmed)) {
    return "dedupKeyTemplate must not contain control characters";
  }

  let cursor = 0;
  while (cursor < trimmed.length) {
    const openIdx = trimmed.indexOf("{{", cursor);
    if (openIdx === -1) break;
    const closeIdx = trimmed.indexOf("}}", openIdx + 2);
    if (closeIdx === -1) {
      return "dedupKeyTemplate contains an unclosed {{ placeholder";
    }
    const expr = trimmed.slice(openIdx + 2, closeIdx).trim();
    if (!expr || expr.includes("{") || expr.includes("}")) {
      return "dedupKeyTemplate contains a malformed placeholder";
    }
    if (!extractPayloadPathExpr(expr)) {
      return `dedupKeyTemplate placeholder "{{${expr}}}" is invalid or uses a forbidden segment`;
    }
    cursor = closeIdx + 2;
  }

  return null;
}

/**
 * Single-pass zero-regex renderer for `dedupKeyTemplate`.
 * Supports `{{eventSource}}`, `{{eventKey}}`, `{{payload.a.b}}`, and `{{a.b}}`.
 * Redacts sensitive field values and scrubs secrets via `sanitizeSecrets`.
 */
export function renderDedupKey(
  template: string | null | undefined,
  input: {
    eventSource: string;
    eventKey: string;
    payload: unknown;
  },
): string {
  const fallback = sanitizeSecrets(`${input.eventSource}:${input.eventKey}`, {
    maxLength: AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH,
  }).slice(0, AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH);

  if (typeof template !== "string" || template.trim().length === 0) {
    return fallback;
  }

  const trimmed = template.trim();
  let out = "";
  let cursor = 0;

  while (cursor < trimmed.length) {
    const openIdx = trimmed.indexOf("{{", cursor);
    if (openIdx === -1) {
      out += trimmed.slice(cursor);
      break;
    }
    out += trimmed.slice(cursor, openIdx);
    const closeIdx = trimmed.indexOf("}}", openIdx + 2);
    if (closeIdx === -1) {
      out += trimmed.slice(openIdx);
      break;
    }
    const expr = trimmed.slice(openIdx + 2, closeIdx).trim();
    if (expr === "eventSource") {
      out += input.eventSource;
    } else if (expr === "eventKey") {
      out += input.eventKey;
    } else {
      const pathExpr = expr.startsWith("payload.")
        ? expr.slice("payload.".length)
        : expr;
      const segments = parseSafeFieldPath(pathExpr);
      if (segments) {
        if (segments.some((s) => isSensitiveFieldKey(s))) {
          out += "[REDACTED]";
        } else {
          const { found, value } = lookupSafeField(input.payload, pathExpr);
          if (found) {
            const prim = toPrimitiveString(value);
            if (prim !== null) {
              out += prim.slice(0, 80);
            }
          }
        }
      }
    }
    cursor = closeIdx + 2;
  }

  const cleaned = sanitizeSecrets(out.trim(), {
    maxLength: AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH,
  })
    .slice(0, AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH)
    .trim();

  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Deterministic SHA-256 hex fingerprint (`64` lowercase hex chars) scoped to
 * `ruleId` and `renderedDedupKey`.
 */
export function computeDedupFingerprint(
  ruleId: string,
  renderedDedupKey: string,
): string {
  return createHash("sha256")
    .update(`${ruleId}:${renderedDedupKey}`, "utf8")
    .digest("hex");
}

// ─── Alert-Storm Suppression Engine ──────────────────────────────────────────

export interface AutomationSuppressionDetail {
  dedupHit: boolean;
  cooldownActive: boolean;
  cooldownSeconds: number;
  cooldownRemainingSeconds: number;
  rateCapHit: boolean;
  firesInLastHour: number;
  maxFiresPerHour: number;
}

export interface AutomationSuppressionInput {
  ruleId: string;
  cooldownSeconds: number;
  maxFiresPerHour: number;
  dedupKeyTemplate: string | null;
  eventSource: AutomationEventSource;
  eventKey: string;
  payload: unknown;
  recentFireTimestamps?: ReadonlyArray<string | number | Date>;
  recentDedupKeys?: ReadonlyArray<string>;
  nowMs?: number;
}

export interface AutomationSuppressionResult {
  outcome: Exclude<AutomationEvaluationOutcome, "not_matched">;
  reason: string;
  dedupKey: string;
  dedupFingerprint: string;
  suppression: AutomationSuppressionDetail;
}

export function normalizeTimestampToMs(
  raw: string | number | Date,
): number | null {
  if (raw instanceof Date) {
    const t = raw.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Pure alert-storm suppressor evaluating:
 *  1. Dedup fingerprint collision (`sha256(ruleId + ":" + renderedDedupKey)`);
 *  2. Cooldown window (`cooldownSeconds`);
 *  3. Sliding 1-hour fire cap (`maxFiresPerHour`).
 *
 * Returns both the primary suppression verdict and the full diagnostic status
 * of all three guards.
 */
export function evaluateAlertStormSuppression(
  input: AutomationSuppressionInput,
): AutomationSuppressionResult {
  const nowMs =
    typeof input.nowMs === "number" && Number.isFinite(input.nowMs)
      ? input.nowMs
      : Date.now();

  const cooldownSeconds = Math.max(
    0,
    Math.min(
      AUTOMATION_MAX_COOLDOWN_SECONDS,
      Math.trunc(input.cooldownSeconds),
    ),
  );
  const maxFiresPerHour = Math.max(
    AUTOMATION_MIN_FIRES_PER_HOUR,
    Math.min(AUTOMATION_MAX_FIRES_PER_HOUR, Math.trunc(input.maxFiresPerHour)),
  );

  const dedupKey = renderDedupKey(input.dedupKeyTemplate, {
    eventSource: input.eventSource,
    eventKey: input.eventKey,
    payload: input.payload,
  });
  const dedupFingerprint = computeDedupFingerprint(input.ruleId, dedupKey);

  // 1. Dedup check (supports both raw dedup keys and pre-hashed 64-hex SHA-256 fingerprints)
  let dedupHit = false;
  if (Array.isArray(input.recentDedupKeys)) {
    const limit = Math.min(
      input.recentDedupKeys.length,
      AUTOMATION_MAX_SIMULATE_HISTORY_ITEMS,
    );
    for (let i = 0; i < limit; i += 1) {
      const candidate = input.recentDedupKeys[i];
      if (typeof candidate !== "string") continue;
      const trimmed = candidate.trim();
      if (!trimmed) continue;
      if (
        isLowerOrUpperHex64(trimmed) &&
        trimmed.toLowerCase() === dedupFingerprint
      ) {
        dedupHit = true;
        break;
      }
      if (computeDedupFingerprint(input.ruleId, trimmed) === dedupFingerprint) {
        dedupHit = true;
        break;
      }
    }
  }

  // 2. Cooldown & 3. Sliding 1-hour fire cap
  let lastFireMs: number | null = null;
  let firesInLastHour = 0;

  if (Array.isArray(input.recentFireTimestamps)) {
    const limit = Math.min(
      input.recentFireTimestamps.length,
      AUTOMATION_MAX_SIMULATE_HISTORY_ITEMS,
    );
    for (let i = 0; i < limit; i += 1) {
      const ts = normalizeTimestampToMs(input.recentFireTimestamps[i]);
      if (ts === null || ts > nowMs) continue;
      if (lastFireMs === null || ts > lastFireMs) {
        lastFireMs = ts;
      }
      if (nowMs - ts < AUTOMATION_RATE_WINDOW_MS) {
        firesInLastHour += 1;
      }
    }
  }

  const cooldownWindowMs = cooldownSeconds * 1000;
  const elapsedSinceLastFireMs =
    lastFireMs !== null ? nowMs - lastFireMs : Number.POSITIVE_INFINITY;
  const cooldownActive =
    cooldownSeconds > 0 && elapsedSinceLastFireMs < cooldownWindowMs;
  const cooldownRemainingSeconds = cooldownActive
    ? Math.max(1, Math.ceil((cooldownWindowMs - elapsedSinceLastFireMs) / 1000))
    : 0;

  const rateCapHit = firesInLastHour >= maxFiresPerHour;

  const suppression: AutomationSuppressionDetail = {
    dedupHit,
    cooldownActive,
    cooldownSeconds,
    cooldownRemainingSeconds,
    rateCapHit,
    firesInLastHour,
    maxFiresPerHour,
  };

  if (dedupHit) {
    return {
      outcome: "suppressed_dedup",
      reason: sanitizeSecrets(
        `Suppressed duplicate event by dedup fingerprint (${dedupFingerprint.slice(0, 12)}…)`,
        { maxLength: AUTOMATION_MAX_REASON_LENGTH },
      ),
      dedupKey,
      dedupFingerprint,
      suppression,
    };
  }

  if (cooldownActive) {
    return {
      outcome: "suppressed_cooldown",
      reason: `Suppressed by cooldown window (${cooldownRemainingSeconds}s remaining of ${cooldownSeconds}s)`,
      dedupKey,
      dedupFingerprint,
      suppression,
    };
  }

  if (rateCapHit) {
    return {
      outcome: "suppressed_rate_cap",
      reason: `Suppressed by hourly rate cap (${firesInLastHour}/${maxFiresPerHour} fires in the last hour)`,
      dedupKey,
      dedupFingerprint,
      suppression,
    };
  }

  return {
    outcome: "matched_fired",
    reason:
      "Matched event source, pattern, and all conditions; passed alert-storm suppression guards",
    dedupKey,
    dedupFingerprint,
    suppression,
  };
}

// ─── Complete Pure Single-Rule Evaluator ─────────────────────────────────────

export interface RuleEvaluationTarget {
  id: string;
  name: string;
  enabled: boolean;
  eventSource: AutomationEventSource;
  eventPattern: string;
  conditionsJson: AutomationCondition[];
  actionKind: AutomationActionKind;
  dedupKeyTemplate: string | null;
  cooldownSeconds: number;
  maxFiresPerHour: number;
}

export interface FullRuleEvaluationResult {
  ruleId: string;
  ruleName: string;
  enabled: boolean;
  eventSource: AutomationEventSource;
  eventPattern: string;
  actionKind: AutomationActionKind;
  sourceMatched: boolean;
  patternMatched: boolean;
  conditionsMatched: boolean;
  conditionTraces: AutomationConditionTrace[];
  outcome: AutomationEvaluationOutcome;
  wouldFire: boolean;
  reason: string;
  dedupKey: string;
  dedupFingerprint: string;
  suppression: AutomationSuppressionDetail;
}

/**
 * Pure end-to-end rule evaluator combining event source check, iterative glob
 * matching, structured predicate AST trace, and alert-storm suppression checks.
 */
export function evaluateRuleAgainstEvent(
  rule: RuleEvaluationTarget,
  input: {
    eventSource: AutomationEventSource;
    eventKey: string;
    payload: unknown;
    recentFireTimestamps?: ReadonlyArray<string | number | Date>;
    recentDedupKeys?: ReadonlyArray<string>;
    nowMs?: number;
  },
): FullRuleEvaluationResult {
  const sourceMatched = rule.eventSource === input.eventSource;
  const patternMatched = matchGlobPattern(rule.eventPattern, input.eventKey);
  const conditions = Array.isArray(rule.conditionsJson)
    ? rule.conditionsJson
    : [];
  const conditionEval = evaluateAllConditions(input.payload, conditions);
  const suppressionEval = evaluateAlertStormSuppression({
    ruleId: rule.id,
    cooldownSeconds: rule.cooldownSeconds,
    maxFiresPerHour: rule.maxFiresPerHour,
    dedupKeyTemplate: rule.dedupKeyTemplate,
    eventSource: input.eventSource,
    eventKey: input.eventKey,
    payload: input.payload,
    recentFireTimestamps: input.recentFireTimestamps,
    recentDedupKeys: input.recentDedupKeys,
    nowMs: input.nowMs,
  });

  if (!sourceMatched || !patternMatched || !conditionEval.passed) {
    const reasons: string[] = [];
    if (!sourceMatched) {
      reasons.push(
        `eventSource "${input.eventSource}" did not match rule eventSource "${rule.eventSource}"`,
      );
    }
    if (!patternMatched) {
      reasons.push(
        `eventKey "${input.eventKey}" did not match pattern "${rule.eventPattern}"`,
      );
    }
    if (!conditionEval.passed) {
      const failedFields = conditionEval.traces
        .filter((t) => !t.passed)
        .map((t) => `${t.field} ${t.op}`)
        .join(", ");
      reasons.push(`failed condition(s): ${failedFields}`);
    }

    return {
      ruleId: rule.id,
      ruleName: rule.name,
      enabled: Boolean(rule.enabled),
      eventSource: rule.eventSource,
      eventPattern: rule.eventPattern,
      actionKind: rule.actionKind,
      sourceMatched,
      patternMatched,
      conditionsMatched: conditionEval.passed,
      conditionTraces: conditionEval.traces,
      outcome: "not_matched",
      wouldFire: false,
      reason: sanitizeSecrets(reasons.join("; "), {
        maxLength: AUTOMATION_MAX_REASON_LENGTH,
      }),
      dedupKey: suppressionEval.dedupKey,
      dedupFingerprint: suppressionEval.dedupFingerprint,
      suppression: suppressionEval.suppression,
    };
  }

  return {
    ruleId: rule.id,
    ruleName: rule.name,
    enabled: Boolean(rule.enabled),
    eventSource: rule.eventSource,
    eventPattern: rule.eventPattern,
    actionKind: rule.actionKind,
    sourceMatched: true,
    patternMatched: true,
    conditionsMatched: true,
    conditionTraces: conditionEval.traces,
    outcome: suppressionEval.outcome,
    wouldFire:
      Boolean(rule.enabled) && suppressionEval.outcome === "matched_fired",
    reason: suppressionEval.reason,
    dedupKey: suppressionEval.dedupKey,
    dedupFingerprint: suppressionEval.dedupFingerprint,
    suppression: suppressionEval.suppression,
  };
}
