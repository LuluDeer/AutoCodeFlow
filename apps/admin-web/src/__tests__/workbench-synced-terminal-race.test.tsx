/**
 * R244：terminal `synced` 与 REST 详情的竞态。
 *
 * 后端 `agent-event-stream.service.ts` 在重放之后重新 `findById`，因此
 * `synced.status` 是权威终态；而 `synced` 分支旧实现只把状态交给 REST 落地，
 * REST 慢/失败时 UI 会永久停在 running。本组用例锁定：终态 synced 必须在帧的
 * 同步阶段立即收敛 status，且不依赖 REST；迟到的 running REST 不得回退；
 * 非终态仍走原合并/跳 REST 语义；resync rebuild 后旧 epoch 帧不得覆盖新状态。
 *
 * 反证：这些用例在旧实现（synced 终态只 `fetchDetail().then(applySnapshot)`）上
 * 第一条断言即红（status 仍为 running）。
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
  events: Record<string, (e: { data: string }) => void>;
  onStatus?: (status: string) => void;
};

/** 每次 attachStream（含 rebuild）都会新增一个 client；按序号取，便于跨 epoch 断言。 */
function clients(): CapturedOptions[] {
  return createSseClientMock.mock.calls.map((call) => call[0] as CapturedOptions);
}

function client(index = 0): CapturedOptions {
  const captured = clients()[index];
  if (!captured) throw new Error(`no SSE client #${index}`);
  return captured;
}

function detail(
  steps: WorkbenchStep[] = [
    { seq: 1, role: 'user', content: '问题' },
    { seq: 2, role: 'assistant', content: 'A' },
  ],
  overrides: Partial<WorkbenchSessionDetail> = {},
): WorkbenchSessionDetail {
  return {
    sessionId: 'sess-race',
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

function syncedFrame(payload: Record<string, unknown>): { data: string } {
  return { data: JSON.stringify({ sessionId: 'sess-race', ...payload }) };
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(
  initial: WorkbenchSessionDetail | null,
  fetchDetail: (id: string) => Promise<WorkbenchSessionDetail | null>,
) {
  const close = vi.fn();
  createSseClientMock.mockReset().mockImplementation(() => ({ close }));
  const ref = { current: initial };
  const lastSeqRef = { current: 0 };
  const setDetail = vi.fn((next: WorkbenchSessionDetail | null) => {
    ref.current = next;
  });
  const setStreamStatus = vi.fn();
  const setHistoryTruncated = vi.fn();
  const hook = renderHook(() => useWorkbenchLiveSession({
    sessionId: 'sess-race',
    detailRef: ref,
    lastSeqRef,
    setDetail,
    setStreamStatus,
    setHistoryTruncated,
    fetchDetail,
    onUnauthorized: vi.fn(),
  }));
  return { close, ref, lastSeqRef, fetchDetail, setDetail, setStreamStatus, setHistoryTruncated, ...hook };
}

/** 首调 = bootstrap 权威首屏；之后统一返回传入的待决 Promise。 */
function fetchWithPendingRest(
  initial: WorkbenchSessionDetail,
  pending: Promise<WorkbenchSessionDetail | null>,
) {
  let call = 0;
  return vi.fn(async () => {
    call += 1;
    return call === 1 ? initial : pending;
  });
}

beforeEach(() => {
  vi.stubGlobal('EventSource', class FakeEventSource {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('terminal synced：status 立即收敛且不依赖 REST（R244）', () => {
  it('REST 挂起时，terminal synced 的同步阶段就把 status 置为 succeeded', async () => {
    const initial = detail();
    const rest = deferred<WorkbenchSessionDetail | null>();
    const fetchDetail = fetchWithPendingRest(initial, rest.promise);
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});
    expect(fetchDetail).toHaveBeenCalledTimes(1); // bootstrap

    act(() => {
      client().events.synced(syncedFrame({ lastSeq: 5, status: 'succeeded' }));
    });

    // 不等待 REST：帧处理后的同步阶段必须已经收敛。
    expect(ref.current?.status).toBe('succeeded');
    await act(async () => {});
    expect(fetchDetail).toHaveBeenCalledTimes(2); // synced 仍会拉 REST 补齐 steps
    expect(ref.current?.status).toBe('succeeded');
  });

  it('REST 失败时，terminal synced 的终态保持且不回退', async () => {
    const initial = detail();
    let call = 0;
    const fetchDetail = vi.fn(async () => {
      call += 1;
      if (call === 1) return initial;
      throw new Error('detail offline');
    });
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});

    act(() => {
      client().events.synced(syncedFrame({ lastSeq: 6, status: 'failed' }));
    });
    expect(ref.current?.status).toBe('failed');

    await act(async () => {});
    expect(ref.current?.status).toBe('failed');
  });

  it('迟到的 REST 成功但 status=running 时，不能把已收敛的终态打回 running', async () => {
    const initial = detail();
    const rest = deferred<WorkbenchSessionDetail | null>();
    const fetchDetail = fetchWithPendingRest(initial, rest.promise);
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});

    act(() => {
      client().events.synced(syncedFrame({ lastSeq: 7, status: 'succeeded' }));
    });
    expect(ref.current?.status).toBe('succeeded');

    // 滞后快照：仍是 running，且 conclusion=null（生产读面形态）。
    await act(async () => {
      rest.resolve(detail(undefined, { status: 'running', conclusion: null }));
    });
    expect(ref.current?.status).toBe('succeeded');
  });

  it('终态 synced 带累计 snapshot 时也不改 steps，终态 status 仍同步收敛', async () => {
    const initial = detail();
    const rest = deferred<WorkbenchSessionDetail | null>();
    const fetchDetail = fetchWithPendingRest(initial, rest.promise);
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});

    act(() => {
      client().events.synced(syncedFrame({
        lastSeq: 8,
        status: 'succeeded',
        snapshot: { content: '迟到累计文本' },
      }));
    });

    expect(ref.current?.status).toBe('succeeded');
    // R261：snapshot 是会话级累计文本，不得写进 steps。
    expect(ref.current?.steps).toEqual(initial.steps);
  });
});

