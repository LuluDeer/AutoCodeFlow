import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import type { WebhookCircuitState } from "./entities/webhook-endpoint-circuit.entity";
import type { WebhookDeliveryStatus } from "./entities/webhook-outbox-delivery.entity";

export const WEBHOOK_SIGNATURE_PREFIX = "sha256=" as const;
export const WEBHOOK_SLO_TARGET_PCT = 99.0;
export const WEBHOOK_DEFAULT_BACKOFF_BASE_MS = 5_000;
export const WEBHOOK_DEFAULT_BACKOFF_MAX_MS = 300_000;
export const WEBHOOK_DEFAULT_COOLDOWN_MS = 60_000;
export const WEBHOOK_DEFAULT_FAILURE_THRESHOLD = 5;
export const WEBHOOK_DEFAULT_MAX_ATTEMPTS = 5;
export const WEBHOOK_MAX_BULK_REPLAY_LIMIT = 50;
export const WEBHOOK_MIN_WINDOW_HOURS = 1;
export const WEBHOOK_MAX_WINDOW_HOURS = 168;
export const WEBHOOK_DEFAULT_WINDOW_HOURS = 24;

const SIGNATURE_FORMAT_RE = /^sha256=[0-9a-f]{64}$/i;

export interface DeliverySloRowLike {
  status: WebhookDeliveryStatus;
  lastLatencyMs?: number | null;
}

export interface WebhookDeliverySloMetrics {
  windowHours: number;
  total: number;
  delivered: number;
  failedOrDlq: number;
  pending: number;
  retrying: number;
  circuitOpen: number;
  successRatePct: number;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  dlqDepth: number;
  sloTargetPct: number;
  sloBreached: boolean;
}

export interface VerifyWebhookSignatureOptions {
  /** Optional current epoch seconds for replay-window enforcement. */
  nowSec?: number;
  /** Optional maximum allowed absolute timestamp skew in seconds. */
  maxSkewSec?: number;
}

export interface MaskedSigningSecretMeta {
  hasSigningSecret: boolean;
  signingSecretPrefix: string | null;
}

export interface EffectiveCircuitResolution {
  effectiveState: WebhookCircuitState;
  cooldownRemainingMs: number;
}

/**
 * Deterministic HMAC-SHA256 outbound webhook signature (`sha256=<hex>`).
 *
 * Canonical signed input: `${timestampSec}.${deliveryId}.${body}` (UTF-8).
 */
export function signWebhookPayload(
  secret: string,
  timestampSec: number | string,
  deliveryId: string,
  body: string,
): string {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new Error("Webhook signing secret must be a non-empty string.");
  }
  if (typeof deliveryId !== "string" || deliveryId.trim().length === 0) {
    throw new Error("Webhook deliveryId must be a non-empty string.");
  }
  const normalizedTs =
    typeof timestampSec === "number"
      ? Number.isFinite(timestampSec) && timestampSec >= 0
        ? String(Math.trunc(timestampSec))
        : ""
      : String(timestampSec ?? "").trim();
  if (!/^\d+$/.test(normalizedTs)) {
    throw new Error(
      "Webhook timestampSec must be a non-negative integer epoch timestamp.",
    );
  }
  const normalizedBody = typeof body === "string" ? body : "";
  const signingInput = `${normalizedTs}.${deliveryId.trim()}.${normalizedBody}`;
  const digestHex = createHmac("sha256", secret)
    .update(signingInput, "utf8")
    .digest("hex");
  return `${WEBHOOK_SIGNATURE_PREFIX}${digestHex}`;
}

/**
 * Constant-time HMAC-SHA256 webhook signature verifier.
 *
 * Returns `false` (never throws) on malformed inputs, length mismatch,
 * optional timestamp skew breach, or cryptographic digest mismatch.
 */
