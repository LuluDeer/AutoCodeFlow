import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import {
  TOPIC_FILTER_OPS,
  type TopicFilterOp,
  type TopicFilterRule,
} from "./entities/agent-topic-subscription.entity";

export const TOPIC_MAX_LENGTH = 160;
export const TOPIC_MAX_SEGMENTS = 32;
export const TOPIC_DEFAULT_MAX_CASCADE_DEPTH = 3;
export const TOPIC_MIN_CASCADE_DEPTH = 1;
export const TOPIC_MAX_CASCADE_DEPTH = 8;
export const TOPIC_DEFAULT_COOLDOWN_SEC = 60;
export const TOPIC_MAX_COOLDOWN_SEC = 86_400;
export const TOPIC_MAX_COOLDOWN_ENTRIES = 2_000;
export const TOPIC_MAX_FILTER_RULES = 32;
export const TOPIC_MAX_PAYLOAD_BYTES = 256 * 1024;
export const TOPIC_MAX_PROMPT_TEMPLATE_LENGTH = 8_000;
export const TOPIC_MAX_RENDERED_PROMPT_PREVIEW_LENGTH = 2_000;
export const TOPIC_MAX_INTERPOLATED_VALUE_LENGTH = 512;
export const TOPIC_MAX_WHOLE_PAYLOAD_INTERPOLATION_LENGTH = 1_024;
export const TOPIC_MAX_DEDUP_KEY_LENGTH = 160;

const MAX_PATH_LENGTH = 200;
const MAX_PATH_DEPTH = 16;
const MAX_ACTUAL_PREVIEW_LENGTH = 120;
const MAX_REDACT_DEPTH = 6;
const MAX_REDACT_KEYS = 50;
const MAX_REDACT_ARRAY_ITEMS = 50;

