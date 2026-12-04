/**
 * P2 SSE 恢复游标：后端以 `seq > fromSeq` 重放，前端必须用 lastSeq 本身；
 * resync_required 必须重建 SSE，不能只做 REST 重取。
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useWorkbenchLiveSession,
  workbenchStreamQuery,
} from '../hooks/workbench/useWorkbenchLiveSession';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const { createSseClientMock } = vi.hoisted(() => ({ createSseClientMock: vi.fn() }));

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
  const hook = renderHook(() => useWorkbenchLiveSession({
    sessionId: 'sess-A',
    detailRef: ref,
    lastSeqRef,
    setDetail,
    setStreamStatus: vi.fn(),
    fetchDetail,
    onUnauthorized: vi.fn(),
  }));
  return { close, ref, lastSeqRef, fetchDetail, setDetail, ...hook };
}

beforeEach(() => {
  vi.stubGlobal('EventSource', class FakeEventSource {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useWorkbenchLiveSession 游标与重建', () => {
  it('query 以 lastSeq 为 fromSeq，不再 +1', async () => {
    const { lastSeqRef } = setup();
    await act(async () => {});

    expect(workbenchStreamQuery(0)).toEqual({});
    expect(workbenchStreamQuery(9)).toEqual({ fromSeq: 9 });

    const first = captured()[0];
    expect(first.path).toBe('/workbench/sessions/sess-A/stream');
    expect(first.reconnect).toBe(false);
    expect(first.query()).toEqual({});

    act(() => {
      first.events.synced({ data: JSON.stringify({ type: 'synced', sessionId: 'sess-A', lastSeq: 9, status: 'running' }) });
    });
    expect(lastSeqRef.current).toBe(9);
    expect(first.query()).toEqual({ fromSeq: 9 });
  });

  it('resync_required 关闭旧流并按当前游标重建 SSE', async () => {
    const { close, lastSeqRef } = setup();
    await act(async () => {});

    const first = captured()[0];
    act(() => {
      first.events.synced({ data: JSON.stringify({ type: 'synced', sessionId: 'sess-A', lastSeq: 7, status: 'running' }) });
    });
    await act(async () => {});
    expect(lastSeqRef.current).toBe(7);

    act(() => {
      first.events.resync_required({ data: JSON.stringify({ type: 'resync_required', sessionId: 'sess-A', reason: 'subscriber_queue_overflow' }) });
    });
    await act(async () => {});

    expect(close).toHaveBeenCalled();
    expect(captured()).toHaveLength(2);
    expect(captured()[1].query()).toEqual({ fromSeq: 7 });
  });

  it('waiting_input 不关流，终态才关流（真实 event.kind 帧）', async () => {
    const { close } = setup();
    await act(async () => {});
    const first = captured()[0];

    act(() => {
      first.events.event({
        data: JSON.stringify({
          seq: 4,
          kind: 'status_changed',
          payload: { status: 'waiting_input' },
          createdAt: '2026-01-01T00:00:00.000Z',
        }),
      });
    });
    expect(close).not.toHaveBeenCalled();

    act(() => {
      first.events.event({
        data: JSON.stringify({
          seq: 5,
          kind: 'status_changed',
          payload: { status: 'succeeded' },
          createdAt: '2026-01-01T00:00:01.000Z',
        }),
      });
    });
    expect(close).toHaveBeenCalledTimes(1);
  });
});
