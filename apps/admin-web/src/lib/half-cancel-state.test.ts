import { describe, expect, it } from 'vitest';
import {
  applyHalfCancelEvent,
  createHalfCancelState,
  halfCancelGuidance,
  isHalfCancelTerminal,
  sanitizeOperationId,
  ticketCreatedTier,
  type HalfCancelState,
} from './half-cancel-state';

const OP = 'op-1001';
const OTHER_OP = 'op-1002';
const TICKET = 'ticket-42';

function started(): HalfCancelState {
  return applyHalfCancelEvent(createHalfCancelState(), { type: 'start', operationId: OP }).state;
}

describe('sanitizeOperationId / createHalfCancelState', () => {
  it('starts frozen idle with not-submitted tier', () => {
    const s = createHalfCancelState();
    expect(Object.isFrozen(s)).toBe(true);
    expect(s.phase).toBe('idle');
    expect(isHalfCancelTerminal(s)).toBe(false);
    expect(ticketCreatedTier(s)).toBe('not-submitted');
    expect(halfCancelGuidance(s)).toMatchObject({ continueAllowed: false, resubmitAllowed: false, hint: 'in-progress' });
  });

  it('rejects empty, control-char, non-string and overlong ids fail-closed', () => {
    expect(sanitizeOperationId('')).toBeNull();
    expect(sanitizeOperationId('a\nb')).toBeNull();
    expect(sanitizeOperationId('a\u007fb')).toBeNull();
    expect(sanitizeOperationId(123)).toBeNull();
    expect(sanitizeOperationId('x'.repeat(201))).toBeNull();
    expect(sanitizeOperationId(OP)).toBe(OP);
  });
});

describe('cancelRequested anti-resurrection gate', () => {
  it('does not resurrect a canceled job when create RPC returns a late ticket', () => {
    const canceled = applyHalfCancelEvent(started(), { type: 'cancel-request' }).state;
    expect(canceled.phase).toBe('canceling');
    expect(canceled.cancelRequested).toBe(true);

    const late = applyHalfCancelEvent(canceled, { type: 'create-resolved', operationId: OP, ticketId: TICKET });
    expect(late.state.phase).toBe('canceled');
    expect(late.state.ticketCreated).toBe(true);
    expect(late.state.ticketId).toBe(TICKET);
    expect(late.state.createSettled).toBe(true);
    expect(late.continueAllowed).toBe(false);
    expect(late.resubmitAllowed).toBe(false);
    expect(late.tier).toBe('submitted');
    expect(late.hint).toBe('open-existing');
    expect(Object.isFrozen(late.state)).toBe(true);
  });

  it('ignores late complete after cancelRequested even when ticket was already created', () => {
    const created = applyHalfCancelEvent(started(), { type: 'create-resolved', operationId: OP, ticketId: TICKET }).state;
    const canceling = applyHalfCancelEvent(created, { type: 'cancel-request' }).state;
    expect(canceling.phase).toBe('canceling');

    const late = applyHalfCancelEvent(canceling, { type: 'complete', operationId: OP });
    expect(late.changed).toBe(false);
    expect(late.state.phase).toBe('canceling');
    expect(late.continueAllowed).toBe(false);
    expect(late.hint).toBe('open-existing');
  });

  it('never resumes upload or job after cancel even on repeated late create-resolved', () => {
    const canceling = applyHalfCancelEvent(started(), { type: 'cancel-request' }).state;
    const first = applyHalfCancelEvent(canceling, { type: 'create-resolved', operationId: OP, ticketId: TICKET });
    const second = applyHalfCancelEvent(first.state, { type: 'create-resolved', operationId: OP, ticketId: TICKET });
    expect(second.changed).toBe(false);
    expect(second.state.phase).toBe('canceled');
    expect(second.continueAllowed).toBe(false);
  });

  it('treats cancel during idle as an immediate terminal cancel with safe retry', () => {
    const decision = applyHalfCancelEvent(createHalfCancelState(), { type: 'cancel-request' });
    expect(decision.state.phase).toBe('canceled');
    expect(decision.state.cancelRequested).toBe(true);
    expect(decision.tier).toBe('not-submitted');
    expect(decision.resubmitAllowed).toBe(true);
    expect(decision.hint).toBe('safe-retry');
  });
});

