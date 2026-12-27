/**
 * Live Model Provider Health Circuit-Breaker & Quota Burn Board types and pure helpers.
 *
 * Zero-migration operational observability & resilience layer over configured AI providers,
 * multi-key pools (`ai_provider_key_states`), rolling usage ledger (`ai_usage_ledger`),
 * and provider budget caps (`ai.provider.budgets`).
 */

export const CIRCUIT_STATES = ["closed", "half_open", "open"] as const;
export type CircuitState = (typeof CIRCUIT_STATES)[number];

export const CIRCUIT_ACTIONS = ["trip", "reset", "half_open"] as const;
export type CircuitAction = (typeof CIRCUIT_ACTIONS)[number];

export const PROVIDER_STATUS_LEVELS = [
  "healthy",
  "degraded",
  "critical",
] as const;
export type ProviderStatusLevel = (typeof PROVIDER_STATUS_LEVELS)[number];

export const BURN_ALERT_SEVERITIES = ["warning", "critical"] as const;
export type BurnAlertSeverity = (typeof BURN_ALERT_SEVERITIES)[number];

export const MIN_CIRCUIT_TTL_SECONDS = 30;
export const MAX_CIRCUIT_TTL_SECONDS = 86_400;
export const DEFAULT_CIRCUIT_TTL_SECONDS = 300;
export const DEFAULT_HALF_OPEN_TTL_SECONDS = 120;
export const DEFAULT_HALF_OPEN_PROBE_TTL_MS = 60_000;
export const MAX_CIRCUIT_REASON_LENGTH = 300;
export const MAX_CIRCUIT_STORE_ENTRIES = 500;

export const MIN_QUOTA_BURN_WINDOW_HOURS = 1;
export const MAX_QUOTA_BURN_WINDOW_HOURS = 168;
export const DEFAULT_QUOTA_BURN_WINDOW_HOURS = 24;

export const BURN_SPIKE_MULTIPLIER_THRESHOLD = 2.0;
export const BURN_SPIKE_CRITICAL_MULTIPLIER = 4.0;
export const MIN_DAY_ELAPSED_HOURS_FOR_RATE = 0.25;

export const AUDIT_ACTION_CIRCUIT = "ai.provider_health.circuit";
export const AUDIT_RESOURCE_PROVIDER_HEALTH = "ai_provider_health";

/** Provider ID validation pattern aligned with `ai-providers.ts`. */
export const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export interface ProviderCircuitRecord {
  providerId: string;
  state: CircuitState;
  reason: string | null;
  source: "manual" | "auto";
  ttlSeconds: number | null;
  probeTtlMs: number;
  trippedAtMs: number | null;
  expiresAtMs: number | null;
  updatedAtMs: number;
  updatedBy: string | null;
}

export interface CircuitActor {
  userId?: number;
  username?: string;
  ip?: string;
}

export interface ProviderHealthBoardItem {
  providerId: string;
  providerName: string;
  baseUrlHost: string;
  circuitState: CircuitState;
  activeKeys: number;
  cooledDownKeys: number;
  disabledKeys: number;
  errorRate5m: number;
  errorRate1h: number;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
  avgTps: number | null;
  spendTodayMicroUsd: number;
  dailyBudgetMicroUsd: number | null;
  projectedExhaustionHours: number | null;
  statusLevel: ProviderStatusLevel;
}

export interface ProviderHealthBoardResponse {
  providers: ProviderHealthBoardItem[];
  totalProviders: number;
  healthyCount: number;
  degradedCount: number;
  criticalCount: number;
  openCircuitCount: number;
  generatedAt: string;
}

export interface UpdateProviderCircuitInput {
  action: CircuitAction;
  reason?: string;
  ttlSeconds?: number;
}

export interface ProviderCircuitUpdateResponse {
  providerId: string;
  action: CircuitAction;
  previousState: CircuitState;
  circuitState: CircuitState;
  reason: string | null;
  ttlSeconds: number | null;
  expiresAt: string | null;
  affectedKeys: number;
  updatedAt: string;
}

export interface ProviderQuotaBurnItem {
  providerId: string;
  providerName: string;
  baseUrlHost: string;
  windowHours: number;
  windowSpendMicroUsd: number;
  windowTokens: number;
  windowCalls: number;
  unpricedCalls: number;
  hourlyBurnMicroUsd: number;
  hourlyTokens: number;
  recentHourlyBurnMicroUsd: number;
  baselineHourlyBurnMicroUsd: number;
  recentHourlyTokens: number;
  baselineHourlyTokens: number;
  burnMultiplier: number;
  isBurnSpike: boolean;
  spendTodayMicroUsd: number;
  dailyBudgetMicroUsd: number | null;
  spendMonthMicroUsd: number;
  monthlyBudgetMicroUsd: number | null;
  projectedDailyExhaustionHours: number | null;
  projectedMonthlyExhaustionHours: number | null;
  projectedExhaustionHours: number | null;
  projectedExhaustionAt: string | null;
}

