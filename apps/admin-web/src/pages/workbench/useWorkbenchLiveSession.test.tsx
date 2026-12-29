/**
 * R79-S4：工作台会话流「中断 / 恢复」契约。
 *
 * 覆盖三件事（当前全红：字段被解析边界丢弃）：
 * 1. `lost` 帧必须透出原因；resumable=false 时进入显式 lost 态并封流，不得自动重建 SSE。
 * 2. `synced.lostReason` 说明「上次为什么断」；普通 synced 清空该提示。
 * 3. `synced.readCursor` 参与未读判定：游标覆盖的事件不算未读；游标缺失按「未知」处理，
 *    绝不能当成 0（否则会把全部历史误标成未读）。
 * 4. `resync` 与 `resync_required` 同效（服务端两种事件名并存）。
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchLiveSession } from '../../hooks/workbench/useWorkbenchLiveSession';
import { hasUnreadBeyondCursor } from './stream';
import type { WorkbenchSessionDetail } from './types-public';

const { createSseClientMock } = vi.hoisted(() => ({ createSseClientMock: vi.fn() }));

vi.mock('../../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

type CapturedOptions = {
  path: string;
  reconnect: boolean;
  query: () => Record<string, string | number>;
  events: Record<string, (e: { data: string }) => void>;
  onMessage: (e: { data: string }) => void;
  onStatus?: (status: string) => void;
};

function captured(): CapturedOptions[] {
  return createSseClientMock.mock.calls.map((args) => args[0] as CapturedOptions);
}

function detail(status: string): WorkbenchSessionDetail {
  return {
    sessionId: 'sess-A',
    kind: 'chat',
    status,
    stepCount: 0,
    steps: [],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
  };
}

function setup() {
  const close = vi.fn();
  createSseClientMock.mockReset().mockImplementation(() => ({ close }));
  const ref = { current: detail('running') };
  const lastSeqRef = { current: 0 };
  const fetchDetail = vi.fn(async () => ref.current);
  const setDetail = vi.fn((next: WorkbenchSessionDetail | null) => {
    if (next) ref.current = next;
  });
  const setStreamStatus = vi.fn();
  const onStreamLost = vi.fn();
  const onReconnectReason = vi.fn();
  const onReadCursor = vi.fn();
  const onSynced = vi.fn();
  const hook = renderHook(() => useWorkbenchLiveSession({
    sessionId: 'sess-A',
    detailRef: ref,
    lastSeqRef,
    setDetail,
    setStreamStatus,
    fetchDetail,
    onUnauthorized: vi.fn(),
    onStreamLost,
    onReconnectReason,
    onReadCursor,
    onSynced,
  }));
  return {
    close, ref, lastSeqRef, fetchDetail, setDetail, setStreamStatus,
    onStreamLost, onReconnectReason, onReadCursor, onSynced, ...hook,
  };
}

beforeEach(() => {
  vi.stubGlobal('EventSource', class FakeEventSource {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useWorkbenchLiveSession lost and resume', () => {
  it('lost frame surfaces reason; resumable=false enters lost and closes the stream without rebuilding', async () => {
    const { close, setStreamStatus, onStreamLost } = setup();
    await act(async () => {});
    const first = captured()[0];

    act(() => {
      first.events.lost({
        data: JSON.stringify({
          sessionId: 'sess-A',
          reason: 'worker_exit',
          exitCode: 1,
          signal: 'SIGTERM',
          resumable: false,
        }),
      });
    });
    await act(async () => {});

    expect(onStreamLost).toHaveBeenCalledWith({
      reason: 'worker_exit',
      resumable: false,
      exitCode: 1,
      signal: 'SIGTERM',
    });
    expect(setStreamStatus).toHaveBeenCalledWith('lost');
    expect(close).toHaveBeenCalled();
    expect(captured()).toHaveLength(1);
  });

  it('synced.lostReason surfaces the reconnect reason; a plain synced clears it', async () => {
    const { onReconnectReason } = setup();
    await act(async () => {});
    const first = captured()[0];

    act(() => {
      first.events.synced({
        data: JSON.stringify({
          type: 'synced',
          sessionId: 'sess-A',
          lastSeq: 12,
          status: 'running',
          lostReason: 'network_lost',
        }),
      });
    });
    expect(onReconnectReason).toHaveBeenLastCalledWith('network_lost');

    act(() => {
      first.events.synced({
        data: JSON.stringify({ type: 'synced', sessionId: 'sess-A', lastSeq: 13, status: 'running' }),
      });
    });
    expect(onReconnectReason).toHaveBeenLastCalledWith(null);
  });

  it('readCursor-covered events are not unread; a missing cursor stays unknown (never 0)', async () => {
    const { onReadCursor } = setup();
    await act(async () => {});
    const first = captured()[0];

    act(() => {
      first.events.synced({
        data: JSON.stringify({
          type: 'synced',
          sessionId: 'sess-A',
          lastSeq: 50,
          status: 'running',
          readCursor: 50,
        }),
      });
    });

    expect(onReadCursor).toHaveBeenLastCalledWith(50);
    expect(hasUnreadBeyondCursor(50, 50)).toBe(false);
    expect(hasUnreadBeyondCursor(50, 40)).toBe(true);
    expect(hasUnreadBeyondCursor(50, 0)).toBe(true);
    // 游标缺失 = 未知：null 而不是 false/true，UI 不得据此误清或误报未读。
    expect(hasUnreadBeyondCursor(50, null)).toBeNull();
    expect(hasUnreadBeyondCursor(50, undefined)).toBeNull();
  });

  it('R82-X4: onSynced reports real arrival timestamps on live and on synced frames', async () => {
    const { onSynced } = setup();
    await act(async () => {});
    const first = captured()[0];
    expect(onSynced).not.toHaveBeenCalled();

    act(() => { first.onStatus?.('live'); });
    expect(onSynced).toHaveBeenCalledTimes(1);
    expect(typeof onSynced.mock.calls[0][0]).toBe('number');

    const before = Date.now();
    act(() => {
      first.events.synced({
        data: JSON.stringify({ type: 'synced', sessionId: 'sess-A', lastSeq: 3, status: 'running' }),
      });
    });
    expect(onSynced).toHaveBeenCalledTimes(2);
    expect(onSynced.mock.calls[1][0]).toBeGreaterThanOrEqual(before);
    expect(onSynced.mock.calls[1][0]).toBeLessThanOrEqual(Date.now());
  });

  it('R82-X5: heartbeat only refreshes liveness (onSynced) - no cursor advance, no extra fetch, no unread', async () => {
    const { onSynced, lastSeqRef, fetchDetail, onReadCursor, onStreamLost } = setup();
    await act(async () => {});
    const first = captured()[0];

    act(() => {
      first.events.synced({
        data: JSON.stringify({ type: 'synced', sessionId: 'sess-A', lastSeq: 7, status: 'running' }),
      });
    });
    await act(async () => {});
    expect(lastSeqRef.current).toBe(7);
    const syncedCalls = onSynced.mock.calls.length;
    const fetchCalls = fetchDetail.mock.calls.length;
    const cursorAckCallCount = onReadCursor.mock.calls.length;
    const lostCalls = onStreamLost.mock.calls.length;

    const before = Date.now();
    act(() => {
      first.events.heartbeat({ data: JSON.stringify({ ts: before }) });
    });

    expect(onSynced).toHaveBeenCalledTimes(syncedCalls + 1);
    expect(onSynced.mock.calls[syncedCalls][0]).toBeGreaterThanOrEqual(before);
    expect(lastSeqRef.current).toBe(7);
    expect(fetchDetail).toHaveBeenCalledTimes(fetchCalls);
    expect(onReadCursor).toHaveBeenCalledTimes(cursorAckCallCount);
    expect(onStreamLost).toHaveBeenCalledTimes(lostCalls);
  });

  it('resync behaves like resync_required: closes the old stream and rebuilds from the cursor', async () => {
    const { close, lastSeqRef } = setup();
    await act(async () => {});
    const first = captured()[0];

    act(() => {
      first.events.synced({
        data: JSON.stringify({ type: 'synced', sessionId: 'sess-A', lastSeq: 7, status: 'running' }),
      });
    });
    await act(async () => {});
    expect(lastSeqRef.current).toBe(7);

    act(() => {
      first.events.resync({
        data: JSON.stringify({
          type: 'resync',
          sessionId: 'sess-A',
          reason: 'generation_mismatch',
          generation: 'g-2',
          baseSequence: 3,
        }),
      });
    });
    await act(async () => {});

    expect(close).toHaveBeenCalled();
    expect(captured()).toHaveLength(2);
    expect(captured()[1].query()).toEqual({ fromSeq: 7 });
  });
});