/** Strict literal segment format (alphanumeric, underscore, hyphen). */
const LITERAL_TOPIC_SEGMENT_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/** Prototype-chain keys that must never be traversed during dot-path lookup. */
const FORBIDDEN_PATH_SEGMENTS = new Set<string>([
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

const TOPIC_FILTER_OP_SET: ReadonlySet<string> = new Set(TOPIC_FILTER_OPS);

/**
 * Matches sensitive credential field names after camelCase -> snake_case folding.
 * Carefully anchored at the end so benign counters like `tokenCount` are preserved.
 */
const SENSITIVE_FIELD_KEY_RE =
  /(?:^|[_-])(?:pass(?:word|wd)?|secret|token|apikey|api_key|access_key|private_key|authorization|credential|cookie|client_secret|signing_key|dsn)s?$/i;

// ─── Wildcard Topic Validation & Linear-Time Matching ────────────────────────

/**
 * Validates a concrete published topic name (dot-delimited literal segments, no wildcards).
 */
export function isValidTopicName(topic: unknown): topic is string {
  if (typeof topic !== "string") return false;
  if (topic.length === 0 || topic.length > TOPIC_MAX_LENGTH) return false;
  if (topic !== topic.trim()) return false;
  const segments = topic.split(".");
  if (segments.length === 0 || segments.length > TOPIC_MAX_SEGMENTS) {
    return false;
  }
  for (const seg of segments) {
    if (!LITERAL_TOPIC_SEGMENT_RE.test(seg)) {
      return false;
    }
  }
  return true;
}

/**
 * Validates a subscription topic pattern (dot-delimited literal segments plus `*` / `**`).
 */
export function isValidTopicPattern(pattern: unknown): pattern is string {
  if (typeof pattern !== "string") return false;
  if (pattern.length === 0 || pattern.length > TOPIC_MAX_LENGTH) return false;
  if (pattern !== pattern.trim()) return false;
  const segments = pattern.split(".");
  if (segments.length === 0 || segments.length > TOPIC_MAX_SEGMENTS) {
    return false;
  }
  for (const seg of segments) {
    if (seg === "*" || seg === "**") continue;
    if (!LITERAL_TOPIC_SEGMENT_RE.test(seg)) {
      return false;
    }
  }
  return true;
}

/**
 * Linear-time / polynomial bounded two-pointer dot-segment wildcard matcher.
 *
 * Semantics:
 * - Literal segment matches exact segment equality;
 * - Non-trailing `*` (and bare `*`) matches exactly 1 segment;
 * - Trailing `.*` (e.g. `ops.incident.*`, `deployment.*`) matches 1 or more
 *   remaining segments (does NOT match the bare prefix `ops.incident`);
 * - `**` matches 0 or more segments at any position (`deployment.**`, `ops.**.resolved`, `**`).
 *
 * Zero regular expressions, zero recursion, zero catastrophic backtracking.
 */
export function matchTopicPattern(pattern: string, topic: string): boolean {
  if (!isValidTopicPattern(pattern) || !isValidTopicName(topic)) {
    return false;
  }

  const rawPattern = pattern.split(".");
  const topicSegments = topic.split(".");

  // Normalize trailing `.*` -> ["*", "**"] (requires >= 1 trailing segment)
  // and collapse consecutive `**` tokens into a single `**`.
  const normPattern: string[] = [];
  for (let i = 0; i < rawPattern.length; i += 1) {
    const seg = rawPattern[i];
    const isTrailingDotStar =
      seg === "*" && i === rawPattern.length - 1 && rawPattern.length >= 2;
    if (isTrailingDotStar) {
      normPattern.push("*", "**");
      continue;
    }
    if (seg === "**" && normPattern[normPattern.length - 1] === "**") {
      continue;
    }
    normPattern.push(seg);
  }

  // Two-pointer glob matching with single backtrack anchor for `**`.
  // Proven exact for multi-`**` patterns: matching the earliest literal chunk
  // after a `**` is always optimal because any later `**` can absorb extra segments.
  let pi = 0;
  let ti = 0;
  let starPi = -1;
  let starTi = -1;

  while (ti < topicSegments.length) {
    if (
      pi < normPattern.length &&
      (normPattern[pi] === "*" || normPattern[pi] === topicSegments[ti])
    ) {
      pi += 1;
      ti += 1;
    } else if (pi < normPattern.length && normPattern[pi] === "**") {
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

  while (pi < normPattern.length && normPattern[pi] === "**") {
    pi += 1;
  }

  return pi === normPattern.length;
}

// ─── Safe Dot-Path Lookup & JSON Filter Evaluation ───────────────────────────

/**
 * Parses a dot/bracket path (`alerts[0].labels.severity`) into safe segments.
 * Returns `null` if empty, over-deep, malformed, or containing prototype-chain keys.
 */
export function parseSafeTopicPathSegments(rawPath: string): string[] | null {
  if (typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > MAX_PATH_LENGTH) return null;

  const normalized = trimmed.replace(/\[(\d+)\]/g, ".$1").replace(/^\./, "");
  if (!normalized || normalized.includes("[") || normalized.includes("]")) {
    return null;
  }

  const segments = normalized.split(".");
  if (segments.length === 0 || segments.length > MAX_PATH_DEPTH) {
    return null;
  }

  for (const seg of segments) {
    if (!seg || seg !== seg.trim() || FORBIDDEN_PATH_SEGMENTS.has(seg)) {
      return null;
    }
  }

  return segments;
}

/**
 * Prototype-pollution-safe nested JSON path lookup.
 * Only traverses own properties (`Object.prototype.hasOwnProperty`) and valid array indices.
 */
export function getSafeTopicPathValue(root: unknown, rawPath: string): unknown {
  if (root === null || root === undefined || typeof root !== "object") {
    return undefined;
  }
  const segments = parseSafeTopicPathSegments(rawPath);
  if (!segments) return undefined;

  let current: unknown = root;
  for (const seg of segments) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(seg)) return undefined;
      const idx = Number(seg);
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= current.length) {
        return undefined;
      }
      current = current[idx];
      continue;
    }
    if (typeof current !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, seg)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[seg];
  }
  return current;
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

export function isSensitiveFieldKey(key: string): boolean {
  const folded = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
  return SENSITIVE_FIELD_KEY_RE.test(folded);
}

function previewActualValue(
  actual: unknown,
  segments: readonly string[] | null,
): string | null {
  if (actual === undefined || actual === null) return null;
  if (segments && segments.some((seg) => isSensitiveFieldKey(seg))) {
    return "[REDACTED]";
  }
  const prim = toPrimitiveString(actual);
  if (prim !== null) {
    return sanitizeSecrets(prim, { maxLength: MAX_ACTUAL_PREVIEW_LENGTH });
  }
  try {
    const safeObj = redactSensitiveObjectKeys(actual);
    const json = JSON.stringify(safeObj);
    if (!json) return null;
    return sanitizeSecrets(json, { maxLength: MAX_ACTUAL_PREVIEW_LENGTH });
  } catch {
    return null;
  }
}

export interface TopicFilterRuleEvaluationItem {
  path: string;
  op: TopicFilterOp;
  matched: boolean;
  actualPreview: string | null;
}

export interface TopicFilterEvaluationResult {
  matched: boolean;
  results: TopicFilterRuleEvaluationItem[];
}

/**
 * Validates declarative filter rules prior to persistence.
 * Returns an error message string if invalid, or `null` when valid.
 */
export function validateTopicFilterRules(
  rules: readonly TopicFilterRule[],
): string | null {
  if (!Array.isArray(rules)) {
    return "filterRules must be an array";
  }
  if (rules.length > TOPIC_MAX_FILTER_RULES) {
    return `filterRules exceeds maximum count (${TOPIC_MAX_FILTER_RULES})`;
  }

  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i];
    if (!rule || typeof rule !== "object") {
      return `filterRules[${i}] must be an object`;
    }
    if (!parseSafeTopicPathSegments(rule.path)) {
      return `filterRules[${i}].path is invalid or uses forbidden prototype segment`;
    }
    if (!TOPIC_FILTER_OP_SET.has(rule.op)) {
      return `filterRules[${i}].op "${String(rule.op)}" is unsupported`;
    }
    if (rule.op === "exists") {
      continue;
    }
    if (
      rule.op === "gt" ||
      rule.op === "gte" ||
      rule.op === "lt" ||
      rule.op === "lte"
    ) {
      if (toFiniteNumber(rule.value) === null) {
        return `filterRules[${i}].value must be a finite number for op "${rule.op}"`;
      }
      continue;
    }
    if (rule.op === "in") {
      const validArray =
        Array.isArray(rule.value) &&
        rule.value.length > 0 &&
        rule.value.length <= 64 &&
        rule.value.every((v: unknown) => typeof v === "string");
      const validCsv =
        typeof rule.value === "string" && rule.value.trim().length > 0;
      if (!validArray && !validCsv) {
        return `filterRules[${i}].value must be a non-empty string array or comma-separated string for op "in"`;
      }
      continue;
    }
    if (
      rule.value === undefined ||
      rule.value === null ||
      (typeof rule.value !== "string" &&
        typeof rule.value !== "number" &&
        typeof rule.value !== "boolean")
    ) {
      return `filterRules[${i}].value must be a primitive value for op "${rule.op}"`;
    }
  }

  return null;
}

