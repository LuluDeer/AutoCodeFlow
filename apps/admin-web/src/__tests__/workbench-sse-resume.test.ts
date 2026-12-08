/**
 * P2 SSE 恢复游标：后端以 `seq > fromSeq` 重放，前端必须用 lastSeq 本身；
 * resync_required 必须重建 SSE，不能只做 REST 重取。
 */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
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

/**
 * R274：`promotedFromPolling` 在第一次 healthy poll 提升后永久留在 true，
 * 第二次 SSE 断连无法再 polling→live，用户被永久困在 REST 轮询与降级横幅。
 * 修法在 `attachStream()` 复位该额度：每个新 SSE client 都允许一次提升。
 * 下面第一条用例是先红后绿的判据——修复前第二次断连只有 2 个 client，
 * streamStatus 永停 'polling'；其余三条是对照组，证明既有语义未被破坏。
 */
describe('R274：SSE 断连后 polling→live 提升可重复发生', () => {
  function setupLive(
    impl?: (id: string) => Promise<WorkbenchSessionDetail | null>,
    sessionId = 'sess-A',
  ) {
    const close = vi.fn();
    // 模拟真实 createSseClient：连接建立即回调 onStatus('live')。
    createSseClientMock.mockReset().mockImplementation((options: CapturedOptions) => {
      options.onStatus?.('live');
      return { close };
    });
    const ref = { current: detail('running') };
    const lastSeqRef = { current: 0 };
    const fetchDetail = vi.fn(async (id: string) => (
      impl ? impl(id) : ref.current
    ));
    const setDetail = vi.fn((next: WorkbenchSessionDetail | null) => {
      if (next) ref.current = next;
    });
    const setStreamStatus = vi.fn();
    const hook = renderHook(
      ({ sid }: { sid: string }) => useWorkbenchLiveSession({
        sessionId: sid,
        detailRef: ref,
        lastSeqRef,
        setDetail,
        setStreamStatus,
        fetchDetail,
        onUnauthorized: vi.fn(),
      }),
      { initialProps: { sid: sessionId } },
    );
    return { close, ref, lastSeqRef, fetchDetail, setDetail, setStreamStatus, ...hook };
  }

  function statuses(setStreamStatus: ReturnType<typeof vi.fn>): string[] {
    return setStreamStatus.mock.calls.map((args) => args[0] as string);
  }

  it('两次 reconnecting→healthy poll→live 产生 3 个 SSE client，终态不再 polling', async () => {
    const { setStreamStatus, unmount } = setupLive();
    await act(async () => {});
    expect(captured()).toHaveLength(1); // bootstrap

    await act(async () => { captured()[0].onStatus?.('reconnecting'); });
    expect(statuses(setStreamStatus)).toContain('polling');
    expect(captured()).toHaveLength(2); // 第 1 次轮询恢复
    expect(setStreamStatus).toHaveBeenLastCalledWith('live');

    await act(async () => { captured()[1].onStatus?.('reconnecting'); });
    // 修复前：promotedFromPolling 仍为 true ⇒ 无第 3 个 client、永停 polling。
    expect(captured()).toHaveLength(3);
    expect(setStreamStatus).toHaveBeenLastCalledWith('live');
    expect(statuses(setStreamStatus).slice(-1)[0]).toBe('live');
    unmount();
  });

  it('对照组：bootstrap transient 失败仍先 polling 再恢复一次 live', async () => {
    let calls = 0;
    const { fetchDetail, setStreamStatus, unmount } = setupLive(async () => {
      if (++calls === 1) throw Object.assign(new Error('transient'), { status: 500 });
      return detail('running');
    });
    await waitFor(() => expect(captured()).toHaveLength(1));
    expect(fetchDetail).toHaveBeenCalledTimes(2);
    expect(statuses(setStreamStatus)).toEqual(['polling', 'live']);
    unmount();
  });

  it('对照组：轮询快照为终态时停止轮询、不再建 SSE', async () => {
    let calls = 0;
    const { fetchDetail, setStreamStatus, unmount } = setupLive(async () => (
      ++calls === 1 ? detail('running') : detail('succeeded')
    ));
    await act(async () => {});
    expect(captured()).toHaveLength(1);

    await act(async () => { captured()[0].onStatus?.('reconnecting'); });
    expect(captured()).toHaveLength(1); // 终态不重建
    expect(fetchDetail).toHaveBeenCalledTimes(2);
    expect(statuses(setStreamStatus).slice(-1)[0]).toBe('polling'); // 无 live 提升
    unmount();
  });

  it('对照组：切会话后提升额度重置，新会话首次断连仍能从 polling 恢复 live', async () => {
    const { rerender, setStreamStatus, unmount } = setupLive(
      async (id) => ({ ...detail('running'), sessionId: id }),
    );
    await act(async () => {});
    await act(async () => { captured()[0].onStatus?.('reconnecting'); });
    expect(captured()).toHaveLength(2);

    rerender({ sid: 'sess-B' });
    await act(async () => {});
    expect(captured()).toHaveLength(3);
    await act(async () => { captured()[2].onStatus?.('reconnecting'); });
    expect(captured()).toHaveLength(4);
    expect(setStreamStatus).toHaveBeenLastCalledWith('live');
    unmount();
  });
});
