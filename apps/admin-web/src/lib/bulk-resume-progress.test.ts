import { describe, expect, it } from 'vitest';
import {
  applyBulkResumeOutcomes,
  closeBulkResume,
  createBulkResumeProgress,
  getBulkResumePreStartSummary,
  isBulkResumeOperation,
  setBulkResumePhase,
  startBulkResume,
  summarizeBulkResume,
} from './bulk-resume-progress';

function makeState(at = 1_000) {
  const state = createBulkResumeProgress({
    operationId: 'op-1',
    requestedIds: ['s1', 's2', 's3', 's3'],
    eligibleIds: ['s1', 's2', 's9'],
    at,
  });
  expect(state).not.toBeNull();
  return state!;
}

describe('createBulkResumeProgress', () => {
  it('splits accepted vs skipped before start and deduplicates requested ids', () => {
    const state = makeState();
    expect(state.operationId).toBe('op-1');
    expect(state.accepted).toEqual(['s1', 's2']);
    expect(state.skipped).toEqual(['s3']);
    expect(state.started).toBe(false);
    expect(state.closed).toBe(false);
    expect(state.entries.s1).toEqual({ operationId: 'op-1', sessionId: 's1', phase: 'queued', updatedAt: 1_000 });
    expect(state.entries.s3.phase).toBe('skipped');
    expect(Object.isFrozen(state.entries)).toBe(true);
    expect(Object.isFrozen(state.accepted)).toBe(true);
    expect(Object.isFrozen(state.entries.s1)).toBe(true);
  });

  it('fails closed on malformed operationId or id lists', () => {
    const base = { operationId: 'op-1', requestedIds: ['s1'], eligibleIds: ['s1'] };
    expect(createBulkResumeProgress({ ...base, operationId: '' })).toBeNull();
    expect(createBulkResumeProgress({ ...base, operationId: '__proto__' })).toBeNull();
    expect(createBulkResumeProgress({ ...base, operationId: 'constructor' })).toBeNull();
    expect(createBulkResumeProgress({ ...base, operationId: 'op\n1' })).toBeNull();
    expect(createBulkResumeProgress({ ...base, requestedIds: [] })).toBeNull();
    expect(createBulkResumeProgress({ ...base, requestedIds: ['s1', ' bad'] })).toBeNull();
    expect(createBulkResumeProgress({ ...base, eligibleIds: ['prototype'] })).toBeNull();
    expect(createBulkResumeProgress(null as never)).toBeNull();
  });
});

describe('getBulkResumePreStartSummary', () => {
  it('announces accepted vs skipped counts before any agent starts', () => {
    const state = makeState();
    expect(getBulkResumePreStartSummary(state)).toEqual({
      operationId: 'op-1',
      acceptedIds: ['s1', 's2'],
      skippedIds: ['s3'],
      acceptedCount: 2,
      skippedCount: 1,
      ready: true,
    });
    const started = startBulkResume(state, 'op-1');
    expect(getBulkResumePreStartSummary(started)?.ready).toBe(false);
    expect(getBulkResumePreStartSummary(closeBulkResume(state, 'op-1'))?.ready).toBe(false);
  });
});

describe('operationId scoping', () => {
  it('rejects start, phase, outcomes and close from a stale operationId', () => {
    const state = makeState();
    expect(isBulkResumeOperation(state, 'op-1')).toBe(true);
    expect(isBulkResumeOperation(state, 'op-2')).toBe(false);
    expect(startBulkResume(state, 'op-2')).toBe(state);
    expect(setBulkResumePhase(state, 'op-2', 's1', 'starting', 2_000)).toBe(state);
    expect(applyBulkResumeOutcomes(state, 'op-2', [{ sessionId: 's1', outcome: 'continued' }])).toBe(state);
    expect(closeBulkResume(state, 'op-2')).toBe(state);
  });

  it('rejects stale-operation phase and outcome writes after start', () => {
    const started = startBulkResume(makeState(), 'op-1');
    expect(setBulkResumePhase(started, 'op-2', 's1', 'starting', 2_000)).toBe(started);
    expect(started.entries.s1.phase).toBe('queued');
    expect(
      applyBulkResumeOutcomes(started, 'op-2', [{ sessionId: 's1', outcome: 'continued' }], 2_000),
    ).toBe(started);
    expect(started.entries.s1.phase).toBe('queued');
  });

  it('keeps two concurrent operation tables isolated', () => {
    const a = startBulkResume(makeState(), 'op-1');
    const bState = createBulkResumeProgress({
      operationId: 'op-2',
      requestedIds: ['s1', 's4'],
      eligibleIds: ['s1', 's4'],
    });
    const b = startBulkResume(bState!, 'op-2');
    const aNext = applyBulkResumeOutcomes(a, 'op-1', [{ sessionId: 's1', outcome: 'refused' }], 3_000);
    expect(aNext.entries.s1.phase).toBe('refused');
    expect(b.entries.s1.phase).toBe('queued');
    expect(aNext.entries.s4).toBeUndefined();
    expect(b.entries.s4.phase).toBe('queued');
  });
});