/**
 * Evaluates a single declarative JSON filter rule against a payload (no `eval`, no regex).
 */
export function evaluateTopicFilterRule(
  payload: unknown,
  rule: TopicFilterRule,
): TopicFilterRuleEvaluationItem {
  const segments = parseSafeTopicPathSegments(rule.path);
  if (!segments) {
    return {
      path: typeof rule.path === "string" ? rule.path : "",
      op: rule.op,
      matched: false,
      actualPreview: null,
    };
  }

  const actual = getSafeTopicPathValue(payload, rule.path);
  const actualPreview = previewActualValue(actual, segments);
  const expectedPrim = toPrimitiveString(rule.value);

  switch (rule.op) {
    case "exists":
      return {
        path: rule.path,
        op: rule.op,
        matched: actual !== undefined && actual !== null,
        actualPreview,
      };

    case "eq": {
      const actualPrim = toPrimitiveString(actual);
      return {
        path: rule.path,
        op: rule.op,
        matched:
          actualPrim !== null &&
          expectedPrim !== null &&
          actualPrim === expectedPrim,
        actualPreview,
      };
    }

    case "neq": {
      if (expectedPrim === null) {
        return { path: rule.path, op: rule.op, matched: false, actualPreview };
      }
      if (actual === undefined || actual === null) {
        return { path: rule.path, op: rule.op, matched: true, actualPreview };
      }
      const actualPrim = toPrimitiveString(actual);
      return {
        path: rule.path,
        op: rule.op,
        matched: actualPrim !== null && actualPrim !== expectedPrim,
        actualPreview,
      };
    }

    case "contains": {
      if (expectedPrim === null) {
        return { path: rule.path, op: rule.op, matched: false, actualPreview };
      }
      if (typeof actual === "string") {
        return {
          path: rule.path,
          op: rule.op,
          matched: actual.includes(expectedPrim),
          actualPreview,
        };
      }
      if (Array.isArray(actual)) {
        const matched = actual.some((el) => {
          const itemStr = toPrimitiveString(el);
          return itemStr !== null && itemStr === expectedPrim;
        });
        return { path: rule.path, op: rule.op, matched, actualPreview };
      }
      const actualPrim = toPrimitiveString(actual);
      return {
        path: rule.path,
        op: rule.op,
        matched: actualPrim !== null && actualPrim.includes(expectedPrim),
        actualPreview,
      };
    }

    case "prefix": {
      const actualPrim = toPrimitiveString(actual);
      return {
        path: rule.path,
        op: rule.op,
        matched:
          actualPrim !== null &&
          expectedPrim !== null &&
          actualPrim.startsWith(expectedPrim),
        actualPreview,
      };
    }

    case "in": {
      const actualPrim = toPrimitiveString(actual);
      if (actualPrim === null) {
        return { path: rule.path, op: rule.op, matched: false, actualPreview };
      }
      const candidates = Array.isArray(rule.value)
        ? rule.value.map((item) => String(item))
        : typeof rule.value === "string"
          ? rule.value
              .split(",")
              .map((part) => part.trim())
              .filter((part) => part.length > 0)
          : [];
      return {
        path: rule.path,
        op: rule.op,
        matched: candidates.includes(actualPrim),
        actualPreview,
      };
    }

    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const actualNum = toFiniteNumber(actual);
      const expectedNum = toFiniteNumber(rule.value);
      if (actualNum === null || expectedNum === null) {
        return { path: rule.path, op: rule.op, matched: false, actualPreview };
      }
      let matched = false;
      if (rule.op === "gt") matched = actualNum > expectedNum;
      else if (rule.op === "gte") matched = actualNum >= expectedNum;
      else if (rule.op === "lt") matched = actualNum < expectedNum;
      else matched = actualNum <= expectedNum;
      return { path: rule.path, op: rule.op, matched, actualPreview };
    }

    default:
      return { path: rule.path, op: rule.op, matched: false, actualPreview };
  }
}

