import { describe, it, expect } from 'vitest';
import {
  STALL_WATCHDOG_DEFAULTS,
  armStallWatchdog,
  createStallWatchdog,
  disarmStallWatchdog,
  evaluateStallWatchdog,
  nextStallCheckDelayMs,
  noteStallProgress,
  sanitizeStallThresholds,
  stopStallWatchdog,
} from './stall-watchdog';

const THRESHOLDS = { idleMs: 1000, timeoutMs: 5000 };

describe('sanitizeStallThresholds / createStallWatchdog', () => {
  it('rejects invalid or inverted thresholds fail-closed', () => {
    expect(sanitizeStallThresholds({ idleMs: 1000, timeoutMs: 500 })).toBeNull();
    expect(sanitizeStallThresholds({ idleMs: 0, timeoutMs: 5000 })).toBeNull();
    expect(sanitizeStallThresholds({ idleMs: Number.NaN, timeoutMs: 5000 })).toBeNull();
    expect(sanitizeStallThresholds({ idleMs: 1000, timeoutMs: Number.POSITIVE_INFINITY })).toBeNull();
    expect(sanitizeStallThresholds(THRESHOLDS)).toEqual(THRESHOLDS);
  });

  it('starts idle with frozen state and documented defaults', () => {
    const s = createStallWatchdog();
    expect(Object.isFrozen(s)).toBe(true);
    expect(s.status).toBe('idle');
    expect(s.idleMs).toBe(STALL_WATCHDOG_DEFAULTS.idleMs);
    expect(s.timeoutMs).toBe(STALL_WATCHDOG_DEFAULTS.timeoutMs);
    expect(evaluateStallWatchdog(s, 10_000).kind).toBe('idle');
  });
});

describe('arm / touch / disarm / stop lifecycle', () => {
  it('arms a new execution and grades idle warning vs real stall', () => {
    const armed = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 0);
    expect(armed.status).toBe('armed');
    expect(armed.lastProgressAt).toBe(0);
    expect(evaluateStallWatchdog(armed, 999)).toMatchObject({ kind: 'active', isRealStall: false });
    expect(evaluateStallWatchdog(armed, 1000)).toMatchObject({ kind: 'idle-warning', elapsedMs: 1000, isRealStall: false });
    expect(evaluateStallWatchdog(armed, 4999)).toMatchObject({ kind: 'idle-warning', isRealStall: false });
    expect(evaluateStallWatchdog(armed, 5000)).toMatchObject({ kind: 'stalled', elapsedMs: 5000, isRealStall: true });
  });

  it('touch resets progress clock and returns a new frozen state', () => {
    const armed = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 0);
    const touched = noteStallProgress(armed, { executionId: 'exec-1', atMs: 3000 });
    expect(touched).not.toBe(armed);
    expect(Object.isFrozen(touched)).toBe(true);
    expect(touched.lastProgressAt).toBe(3000);
    expect(evaluateStallWatchdog(touched, 3999).kind).toBe('active');
    expect(evaluateStallWatchdog(touched, 4000).kind).toBe('idle-warning');
    expect(evaluateStallWatchdog(touched, 8000).kind).toBe('stalled');
  });

  it('disarm suppresses verdict, stop is terminal and cannot be re-armed', () => {
    const armed = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 0);
    const disarmed = disarmStallWatchdog(armed);
    expect(disarmed.status).toBe('idle');
    expect(evaluateStallWatchdog(disarmed, 999_999).kind).toBe('idle');
    const stopped = stopStallWatchdog(armed);
    expect(stopped.status).toBe('stopped');
    expect(evaluateStallWatchdog(stopped, 999_999)).toMatchObject({ kind: 'stopped', isRealStall: false });
    expect(armStallWatchdog(stopped, 'exec-2', 1_000_000)).toBe(stopped);
    expect(noteStallProgress(stopped, { executionId: 'exec-1', atMs: 1_000_000 })).toBe(stopped);
  });

  it('re-arming a different execution resets progress and approval state', () => {
    let s = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 0);
    s = noteStallProgress(s, { executionId: 'exec-1', atMs: 100, kind: 'approval-wait', approvalId: 'ap-1' });
    expect(s.waitingForApproval).toBe(true);
    const next = armStallWatchdog(s, 'exec-2', 1000);
    expect(next.executionId).toBe('exec-2');
    expect(next.lastProgressAt).toBe(1000);
    expect(next.waitingForApproval).toBe(false);
  });
});

