import { describe, expect, it } from 'vitest';
import {
  captureTerminalSnapshot,
  createTerminalSnapshotStore,
  isTerminalSnapshotStatus,
  TERMINAL_SNAPSHOT_RETENTION_MS,
  terminalSnapshotRemainingMs,
} from './terminal-snapshot';

function controllableClock(startMs = 1000) {
  let now = startMs;
  return {
    now: () => now,
    advance: (ms: number) => { now += ms; },
  };
}

describe('terminal snapshot model (R112-Z1)', () => {
  it('classifies task, execution and agent terminal statuses', () => {
    for (const status of ['succeeded', 'completed', 'success', 'failed', 'error',
      'cancelled', 'timeout', 'killed', 'aborted', 'budget_exceeded', 'timed_out']) {
      expect(isTerminalSnapshotStatus(status)).toBe(true);
      expect(isTerminalSnapshotStatus(status.toUpperCase())).toBe(true);
    }
    for (const status of ['pending', 'running', 'active', 'paused', 'waiting_input',
      'unknown', '', 'not-a-status', '__proto__']) {
      expect(isTerminalSnapshotStatus(status)).toBe(false);
    }
    expect(isTerminalSnapshotStatus(null)).toBe(false);
  });

  it('captures an immutable terminal snapshot and refuses non-terminal or empty id', () => {
    const snap = captureTerminalSnapshot({ executionId: 's1', status: 'succeeded', label: 'step #3', atMs: 1000 });
    expect(snap).toEqual({ executionId: 's1', status: 'succeeded', label: 'step #3', capturedAtMs: 1000 });
    expect(Object.isFrozen(snap)).toBe(true);
    expect(captureTerminalSnapshot({ executionId: '', status: 'succeeded', label: 'x' })).toBeNull();
    expect(captureTerminalSnapshot({ executionId: 's1', status: 'running', label: 'x' })).toBeNull();
    expect(captureTerminalSnapshot({ executionId: 's1', status: 'unknown', label: 'x' })).toBeNull();
  });

  it('keeps snapshot visible for 4s with a controllable clock and expires at 4000ms', () => {
    const clock = controllableClock();
    const store = createTerminalSnapshotStore({ now: clock.now });
    const first = store.observe({ executionId: 's1', status: 'failed', label: 'step #7', atMs: 1000 });
    expect(first.snapshot?.label).toBe('step #7');
    expect(first.remainingMs).toBe(TERMINAL_SNAPSHOT_RETENTION_MS);
    clock.advance(3999);
    expect(store.state().snapshot?.label).toBe('step #7');
    expect(store.state().remainingMs).toBe(1);
    clock.advance(1);
    expect(store.state()).toEqual({ snapshot: null, remainingMs: 0 });
  });

  it('computes remaining ms purely from capturedAtMs and retention', () => {
    const snap = captureTerminalSnapshot({ executionId: 's1', status: 'completed', label: 'ok', atMs: 1000 });
    expect(terminalSnapshotRemainingMs(snap, 2500, 4000)).toBe(2500);
    expect(terminalSnapshotRemainingMs(snap, 5000, 4000)).toBe(0);
    expect(terminalSnapshotRemainingMs(null, 1000, 4000)).toBe(0);
  });

  it('does not overwrite the first terminal snapshot on later terminal polls', () => {
    const clock = controllableClock();
    const store = createTerminalSnapshotStore({ now: clock.now });
    store.observe({ executionId: 's1', status: 'succeeded', label: 'step #9', atMs: 1000 });
    clock.advance(1000);
    const second = store.observe({ executionId: 's1', status: 'succeeded', label: 'step #10', atMs: 2000 });
    expect(second.snapshot?.label).toBe('step #9');
    expect(second.snapshot?.capturedAtMs).toBe(1000);
    expect(second.remainingMs).toBe(3000);
  });

  it('clears immediately on a new non-terminal operation', () => {
    const clock = controllableClock();
    const store = createTerminalSnapshotStore({ now: clock.now });
    store.observe({ executionId: 's1', status: 'succeeded', label: 'step #9', atMs: 1000 });
    expect(store.observe({ executionId: 's1', status: 'running', label: 'step #10', atMs: 1500 }))
      .toEqual({ snapshot: null, remainingMs: 0 });
    expect(store.state()).toEqual({ snapshot: null, remainingMs: 0 });
  });

  it('clears on unknown status (fail-closed) and on clear()', () => {
    const clock = controllableClock();
    const store = createTerminalSnapshotStore({ now: clock.now });
    store.observe({ executionId: 's1', status: 'failed', label: 'step #9', atMs: 1000 });
    expect(store.observe({ executionId: 's1', status: 'unknown', label: '?', atMs: 1200 }).snapshot).toBeNull();
    store.observe({ executionId: 's1', status: 'failed', label: 'step #9', atMs: 1300 });
    store.clear();
    expect(store.state()).toEqual({ snapshot: null, remainingMs: 0 });
  });

  it('replaces the snapshot when executionId changes', () => {
    const clock = controllableClock();
    const store = createTerminalSnapshotStore({ now: clock.now });
    store.observe({ executionId: 's1', status: 'succeeded', label: 'old', atMs: 1000 });
    const next = store.observe({ executionId: 's2', status: 'failed', label: 'new', atMs: 1500 });
    expect(next.snapshot?.executionId).toBe('s2');
    expect(next.snapshot?.label).toBe('new');
    expect(next.remainingMs).toBe(TERMINAL_SNAPSHOT_RETENTION_MS);
  });

  it('respects a custom retention window and invalid retention falls back to 4s', () => {
    const clock = controllableClock();
    const store = createTerminalSnapshotStore({ now: clock.now, retentionMs: 1000 });
    store.observe({ executionId: 's1', status: 'succeeded', label: 'ok', atMs: 1000 });
    clock.advance(999);
    expect(store.state().snapshot?.label).toBe('ok');
    clock.advance(1);
    expect(store.state().snapshot).toBeNull();
    expect(createTerminalSnapshotStore({ retentionMs: -1 }).retentionMs).toBe(TERMINAL_SNAPSHOT_RETENTION_MS);
  });
});