/**
 * Evaluates all filter rules (logical AND). Empty rule list matches any payload.
 */
export function evaluateTopicFilterRules(
  payload: unknown,
  rules: readonly TopicFilterRule[] | null | undefined,
): TopicFilterEvaluationResult {
  if (!rules || rules.length === 0) {
    return { matched: true, results: [] };
  }
  const results = rules.map((rule) => evaluateTopicFilterRule(payload, rule));
  return {
    matched: results.every((item) => item.matched),
    results,
  };
}

// ─── Cascade-Depth Loop Guard & Bounded Cooldown Window ──────────────────────

export type CascadeGuardReason =
  "allowed" | "suppressed_cascade_limit" | "suppressed_cooldown";

export function clampMaxCascadeDepth(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return TOPIC_DEFAULT_MAX_CASCADE_DEPTH;
  }
  const intVal = Math.trunc(value);
  return Math.min(
    TOPIC_MAX_CASCADE_DEPTH,
    Math.max(TOPIC_MIN_CASCADE_DEPTH, intVal),
  );
}

/**
 * Strict loop guard: only allows cascades strictly below the subscription's maxCascadeDepth.
 */
export function checkCascadeDepthAllowed(
  cascadeDepth: number,
  maxCascadeDepth: number | null | undefined,
): boolean {
  if (!Number.isInteger(cascadeDepth) || cascadeDepth < 0) {
    return false;
  }
  return cascadeDepth < clampMaxCascadeDepth(maxCascadeDepth);
}