describe('executionId isolation and approval exemption', () => {
  it('ignores late events from an older executionId', () => {
    let s = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 0);
    s = armStallWatchdog(s, 'exec-2', 500);
    const contaminated = noteStallProgress(s, { executionId: 'exec-1', atMs: 900 });
    expect(contaminated).toBe(s);
    expect(contaminated.lastProgressAt).toBe(500);
    expect(evaluateStallWatchdog(contaminated, 6000).kind).toBe('stalled');
  });

  it('ignores late approval-wait events from an older executionId', () => {
    let s = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 0);
    s = armStallWatchdog(s, 'exec-2', 500);
    const contaminated = noteStallProgress(s, {
      executionId: 'exec-1',
      atMs: 900,
      kind: 'approval-wait',
      approvalId: 'ap-old',
    });
    expect(contaminated).toBe(s);
    expect(contaminated.waitingForApproval).toBe(false);
    expect(evaluateStallWatchdog(contaminated, 6000).kind).toBe('stalled');
  });

  it('approval-wait does not count as progress nor as a real stall', () => {
    let s = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 0);
    s = noteStallProgress(s, { executionId: 'exec-1', atMs: 100, kind: 'approval-wait', approvalId: 'ap-1' });
    expect(s.lastProgressAt).toBe(0);
    expect(s.waitingForApproval).toBe(true);
    for (const now of [1500, 6000, 60_000]) {
      expect(evaluateStallWatchdog(s, now)).toMatchObject({ kind: 'waiting-approval', isRealStall: false });
    }
  });

  it('multiple pending approvals keep waiting-approval verdict far beyond timeout', () => {
    let s = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 0);
    s = noteStallProgress(s, { executionId: 'exec-1', atMs: 100, kind: 'approval-wait', approvalId: 'ap-a' });
    s = noteStallProgress(s, { executionId: 'exec-1', atMs: 200, kind: 'approval-wait', approvalId: 'ap-b' });
    expect(s.lastProgressAt).toBe(0);
    const verdict = evaluateStallWatchdog(s, 999_999);
    expect(verdict.kind).toBe('waiting-approval');
    expect(verdict.isRealStall).toBe(false);
  });

  it('approval-resume clears exemption and restarts progress clock', () => {
    let s = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 0);
    s = noteStallProgress(s, { executionId: 'exec-1', atMs: 100, kind: 'approval-wait', approvalId: 'ap-1' });
    s = noteStallProgress(s, { executionId: 'exec-1', atMs: 4000, kind: 'approval-resume' });
    expect(s.waitingForApproval).toBe(false);
    expect(s.lastProgressAt).toBe(4000);
    expect(evaluateStallWatchdog(s, 4999).kind).toBe('active');
    expect(evaluateStallWatchdog(s, 9000).kind).toBe('stalled');
  });

  it('caps pending approval ids while preserving total count', () => {
    let s = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 0);
    for (let i = 0; i < 9; i += 1) {
      s = noteStallProgress(s, { executionId: 'exec-1', atMs: 100 + i, kind: 'approval-wait', approvalId: 'ap-' + i });
    }
    expect(s.pendingApprovalIds.length).toBe(STALL_WATCHDOG_DEFAULTS.maxPendingApprovalIds);
    expect(s.pendingApprovalCount).toBe(9);
  });

  it('ignores out-of-order timestamps and non-finite events', () => {
    const armed = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 1000);
    expect(noteStallProgress(armed, { executionId: 'exec-1', atMs: 900 })).toBe(armed);
    expect(noteStallProgress(armed, { executionId: 'exec-1', atMs: Number.NaN })).toBe(armed);
  });
});

describe('nextStallCheckDelayMs', () => {
  it('schedules bounded segmented waits with no real timers', () => {
    const armed = armStallWatchdog(createStallWatchdog(THRESHOLDS), 'exec-1', 0);
    expect(nextStallCheckDelayMs(armed, 0)).toBe(1000);
    expect(nextStallCheckDelayMs(armed, 999)).toBe(250);
    expect(nextStallCheckDelayMs(armed, 2000)).toBe(250);
    expect(nextStallCheckDelayMs(armed, 0, 400)).toBe(400);
    expect(nextStallCheckDelayMs(createStallWatchdog(THRESHOLDS), 0)).toBeNull();
    expect(nextStallCheckDelayMs(stopStallWatchdog(armed), 0)).toBeNull();
  });
});