describe('idempotent backfill', () => {
  it('repeating start or the same phase returns the identical state without bumping timestamp', () => {
    const started = startBulkResume(makeState(), 'op-1');
    expect(startBulkResume(started, 'op-1')).toBe(started);
    const starting = setBulkResumePhase(started, 'op-1', 's1', 'starting', 2_000);
    expect(starting.entries.s1.updatedAt).toBe(2_000);
    expect(setBulkResumePhase(starting, 'op-1', 's1', 'starting', 9_000)).toBe(starting);
    const continued = setBulkResumePhase(starting, 'op-1', 's1', 'continued', 3_000);
    expect(setBulkResumePhase(continued, 'op-1', 's1', 'continued', 9_000)).toBe(continued);
    expect(continued.entries.s1.updatedAt).toBe(3_000);
  });

  it('repeating the queued phase before starting an item is an idempotent no-op', () => {
    const started = startBulkResume(makeState(), 'op-1');
    expect(setBulkResumePhase(started, 'op-1', 's2', 'queued', 9_000)).toBe(started);
    expect(started.entries.s2.updatedAt).toBe(1_000);
  });

  it('repeating the same terminal outcomes is an idempotent no-op', () => {
    const started = startBulkResume(makeState(), 'op-1');
    const outcomes = [
      { sessionId: 's1', outcome: 'continued' as const },
      { sessionId: 's2', outcome: 'refused' as const },
    ];
    const first = applyBulkResumeOutcomes(started, 'op-1', outcomes, 4_000);
    expect(applyBulkResumeOutcomes(first, 'op-1', outcomes, 9_000)).toBe(first);
    expect(first.entries.s1.updatedAt).toBe(4_000);
    expect(first.entries.s2.updatedAt).toBe(4_000);
  });
});

describe('phase progression and guards', () => {
  it('blocks progress before start and advances queued -> starting -> terminal', () => {
    const initial = makeState();
    expect(setBulkResumePhase(initial, 'op-1', 's1', 'starting', 2_000)).toBe(initial);
    const started = startBulkResume(initial, 'op-1');
    const starting = setBulkResumePhase(started, 'op-1', 's1', 'starting', 2_000);
    expect(starting.entries.s1.phase).toBe('starting');
    const done = setBulkResumePhase(starting, 'op-1', 's1', 'continued', 1_500);
    expect(done.entries.s1.phase).toBe('continued');
    expect(done.entries.s1.updatedAt).toBe(2_000);
    expect(setBulkResumePhase(done, 'op-1', 's1', 'starting', 9_000).entries.s1.phase).toBe('continued');
  });

  it('rejects unknown ids, skipped overwrites and non-monotonic illegal jumps', () => {
    const started = startBulkResume(makeState(), 'op-1');
    expect(setBulkResumePhase(started, 'op-1', 's-unknown', 'starting')).toBe(started);
    expect(setBulkResumePhase(started, 'op-1', '__proto__', 'starting')).toBe(started);
    expect(setBulkResumePhase(started, 'op-1', 's3', 'starting', 2_000)).toBe(started);
    expect(setBulkResumePhase(started, 'op-1', 's1', 'skipped', 2_000)).toBe(started);
    const starting = setBulkResumePhase(started, 'op-1', 's1', 'starting', 2_000);
    expect(setBulkResumePhase(starting, 'op-1', 's1', 'queued', 3_000)).toBe(starting);
    expect(setBulkResumePhase(starting, 'op-1', 's1', 'bogus' as never, 3_000)).toBe(starting);
    expect(applyBulkResumeOutcomes(started, 'op-1', [{ sessionId: 's1', outcome: 'bogus' as never }])).toBe(started);
  });
});

describe('summarizeBulkResume', () => {
  it('reports per-phase counts and only marks done when all accepted items are terminal', () => {
    const initial = makeState();
    expect(summarizeBulkResume(initial)).toMatchObject({
      total: 3, accepted: 2, skipped: 1, queued: 2, finished: false, done: false,
    });
    const started = startBulkResume(initial, 'op-1');
    const withOne = setBulkResumePhase(started, 'op-1', 's1', 'starting', 2_000);
    expect(summarizeBulkResume(withOne)).toMatchObject({ starting: 1, queued: 1, finished: false });
    const finished = applyBulkResumeOutcomes(withOne, 'op-1', [
      { sessionId: 's1', outcome: 'continued' },
      { sessionId: 's2', outcome: 'unconfirmed' },
    ], 3_000);
    expect(summarizeBulkResume(finished)).toMatchObject({
      continued: 1, unconfirmed: 1, refused: 0, queued: 0, starting: 0, skipped: 1,
      finished: true, done: true,
    });
  });

  it('finishes immediately on start when all requested items were excluded', () => {
    const state = createBulkResumeProgress({
      operationId: 'op-empty',
      requestedIds: ['s1'],
      eligibleIds: [],
    })!;
    expect(summarizeBulkResume(state)).toMatchObject({ accepted: 0, skipped: 1, finished: false });
    expect(summarizeBulkResume(startBulkResume(state, 'op-empty'))).toMatchObject({
      accepted: 0, skipped: 1, finished: true, done: true,
    });
  });

  it('keeps the final summary after close but rejects further writes', () => {
    const finished = applyBulkResumeOutcomes(startBulkResume(makeState(), 'op-1'), 'op-1', [
      { sessionId: 's1', outcome: 'continued' },
      { sessionId: 's2', outcome: 'refused' },
    ], 5_000);
    const closed = closeBulkResume(finished, 'op-1');
    expect(closed.closed).toBe(true);
    expect(summarizeBulkResume(closed)).toEqual(summarizeBulkResume(finished));
    expect(setBulkResumePhase(closed, 'op-1', 's1', 'starting', 9_000)).toBe(closed);
    expect(applyBulkResumeOutcomes(closed, 'op-1', [{ sessionId: 's2', outcome: 'continued' }])).toBe(closed);
  });
});