export function normalizeDedupKey(
  rawDedupKey: string | null | undefined,
  fallbackTopic: string,
): string {
  const trimmed = typeof rawDedupKey === "string" ? rawDedupKey.trim() : "";
  const chosen = trimmed.length > 0 ? trimmed : fallbackTopic;
  return chosen.slice(0, TOPIC_MAX_DEDUP_KEY_LENGTH);
}

/**
 * Memory-bounded per-(subscriptionId, dedupKey) cooldown tracker.
 *
 * Strictly capped at `maxEntries` (default 2,000) to prevent unbounded memory growth
 * under high-cardinality event keys: before inserting at capacity, expired entries are
 * purged first and remaining oldest entries are evicted in insertion order.
 */
export class BoundedTopicCooldownTracker {
  private readonly entries = new Map<string, number>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = TOPIC_MAX_COOLDOWN_ENTRIES) {
    this.maxEntries = Math.max(1, Math.trunc(maxEntries));
  }

  private buildKey(subscriptionId: string, dedupKey: string): string {
    return `${subscriptionId}\0${dedupKey}`;
  }

  /**
   * Read-only cooldown check (safe for `dryRun` / `simulate`). Lazily prunes expired entry.
   */
  isInCooldown(
    subscriptionId: string,
    dedupKey: string,
    nowMs: number = Date.now(),
  ): boolean {
    const key = this.buildKey(subscriptionId, dedupKey);
    const expiresAt = this.entries.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= nowMs) {
      this.entries.delete(key);
      return false;
    }
    return true;
  }

  /**
   * Records a cooldown window for `(subscriptionId, dedupKey)`.
   */
  record(
    subscriptionId: string,
    dedupKey: string,
    cooldownSec: number,
    nowMs: number = Date.now(),
  ): void {
    if (!Number.isFinite(cooldownSec) || cooldownSec <= 0) return;
    const clampedSec = Math.min(
      TOPIC_MAX_COOLDOWN_SEC,
      Math.trunc(cooldownSec),
    );
    const key = this.buildKey(subscriptionId, dedupKey);
    const expiresAt = nowMs + clampedSec * 1_000;

    // Delete first so re-insertion refreshes recency order.
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      this.sweepExpired(nowMs);
      while (this.entries.size >= this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey === undefined) break;
        this.entries.delete(oldestKey);
      }
    }

    this.entries.set(key, expiresAt);
  }

  /**
   * Checks whether `(subscriptionId, dedupKey)` is inside cooldown; if allowed and `!dryRun`,
   * records the new cooldown window.
   *
   * Returns `true` when suppressed by cooldown, `false` when allowed.
   */
  checkAndRecord(
    subscriptionId: string,
    dedupKey: string,
    cooldownSec: number,
    dryRun: boolean,
    nowMs: number = Date.now(),
  ): boolean {
    if (!Number.isFinite(cooldownSec) || cooldownSec <= 0) {
      return false;
    }
    if (this.isInCooldown(subscriptionId, dedupKey, nowMs)) {
      return true;
    }
    if (!dryRun) {
      this.record(subscriptionId, dedupKey, cooldownSec, nowMs);
    }
    return false;
  }

  clearForSubscription(subscriptionId: string): void {
    const prefix = `${subscriptionId}\0`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  private sweepExpired(nowMs: number): void {
    for (const [key, expiresAt] of this.entries.entries()) {
      if (expiresAt <= nowMs) {
        this.entries.delete(key);
      }
    }
  }
}

export interface CascadeAndCooldownInput {
  subscriptionId: string;
  maxCascadeDepth: number;
  cooldownSec: number;
  cascadeDepth: number;
  dedupKey?: string | null;
  topic: string;
  dryRun: boolean;
  nowMs?: number;
}

export interface CascadeAndCooldownResult {
  allowed: boolean;
  reason: CascadeGuardReason;
  effectiveMaxCascadeDepth: number;
  effectiveDedupKey: string;
}

/**
 * Evaluates cascade-depth loop guard and per-(subscriptionId, dedupKey) cooldown window.
 */
