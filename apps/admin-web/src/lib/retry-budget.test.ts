import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RETRY_MAX_ATTEMPTS,
  RETRY_BACKOFF_DEFAULTS,
  UNBOUNDED_RETRY_MAX_ATTEMPTS,
  authorizeRetry,
  createRetryBudget,
  isValidRetryBudgetState,
  markRetryBudgetExhausted,
  nextRetryDelayMs,
  recordRunDispatch,
  recordRunModelProgress,
  recordRunRetry,
  retryBudgetSummary,
} from './retry-budget';

describe('createRetryBudget', () => {
  it('defaults to the bounded tier with zero dispatched and counted attempts', () => {
    const state = createRetryBudget();
    expect(state).toEqual({
      attemptsDispatched: 0,
      attemptsCounted: 0,
      lastProgressToken: null,
      tier: 'bounded',
      maxAttempts: DEFAULT_RETRY_MAX_ATTEMPTS,
      exhausted: false,
    });
    expect(Object.isFrozen(state)).toBe(true);
  });

  it('rejects invalid tiers and invalid maxAttempts fail-closed', () => {
    expect(createRetryBudget({ tier: 'unlimited' })).toBeNull();
    expect(createRetryBudget({ tier: 42 })).toBeNull();
    expect(createRetryBudget({ tier: '__proto__' })).toBeNull();
    expect(createRetryBudget({ maxAttempts: -1 })).toBeNull();
    expect(createRetryBudget({ maxAttempts: Number.NaN })).toBeNull();
    expect(createRetryBudget({ maxAttempts: Number.POSITIVE_INFINITY })).toBeNull();
    expect(createRetryBudget({ maxAttempts: 1.5 })).toBeNull();
    expect(createRetryBudget({ tier: 'unbounded', maxAttempts: 3 })).toBeNull();
    expect(createRetryBudget({ tier: 'single-attempt', maxAttempts: 2 })).toBeNull();
  });

  it('uses the serializable zero sentinel for unbounded and fixes single-attempt at 1', () => {
    const unbounded = createRetryBudget({ tier: 'unbounded' });
    const single = createRetryBudget({ tier: 'single-attempt' });
    const bounded = createRetryBudget({ tier: 'bounded', maxAttempts: 5 });
    expect(unbounded?.maxAttempts).toBe(UNBOUNDED_RETRY_MAX_ATTEMPTS);
    expect(single?.maxAttempts).toBe(1);
    expect(bounded?.maxAttempts).toBe(5);
  });
});

describe('dispatched vs counted attempts', () => {
  it('increments dispatched without consuming counted budget', () => {
    const initial = createRetryBudget({ maxAttempts: 2 })!;
    let state = initial;
    for (let i = 0; i < 5; i += 1) state = recordRunDispatch(state);
    expect(state.attemptsDispatched).toBe(5);
    expect(state.attemptsCounted).toBe(0);
    expect(authorizeRetry(state)).toEqual({ allowed: true, reason: 'allowed', remaining: 2 });
  });

  it('exhausts the bounded gate on counted failures and fails closed afterwards', () => {
    const initial = createRetryBudget({ maxAttempts: 2 })!;
    const first = recordRunRetry(recordRunDispatch(initial));
    const second = recordRunRetry(recordRunDispatch(first));
    expect(first.attemptsCounted).toBe(1);
    expect(second.attemptsCounted).toBe(2);
    expect(authorizeRetry(second)).toEqual({ allowed: false, reason: 'budget-exhausted', remaining: 0 });
    expect(recordRunRetry(second).attemptsCounted).toBe(2);
    expect(recordRunRetry(second).exhausted).toBe(false);
  });

  it('single-attempt tier forbids retries regardless of dispatch count', () => {
    const single = recordRunDispatch(createRetryBudget({ tier: 'single-attempt' })!);
    expect(authorizeRetry(single)).toEqual({
      allowed: false,
      reason: 'single-attempt-forbidden',
      remaining: 0,
    });
  });

  it('explicit exhaustion stops even the unbounded tier', () => {
    const unbounded = createRetryBudget({ tier: 'unbounded' })!;
    expect(authorizeRetry(unbounded).allowed).toBe(true);
    expect(authorizeRetry(unbounded).remaining).toBe(Number.POSITIVE_INFINITY);
    const stopped = markRetryBudgetExhausted(unbounded);
    expect(stopped.exhausted).toBe(true);
    expect(authorizeRetry(stopped)).toEqual({
      allowed: false,
      reason: 'terminal-exhausted',
      remaining: 0,
    });
    expect(markRetryBudgetExhausted(stopped)).toBe(stopped);
  });
});

