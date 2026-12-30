/**
 * R113-A1 · Retry budget pure model (no React/DOM, no timers, no transport wiring).
 *
 * Structure inspired by the R6 progress-aware retry budget and R12 budget-tier
 * patterns: dispatched attempts are tracked separately from counted attempts,
 * genuine progress (a changing progress token) resets the counted window so a
 * progressing continuation does not exhaust the budget, and budget tiers only
 * relax the dispatch gate — never the backoff curve.
 */

export const RETRY_BUDGET_TIERS = ['bounded', 'single-attempt', 'unbounded'] as const;
export type RetryBudgetTier = (typeof RETRY_BUDGET_TIERS)[number];

/** Serializable sentinel: unbounded tier disables the counted gate (0 = no counted cap). */
export const UNBOUNDED_RETRY_MAX_ATTEMPTS = 0;
export const DEFAULT_RETRY_MAX_ATTEMPTS = 3;

export const RETRY_BACKOFF_DEFAULTS = {
  baseMs: 1000,
  factor: 2,
  maxDelayMs: 30_000,
  jitterRatio: 0.25,
} as const;

const UNSAFE_PROGRESS_TOKENS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export interface RetryBudgetState {
  /** Total attempts dispatched since creation; informational, never reset. */
  readonly attemptsDispatched: number;
  /** Failed attempts counted against the current progress window. */
  readonly attemptsCounted: number;
  readonly lastProgressToken: string | null;
  readonly tier: RetryBudgetTier;
  /** Effective counted cap; 0 only when tier === 'unbounded'. */
  readonly maxAttempts: number;
  /** Explicit terminal exhaustion flag; never cleared. */
  readonly exhausted: boolean;
}

export type RetryBudgetDenialReason =
  | 'allowed'
  | 'budget-exhausted'
  | 'terminal-exhausted'
  | 'single-attempt-forbidden'
  | 'invalid-state';

export interface RetryBudgetDecision {
  readonly allowed: boolean;
  readonly reason: RetryBudgetDenialReason;
  readonly remaining: number;
}

export interface RetryBackoffFacts {
  /** 0-based retry attempt index. */
  readonly attempt: number;
  readonly retryAfterMs?: number | null;
  readonly baseMs?: number;
  readonly factor?: number;
  readonly maxDelayMs?: number;
  readonly jitterRatio?: number;
  /** Deterministic jitter in [0, 1); defaults to 0. */
  readonly jitter?: number;
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function clampFinite(value: number | undefined, fallback: number, min: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) return fallback;
  return value;
}

export function sanitizeRetryBudgetTier(tier: unknown): RetryBudgetTier | null {
  return typeof tier === 'string' && (RETRY_BUDGET_TIERS as readonly string[]).includes(tier)
    ? (tier as RetryBudgetTier)
    : null;
}

export function isValidRetryBudgetState(state: unknown): state is RetryBudgetState {
  if (!state || typeof state !== 'object') return false;
  const s = state as Record<string, unknown>;
  const tier = sanitizeRetryBudgetTier(s.tier);
  if (!tier) return false;
  if (!isSafeNonNegativeInt(s.attemptsDispatched) || !isSafeNonNegativeInt(s.attemptsCounted)) {
    return false;
  }
  if (typeof s.exhausted !== 'boolean') return false;
  if (s.lastProgressToken !== null && typeof s.lastProgressToken !== 'string') return false;
  if (!isSafeNonNegativeInt(s.maxAttempts)) return false;
  if (tier === 'unbounded') return s.maxAttempts === UNBOUNDED_RETRY_MAX_ATTEMPTS;
  if (s.maxAttempts < 1) return false;
  if (tier === 'single-attempt') return s.maxAttempts === 1;
  return true;
}

function freeze(state: RetryBudgetState): RetryBudgetState {
  return Object.freeze({ ...state });
}

export function createRetryBudget(options: {
  tier?: unknown;
  maxAttempts?: unknown;
} = {}): RetryBudgetState | null {
  const tier = sanitizeRetryBudgetTier(options.tier ?? 'bounded');
  if (!tier) return null;
  const requestedMax = options.maxAttempts;
  if (requestedMax !== undefined && !isSafeNonNegativeInt(requestedMax)) return null;
  let maxAttempts: number;
  if (tier === 'unbounded') {
    if (requestedMax !== undefined && requestedMax !== UNBOUNDED_RETRY_MAX_ATTEMPTS) return null;
    maxAttempts = UNBOUNDED_RETRY_MAX_ATTEMPTS;
  } else if (tier === 'single-attempt') {
    if (requestedMax !== undefined && requestedMax !== 1) return null;
    maxAttempts = 1;
  } else {
    maxAttempts = requestedMax === undefined || requestedMax === 0
      ? DEFAULT_RETRY_MAX_ATTEMPTS
      : requestedMax;
  }
  return freeze({
    attemptsDispatched: 0,
    attemptsCounted: 0,
    lastProgressToken: null,
    tier,
    maxAttempts,
    exhausted: false,
  });
}

