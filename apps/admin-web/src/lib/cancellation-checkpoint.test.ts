import { describe, expect, it, vi } from 'vitest';
import {
  CANCELLATION_DEFAULTS,
  canSpawnAfterCancellation,
  cancelledNodeIds,
  createCancellationGraph,
  getCancellationNode,
  nextCancellationCheckDelayMs,
  normalizeCancellationReason,
  requestCancellation,
  runCancellationCheckpoint,
  sanitizeCheckpointIntervalMs,
  shouldRunCancellationCheck,
} from './cancellation-checkpoint';

const SPECS = [
  { id: 'task-1', kind: 'root' as const },
  { id: 'sub-1', kind: 'subtask' as const, parentId: 'task-1' },
  { id: 'worker-1', kind: 'worker' as const, parentId: 'sub-1' },
  { id: 'monitor-1', kind: 'monitor' as const, parentId: 'task-1' },
  { id: 'done-1', kind: 'subtask' as const, parentId: 'task-1', status: 'terminal' as const },
];

function freshGraph(intervalMs = 1_000) {
  const graph = createCancellationGraph({ taskId: 'task-1', nodeSpecs: SPECS, intervalMs });
  expect(graph).not.toBeNull();
  return graph!;
}

describe('cancellation checkpoint graph validation', () => {
  it('freezes state and rejects duplicate ids, missing root, cycles and dangling parents', () => {
    const valid = freshGraph();
    expect(Object.isFrozen(valid)).toBe(true);
    expect(Object.isFrozen(valid.nodes)).toBe(true);
    expect(Object.isFrozen(valid.nodes[0])).toBe(true);
    expect(createCancellationGraph({ taskId: 'task-1', nodeSpecs: [] })).toBeNull();
    expect(createCancellationGraph({
      taskId: 'task-1',
      nodeSpecs: [SPECS[0], SPECS[0]],
    })).toBeNull();
    expect(createCancellationGraph({
      taskId: 'task-1',
      nodeSpecs: [SPECS[1], SPECS[2]],
    })).toBeNull();
    expect(createCancellationGraph({
      taskId: 'task-1',
      nodeSpecs: [
        SPECS[0],
        { id: 'a', kind: 'subtask', parentId: 'b' },
        { id: 'b', kind: 'subtask', parentId: 'a' },
      ],
    })).toBeNull();
    expect(createCancellationGraph({
      taskId: 'task-1',
      nodeSpecs: [SPECS[0], { id: 'orphan', kind: 'subtask', parentId: 'missing' }],
    })).toBeNull();
    expect(sanitizeCheckpointIntervalMs(0)).toBeNull();
    expect(sanitizeCheckpointIntervalMs(Number.POSITIVE_INFINITY)).toBeNull();
    expect(sanitizeCheckpointIntervalMs(2_500)).toBe(2_500);
    expect(CANCELLATION_DEFAULTS.intervalMs).toBe(5_000);
  });

  it('normalizes cancellation reason safely and caps length', () => {
    expect(normalizeCancellationReason('user\u0000 stopped\n now', 50)).toBe('user stopped now');
    expect(normalizeCancellationReason('x'.repeat(300), 20)).toHaveLength(20);
    expect(normalizeCancellationReason('   ')).toBe('');
    expect(normalizeCancellationReason(null)).toBe('');
  });
});