export function verifyWebhookSignature(
  secret: string,
  timestampSec: number | string,
  deliveryId: string,
  body: string,
  signatureHeader: string,
  opts?: VerifyWebhookSignatureOptions,
): boolean {
  if (
    typeof secret !== "string" ||
    secret.length === 0 ||
    typeof deliveryId !== "string" ||
    deliveryId.trim().length === 0 ||
    typeof body !== "string" ||
    typeof signatureHeader !== "string"
  ) {
    return false;
  }

  const trimmedSig = signatureHeader.trim();
  if (!SIGNATURE_FORMAT_RE.test(trimmedSig)) {
    return false;
  }

  const tsNum =
    typeof timestampSec === "number"
      ? Math.trunc(timestampSec)
      : /^\d+$/.test(String(timestampSec).trim())
        ? Number.parseInt(String(timestampSec).trim(), 10)
        : Number.NaN;
  if (!Number.isSafeInteger(tsNum) || tsNum < 0) {
    return false;
  }

  if (
    opts?.maxSkewSec !== undefined &&
    Number.isFinite(opts.maxSkewSec) &&
    opts.maxSkewSec >= 0
  ) {
    const nowSec =
      opts.nowSec !== undefined && Number.isFinite(opts.nowSec)
        ? Math.trunc(opts.nowSec)
        : Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - tsNum) > opts.maxSkewSec) {
      return false;
    }
  }

  let expected: string;
  try {
    expected = signWebhookPayload(secret, tsNum, deliveryId, body);
  } catch {
    return false;
  }

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(trimmedSig.toLowerCase(), "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

/**
 * Deterministic exponential backoff with bounded jitter (milliseconds).
 *
 * - Attempt 1 starts at `baseMs` and doubles each attempt up to `maxMs`.
 * - A deterministic SHA-256 unit fraction derived from `(seed, attempt)` adds
 *   bounded jitter:
 *     - Below the cap: additive jitter in `[0, +25%]` clamped to `<= maxMs`.
 *     - At the cap (`expDelay >= maxMs`): subtractive spread in `[max(baseMs, 0.8 * maxMs), maxMs]`
 *       so concurrent saturated retries do not synchronize on the exact cap boundary.
 * - Result is always an integer in `[safeBase, safeMax]`.
 */
export function computeRetryBackoffMs(
  attempt: number,
  baseMs: number = WEBHOOK_DEFAULT_BACKOFF_BASE_MS,
  maxMs: number = WEBHOOK_DEFAULT_BACKOFF_MAX_MS,
  seed?: string | number,
): number {
  const safeAttempt = Math.max(
    1,
    Math.trunc(Number.isFinite(attempt) ? attempt : 1),
  );
  const safeBase = Math.max(
    1,
    Math.trunc(
      Number.isFinite(baseMs) && baseMs > 0
        ? baseMs
        : WEBHOOK_DEFAULT_BACKOFF_BASE_MS,
    ),
  );
  const safeMax = Math.max(
    safeBase,
    Math.trunc(
      Number.isFinite(maxMs) && maxMs > 0
        ? maxMs
        : WEBHOOK_DEFAULT_BACKOFF_MAX_MS,
    ),
  );

  const exponent = Math.min(safeAttempt - 1, 20);
  const expDelay = Math.min(safeMax, safeBase * 2 ** exponent);

  const seedMaterial =
    seed !== undefined && seed !== null && String(seed).length > 0
      ? `${String(seed)}:${safeAttempt}`
      : `webhook-outbox:${safeAttempt}:${safeBase}:${safeMax}`;
  const hashBuf = createHash("sha256").update(seedMaterial, "utf8").digest();
  const unitFraction = hashBuf.readUInt32BE(0) / 0x1_0000_0000; // [0, 1)

  if (expDelay >= safeMax) {
    const capSpread = Math.floor(safeMax * 0.2);
    const floorAtCap = Math.max(safeBase, safeMax - capSpread);
    const jittered =
      safeMax - Math.floor(unitFraction * (safeMax - floorAtCap));
    return Math.max(safeBase, Math.min(safeMax, Math.round(jittered)));
  }

  const maxAdditiveJitter = Math.floor(expDelay * 0.25);
  const additiveJitter = Math.floor(unitFraction * (maxAdditiveJitter + 1));
  return Math.max(
    safeBase,
    Math.min(safeMax, Math.round(expDelay + additiveJitter)),
  );
}

/**
 * Nearest-rank percentile over a pre-sorted ascending numeric array.
 */
function computeNearestRankPercentile(
  sortedAscending: readonly number[],
  percentile: number,
): number | null {
  if (sortedAscending.length === 0) return null;
  const clampedP = Math.max(0, Math.min(100, percentile));
  const index = Math.min(
    sortedAscending.length - 1,
    Math.max(0, Math.ceil((clampedP / 100) * sortedAscending.length) - 1),
  );
  return Math.round(sortedAscending[index]);
}

/**
 * Compute outbound webhook Delivery SLO KPIs over a delivery window.
 *
 * - `failedOrDlq` counts non-delivered failed/retrying/dead_letter/circuit_open rows.
 * - `successRatePct` is `delivered / (delivered + failedOrDlq) * 100` rounded to
 *   2 decimal places (100.0 when no rows have completed or failed yet so brand-new
 *   `pending` deliveries do not falsely trip an SLO breach before first attempt).
 * - `p50LatencyMs` and `p95LatencyMs` are nearest-rank percentiles over all finite
 *   non-negative latency samples in the window.
 * - `sloTargetPct` is fixed at `99.0`; `sloBreached` is `true` iff at least one
 *   delivery completed/failed and `successRatePct < sloTargetPct`.
 */
export function computeDeliverySlo(
  rows: ReadonlyArray<DeliverySloRowLike>,
  windowHours: number = WEBHOOK_DEFAULT_WINDOW_HOURS,
): WebhookDeliverySloMetrics {
  const safeWindowHours = clampSloWindowHours(windowHours);

  let delivered = 0;
  let dlqDepth = 0;
  let retrying = 0;
  let circuitOpen = 0;
  let pending = 0;
  const latencies: number[] = [];

  for (const row of rows) {
    switch (row.status) {
      case "delivered":
        delivered += 1;
        break;
      case "dead_letter":
        dlqDepth += 1;
        break;
      case "retrying":
        retrying += 1;
        break;
      case "circuit_open":
        circuitOpen += 1;
        break;
      case "pending":
      default:
        pending += 1;
        break;
    }

    if (
      typeof row.lastLatencyMs === "number" &&
      Number.isFinite(row.lastLatencyMs) &&
      row.lastLatencyMs >= 0
    ) {
      latencies.push(row.lastLatencyMs);
    }
  }

  latencies.sort((a, b) => a - b);

  const total = rows.length;
  const failedOrDlq = dlqDepth + retrying + circuitOpen;
  const evaluatedCount = delivered + failedOrDlq;
  const successRatePct =
    evaluatedCount === 0
      ? 100
      : Math.round((delivered / evaluatedCount) * 10_000) / 100;

  return {
    windowHours: safeWindowHours,
    total,
    delivered,
    failedOrDlq,
    pending,
    retrying,
    circuitOpen,
    successRatePct,
    p50LatencyMs: computeNearestRankPercentile(latencies, 50),
    p95LatencyMs: computeNearestRankPercentile(latencies, 95),
    dlqDepth,
    sloTargetPct: WEBHOOK_SLO_TARGET_PCT,
    sloBreached: evaluatedCount > 0 && successRatePct < WEBHOOK_SLO_TARGET_PCT,
  };
}

/**
 * Clamp SLO windowHours into [1, 168] (default 24h; 168h = 7d).
 */
export function clampSloWindowHours(raw: unknown): number {
  const parsed =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.trunc(raw)
      : typeof raw === "string" && raw.trim() !== ""
        ? Math.trunc(Number(raw))
        : WEBHOOK_DEFAULT_WINDOW_HOURS;
  if (!Number.isFinite(parsed)) return WEBHOOK_DEFAULT_WINDOW_HOURS;
  return Math.min(
    WEBHOOK_MAX_WINDOW_HOURS,
    Math.max(WEBHOOK_MIN_WINDOW_HOURS, parsed),
  );
}

/**
 * Recursively canonicalize JSON value with sorted object keys for stable hashing.
 */
function sortJsonValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => sortJsonValue(item, seen));
    }
    const rec = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(rec).sort()) {
      const entry = rec[key];
      if (entry !== undefined) {
        sorted[key] = sortJsonValue(entry, seen);
      }
    }
    return sorted;
  } finally {
    seen.delete(value);
  }
}

