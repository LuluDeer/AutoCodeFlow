/**
 * R246：重放期 terminal durable event 与 synced 权威边界的竞态。
 *
 * 后端 `streamSession` 先重放 agent_events 里的 durable `event` 帧，再发
 * `synced` 边界；`session_finished` 的 payload 只有计数与 status（不含
 * conclusion/steps/artifacts/waitingFor/errorMessage）——权威数据只能由
 * `synced` 分支触发的 REST `fetchDetail` 补齐。
 *
 * 旧实现在重放终态 `event` 帧上立即 `streamEpoch += 1; client.close()`，
 * 后续 `synced` 被 epoch guard 丢弃，REST 永不补数据：UI 只剩 bootstrap
 * 陈旧快照 + 重放帧，conclusion/artifacts 等永久丢失。本组用例先锁红例，
 * 再锁定修复后的语义：重放终态只收敛 status、保持流存活；synced 到达后
 * 照常收敛 status + REST merge，再关闭流；synced 之后的 live 终态仍立即关闭。
 *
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
    sessionId: 'sess-replay',
    kind: 'chat',
    status: 'running',
    conclusion: null,
    errorMessage: null,
    waitingFor: null,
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

/** 重放期 durable 帧：`event: event` 的 payload 形态。 */
function replayEventFrame(seq: number, kind: string, payload: Record<string, unknown>) {
  return {
    data: JSON.stringify({
      sessionId: 'sess-replay',
      seq,
      kind,
      payload,
      createdAt: '2026-01-01T00:00:00.000Z',
    }),
  };
}

function syncedFrame(payload: Record<string, unknown>) {
  return { data: JSON.stringify({ sessionId: 'sess-replay', ...payload }) };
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
    sessionId: 'sess-replay',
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

/** 与 synced-only 对照用的权威终态 REST 快照。 */
function authoritative() {
  return detail(
    [
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'A' },
      { seq: 3, role: 'assistant', content: '权威完整答案' },
    ],
    {
      status: 'succeeded',
      conclusion: { answer: '权威结论' },
      artifacts: [{ id: 'a1', name: 'report.txt', size: 12 }],
      waitingFor: null,
      errorMessage: null,
    },
  );
}