describe('periodic cancellation checkpoint', () => {
  it('throttles checks by interval, allows force, and computes controllable delay', () => {
    let state = requestCancellation(freshGraph(1_000), { eventId: 'evt-1', atMs: 100 })!;
    expect(state.cancelRequested).toBe(true);
    expect(state.cancelEvent?.reason).toBe('');
    expect(state.lastCheckAtMs).toBe(100);
    expect(shouldRunCancellationCheck(state, 1_099)).toBe(false);
    expect(nextCancellationCheckDelayMs(state, 1_099)).toBe(1);
    expect(runCancellationCheckpoint(state, 1_099).checked).toBe(false);
    expect(shouldRunCancellationCheck(state, 1_100)).toBe(true);
    expect(nextCancellationCheckDelayMs(state, 1_100)).toBe(0);
    const beforeForce = runCancellationCheckpoint(state, 200, true);
    expect(beforeForce.checked).toBe(true);
    state = beforeForce.state;
    expect(state.lastCheckAtMs).toBe(200);
    expect(state.checkCount).toBe(1);
    expect(state.cancelAppliedAtMs).toBe(200);
    expect(shouldRunCancellationCheck(state, 100_000, true)).toBe(false);
    expect(nextCancellationCheckDelayMs(state, 100_000)).toBe(0);
  });

  it('cascades cancellation to subtasks, workers and supervisor monitor, stopping new spawns', () => {
    let state = requestCancellation(freshGraph(1_000), {
      eventId: 'evt-cascade',
      atMs: 10,
      cancelledBy: 'alice',
      reason: 'user cancelled\u0000 run',
    })!;
    expect(canSpawnAfterCancellation(state, 'monitor')).toBe(false);
    expect(canSpawnAfterCancellation(state, 'subtask')).toBe(false);
    const result = runCancellationCheckpoint(state, 1_010);
    expect(result.due).toBe(true);
    expect(result.spawnBlocked).toBe(true);
    expect(result.propagatedIds).toEqual(['task-1', 'sub-1', 'worker-1', 'monitor-1']);
    state = result.state;
    expect(cancelledNodeIds(state)).toEqual(['task-1', 'sub-1', 'worker-1', 'monitor-1']);
    const monitor = getCancellationNode(state, 'monitor-1');
    expect(monitor?.status).toBe('cancelled');
    expect(monitor?.cancelledAtMs).toBe(1_010);
    expect(monitor?.cancelReason).toBe('user cancelled run');
    expect(state.cancelEvent?.cancelledBy).toBe('alice');
    expect(getCancellationNode(state, 'done-1')?.status).toBe('terminal');
    expect(getCancellationNode(state, 'done-1')?.cancelledAtMs).toBeNull();
  });

  it('never regresses terminal nodes even when explicitly listed in the cancel event', () => {
    const state = requestCancellation(freshGraph(500), {
      eventId: 'evt-terminal',
      atMs: 0,
      subtaskIds: ['done-1', 'sub-1'],
      monitorId: 'monitor-1',
      reason: 'stop',
    })!;
    const result = runCancellationCheckpoint(state, 500);
    expect(result.propagatedIds).not.toContain('done-1');
    expect(getCancellationNode(result.state, 'done-1')?.status).toBe('terminal');
    expect(getCancellationNode(result.state, 'sub-1')?.status).toBe('cancelled');
    expect(getCancellationNode(result.state, 'monitor-1')?.status).toBe('cancelled');
  });

  it('is idempotent for duplicate cancel events and repeated checkpoints', () => {
    const nestedGraph = createCancellationGraph({
      taskId: 'task-1',
      nodeSpecs: [
        { id: 'task-1', kind: 'root', status: 'terminal' },
        { id: 'sub-1', kind: 'subtask', parentId: 'task-1' },
        { id: 'worker-1', kind: 'worker', parentId: 'sub-1' },
        { id: 'monitor-1', kind: 'monitor', parentId: 'task-1' },
      ],
      intervalMs: 500,
    });
    expect(nestedGraph).not.toBeNull();
    const nestedRequest = requestCancellation(nestedGraph!, {
      eventId: 'evt-nested',
      atMs: 30,
      subtaskIds: ['sub-1'],
      monitorId: 'monitor-1',
      reason: 'stop nested',
    })!;
    const nestedResult = runCancellationCheckpoint(nestedRequest, 530);
    expect(nestedResult.propagatedIds).toEqual(expect.arrayContaining(['sub-1', 'worker-1', 'monitor-1']));
    expect(getCancellationNode(nestedResult.state, 'worker-1')?.status).toBe('cancelled');
    expect(getCancellationNode(nestedResult.state, 'task-1')?.status).toBe('terminal');

    const initial = freshGraph(1_000);
    const first = requestCancellation(initial, { eventId: 'evt-1', atMs: 10, reason: 'first' })!;
    const duplicate = requestCancellation(first, { eventId: 'evt-2', atMs: 20, reason: 'second' })!;
    expect(duplicate).toBe(first);
    expect(duplicate.cancelEvent?.eventId).toBe('evt-1');
    const applied = runCancellationCheckpoint(first, 1_010, true);
    const replay = runCancellationCheckpoint(applied.state, 9_999, true);
    expect(replay.state).toBe(applied.state);
    expect(replay.checked).toBe(false);
    expect(replay.propagatedIds).toEqual([]);
    expect(applied.state.checkCount).toBe(1);
  });

  it('never re-arms a checkpoint when a duplicate cancel event arrives after apply', () => {
    const first = requestCancellation(freshGraph(500), { eventId: 'evt-1', atMs: 0, reason: 'first' })!;
    const applied = runCancellationCheckpoint(first, 500);
    const duplicate = requestCancellation(applied.state, { eventId: 'evt-2', atMs: 1_000, reason: 'second' })!;
    expect(duplicate).toBe(applied.state);
    expect(duplicate.cancelEvent?.eventId).toBe('evt-1');
    expect(shouldRunCancellationCheck(duplicate, 10_000, true)).toBe(false);
    expect(nextCancellationCheckDelayMs(duplicate, 10_000)).toBe(0);
  });

  it('rejects invalid cancel events without mutating state and uses no real timers', () => {
    vi.useFakeTimers();
    try {
      const initial = freshGraph();
      expect(vi.getTimerCount()).toBe(0);
      expect(requestCancellation(initial, { eventId: '', atMs: 0 })).toBeNull();
      expect(requestCancellation(initial, { eventId: 'e', atMs: -1 })).toBeNull();
      expect(requestCancellation(initial, { eventId: 'e', atMs: 0, subtaskIds: ['missing'] })).toBeNull();
      expect(requestCancellation(initial, { eventId: 'e', atMs: 0, monitorId: 'sub-1' })).toBeNull();
      expect(requestCancellation(initial, { eventId: 'e', atMs: 0, subtaskIds: 'bad' as never })).toBeNull();
      expect(initial.cancelRequested).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