describe('progress-aware budget reset', () => {
  it('resets the counted window on a genuinely new progress token', () => {
    const initial = createRetryBudget({ maxAttempts: 2 })!;
    const counted = recordRunRetry(recordRunRetry(recordRunDispatch(initial)));
    expect(authorizeRetry(counted).allowed).toBe(false);
    const progressed = recordRunModelProgress(counted, 'turn-2');
    expect(progressed.attemptsCounted).toBe(0);
    expect(progressed.lastProgressToken).toBe('turn-2');
    // Dispatched is never erased by progress.
    expect(progressed.attemptsDispatched).toBe(counted.attemptsDispatched);
    expect(authorizeRetry(progressed)).toEqual({ allowed: true, reason: 'allowed', remaining: 2 });
  });

  it('supports a full retry cycle after each distinct progress token', () => {
    const initial = createRetryBudget({ maxAttempts: 2 })!;
    const firstCycle = recordRunRetry(recordRunRetry(recordRunDispatch(initial)));
    expect(authorizeRetry(firstCycle).allowed).toBe(false);
    const progressed = recordRunModelProgress(firstCycle, 'checkpoint-a');
    const dispatched = recordRunDispatch(recordRunDispatch(progressed));
    const secondCycle = recordRunRetry(recordRunRetry(dispatched));
    expect(secondCycle.attemptsCounted).toBe(2);
    expect(authorizeRetry(secondCycle)).toEqual({
      allowed: false,
      reason: 'budget-exhausted',
      remaining: 0,
    });
    const next = recordRunModelProgress(secondCycle, 'checkpoint-b');
    expect(next.attemptsCounted).toBe(0);
    expect(authorizeRetry(next)).toEqual({ allowed: true, reason: 'allowed', remaining: 2 });
    expect(next.attemptsDispatched).toBe(3);
  });

  it('ignores repeated, empty, non-string and prototype-unsafe progress tokens', () => {
    const counted = recordRunRetry(recordRunRetry(createRetryBudget({ maxAttempts: 2 })!));
    expect(recordRunModelProgress(counted, counted.lastProgressToken)).toBe(counted);
    expect(recordRunModelProgress(counted, '')).toBe(counted);
    expect(recordRunModelProgress(counted, null)).toBe(counted);
    expect(recordRunModelProgress(counted, 123)).toBe(counted);
    expect(recordRunModelProgress(counted, '__proto__')).toBe(counted);
    expect(recordRunModelProgress(counted, 'constructor')).toBe(counted);
    expect(recordRunModelProgress(counted, 'prototype')).toBe(counted);
  });

  it('refunds one counted attempt for a progress continuation', () => {
    const counted = recordRunRetry(recordRunRetry(createRetryBudget({ maxAttempts: 2 })!));
    const refunded = recordRunRetry(counted, 'progress_continuation');
    expect(refunded.attemptsCounted).toBe(1);
    expect(authorizeRetry(refunded)).toEqual({ allowed: true, reason: 'allowed', remaining: 1 });
    const floor = recordRunRetry(createRetryBudget({ maxAttempts: 1 })!, 'progress_continuation');
    expect(floor.attemptsCounted).toBe(0);
  });

  it('does not count failures in the unbounded tier', () => {
    const unbounded = createRetryBudget({ tier: 'unbounded' })!;
    const after = recordRunRetry(unbounded);
    expect(after.attemptsCounted).toBe(0);
    expect(authorizeRetry(after).allowed).toBe(true);
  });
});

