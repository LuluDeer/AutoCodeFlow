import { describe, expect, it } from 'vitest';
import { isRecoverableStatus, isTerminalStatus } from './session-status';

describe('workbench session status truth source', () => {
  it('only settled states are terminal', () => {
    for (const status of ['succeeded', 'completed', 'failed', 'cancelled', 'canceled', 'aborted', 'budget_exceeded']) {
      expect(isTerminalStatus(status)).toBe(true);
    }
    for (const status of ['pending', 'running', 'waiting_input', 'queued', 'unknown']) {
      expect(isTerminalStatus(status)).toBe(false);
    }
    expect(isTerminalStatus(null)).toBe(false);
  });

  it('waiting_input is recoverable, not terminal', () => {
    expect(isRecoverableStatus('waiting_input')).toBe(true);
    expect(isTerminalStatus('waiting_input')).toBe(false);
    expect(isRecoverableStatus('succeeded')).toBe(false);
    expect(isRecoverableStatus('')).toBe(false);
  });
});