export function evaluateCascadeAndCooldown(
  tracker: BoundedTopicCooldownTracker,
  input: CascadeAndCooldownInput,
): CascadeAndCooldownResult {
  const effectiveMaxCascadeDepth = clampMaxCascadeDepth(input.maxCascadeDepth);
  const effectiveDedupKey = normalizeDedupKey(input.dedupKey, input.topic);

  if (!checkCascadeDepthAllowed(input.cascadeDepth, effectiveMaxCascadeDepth)) {
    return {
      allowed: false,
      reason: "suppressed_cascade_limit",
      effectiveMaxCascadeDepth,
      effectiveDedupKey,
    };
  }

  const suppressedByCooldown = tracker.checkAndRecord(
    input.subscriptionId,
    effectiveDedupKey,
    input.cooldownSec,
    input.dryRun,
    input.nowMs,
  );

  if (suppressedByCooldown) {
    return {
      allowed: false,
      reason: "suppressed_cooldown",
      effectiveMaxCascadeDepth,
      effectiveDedupKey,
    };
  }

  return {
    allowed: true,
    reason: "allowed",
    effectiveMaxCascadeDepth,
    effectiveDedupKey,
  };
}

// ─── Bounded, Secret-Scrubbed Prompt Template Rendering ──────────────────────

/**
 * Produces a bounded, circular-safe copy of an arbitrary JSON payload with
 * sensitive field names masked as `"[REDACTED]"`.
 */