/** Dispatch bookkeeping only: never consumes counted budget. */
export function recordRunDispatch(state: RetryBudgetState): RetryBudgetState {
  if (!isValidRetryBudgetState(state)) return state;
  return freeze({
    ...state,
    attemptsDispatched: state.attemptsDispatched + 1,
  });
}

/** Genuine model progress resets the counted window; bogus/unsafe tokens are ignored. */
export function recordRunModelProgress(
  state: RetryBudgetState,
  progressToken: unknown,
): RetryBudgetState {
  if (!isValidRetryBudgetState(state)) return state;
  if (typeof progressToken !== 'string' || progressToken.length === 0) return state;
  if (UNSAFE_PROGRESS_TOKENS.has(progressToken)) return state;
  // constant-time-exempt: 同源模型进度标识去重（继续计数窗口），非凭据
  if (state.lastProgressToken === progressToken) return state;
  return freeze({
    ...state,
    attemptsCounted: 0,
    lastProgressToken: progressToken,
  });
}

/** Count a failed attempt (or refund one for a progress continuation). */
export function recordRunRetry(
  state: RetryBudgetState,
  kind: 'failure' | 'progress_continuation' = 'failure',
): RetryBudgetState {
  if (!isValidRetryBudgetState(state)) return state;
  if (kind === 'progress_continuation') {
    return freeze({
      ...state,
      attemptsCounted: Math.max(0, state.attemptsCounted - 1),
    });
  }
  if (state.tier === 'unbounded' || state.exhausted) return state;
  // Once the gate denies further retries, stop counting (fail-closed).
  if (!authorizeRetry(state).allowed) return state;
  return freeze({
    ...state,
    attemptsCounted: state.attemptsCounted + 1,
  });
}

/** Explicit terminal stop; fail-closed even for the unbounded tier. */
export function markRetryBudgetExhausted(state: RetryBudgetState): RetryBudgetState {
  if (!isValidRetryBudgetState(state) || state.exhausted) return state;
  return freeze({ ...state, exhausted: true });
}

/** Gate decision: tier only affects admission, never backoff. */
export function authorizeRetry(state: RetryBudgetState): RetryBudgetDecision {
  if (!isValidRetryBudgetState(state)) {
    return { allowed: false, reason: 'invalid-state', remaining: 0 };
  }
  if (state.exhausted) {
    return { allowed: false, reason: 'terminal-exhausted', remaining: 0 };
  }
  if (state.tier === 'single-attempt') {
    return { allowed: false, reason: 'single-attempt-forbidden', remaining: 0 };
  }
  if (state.tier === 'unbounded') {
    return { allowed: true, reason: 'allowed', remaining: Number.POSITIVE_INFINITY };
  }
  const remaining = Math.max(0, state.maxAttempts - state.attemptsCounted);
  return remaining > 0
    ? { allowed: true, reason: 'allowed', remaining }
    : { allowed: false, reason: 'budget-exhausted', remaining: 0 };
}

/**
 * Backoff curve is deliberately independent of RetryBudgetTier: loosening the
 * budget gate (e.g. unbounded) never changes exponential delay or Retry-After.
 */
export function nextRetryDelayMs(facts: RetryBackoffFacts): number {
  const attempt = isSafeNonNegativeInt(facts.attempt) ? facts.attempt : 0;
  const base = clampFinite(facts.baseMs, RETRY_BACKOFF_DEFAULTS.baseMs, 1);
  const factor = clampFinite(facts.factor, RETRY_BACKOFF_DEFAULTS.factor, 1);
  const max = clampFinite(facts.maxDelayMs, RETRY_BACKOFF_DEFAULTS.maxDelayMs, 1);
  const ratio = clampFinite(facts.jitterRatio, RETRY_BACKOFF_DEFAULTS.jitterRatio, 0);
  const jitter = clampFinite(facts.jitter, 0, 0);
  const retryAfter = facts.retryAfterMs;
  if (typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter >= 0) {
    return Math.min(max, Math.round(retryAfter));
  }
  const boundedJitter = Math.min(jitter, 1);
  const raw = base * Math.pow(factor, attempt);
  const spread = raw * ratio * boundedJitter;
  return Math.min(max, Math.round(raw - spread));
}

export function retryBudgetSummary(state: RetryBudgetState): {
  readonly tier: RetryBudgetTier;
  readonly attemptsDispatched: number;
  readonly attemptsCounted: number;
  readonly remaining: number;
  readonly exhausted: boolean;
} | null {
  if (!isValidRetryBudgetState(state)) return null;
  const { remaining } = authorizeRetry(state);
  return Object.freeze({
    tier: state.tier,
    attemptsDispatched: state.attemptsDispatched,
    attemptsCounted: state.attemptsCounted,
    remaining,
    exhausted: state.exhausted,
  });
}
