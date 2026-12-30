import { act, cleanup, renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentApi } from '../api/agent';
import { useAgentSessionDetail } from '../hooks/useAgentSessionDetail';
import type { CancellationCheckpointClock } from '../hooks/useCancellationCheckpointTimer';

vi.mock('../api/agent', () => ({ agentApi: { detail: vi.fn(), listApprovals: vi.fn() } }));

function makeResponse() {
  const session = {
    id: 'sess-root', kind: 'chat', status: 'aborted', title: null, triggerSource: 'api',
    createdBy: 'user:alice', parentSessionId: null, contextJson: null, scopeJson: null,
    budgetJson: null, resultJson: null, summary: null, errorMessage: null,
    cancelledBy: 'alice', cancelReason: 'user_cancel' as const, cancelReasonDetail: '用户终止',
    totalSteps: 0, totalTokensIn: 0, totalTokensOut: 0, totalToolCalls: 1,
    waitingFor: null, startedAt: null, finishedAt: null, createdAt: '', updatedAt: '',
  };
  return {
    session,
    steps: [],
    toolCalls: [{
      id: 'tc-1', sessionId: 'sess-root', stepId: null, toolName: 'read', tier: 'low',
      argsJson: null, resultJson: null, resultTruncated: false, status: 'running',
      errorMessage: null, approvalId: null, durationMs: 0, createdAt: '',
    }],
    children: [{ ...session, id: 'sess-child', status: 'terminal', cancelledBy: null, cancelReason: null }],
  };
}

const fakeClock: CancellationCheckpointClock = {
  now: () => Date.now(),
  setTimer: (fn, delayMs) => setTimeout(fn, delayMs),
  clearTimer: (handle) => clearTimeout(handle),
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(agentApi.listApprovals).mockResolvedValue([]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); vi.restoreAllMocks(); });

describe('R116-D3 cancellation checkpoint wiring in real polling hook', () => {
  it('wires useCancellationCheckpointTimer into useAgentSessionDetail', () => {
    const src = readFileSync(resolve(__dirname, '../hooks/useAgentSessionDetail.ts'), 'utf8');
    expect(src).toContain('useCancellationCheckpointTimer(');
    expect(src).toContain('cancellationCheckpoint,');
  });

  it('triggers 5s-throttled checkpoint, cascades to worker, keeps terminal node, and is idempotent', async () => {
    vi.mocked(agentApi.detail).mockResolvedValue(makeResponse());
    const { result, unmount } = renderHook(() => useAgentSessionDetail('sess-root', fakeClock));
    await act(async () => {});
    const cp = result.current.cancellationCheckpoint;
    expect(cp.state?.cancelRequested).toBe(true);
    expect(cp.state?.cancelEvent?.cancelledBy).toBe('alice');
    expect(cp.state?.cancelEvent?.reason).toBe('user_cancel');
    expect(cp.state?.nodes.map(n => [n.id, n.kind])).toEqual([
      ['sess-root', 'root'], ['sess-child', 'subtask'], ['tc-1', 'worker'],
    ]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    const applied = result.current.cancellationCheckpoint;
    expect(applied.result?.checked).toBe(true);
    expect(applied.result?.spawnBlocked).toBe(true);
    // root 已按真实 aborted 状态标 cancelled，终态 child 不回退，仅 active worker 被级联取消。
    expect(applied.result?.propagatedIds).toEqual(['tc-1']);
    expect(applied.state?.nodes.find(n => n.id === 'sess-root')?.status).toBe('cancelled');
    expect(applied.state?.checkCount).toBe(1);
    expect(applied.state?.nodes.find(n => n.id === 'sess-child')?.status).toBe('terminal');
    expect(applied.state?.nodes.find(n => n.id === 'sess-child')?.cancelledAtMs).toBeNull();
    expect(applied.state?.nodes.find(n => n.id === 'tc-1')?.cancelReason).toBe('user_cancel');
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(result.current.cancellationCheckpoint.state?.checkCount).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('force check applies immediately, duplicate request is idempotent, and stop clears timer', async () => {
    vi.mocked(agentApi.detail).mockResolvedValue(makeResponse());
    const { result, unmount } = renderHook(() => useAgentSessionDetail('sess-root', fakeClock));
    await act(async () => {});
    await act(async () => { result.current.cancellationCheckpoint.check(true); });
    expect(result.current.cancellationCheckpoint.state?.checkCount).toBe(1);
    expect(result.current.cancellationCheckpoint.result?.propagatedIds).toEqual(['tc-1']);
    await act(async () => { result.current.cancellationCheckpoint.check(true); });
    expect(result.current.cancellationCheckpoint.state?.checkCount).toBe(1);
    expect(result.current.cancellationCheckpoint.result?.checked).toBe(false);
    act(() => { result.current.cancellationCheckpoint.stop(); });
    expect(vi.getTimerCount()).toBe(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