export function redactSensitiveObjectKeys(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (depth >= MAX_REDACT_DEPTH) return "[Truncated]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    const limit = Math.min(value.length, MAX_REDACT_ARRAY_ITEMS);
    const out: unknown[] = [];
    for (let i = 0; i < limit; i += 1) {
      out.push(redactSensitiveObjectKeys(value[i], depth + 1, seen));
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
    if (FORBIDDEN_PATH_SEGMENTS.has(key)) continue;
    if (isSensitiveFieldKey(key)) {
      out[key] = "[REDACTED]";
      continue;
    }
    out[key] = redactSensitiveObjectKeys(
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

function formatBoundedTemplateValue(value: unknown, maxLen: number): string {
  if (value === undefined || value === null) return "";
  const prim = toPrimitiveString(value);
  if (prim !== null) {
    return prim.length > maxLen ? `${prim.slice(0, maxLen)}…` : prim;
  }
  try {
    const safeClone = redactSensitiveObjectKeys(value);
    const json = JSON.stringify(safeClone);
    if (!json) return "";
    return json.length > maxLen ? `${json.slice(0, maxLen)}…` : json;
  } catch {
    return "";
  }
}

/**
 * Single-pass, prototype-safe, bounded, secret-scrubbed prompt renderer.
 *
 * Supported placeholders:
 * - `{{topic}}`: published topic string
 * - `{{payload}}`: bounded JSON representation of payload (sensitive keys masked)
 * - `{{payload.a.b[0].c}}`: safe own-property path lookup (sensitive leaf keys masked)
 *
 * Unknown or prototype-chain placeholders render as `""`. Payload strings containing
 * `{{...}}` are never re-evaluated. Final output passes through `sanitizeSecrets`
 * BEFORE length truncation so boundary-spanning secrets are never partially exposed.
 */
export function renderTopicPromptPreview(
  template: string | null | undefined,
  topic: string,
  payload: unknown,
  maxLength: number = TOPIC_MAX_RENDERED_PROMPT_PREVIEW_LENGTH,
): string {
  const effectiveMaxLen = Math.min(
    TOPIC_MAX_RENDERED_PROMPT_PREVIEW_LENGTH,
    Math.max(64, Math.trunc(maxLength)),
  );
  const trimmedTemplate = typeof template === "string" ? template.trim() : "";

  if (!trimmedTemplate) {
    const payloadSummary = formatBoundedTemplateValue(
      payload,
      TOPIC_MAX_WHOLE_PAYLOAD_INTERPOLATION_LENGTH,
    );
    const fallback = payloadSummary
      ? `[Topic ${topic}] ${payloadSummary}`
      : `[Topic ${topic}]`;
    return sanitizeSecrets(fallback, { maxLength: effectiveMaxLen });
  }

  const rendered = trimmedTemplate.replace(
    /\{\{\s*([^{}]+?)\s*\}\}/g,
    (_match, rawExpr: string) => {
      const expr = rawExpr.trim();
      if (expr === "topic") {
        return topic;
      }
      if (expr === "payload") {
        return formatBoundedTemplateValue(
          payload,
          TOPIC_MAX_WHOLE_PAYLOAD_INTERPOLATION_LENGTH,
        );
      }
      if (expr.startsWith("payload.")) {
        const subPath = expr.slice("payload.".length);
        const segments = parseSafeTopicPathSegments(subPath);
        if (!segments) return "";
        if (segments.some((seg) => isSensitiveFieldKey(seg))) {
          return "[REDACTED]";
        }
        const val = getSafeTopicPathValue(payload, subPath);
        return formatBoundedTemplateValue(
          val,
          TOPIC_MAX_INTERPOLATED_VALUE_LENGTH,
        );
      }
      return "";
    },
  );

  return sanitizeSecrets(rendered, { maxLength: effectiveMaxLen });
}

// ─── Dry-Run Single-Subscription Simulator ───────────────────────────────────

export type SimulateSubscriptionOutcome =
  | "matched"
  | "topic_mismatch"
  | "suppressed_disabled"
  | "suppressed_filter"
  | "suppressed_cascade"
  | "suppressed_cooldown";

export interface SimulateSubscriptionInput {
  subscriptionId: string;
  enabled: boolean;
  topicPattern: string;
  filterRules: readonly TopicFilterRule[] | null | undefined;
  promptTemplate: string | null | undefined;
  maxCascadeDepth: number;
  cooldownSec: number;
  topic: string;
  payload: unknown;
  cascadeDepth: number;
  dedupKey?: string | null;
  nowMs?: number;
}

export interface SimulateSubscriptionEvaluation {
  topicMatched: boolean;
  filterMatched: boolean;
  filterResults: TopicFilterRuleEvaluationItem[];
  maxCascadeDepth: number;
  cascadeAllowed: boolean;
  cooldownActive: boolean;
  wouldDispatch: boolean;
  outcome: SimulateSubscriptionOutcome;
  renderedPromptPreview: string;
}

/**
 * Pure, zero-side-effect dry-run evaluator for a single topic subscription.
 */
export function simulateSubscriptionMatch(
  tracker: BoundedTopicCooldownTracker,
  input: SimulateSubscriptionInput,
): SimulateSubscriptionEvaluation {
  const topicMatched = matchTopicPattern(input.topicPattern, input.topic);
  const filterEval = evaluateTopicFilterRules(input.payload, input.filterRules);
  const maxCascadeDepth = clampMaxCascadeDepth(input.maxCascadeDepth);
  const cascadeAllowed = checkCascadeDepthAllowed(
    input.cascadeDepth,
    maxCascadeDepth,
  );
  const effectiveDedupKey = normalizeDedupKey(input.dedupKey, input.topic);
  const cooldownActive =
    input.cooldownSec > 0 &&
    tracker.isInCooldown(input.subscriptionId, effectiveDedupKey, input.nowMs);

  let outcome: SimulateSubscriptionOutcome;
  if (!input.enabled) {
    outcome = "suppressed_disabled";
  } else if (!topicMatched) {
    outcome = "topic_mismatch";
  } else if (!filterEval.matched) {
    outcome = "suppressed_filter";
  } else if (!cascadeAllowed) {
    outcome = "suppressed_cascade";
  } else if (cooldownActive) {
    outcome = "suppressed_cooldown";
  } else {
    outcome = "matched";
  }

  const renderedPromptPreview = renderTopicPromptPreview(
    input.promptTemplate,
    input.topic,
    input.payload,
  );

  return {
    topicMatched,
    filterMatched: filterEval.matched,
    filterResults: filterEval.results,
    maxCascadeDepth,
    cascadeAllowed,
    cooldownActive,
    wouldDispatch: outcome === "matched",
    outcome,
    renderedPromptPreview,
  };
}