export interface QuotaBurnSpikeAlert {
  providerId: string;
  providerName: string;
  severity: BurnAlertSeverity;
  burnMultiplier: number;
  recentHourlyBurnMicroUsd: number;
  baselineHourlyBurnMicroUsd: number;
  recentHourlyTokens: number;
  baselineHourlyTokens: number;
  projectedExhaustionHours: number | null;
  message: string;
}

export interface QuotaBurnBoardResponse {
  windowHours: number;
  generatedAt: string;
  totalHourlyBurnMicroUsd: number;
  totalHourlyTokens: number;
  spikeAlertCount: number;
  providers: ProviderQuotaBurnItem[];
  alerts: QuotaBurnSpikeAlert[];
}

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function round4(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Extracts a safe `host` (hostname[:port]) from a provider base URL.
 *
 * Strictly strips userinfo (`user:pass@`), query strings (`?api_key=...`),
 * fragments, and paths. Returns `""` on invalid/unparseable values so raw
 * credentials or secret tokens are never reflected back.
 */
export function sanitizeBaseUrlHost(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || /[\s\u0000-\u001f]/.test(trimmed)) return "";

  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    const looksLikeAuthority =
      candidate.includes(".") ||
      candidate.includes(":") ||
      candidate.toLowerCase().startsWith("localhost");
    if (!looksLikeAuthority) return "";
    candidate = `https://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    const host = parsed.host.trim().toLowerCase();
    if (!host || /[@?#/\s\\]/.test(host)) return "";
    return host;
  } catch {
    return "";
  }
}

/** Trims, normalizes control characters, and bounds operator-supplied circuit reasons. */
export function sanitizeCircuitReason(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\r\n\t\u0000-\u001f]+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_CIRCUIT_REASON_LENGTH);
}

/** Bounds circuit TTL into `[30, 86400]` seconds. */
export function clampCircuitTtlSeconds(
  raw: number | undefined,
  fallback = DEFAULT_CIRCUIT_TTL_SECONDS,
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.min(
    MAX_CIRCUIT_TTL_SECONDS,
    Math.max(MIN_CIRCUIT_TTL_SECONDS, Math.floor(raw)),
  );
}

/** Bounds quota burn rolling window into `[1, 168]` hours (default 24). */
export function clampWindowHours(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_QUOTA_BURN_WINDOW_HOURS;
  }
  return Math.min(
    MAX_QUOTA_BURN_WINDOW_HOURS,
    Math.max(MIN_QUOTA_BURN_WINDOW_HOURS, Math.floor(raw)),
  );
}

/** Computes failure ratio in `[0, 1]` rounded to 4 decimals; returns 0 on zero traffic. */
export function computeErrorRate(failed: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  if (!Number.isFinite(failed) || failed <= 0) return 0;
  return round4(Math.min(failed, total) / total);
}

/**
 * Linear-interpolation percentile matching PostgreSQL `PERCENTILE_CONT(p)`.
 * Returns rounded integer or `null` when no valid non-negative samples exist.
 */
export function computePercentile(
  values: readonly number[],
  p: number,
): number | null {
  const valid = values
    .filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const clampedP = Math.min(1, Math.max(0, p));
  const idx = clampedP * (valid.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const interpolated =
    lo === hi ? valid[lo] : valid[lo] + (valid[hi] - valid[lo]) * (idx - lo);
  return Math.round(interpolated);
}

/**
 * Projects hours until a micro-USD budget cap is exhausted at the given hourly burn rate.
 *
 * - Returns `null` when budget is unset/unlimited (`<= 0` or `null`).
 * - Returns `0` when spend has already reached or exceeded budget.
 * - Returns `null` when remaining budget > 0 and hourly burn rate is `<= 0` (zero traffic).
 */
export function computeProjectedExhaustionHours(
  budgetMicroUsd: number | null,
  spentMicroUsd: number,
  hourlyBurnMicroUsd: number,
): number | null {
  if (
    budgetMicroUsd === null ||
    !Number.isFinite(budgetMicroUsd) ||
    budgetMicroUsd <= 0
  ) {
    return null;
  }
  const spent =
    Number.isFinite(spentMicroUsd) && spentMicroUsd > 0 ? spentMicroUsd : 0;
  const remaining = budgetMicroUsd - spent;
  if (remaining <= 0) return 0;
  if (!Number.isFinite(hourlyBurnMicroUsd) || hourlyBurnMicroUsd <= 0) {
    return null;
  }
  return round2(remaining / hourlyBurnMicroUsd);
}

/**
 * Computes burn-rate multiplier (recent hourly burn / prior baseline hourly burn).
 *
 * Falls back to token burn ratio only when models have no configured USD pricing
 * (`windowSpendMicroUsd <= 0`), and returns `0` when no prior baseline exists.
 */
export function computeBurnMultiplier(input: {
  recentHourlyBurnMicroUsd: number;
  baselineHourlyBurnMicroUsd: number;
  windowSpendMicroUsd: number;
  recentHourlyTokens: number;
  baselineHourlyTokens: number;
}): number {
  if (
    Number.isFinite(input.baselineHourlyBurnMicroUsd) &&
    input.baselineHourlyBurnMicroUsd > 0
  ) {
    const recent =
      Number.isFinite(input.recentHourlyBurnMicroUsd) &&
      input.recentHourlyBurnMicroUsd > 0
        ? input.recentHourlyBurnMicroUsd
        : 0;
    return round2(recent / input.baselineHourlyBurnMicroUsd);
  }
  if (
    input.windowSpendMicroUsd <= 0 &&
    Number.isFinite(input.baselineHourlyTokens) &&
    input.baselineHourlyTokens > 0
  ) {
    const recentTokens =
      Number.isFinite(input.recentHourlyTokens) && input.recentHourlyTokens > 0
        ? input.recentHourlyTokens
        : 0;
    return round2(recentTokens / input.baselineHourlyTokens);
  }
  return 0;
}

/**
 * Evaluates a circuit record at `nowMs`, applying two-phase TTL auto-recovery:
 * - `open` whose TTL elapsed -> transitions to `half_open` for `probeTtlMs`;
 * - `open` whose TTL + `probeTtlMs` both elapsed -> auto-recovers to `closed`;
 * - `half_open` whose TTL elapsed -> auto-recovers to `closed`.
 */
export function resolveCircuitRecord(
  record: ProviderCircuitRecord | undefined,
  nowMs: number,
): {
  state: CircuitState;
  record: ProviderCircuitRecord | null;
  transitioned: boolean;
} {
  if (!record || record.state === "closed") {
    return { state: "closed", record: null, transitioned: false };
  }

  if (record.state === "open") {
    if (record.expiresAtMs !== null && nowMs >= record.expiresAtMs) {
      const probeEndsAtMs = record.expiresAtMs + Math.max(0, record.probeTtlMs);
      if (nowMs >= probeEndsAtMs) {
        return { state: "closed", record: null, transitioned: true };
      }
      const next: ProviderCircuitRecord = {
        ...record,
        state: "half_open",
        source: "auto",
        expiresAtMs: probeEndsAtMs,
        updatedAtMs: record.expiresAtMs,
      };
      return { state: "half_open", record: next, transitioned: true };
    }
    return { state: "open", record, transitioned: false };
  }

  // half_open
  if (record.expiresAtMs !== null && nowMs >= record.expiresAtMs) {
    return { state: "closed", record: null, transitioned: true };
  }
  return { state: "half_open", record, transitioned: false };
}

/** Derives operational provider status level from circuit, key pool, error rates, and budget. */
export function deriveStatusLevel(input: {
  circuitState: CircuitState;
  activeKeys: number;
  cooledDownKeys: number;
  disabledKeys: number;
  errorRate5m: number;
  errorRate1h: number;
  spendTodayMicroUsd: number;
  dailyBudgetMicroUsd: number | null;
  projectedExhaustionHours: number | null;
}): ProviderStatusLevel {
  const totalKeys =
    input.activeKeys + input.cooledDownKeys + input.disabledKeys;
  const budgetExhausted =
    input.dailyBudgetMicroUsd !== null &&
    input.dailyBudgetMicroUsd > 0 &&
    input.spendTodayMicroUsd >= input.dailyBudgetMicroUsd;

  if (
    input.circuitState === "open" ||
    (totalKeys > 0 && input.activeKeys === 0) ||
    input.errorRate5m >= 0.5 ||
    budgetExhausted
  ) {
    return "critical";
  }

  const budgetNearLimit =
    input.dailyBudgetMicroUsd !== null &&
    input.dailyBudgetMicroUsd > 0 &&
    (input.spendTodayMicroUsd / input.dailyBudgetMicroUsd >= 0.8 ||
      (input.projectedExhaustionHours !== null &&
        input.projectedExhaustionHours <= 4));

  if (
    input.circuitState === "half_open" ||
    input.cooledDownKeys > 0 ||
    input.errorRate5m >= 0.1 ||
    input.errorRate1h >= 0.15 ||
    budgetNearLimit
  ) {
    return "degraded";
  }

  return "healthy";
}
