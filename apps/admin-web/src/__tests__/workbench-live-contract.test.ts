/**
 * P0 契约对齐：用后端真实 SSE 帧（`event: event` / `event: delta`）驱动前端时间线。
 * 这些测试禁止使用前端自造的顶层 type 字段作为输入，那是假绿的根源。
 */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useWorkbenchLiveSession,
} from '../hooks/workbench/useWorkbenchLiveSession';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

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
  query: () => Record<string, number>;
  events: Record<string, (e: { data: string }) => void>;
  onStatus?: (status: string) => void;
};

function captured(index = 0): CapturedOptions {
  return createSseClientMock.mock.calls[index]?.[0] as CapturedOptions;
}

function detail(status = 'running'): WorkbenchSessionDetail {
  return {
    sessionId: 'sess-A',
    kind: 'chat',
    status,
    stepCount: 1,
    steps: [{ seq: 1, role: 'user', content: 'hello' }],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
  };
}

type SetupInput = {
  autoLive?: boolean;
  fetchDetail?: (id: string) => Promise<WorkbenchSessionDetail | null>;
};

function setup(input: SetupInput = {}) {
  const close = vi.fn();
  createSseClientMock.mockReset().mockImplementation((options: CapturedOptions) => {
    if (input.autoLive) options.onStatus?.('live');
    return { close };
  });

  const ref = { current: detail() };
  const lastSeqRef = { current: 0 };
  const fetchDetail = input.fetchDetail ?? vi.fn(async () => ref.current);
  const setDetail = vi.fn((next: WorkbenchSessionDetail | null) => {
    if (next) ref.current = next;
  });
  const setStreamStatus = vi.fn();
  const setHistoryTruncated = vi.fn();
  const hook = renderHook(() => useWorkbenchLiveSession({
    sessionId: 'sess-A',
    detailRef: ref,
    lastSeqRef,
    setDetail,
    setStreamStatus,
    setHistoryTruncated,
    fetchDetail,
    onUnauthorized: vi.fn(),
  }));
  return { close, ref, lastSeqRef, fetchDetail, setStreamStatus, setHistoryTruncated, ...hook };
}

beforeEach(() => {
  vi.stubGlobal('EventSource', class FakeEventSource {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('工作台 SSE 真实帧契约', () => {
  it('只订阅后端真实事件名，event/delta 帧真正增长时间线文本', async () => {
    const { ref } = setup();
    await act(async () => {});
    const { events } = captured();

    expect(Object.keys(events).sort()).toEqual(
      ['delta', 'error', 'event', 'heartbeat', 'lost', 'resync', 'resync_required', 'synced'].sort(),
    );

    act(() => {
      events.event({
        data: JSON.stringify({
          seq: 2,
          kind: 'token_delta',
          payload: { text: 'Hello' },
          createdAt: '2026-01-01T00:00:00.000Z',
        }),
      });
    });
    expect(ref.current.steps.find((s) => s.seq === 2)?.content).toBe('Hello');

    // 后端实时 delta 没有 seq：必须续写到当前步骤，而不是每个 token 新建一步。
    act(() => {
      events.delta({
        data: JSON.stringify({ type: 'token_delta', text: ' world' }),
      });
    });
    expect(ref.current.steps.find((s) => s.seq === 2)?.content).toBe('Hello world');
  });

  it('event.kind=status_changed / tool_call_* 驱动状态与工具卡', async () => {
    const { ref } = setup();
    await act(async () => {});
    const { events } = captured();

    act(() => {
      events.event({
        data: JSON.stringify({
          seq: 3,
          kind: 'status_changed',
          payload: { status: 'waiting_input' },
          createdAt: '2026-01-01T00:00:00.000Z',
        }),
      });
    });
    expect(ref.current.status).toBe('waiting_input');

    act(() => {
      events.event({
        data: JSON.stringify({
          seq: 4,
          kind: 'tool_call_recorded',
          payload: { toolCallId: 'tc-1', toolName: 'read_file', status: 'in_flight' },
          createdAt: '2026-01-01T00:00:01.000Z',
        }),
      });
    });
    expect(ref.current.toolCalls).toEqual([
      expect.objectContaining({ id: 'tc-1', toolName: 'read_file', status: 'in_flight' }),
    ]);
    // 工具状态不能污染会话状态。
    expect(ref.current.status).toBe('waiting_input');

    act(() => {
      events.delta({
        data: JSON.stringify({ type: 'tool_call_delta', name: 'write_file', args: { path: 'x' } }),
      });
    });
    expect(ref.current.toolCalls.some((call) => (
      call.toolName === 'write_file' && call.status === 'in_flight'
    ))).toBe(true);
  });

  it('bootstrap 首帧抖动后，轮询恢复即重建 live SSE', async () => {
    const fetchDetail = vi.fn(async () => detail())
      .mockRejectedValueOnce(Object.assign(new Error('transient'), { status: 500 }));
    const { setStreamStatus } = setup({ fetchDetail, autoLive: true });

    await waitFor(() => expect(createSseClientMock).toHaveBeenCalledTimes(1));
    expect(fetchDetail).toHaveBeenCalledTimes(2);
    expect(setStreamStatus).toHaveBeenCalledWith('polling');
    expect(setStreamStatus).toHaveBeenCalledWith('live');
  });

  it('synced 帧的 truncated/hasMore 提升为页面可见截断态', async () => {
    const { setHistoryTruncated } = setup();
    await act(async () => {});
    const { events } = captured();

    act(() => {
      events.synced({
        data: JSON.stringify({
          sessionId: 'sess-A',
          lastSeq: 5000,
          status: 'running',
          activeStream: false,
          hasMore: true,
          truncated: true,
        }),
      });
    });
    expect(setHistoryTruncated).toHaveBeenCalledWith(true);

    act(() => {
      events.synced({
        data: JSON.stringify({
          sessionId: 'sess-A',
          lastSeq: 5001,
          status: 'running',
          activeStream: true,
          hasMore: false,
          truncated: false,
        }),
      });
    });
    expect(setHistoryTruncated).toHaveBeenLastCalledWith(false);
  });
});
