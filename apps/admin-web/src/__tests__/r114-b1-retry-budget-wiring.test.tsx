/**
 * R114-B1 · useAgentSessionLiveSession SSE 自管重连接入 retry-budget 的回归测试。
 * 钉住：① 真实帧进展重置计数预算；② 预算耗尽停止且不发新连接/REST 重读；
 * ③ AbortSignal 与卸载清理定时器；④ 既有 fromSeq 重连与退避曲线不变。
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAgentSessionLiveSession } from '../hooks/useAgentSessionLiveSession';

const { createSseClientMock } = vi.hoisted(() => ({
  createSseClientMock: vi.fn(),
}));

vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

type CapturedOptions = {
  path: string;
  reconnect: boolean;
  query: () => Record<string, string | number>;
  events: Record<string, (e: { data: string }) => void>;
  onMessage: (e: { data: string }) => void;
  onStatus: (s: string) => void;
};

function captured(): CapturedOptions[] {
  return createSseClientMock.mock.calls.map((args) => args[0] as CapturedOptions);
}

function send(opts: CapturedOptions, name: string, payload: unknown) {
  opts.events[name]({ data: JSON.stringify(payload) });
}

beforeEach(() => {
  createSseClientMock.mockReset();
  createSseClientMock.mockImplementation(() => ({ close: vi.fn() }));
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', class FakeEventSource {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('R114-B1 SSE reconnect retry budget wiring', () => {
  function setup(maxAttempts = 2) {
    const lastSeqRef = { current: 0 };
    const onFrame = vi.fn();
    const onResync = vi.fn();
    const onStatus = vi.fn();
    const hook = renderHook(() => useAgentSessionLiveSession({
      sessionId: 'sess-B1',
      enabled: true,
      lastSeqRef,
      onFrame,
      onResync,
      onStatus,
      reconnectBudgetMaxAttempts: maxAttempts,
    }));
    return { lastSeqRef, onFrame, onResync, onStatus, ...hook };
  }

  it('stops reconnecting once the counted budget is exhausted without new client or REST resync', async () => {
    const { onResync, onStatus } = setup(2);
    act(() => { send(captured()[0], 'error', { sessionId: 'sess-B1' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(captured()).toHaveLength(2);

    act(() => { send(captured()[1], 'error', { sessionId: 'sess-B1' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(captured()).toHaveLength(3);

    const resyncCalls = onResync.mock.calls.length;
    act(() => { send(captured()[2], 'error', { sessionId: 'sess-B1' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(captured()).toHaveLength(3);
    expect(onResync).toHaveBeenCalledTimes(resyncCalls);
    expect(onStatus).toHaveBeenCalledWith('connecting');
  });

  it('resets the counted window when genuine frame progress arrives', async () => {
    const { lastSeqRef, onResync } = setup(2);
    const first = captured()[0];
    act(() => { send(first, 'event', { seq: 5, kind: 'step_appended', payload: {} }); });
    expect(lastSeqRef.current).toBe(5);

    act(() => { send(first, 'error', { sessionId: 'sess-B1' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(captured()).toHaveLength(2);

    // 新帧 seq 推进 ⇒ 计数窗口重置，预算恢复。
    act(() => { send(captured()[1], 'event', { seq: 8, kind: 'step_appended', payload: {} }); });
    expect(lastSeqRef.current).toBe(8);
    act(() => { send(captured()[1], 'error', { sessionId: 'sess-B1' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(captured()).toHaveLength(3);
    act(() => { send(captured()[2], 'error', { sessionId: 'sess-B1' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
    expect(captured()).toHaveLength(4);
    // 之后无进展，第 3 次失败触发预算耗尽门。
    act(() => { send(captured()[3], 'error', { sessionId: 'sess-B1' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(captured()).toHaveLength(4);
    expect(onResync).toHaveBeenCalled();
  });

  it('clears reconnect timers and aborts in-flight signal on unmount', () => {
    let seenSignal: AbortSignal | null = null;
    const lastSeqRef = { current: 0 };
    const onResync = vi.fn((_reason: unknown, signal: AbortSignal) => { seenSignal = signal; });
    const onStatus = vi.fn();
    const { unmount } = renderHook(() => useAgentSessionLiveSession({
      sessionId: 'sess-B1', enabled: true, lastSeqRef, onFrame: vi.fn(), onResync, onStatus,
      reconnectBudgetMaxAttempts: 5,
    }));
    act(() => { send(captured()[0], 'error', { sessionId: 'sess-B1' }); });
    expect(vi.getTimerCount()).toBe(1);
    expect(seenSignal).not.toBeNull();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(seenSignal!.aborted).toBe(true);
  });

  it('preserves resync_required 0ms reconnect with fromSeq cursor', async () => {
    const { lastSeqRef, onStatus } = setup(3);
    const first = captured()[0];
    act(() => { send(first, 'synced', { sessionId: 'sess-B1', lastSeq: 9, status: 'running' }); });
    act(() => { send(first, 'resync_required', { sessionId: 'sess-B1' }); });
    expect(onStatus).toHaveBeenCalledWith('reconnecting');
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(captured()).toHaveLength(2);
    expect(captured()[1].query()).toEqual({ fromSeq: lastSeqRef.current });
  });
});