describe('ticketCreated guidance tiers', () => {
  it('grades uncertain when cancel arrives while create RPC is still in flight', () => {
    const canceling = applyHalfCancelEvent(started(), { type: 'cancel-request' }).state;
    const g = halfCancelGuidance(canceling);
    expect(g.tier).toBe('uncertain');
    expect(g.hint).toBe('verify-existing');
    expect(g.continueAllowed).toBe(false);
    expect(g.resubmitAllowed).toBe(false);
  });

  it('grades submitted and forbids resubmit once ticket creation is confirmed', () => {
    const created = applyHalfCancelEvent(started(), { type: 'create-resolved', operationId: OP, ticketId: TICKET }).state;
    const g = halfCancelGuidance(created);
    expect(g.tier).toBe('submitted');
    expect(g.continueAllowed).toBe(true);
    expect(g.resubmitAllowed).toBe(false);
    expect(g.hint).toBe('open-existing');
  });

  it('grades not-submitted and allows a fresh retry when create RPC rejected after cancel', () => {
    const canceling = applyHalfCancelEvent(started(), { type: 'cancel-request' }).state;
    const rejected = applyHalfCancelEvent(canceling, { type: 'create-rejected', operationId: OP });
    expect(rejected.state.phase).toBe('canceled');
    expect(rejected.state.ticketCreated).toBe(false);
    expect(rejected.tier).toBe('not-submitted');
    expect(rejected.resubmitAllowed).toBe(true);
    expect(rejected.hint).toBe('safe-retry');
  });

  it('keeps submitted tier when post-create failure occurs with a known ticket', () => {
    const created = applyHalfCancelEvent(started(), { type: 'create-resolved', operationId: OP, ticketId: TICKET }).state;
    const failed = applyHalfCancelEvent(created, { type: 'post-create-failed', operationId: OP });
    expect(failed.state.phase).toBe('failed');
    expect(failed.tier).toBe('submitted');
    expect(failed.hint).toBe('open-existing');
    expect(failed.resubmitAllowed).toBe(false);
  });
});

describe('cross-RPC transition idempotency', () => {
  it('treats repeated start / cancel-request / create-rejected as idempotent', () => {
    const s1 = applyHalfCancelEvent(createHalfCancelState(), { type: 'start', operationId: OP });
    expect(s1.changed).toBe(true);
    const s2 = applyHalfCancelEvent(s1.state, { type: 'start', operationId: OP });
    expect(s2.changed).toBe(false);
    expect(s2.state).toBe(s1.state);

    const c1 = applyHalfCancelEvent(s1.state, { type: 'cancel-request' });
    const c2 = applyHalfCancelEvent(c1.state, { type: 'cancel-request', operationId: OP });
    expect(c2.changed).toBe(false);
    expect(c2.state).toBe(c1.state);

    const r1 = applyHalfCancelEvent(c1.state, { type: 'create-rejected', operationId: OP });
    const r2 = applyHalfCancelEvent(r1.state, { type: 'create-rejected', operationId: OP });
    expect(r2.changed).toBe(false);
    expect(r2.state).toBe(r1.state);
  });

  it('allows normal create + complete without cancel', () => {
    const created = applyHalfCancelEvent(started(), { type: 'create-resolved', operationId: OP, ticketId: TICKET });
    expect(created.state.phase).toBe('created');
    expect(created.continueAllowed).toBe(true);
    const done = applyHalfCancelEvent(created.state, { type: 'complete', operationId: OP });
    expect(done.state.phase).toBe('completed');
    expect(done.continueAllowed).toBe(false);
    expect(done.tier).toBe('submitted');
  });
});

describe('fail-closed invalid transitions and identity checks', () => {
  it('ignores events from a different operationId', () => {
    const s = started();
    expect(applyHalfCancelEvent(s, { type: 'cancel-request', operationId: OTHER_OP }).changed).toBe(false);
    expect(applyHalfCancelEvent(s, { type: 'create-resolved', operationId: OTHER_OP, ticketId: TICKET }).changed).toBe(false);
    expect(applyHalfCancelEvent(s, { type: 'complete', operationId: OTHER_OP }).changed).toBe(false);
  });

  it('ignores out-of-phase and malformed events without changing state', () => {
    const s = started();
    expect(applyHalfCancelEvent(s, { type: 'complete', operationId: OP }).state).toBe(s);
    expect(applyHalfCancelEvent(s, { type: 'create-resolved', operationId: OP, ticketId: '' }).state).toBe(s);
    expect(applyHalfCancelEvent(s, { type: 'unknown' } as never).state).toBe(s);
    expect(applyHalfCancelEvent(s, null as never).state).toBe(s);
  });

  it('cannot transition out of a terminal phase or resurrect after completion', () => {
    const created = applyHalfCancelEvent(started(), { type: 'create-resolved', operationId: OP, ticketId: TICKET }).state;
    const done = applyHalfCancelEvent(created, { type: 'complete', operationId: OP }).state;
    for (const ev of [
      { type: 'start', operationId: OTHER_OP },
      { type: 'cancel-request' },
      { type: 'create-resolved', operationId: OP, ticketId: TICKET },
      { type: 'post-create-failed', operationId: OP },
    ] as const) {
      expect(applyHalfCancelEvent(done, ev as never).state).toBe(done);
    }
  });

  it('converges tampered state to a fail-closed canceled terminal', () => {
    const tampered = { ...started(), phase: 'bogus', cancelRequested: false, ticketCreated: false } as unknown as HalfCancelState;
    const d = applyHalfCancelEvent(tampered, { type: 'create-resolved', operationId: OP, ticketId: TICKET });
    expect(d.state.phase).toBe('canceled');
    expect(d.state.cancelRequested).toBe(true);
    expect(d.continueAllowed).toBe(false);
    expect(d.resubmitAllowed).toBe(false);
  });

  it('rejects starting a second operation on the same in-flight state', () => {
    const s = started();
    expect(applyHalfCancelEvent(s, { type: 'start', operationId: OTHER_OP }).state).toBe(s);
  });
});