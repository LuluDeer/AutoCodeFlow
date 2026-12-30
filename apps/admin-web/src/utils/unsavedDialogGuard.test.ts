import { describe, expect, it } from 'vitest';
import {
  captureUnsavedDialogSnapshot,
  createUnsavedDialogFlight,
  resolveUnsavedDialogDecision,
} from './unsavedDialogGuard';

const state = (overrides: Partial<{ targetKey: string; draftRevision: number; baselineKey: string }> = {}) => ({
  targetKey: 'glue:t-1',
  draftRevision: 3,
  baselineKey: 'base-1',
  ...overrides,
});

describe('unsavedDialogGuard', () => {
  it('freezes the snapshot at dialog open', () => {
    const src = state();
    const snap = captureUnsavedDialogSnapshot(src);
    expect(snap).not.toBeNull();
    expect(Object.isFrozen(snap)).toBe(true);
    src.draftRevision = 99;
    expect(snap?.draftRevision).toBe(3);
  });

  it('rejects invalid state at capture (fail-closed)', () => {
    expect(captureUnsavedDialogSnapshot(null)).toBeNull();
    expect(captureUnsavedDialogSnapshot({ ...state(), targetKey: '' })).toBeNull();
    expect(captureUnsavedDialogSnapshot({ ...state(), draftRevision: Number.NaN })).toBeNull();
  });

  it.each(['save-and-leave', 'discard-and-leave'] as const)(
    'resolves %s when unchanged',
    (action) => {
      const snap = captureUnsavedDialogSnapshot(state());
      expect(resolveUnsavedDialogDecision(snap, state(), action)).toEqual(
        action === 'save-and-leave' ? { kind: 'proceed-after-save' } : { kind: 'proceed' },
      );
    },
  );

  it('stay is always allowed even when state is stale', () => {
    expect(resolveUnsavedDialogDecision(null, null, 'stay')).toEqual({ kind: 'stay' });
    expect(
      resolveUnsavedDialogDecision(captureUnsavedDialogSnapshot(state()), state({ draftRevision: 4 }), 'stay'),
    ).toEqual({ kind: 'stay' });
  });

  it.each([
    ['draft-changed', state({ draftRevision: 4 })],
    ['baseline-changed', state({ baselineKey: 'base-2' })],
    ['target-changed', state({ targetKey: 'glue:t-2' })],
    ['invalid-snapshot', null],
  ] as const)('fails closed on %s for both leave actions', (reason, current) => {
    const snap = captureUnsavedDialogSnapshot(state());
    expect(resolveUnsavedDialogDecision(snap, current, 'save-and-leave')).toEqual({ kind: 'stale', reason });
    expect(resolveUnsavedDialogDecision(snap, current, 'discard-and-leave')).toEqual({ kind: 'stale', reason });
  });

  it('runs save-and-leave exclusively', async () => {
    const flight = createUnsavedDialogFlight();
    let release: (() => void) | undefined;
    const gate = new Promise<boolean>((resolve) => { release = () => resolve(true); });
    const first = flight.runExclusive(() => gate);
    expect(flight.isInFlight()).toBe(true);
    await expect(flight.runExclusive(() => true)).resolves.toEqual({ ok: false, reason: 'in-flight' });
    release?.();
    await expect(first).resolves.toEqual({ ok: true, value: true });
    expect(flight.isInFlight()).toBe(false);
    await expect(flight.runExclusive(() => 'again')).resolves.toEqual({ ok: true, value: 'again' });
  });

  it('releases the flight lock when save rejects', async () => {
    const flight = createUnsavedDialogFlight();
    await expect(flight.runExclusive(async () => { throw new Error('save failed'); })).rejects.toThrow('save failed');
    expect(flight.isInFlight()).toBe(false);
  });
});