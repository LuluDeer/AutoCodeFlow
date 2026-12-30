import { describe, it, expect } from 'vitest';
import {
  assertUnchanged,
  baselineFingerprint,
  createUnsavedGuardSnapshot,
} from '../utils/unsavedGuard';

describe('unsavedGuard (R102-P2)', () => {
  const base = {
    targetKey: 'task.succeeded::all',
    draftRevision: 3,
    baselineKey: '{"bodyTemplate":"ok"}',
  };

  it('returns ok when snapshot matches current state', () => {
    const snapshot = createUnsavedGuardSnapshot(base);
    expect(assertUnchanged(snapshot, { ...base })).toEqual({ ok: true });
  });

  it('freezes the snapshot so later mutations cannot bypass the assertion', () => {
    const snapshot = createUnsavedGuardSnapshot(base);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(() => {
      (snapshot as { draftRevision: number }).draftRevision = 99;
    }).toThrow();
  });

  it('rejects when the draft revision changed during confirmation', () => {
    const snapshot = createUnsavedGuardSnapshot(base);
    expect(assertUnchanged(snapshot, { ...base, draftRevision: 4 })).toEqual({
      ok: false,
      reason: 'draft-changed',
    });
  });

  it('rejects when the server baseline fingerprint changed', () => {
    const snapshot = createUnsavedGuardSnapshot(base);
    expect(
      assertUnchanged(snapshot, { ...base, baselineKey: '{"bodyTemplate":"new"}' }),
    ).toEqual({ ok: false, reason: 'baseline-changed' });
  });

  it('rejects when the pending switch target changed', () => {
    const snapshot = createUnsavedGuardSnapshot(base);
    expect(
      assertUnchanged(snapshot, { ...base, targetKey: 'task.failed::all' }),
    ).toEqual({ ok: false, reason: 'target-changed' });
  });

  it('fails closed on missing or malformed snapshot/current state', () => {
    const snapshot = createUnsavedGuardSnapshot(base);
    const cases: Array<[unknown, unknown]> = [
      [null, base],
      [undefined, base],
      [snapshot, null],
      [snapshot, undefined],
      [{ ...base, targetKey: '' }, base],
      [snapshot, { ...base, targetKey: '' }],
      [{ ...base, draftRevision: Number.NaN }, base],
      [snapshot, { ...base, draftRevision: Number.POSITIVE_INFINITY }],
      [{ ...base, baselineKey: 42 }, base],
      [snapshot, { ...base, baselineKey: null }],
    ];
    for (const [expected, current] of cases) {
      expect(assertUnchanged(expected as never, current as never)).toEqual({
        ok: false,
        reason: 'invalid-snapshot',
      });
    }
  });

  it('baselineFingerprint is stable across key order and changes with content', () => {
    expect(baselineFingerprint({ b: 1, a: 'x' })).toBe(
      baselineFingerprint({ a: 'x', b: 1 }),
    );
    expect(baselineFingerprint({ a: 'x', b: 1 })).not.toBe(
      baselineFingerprint({ a: 'y', b: 1 }),
    );
    expect(baselineFingerprint(null)).toBe('');
    expect(baselineFingerprint(undefined)).toBe('');
    expect(baselineFingerprint('not-an-object')).toBe('');
  });
});