describe('backoff curve independence and input safety', () => {
  it('loosening the budget tier never changes the backoff curve', () => {
    const facts = { attempt: 2, jitter: 0 };
    const boundedDelay = nextRetryDelayMs(facts);
    const singleDelay = nextRetryDelayMs(facts);
    const unboundedDelay = nextRetryDelayMs(facts);
    expect(boundedDelay).toBe(unboundedDelay);
    expect(singleDelay).toBe(unboundedDelay);
    expect(boundedDelay).toBe(RETRY_BACKOFF_DEFAULTS.baseMs * RETRY_BACKOFF_DEFAULTS.factor ** 2);
  });

  it('computes exponential backoff with Retry-After cap, jitter and upper bound', () => {
    expect(nextRetryDelayMs({ attempt: 0, jitter: 0 })).toBe(1000);
    expect(nextRetryDelayMs({ attempt: 1, jitter: 0.5, jitterRatio: 0.25 })).toBe(1750);
    expect(nextRetryDelayMs({ attempt: 40, jitter: 0 })).toBe(RETRY_BACKOFF_DEFAULTS.maxDelayMs);
    expect(nextRetryDelayMs({ attempt: 0, retryAfterMs: 1200, jitter: 0 })).toBe(1200);
    expect(nextRetryDelayMs({ attempt: 0, retryAfterMs: 99_999, jitter: 0 })).toBe(RETRY_BACKOFF_DEFAULTS.maxDelayMs);
    expect(nextRetryDelayMs({ attempt: 0, retryAfterMs: -5, jitter: 0 })).toBe(1000);
    expect(nextRetryDelayMs({ attempt: 0, retryAfterMs: 400, jitter: 0 })).toBe(400);
  });

  it('falls back safely on invalid backoff facts', () => {
    expect(nextRetryDelayMs({ attempt: -3, jitter: 0 })).toBe(RETRY_BACKOFF_DEFAULTS.baseMs);
    expect(nextRetryDelayMs({ attempt: Number.NaN, jitter: 0 })).toBe(RETRY_BACKOFF_DEFAULTS.baseMs);
    expect(nextRetryDelayMs({ attempt: 1, baseMs: 0, factor: 0, maxDelayMs: -1, jitterRatio: -1 }))
      .toBe(RETRY_BACKOFF_DEFAULTS.baseMs * RETRY_BACKOFF_DEFAULTS.factor);
  });

  it('rejects malformed, mismatched or prototype-tainted states fail-closed', () => {
    expect(isValidRetryBudgetState(null)).toBe(false);
    expect(isValidRetryBudgetState({})).toBe(false);
    expect(isValidRetryBudgetState({ ...createRetryBudget()!, attemptsCounted: -1 })).toBe(false);
    expect(isValidRetryBudgetState({ ...createRetryBudget()!, lastProgressToken: 123 })).toBe(false);
    expect(isValidRetryBudgetState({ ...createRetryBudget()!, tier: 'unbounded', maxAttempts: 3 }))
      .toBe(false);
    expect(authorizeRetry(null as never)).toEqual({
      allowed: false,
      reason: 'invalid-state',
      remaining: 0,
    });
    expect(retryBudgetSummary(null as never)).toBeNull();
    expect(recordRunDispatch(null as never)).toBeNull();
  });

  it('summarizes dispatched, counted and remaining attempts', () => {
    const state = recordRunRetry(recordRunDispatch(createRetryBudget({ maxAttempts: 3 })!));
    expect(retryBudgetSummary(state)).toEqual({
      tier: 'bounded',
      attemptsDispatched: 1,
      attemptsCounted: 1,
      remaining: 2,
      exhausted: false,
    });
  });
});
