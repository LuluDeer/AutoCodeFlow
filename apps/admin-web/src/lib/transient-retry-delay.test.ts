import { describe, expect, it } from 'vitest';
import {
  classifyTransientStatus,
  computeExponentialDelayMs,
  nextTransientRetryDelay,
  parseRetryAfterMs,
  TRANSIENT_RETRY_DEFAULTS,
} from './transient-retry-delay';

describe('classifyTransientStatus', () => {
  it('separates rate-limit, unavailable, server-error and timeout', () => {
    expect(classifyTransientStatus(429)).toBe('rate-limit');
    expect(classifyTransientStatus(503)).toBe('unavailable');
    expect(classifyTransientStatus(500)).toBe('server-error');
    expect(classifyTransientStatus(502)).toBe('server-error');
    expect(classifyTransientStatus(504)).toBe('server-error');
    expect(classifyTransientStatus(408)).toBe('timeout');
  });

  it('rejects non-transient 4xx and unknown status', () => {
    expect(classifyTransientStatus(400)).toBe('non-transient');
    expect(classifyTransientStatus(401)).toBe('non-transient');
    expect(classifyTransientStatus(404)).toBe('non-transient');
    expect(classifyTransientStatus(null)).toBe('unknown');
    expect(classifyTransientStatus(undefined)).toBe('unknown');
    expect(classifyTransientStatus(Number.NaN)).toBe('unknown');
  });
});

describe('parseRetryAfterMs', () => {
  const now = Date.parse('2026-12-30T12:00:00.000Z');

  it('parses numeric seconds and HTTP-date', () => {
    expect(parseRetryAfterMs('7', now)).toBe(7000);
    expect(parseRetryAfterMs(' 0.5 ', now)).toBe(500);
    expect(parseRetryAfterMs('0', now)).toBe(0);
    expect(parseRetryAfterMs('Wed, 30 Dec 2026 12:00:12 GMT', now)).toBe(12_000);
  });

  it('returns null for negative, invalid or past values', () => {
    expect(parseRetryAfterMs('-5', now)).toBeNull();
    expect(parseRetryAfterMs('garbage', now)).toBeNull();
    expect(parseRetryAfterMs('', now)).toBeNull();
    expect(parseRetryAfterMs(null, now)).toBeNull();
    expect(parseRetryAfterMs('Wed, 30 Dec 2026 11:59:00 GMT', now)).toBeNull();
  });
});

describe('computeExponentialDelayMs', () => {
  it('grows exponentially with bounded jitter', () => {
    const opts = { baseMs: 1000, factor: 2, maxDelayMs: 10_000, jitterRatio: 0.25 };
    expect(computeExponentialDelayMs(0, opts, 0.5)).toBe(1000);
    expect(computeExponentialDelayMs(1, opts, 0.5)).toBe(2000);
    expect(computeExponentialDelayMs(2, opts, 0)).toBe(3000);
    expect(computeExponentialDelayMs(2, opts, 1)).toBe(5000);
    expect(computeExponentialDelayMs(20, opts, 1)).toBe(10_000);
  });

  it('does not overflow for very large attempt indices', () => {
    expect(Number.isFinite(computeExponentialDelayMs(1000))).toBe(true);
    expect(computeExponentialDelayMs(1000)).toBeLessThanOrEqual(TRANSIENT_RETRY_DEFAULTS.maxDelayMs);
  });
});

describe('nextTransientRetryDelay', () => {
  it('prioritizes Retry-After and honors the per-attempt cap', () => {
    const now = 1_700_000_000_000;
    expect(nextTransientRetryDelay({ status: 429, retryAfter: '9', now }, 0)).toMatchObject({
      retryable: true, delayMs: 9000, source: 'retry-after',
    });
    expect(nextTransientRetryDelay({ status: 503, retryAfter: '120', now }, 0)).toMatchObject({
      retryable: true, delayMs: TRANSIENT_RETRY_DEFAULTS.maxDelayMs, source: 'retry-after',
    });
  });

  it('uses exponential backoff for 429/503/general 5xx and 408', () => {
    for (const status of [429, 503, 500, 504, 408]) {
      const decision = nextTransientRetryDelay({ status, jitter: 0.5 }, 1);
      expect(decision.retryable).toBe(true);
      expect(decision.source).toBe('exponential');
      expect(decision.delayMs).toBe(2000);
    }
  });

  it('falls back to exponential delay for invalid or negative Retry-After', () => {
    for (const retryAfter of ['-10', 'not-a-date', '']) {
      expect(nextTransientRetryDelay({ status: 429, retryAfter, jitter: 0.5 }, 0)).toMatchObject({
        source: 'exponential', delayMs: 1000,
      });
    }
  });

  it('stops on non-transient and unknown statuses', () => {
    expect(nextTransientRetryDelay({ status: 400 }, 0)).toMatchObject({
      retryable: false, delayMs: null, source: 'stop-non-transient',
    });
    expect(nextTransientRetryDelay({}, 0)).toMatchObject({
      retryable: false, delayMs: null, source: 'stop-non-transient',
    });
  });

  it('stops when the total budget is exhausted', () => {
    expect(nextTransientRetryDelay({ status: 503, elapsedMs: 120_000, retryAfter: '1' }, 0)).toMatchObject({
      retryable: true, delayMs: null, source: 'stop-budget',
    });
    expect(nextTransientRetryDelay({ status: 503, elapsedMs: 130_000 }, 0)).toMatchObject({
      retryable: true, delayMs: null, source: 'stop-budget',
    });
  });

  it('clamps the delay to the remaining total budget', () => {
    expect(nextTransientRetryDelay({ status: 503, elapsedMs: 119_000, retryAfter: '30' }, 0)).toMatchObject({
      retryable: true, delayMs: 1000, source: 'retry-after',
    });
    expect(nextTransientRetryDelay({ status: 503, elapsedMs: 119_950, jitter: 0.5 }, 0)).toMatchObject({
      retryable: true, delayMs: 50, source: 'exponential',
    });
  });
});
