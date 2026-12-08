/**
 * R260-P3：`useWorkbenchSession` 的 popstate/URL 切换只更新 sessionId，
 * `detailRef` 与 `lastSeqRef` 仍是旧会话。切换 session 必须清空旧 detail、
 * 重置 SSE 游标；否则新 session 的流会带旧 `fromSeq` 漏掉前半段事件，
 * bootstrap 返回 null 时还会把旧会话时间线留在页面上。
 *
 * 反证：未重置 lastSeqRef 时，下面第一条用例的新流 query() 会是
 * `{ fromSeq: 10 }` 而不是 `{}`；未清 detail 时第二条会保留 'A-old'。
 * Level: 单测 / 内存替身（SSE 与 REST 均 mock）。
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchLiveSession } from '../hooks/workbench/useWorkbenchLiveSession';
import type {
  WorkbenchSessionDetail,
  WorkbenchStep,
} from '../pages/workbench/types-public';

const { createSseClientMock } = vi.hoisted(() => ({
  createSseClientMock: vi.fn(),
}));

vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

type CapturedOptions = {
  query: () => Record<string, string | number>;
  events: Record<string, (e: { data: string }) => void>;
};

function detail(
  sessionId: string,
  steps: WorkbenchStep[],
  overrides: Partial<WorkbenchSessionDetail> = {},
): WorkbenchSessionDetail {
  return {
    sessionId,
    kind: 'chat',
    status: 'running',
    stepCount: steps.length,
    steps,
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
    ...overrides,
  };
}

function setup(
  initialSessionId: string,
  fetchDetail: (id: string) => Promise<WorkbenchSessionDetail | null>,
) {
  const close = vi.fn();
  createSseClientMock.mockReset().mockImplementation(() => ({ close }));
  const ref: { current: WorkbenchSessionDetail | null } = { current: null };
  const lastSeqRef = { current: 0 };
  const setDetail = vi.fn((next: WorkbenchSessionDetail | null) => {
    ref.current = next;
  });
  const setStreamStatus = vi.fn();
  const setHistoryTruncated = vi.fn();
  const hook = renderHook(
    ({ sessionId }: { sessionId: string }) => useWorkbenchLiveSession({
      sessionId,
      detailRef: ref,
      lastSeqRef,
      setDetail,
      setStreamStatus,
      setHistoryTruncated,
      fetchDetail,
      onUnauthorized: vi.fn(),
    }),
    { initialProps: { sessionId: initialSessionId } },
  );
  return {
    close,
    ref,
    lastSeqRef,
    fetchDetail,
    setDetail,
    setStreamStatus,
    setHistoryTruncated,
    ...hook,
  };
}

function captured(index: number): CapturedOptions {
  return createSseClientMock.mock.calls[index]?.[0] as CapturedOptions;
}

beforeEach(() => {
  vi.stubGlobal('EventSource', class FakeEventSource {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useWorkbenchLiveSession：跨 session 切换', () => {
  it('旧 session seq=10 不带到新 session：新流 query 无 fromSeq', async () => {
    const fetchDetail = vi.fn(async (id: string) => (
      id === 'sess-A'
        ? detail('sess-A', [{ seq: 1, role: 'user', content: 'A' }])
        : detail('sess-B', [{ seq: 1, role: 'user', content: 'B' }])
    ));
    const { rerender, lastSeqRef } = setup('sess-A', fetchDetail);
    await act(async () => {});
    expect(createSseClientMock).toHaveBeenCalledTimes(1);

    act(() => {
      captured(0).events.synced({
        data: JSON.stringify({
          sessionId: 'sess-A',
          lastSeq: 10,
          status: 'running',
          snapshot: { content: 'A-updated' },
        }),
      });
    });
    expect(lastSeqRef.current).toBe(10);
    expect(captured(0).query()).toEqual({ fromSeq: 10 });

    rerender({ sessionId: 'sess-B' });
    await act(async () => {});

    expect(lastSeqRef.current).toBe(0);
    expect(createSseClientMock).toHaveBeenCalledTimes(2);
    expect(captured(1).query()).toEqual({});
  });

  it('新 session bootstrap 返回 null 时清空旧 detail，不再显示旧会话时间线', async () => {
    const fetchDetail = vi.fn(async (id: string) => (
      id === 'sess-A'
        ? detail('sess-A', [{ seq: 1, role: 'assistant', content: 'A-old' }])
        : null
    ));
    const { rerender, ref, lastSeqRef, setDetail } = setup('sess-A', fetchDetail);
    await act(async () => {});
    expect(ref.current?.steps[0]?.content).toBe('A-old');

    act(() => {
      captured(0).events.synced({
        data: JSON.stringify({
          sessionId: 'sess-A',
          lastSeq: 10,
          status: 'running',
          snapshot: { content: 'A-streaming' },
        }),
      });
    });
    expect(lastSeqRef.current).toBe(10);

    rerender({ sessionId: 'sess-B' });
    await act(async () => {});

    expect(ref.current).toBeNull();
    expect(lastSeqRef.current).toBe(0);
    expect(setDetail).toHaveBeenCalledWith(null);
    // bootstrap 无 detail ⇒ 不建流，旧 cursor 也绝不会被新 session 复用。
    expect(createSseClientMock).toHaveBeenCalledTimes(1);
  });
});
