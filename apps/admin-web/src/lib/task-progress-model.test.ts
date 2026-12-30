import { describe, expect, it } from 'vitest';
import {
  clampTaskProgress,
  formatProgress,
  isTerminalProgressStatus,
  progressBreakdown,
  softDisplayProgressForSubtask,
} from './task-progress-model';

describe('clampTaskProgress', () => {
  it('clamps numbers into [0,100] as integers', () => {
    expect(clampTaskProgress(42.7)).toBe(42);
    expect(clampTaskProgress(-5)).toBe(0);
    expect(clampTaskProgress(180)).toBe(100);
    expect(clampTaskProgress(0)).toBe(0);
  });

  it('accepts numeric strings and falls back on invalid input', () => {
    expect(clampTaskProgress('88.9')).toBe(88);
    expect(clampTaskProgress('  ')).toBe(0);
    expect(clampTaskProgress(NaN, 25)).toBe(25);
    expect(clampTaskProgress(Infinity, 30)).toBe(30);
    expect(clampTaskProgress(null, 12)).toBe(12);
    expect(clampTaskProgress({}, 7)).toBe(7);
    expect(clampTaskProgress(undefined, 99)).toBe(99);
  });
});

describe('softDisplayProgressForSubtask', () => {
  it('returns 100 for terminal success without writing back into stored', () => {
    const input = Object.freeze({ stored: 64, status: 'completed', now: 1_000 });
    const result = softDisplayProgressForSubtask(input);
    expect(result).toEqual({ stored: 64, display: 100, reason: 'terminal-success' });
    expect(input.stored).toBe(64);
  });

  it('preserves stored progress for failed, cancelled and error terminal states', () => {
    for (const status of ['failed', 'cancelled', 'error']) {
      expect(softDisplayProgressForSubtask({ stored: 73, status, now: 999_999 })).toEqual({
        stored: 73,
        display: 73,
        reason: 'terminal-preserved',
      });
    }
  });

  it('does not climb for queued, paused or unknown statuses', () => {
    for (const status of ['queued', 'paused', 'waiting_confirmation', 'mystery']) {
      const result = softDisplayProgressForSubtask({
        stored: 40,
        status,
        startedAt: 0,
        now: 600_000,
      });
      expect(result.display).toBe(40);
      expect(result.reason).toBe('non-executing');
    }
  });

  it('approaches the soft cap monotonically for executing statuses', () => {
    const base = { stored: 20, status: 'running', startedAt: 1_000 };
    const t1 = softDisplayProgressForSubtask({ ...base, now: 10_000 });
    const t2 = softDisplayProgressForSubtask({ ...base, now: 60_000 });
    const t3 = softDisplayProgressForSubtask({ ...base, now: 3_600_000 });
    expect(t1.display).toBeGreaterThan(20);
    expect(t2.display).toBeGreaterThan(t1.display);
    expect(t3.display).toBeGreaterThan(t2.display);
    expect(t3.display).toBeLessThan(100);
    expect(t3.display).toBeLessThanOrEqual(99);
    expect([t1.stored, t2.stored, t3.stored]).toEqual([20, 20, 20]);
  });

  it('never promotes display into stored and never regresses when stored exceeds soft cap', () => {
    const first = softDisplayProgressForSubtask({
      stored: 10,
      status: 'executing',
      startedAt: 0,
      now: 120_000,
    });
    expect(first.stored).toBe(10);
    expect(first.display).toBeGreaterThan(10);
    const second = softDisplayProgressForSubtask({
      stored: first.display,
      status: 'executing',
      startedAt: 0,
      now: 120_000,
    });
    // Stored progress is canonical integer-clamped; display is never written back as-is.
    expect(second.stored).toBe(Math.trunc(first.display));
    expect(second.stored).toBeLessThan(first.display);
    const high = softDisplayProgressForSubtask({
      stored: 98,
      status: 'active',
      startedAt: 0,
      softCap: 90,
      now: 1_000_000,
    });
    expect(high.display).toBe(98);
  });

  it('uses startedAt -> updatedAt -> createdAt anchor priority and ignores invalid timestamps', () => {
    const base = { stored: 30, status: 'in_progress', now: 121_000 };
    const byStarted = softDisplayProgressForSubtask({ ...base, startedAt: 1_000, updatedAt: 60_000, createdAt: 0 });
    const byUpdated = softDisplayProgressForSubtask({ ...base, startedAt: 'bad', updatedAt: 1_000, createdAt: 0 });
    const byCreated = softDisplayProgressForSubtask({ ...base, startedAt: null, updatedAt: 'nope', createdAt: 1_000 });
    expect(byStarted.display).toBeCloseTo(byUpdated.display, 10);
    expect(byUpdated.display).toBeCloseTo(byCreated.display, 10);
    const noAnchor = softDisplayProgressForSubtask({ ...base, startedAt: null, updatedAt: 'bad', createdAt: undefined });
    expect(noAnchor.display).toBe(30);
  });

  it('fail-closes on invalid stored progress', () => {
    for (const stored of [NaN, Infinity, {}, null, undefined, 'abc']) {
      expect(softDisplayProgressForSubtask({ stored, status: 'completed' })).toEqual({
        stored: 0,
        display: 0,
        reason: 'invalid-input',
      });
    }
  });
});

describe('formatProgress', () => {
  it('caps incomplete numeric values strictly below 100 at chosen precision', () => {
    expect(formatProgress(100)).toBe('99.9%');
    expect(formatProgress(99.96, 1)).toBe('99.9%');
    expect(formatProgress(99.99, 0)).toBe('99%');
    expect(formatProgress(42.25, 1)).toBe('42.3%');
    expect(formatProgress(NaN)).toBe('0%');
  });

  it('shows 100% only for terminal success results', () => {
    expect(formatProgress({ stored: 64, display: 100, reason: 'terminal-success' })).toBe('100.0%');
    expect(formatProgress({ stored: 100, display: 100, reason: 'terminal-preserved' })).toBe('99.9%');
    expect(formatProgress({ stored: 10, display: 99.999, reason: 'executing-ramp' })).toBe('99.9%');
  });
});

describe('progressBreakdown', () => {
  it('returns zeroed segments for empty or invalid input', () => {
    for (const items of [[], null, undefined, 42]) {
      const result = progressBreakdown(items as never);
      expect(result.total).toBe(0);
      expect(result.segments.map((s) => [s.key, s.count, s.ratio])).toEqual([
        ['done', 0, 0],
        ['active', 0, 0],
        ['pending', 0, 0],
        ['blocked', 0, 0],
      ]);
    }
  });

  it('summarizes done/active/pending/blocked with ratios summing to 1', () => {
    const result = progressBreakdown([
      'completed',
      { status: 'running' },
      { status: 'queued' },
      { status: 'failed' },
      { status: 'running' },
      { status: 'unknown' },
      { status: 123 },
    ]);
    expect(result.total).toBe(6);
    expect(result.segments.map((s) => [s.key, s.count])).toEqual([
      ['done', 1],
      ['active', 2],
      ['pending', 2],
      ['blocked', 1],
    ]);
    expect(result.segments.reduce((sum, s) => sum + s.ratio, 0)).toBeCloseTo(1, 10);
  });
});

describe('isTerminalProgressStatus', () => {
  it('recognizes terminal statuses case-insensitively and rejects non-terminal', () => {
    expect(isTerminalProgressStatus('Completed')).toBe(true);
    expect(isTerminalProgressStatus('failed')).toBe(true);
    expect(isTerminalProgressStatus('running')).toBe(false);
    expect(isTerminalProgressStatus('')).toBe(false);
  });
});