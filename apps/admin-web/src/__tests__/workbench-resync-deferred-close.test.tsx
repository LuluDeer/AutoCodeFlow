/**
 * R277/P3：resync_required 插在「重放终态」与「权威 synced」之间时，
 * rebuildStream → attachStream 复位 replayTerminalSeen，重建流的 terminal
 * synced 不再关闭流（SSE 槽位残留）。
 *
 * 本文件先锁红例（修复前 close 只调用 1 次），再锁修复后的继承语义；
 * 对照组保证「非终态 resync 逐字不变」与「普通 attachStream 的复位仍成立」。
 *
 * Level: 单测 / 内存替身（SSE 与 REST 均 mock）。
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchLiveSession } from '../hooks/workbench/useWorkbenchLiveSession';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const { createSseClientMock } = vi.hoisted(() => ({
  createSseClientMock: vi.fn(),
}));

vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

type CapturedOptions = {
  events: Record<string, (e: { data: string }) => void>;
  onStatus?: (status: string) => void;
};

function clients(): CapturedOptions[] {
  return createSseClientMock.mock.calls.map((call) => call[0] as CapturedOptions);
}

function client(index = 0): CapturedOptions {
  const captured = clients()[index];
  if (!captured) throw new Error(`no SSE client #${index}`);
  return captured;
}

function detail(overrides: Partial<WorkbenchSessionDetail> = {}): WorkbenchSessionDetail {
  return {
    sessionId: 'sess-resync',
    kind: 'chat',
    status: 'running',
    stepCount: 1,
    steps: [{ seq: 1, role: 'user', content: 'Q' }],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
    ...overrides,
  };
}

const replayEventFrame = (seq: number, kind: string, payload: Record<string, unknown>) => ({
  data: JSON.stringify({
    sessionId: 'sess-resync',
    seq,
    kind,
    payload,
    createdAt: '2026-01-01T00:00:00.000Z',
  }),
});
const syncedFrame = (lastSeq: number, status: string) => ({
  data: JSON.stringify({ sessionId: 'sess-resync', lastSeq, status }),
});
const resyncFrame = () => ({ data: JSON.stringify({ sessionId: 'sess-resync', type: 'resync_required' }) });

function setup(fetchDetail = vi.fn(async () => detail())) {
  const close = vi.fn();
  createSseClientMock.mockReset().mockImplementation(() => ({ close }));
  const ref: { current: WorkbenchSessionDetail | null } = { current: detail() };
  renderHook(() => useWorkbenchLiveSession({
    sessionId: 'sess-resync',
    detailRef: ref,
    lastSeqRef: { current: 0 },
    setDetail: (next: WorkbenchSessionDetail | null) => { ref.current = next; },
    setStreamStatus: vi.fn(),
    fetchDetail,
    onUnauthorized: vi.fn(),
  }));
  return { close, ref, fetchDetail };
}

beforeEach(() => {
  vi.stubGlobal('EventSource', class FakeEventSource {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('R277/P3：resync 不得吞掉 deferred close', () => {
  it('重放终态 → resync → 重建流的 terminal synced 仍关闭新流', async () => {
    const { close, ref } = setup();
    await act(async () => {});

    // stream #1：重放终态，status 收敛但按 R246 推迟关闭。
    act(() => {
      client(0).events.event(replayEventFrame(2, 'session_finished', {
        status: 'succeeded', totalSteps: 2,
      }));
    });
    expect(ref.current?.status).toBe('succeeded');
    expect(close).not.toHaveBeenCalled();

    // 权威 synced 之前插入 resync → rebuildStream → attachStream（复位标记）。
    act(() => { client(0).events.resync_required(resyncFrame()); });
    expect(clients()).toHaveLength(2);
    expect(close).toHaveBeenCalledTimes(1);

    // stream #2：权威 terminal synced 必须继承待关闭意图，关闭 #2。
    act(() => { client(1).events.synced(syncedFrame(2, 'succeeded')); });
    await act(async () => {});
    expect(ref.current?.status).toBe('succeeded');
    // 修复前只有 #1 被关（close=1）；修复后 #1 + #2 都被关（close=2）。
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe('R277/P3 对照组：非终态 resync 与普通 attachStream 复位不变', () => {
  it('未见过重放终态时，重建流普通过帧与非终态 synced 逐字不变，且不误关', async () => {
    const { close, ref } = setup();
    await act(async () => {});

    // stream #1：先收到非终态 synced（syncedReceived=true），但没有重放终态。
    act(() => { client(0).events.synced(syncedFrame(1, 'running')); });
    expect(close).not.toHaveBeenCalled();

    act(() => { client(0).events.resync_required(resyncFrame()); });
    expect(clients()).toHaveLength(2);
    expect(close).toHaveBeenCalledTimes(1);

    // stream #2：普通 delta 仍追加，正文不丢。
    act(() => {
      client(1).events.event(replayEventFrame(2, 'token_delta', { text: 'A2' }));
    });
    expect(ref.current?.steps.map(({ seq, role, content }) => ({ seq, role, content })))
      .toEqual([
        { seq: 1, role: 'user', content: 'Q' },
        { seq: 2, role: 'assistant', content: 'A2' },
      ]);
    expect(close).toHaveBeenCalledTimes(1);

    // 非终态 synced 不关流；终态 synced 但从未见重放终态也不关流
    // （证明修复没有无条件恢复 replayTerminalSeen）。
    act(() => { client(1).events.synced(syncedFrame(2, 'running')); });
    await act(async () => {});
    expect(close).toHaveBeenCalledTimes(1);
    act(() => { client(1).events.synced(syncedFrame(3, 'succeeded')); });
    await act(async () => {});
    expect(ref.current?.status).toBe('succeeded');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('普通 attachStream 复位 syncedReceived：重建流的重放终态仍 defer 到 synced', async () => {
    const { close, ref } = setup();
    await act(async () => {});

    // stream #1 非终态 synced 使 syncedReceived=true；resync 后必须复位。
    act(() => { client(0).events.synced(syncedFrame(1, 'running')); });
    act(() => { client(0).events.resync_required(resyncFrame()); });
    expect(clients()).toHaveLength(2);
    expect(close).toHaveBeenCalledTimes(1);

    // 若 syncedReceived 未复位，此终态事件会立即关流；复位后应只 defer。
    act(() => {
      client(1).events.event(replayEventFrame(2, 'session_finished', {
        status: 'succeeded', totalSteps: 2,
      }));
    });
    expect(ref.current?.status).toBe('succeeded');
    expect(close).toHaveBeenCalledTimes(1);

    act(() => { client(1).events.synced(syncedFrame(2, 'succeeded')); });
    await act(async () => {});
    expect(close).toHaveBeenCalledTimes(2);
  });
});