/** 重放期：step_appended + session_finished（终态先于 synced 到达）。 */
function emitReplayTerminal() {
  act(() => {
    client().events.event(replayEventFrame(3, 'step_appended', {
      stepSeq: 3, role: 'assistant', content: '重放临时文本',
    }));
    client().events.event(replayEventFrame(4, 'session_finished', {
      status: 'succeeded', totalSteps: 3,
    }));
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

describe('重放终态 event 先到：synced 权威补齐路径（R246 红例）', () => {
  it('REST 成功时，synced 仍补齐权威 steps/conclusion/artifacts，且终态不回退', async () => {
    const initial = detail();
    const final = authoritative();
    const rest = deferred<WorkbenchSessionDetail | null>();
    const fetchDetail = fetchWithPendingRest(initial, rest.promise);
    const { ref, close } = setup(initial, fetchDetail);
    await act(async () => {});
    expect(fetchDetail).toHaveBeenCalledTimes(1); // bootstrap

    emitReplayTerminal();
    expect(ref.current?.status).toBe('succeeded');
    // 重放期不能关闭：否则后端随后发出的 synced 被 epoch guard 丢弃。
    expect(close).not.toHaveBeenCalled();

    // 后端权威边界仍必须被处理并触发 REST 补齐。
    act(() => {
      client().events.synced(syncedFrame({ lastSeq: 4, status: 'succeeded' }));
    });
    expect(fetchDetail).toHaveBeenCalledTimes(2); // synced 拉 REST

    await act(async () => { rest.resolve(final); });
    expect(ref.current?.status).toBe('succeeded');
    expect(ref.current?.steps).toEqual(final.steps);
    expect(ref.current?.conclusion).toEqual({ answer: '权威结论' });
    expect(ref.current?.artifacts).toEqual([{ id: 'a1', name: 'report.txt', size: 12 }]);
    // synced 边界处理完再关闭流。
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('REST 延迟期间 UI 已终态；REST 失败时终态保持且流在 synced 后关闭', async () => {
    const initial = detail();
    let call = 0;
    const fetchDetail = vi.fn(async () => {
      call += 1;
      if (call === 1) return initial;
      throw new Error('detail offline');
    });
    const { ref, close } = setup(initial, fetchDetail);
    await act(async () => {});

    emitReplayTerminal();
    expect(ref.current?.status).toBe('succeeded');
    expect(close).not.toHaveBeenCalled();

    act(() => {
      client().events.synced(syncedFrame({ lastSeq: 4, status: 'succeeded' }));
    });
    expect(ref.current?.status).toBe('succeeded');
    await act(async () => {});
    expect(ref.current?.status).toBe('succeeded');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('REST 成功但 status 滞后为 running 时，终态与权威 steps 仍不丢', async () => {
    const initial = detail();
    const final = authoritative();
    const rest = deferred<WorkbenchSessionDetail | null>();
    const fetchDetail = fetchWithPendingRest(initial, rest.promise);
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});

    emitReplayTerminal();
    act(() => {
      client().events.synced(syncedFrame({ lastSeq: 4, status: 'succeeded' }));
    });
    await act(async () => {
      rest.resolve(detail(final.steps, { status: 'running', conclusion: null }));
    });
    expect(ref.current?.status).toBe('succeeded');
    // 滞后 running REST 走 mergeSyncedSteps（会补 createdAt:null），只断言正文不丢。
    expect(ref.current?.steps.map(({ seq, role, content }) => ({ seq, role, content })))
      .toEqual(final.steps.map(({ seq, role, content }) => ({ seq, role, content })));
  });
});

describe('对照与边界', () => {
  it('synced-only 路径：同一权威 REST 下收敛到相同 steps/conclusion', async () => {
    const initial = detail();
    const final = authoritative();
    const rest = deferred<WorkbenchSessionDetail | null>();
    const fetchDetail = fetchWithPendingRest(initial, rest.promise);
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});

    // 无重放终态事件，直接 synced。
    act(() => {
      client().events.synced(syncedFrame({ lastSeq: 4, status: 'succeeded' }));
    });
    expect(ref.current?.status).toBe('succeeded');
    expect(fetchDetail).toHaveBeenCalledTimes(2);
    await act(async () => { rest.resolve(final); });

    expect(ref.current?.steps).toEqual(final.steps);
    expect(ref.current?.conclusion).toEqual(final.conclusion);
    expect(ref.current?.artifacts).toEqual(final.artifacts);
  });

  it('仅重放终态 event（synced 未到）时收敛 status 但保持流存活', async () => {
    const initial = detail();
    const fetchDetail = vi.fn(async () => initial);
    const { ref, close } = setup(initial, fetchDetail);
    await act(async () => {});

    act(() => {
      client().events.event(replayEventFrame(4, 'session_finished', {
        status: 'succeeded', totalSteps: 3,
      }));
    });
    expect(ref.current?.status).toBe('succeeded');
    expect(close).not.toHaveBeenCalled();
    expect(fetchDetail).toHaveBeenCalledTimes(1); // 仅 bootstrap
  });

  it('synced 之后的 live 终态 event 仍立即关闭流', async () => {
    const initial = detail();
    const fetchDetail = vi.fn(async () => initial);
    const { ref, close } = setup(initial, fetchDetail);
    await act(async () => {});

    // 非终态 synced 带 snapshot：走合并并跳过额外 REST。
    act(() => {
      client().events.synced(syncedFrame({
        lastSeq: 4, status: 'running', snapshot: { content: 'ABC' },
      }));
    });
    await act(async () => {});
    expect(fetchDetail).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();

    // synced 之后的 live 终态必须立即关闭。
    act(() => {
      client().events.event(replayEventFrame(5, 'session_finished', {
        status: 'succeeded', totalSteps: 3,
      }));
    });
    expect(ref.current?.status).toBe('succeeded');
    expect(close).toHaveBeenCalledTimes(1);
  });
});