describe('非终态 synced：原合并/跳 REST 语义保持不变', () => {
  it('非终态且带 content snapshot 时直接合并并跳过额外 REST', async () => {
    const initial = detail();
    const fetchDetail = vi.fn(async () => initial);
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});

    act(() => {
      client().events.synced(syncedFrame({
        lastSeq: 9,
        status: 'running',
        snapshot: { content: 'ABC' },
      }));
    });
    await act(async () => {});

    expect(fetchDetail).toHaveBeenCalledTimes(1); // 仅 bootstrap
    expect(ref.current?.steps.find((step) => step.seq === 2)?.content).toBe('ABC');
    expect(ref.current?.status).toBe('running');
  });

  it('非终态且无 snapshot 时仍走 REST 补齐', async () => {
    const initial = detail();
    const server = detail(undefined, { status: 'waiting_input' });
    let call = 0;
    const fetchDetail = vi.fn(async () => (++call === 1 ? initial : server));
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});

    act(() => {
      client().events.synced(syncedFrame({ lastSeq: 10, status: 'waiting_input' }));
    });
    await act(async () => {});

    expect(fetchDetail).toHaveBeenCalledTimes(2);
    expect(ref.current?.status).toBe('waiting_input');
  });
});

describe('resync rebuild：旧 epoch 帧不能覆盖新状态', () => {
  it('已收敛终态后 rebuild，旧 epoch 的 running synced 帧被丢弃', async () => {
    const initial = detail();
    const syncedRest = deferred<WorkbenchSessionDetail | null>();
    const rebuildRest = deferred<WorkbenchSessionDetail | null>();
    let call = 0;
    const fetchDetail = vi.fn(async () => {
      call += 1;
      if (call === 1) return initial;
      return call === 2 ? syncedRest.promise : rebuildRest.promise;
    });
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});

    act(() => {
      client(0).events.synced(syncedFrame({ lastSeq: 11, status: 'succeeded' }));
    });
    expect(ref.current?.status).toBe('succeeded');

    // resync_required 触发 rebuildStream：epoch 自增并创建新的 SSE client。
    act(() => {
      client(0).events.resync_required({
        data: JSON.stringify({ type: 'resync_required', reason: 'subscriber_queue_overflow' }),
      });
    });
    expect(clients()).toHaveLength(2);

    // 旧客户端缓存的 handler 带着旧 epoch，必须被 guard 丢弃。
    act(() => {
      client(0).events.synced(syncedFrame({ lastSeq: 12, status: 'running' }));
    });
    expect(ref.current?.status).toBe('succeeded');
    await act(async () => {});
    expect(ref.current?.status).toBe('succeeded');
  });

  it('rebuild 前旧 epoch 的终态 synced 帧也被丢弃（running 不被误置终态）', async () => {
    const initial = detail();
    const rest = deferred<WorkbenchSessionDetail | null>();
    const fetchDetail = fetchWithPendingRest(initial, rest.promise);
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});

    act(() => {
      client(0).events.resync_required({
        data: JSON.stringify({ type: 'resync_required', reason: 'subscriber_queue_overflow' }),
      });
    });
    expect(clients()).toHaveLength(2);

    act(() => {
      client(0).events.synced(syncedFrame({ lastSeq: 13, status: 'succeeded' }));
    });
    expect(ref.current?.status).toBe('running');
    await act(async () => {});
    expect(ref.current?.status).toBe('running');
  });
});