/**
 * Deterministically serialize a JSON object payload and compute its SHA-256 hex digest.
 */
export function computePayloadSha256(payload: Record<string, unknown>): {
  canonicalJson: string;
  sha256: string;
} {
  const canonicalJson = JSON.stringify(sortJsonValue(payload, new WeakSet()));
  const sha256 = createHash("sha256")
    .update(canonicalJson, "utf8")
    .digest("hex");
  return { canonicalJson, sha256 };
}

/**
 * Produce a safe display prefix for a webhook signing secret.
 * Never returns the full secret; short secrets (<= 3 chars) mask completely to `***`.
 */
export function maskSigningSecret(
  rawSecret: string | null | undefined,
): MaskedSigningSecretMeta {
  if (typeof rawSecret !== "string") {
    return { hasSigningSecret: false, signingSecretPrefix: null };
  }
  const trimmed = rawSecret.trim();
  if (!trimmed) {
    return { hasSigningSecret: false, signingSecretPrefix: null };
  }
  if (trimmed.length <= 3) {
    return { hasSigningSecret: true, signingSecretPrefix: "***" };
  }
  const prefixLen = trimmed.length >= 16 ? 8 : trimmed.length >= 10 ? 4 : 2;
  return {
    hasSigningSecret: true,
    signingSecretPrefix: `${trimmed.slice(0, prefixLen)}***`,
  };
}

/**
 * Resolve effective circuit breaker state at `now`:
 * an `open` breaker whose `cooldownUntil` has elapsed transitions effectively to `half_open`.
 */
export function resolveEffectiveCircuitState(
  circuit: { state: WebhookCircuitState; cooldownUntil: Date | null },
  now: Date = new Date(),
): EffectiveCircuitResolution {
  if (circuit.state !== "open") {
    return { effectiveState: circuit.state, cooldownRemainingMs: 0 };
  }
  const cooldownMs = circuit.cooldownUntil
    ? circuit.cooldownUntil.getTime() - now.getTime()
    : 0;
  if (cooldownMs > 0) {
    return { effectiveState: "open", cooldownRemainingMs: cooldownMs };
  }
  return { effectiveState: "half_open", cooldownRemainingMs: 0 };
}

/**
 * Determine whether an outbound HTTP delivery failure should be retried.
 * Network/timeout errors (`null`), `408`, `429`, and `5xx` are retryable;
 * deterministic `4xx` responses (e.g. `400`, `401`, `403`, `404`, `422`) are not.
 */
export function isRetryableHttpStatus(
  httpStatus: number | null | undefined,
): boolean {
  if (httpStatus === null || httpStatus === undefined) return true;
  if (httpStatus >= 500) return true;
  if (httpStatus === 408 || httpStatus === 429) return true;
  if (httpStatus >= 400 && httpStatus < 500) return false;
  return true;
}
