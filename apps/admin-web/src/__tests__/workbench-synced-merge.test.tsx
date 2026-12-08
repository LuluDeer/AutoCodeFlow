/**
 * R259/R260：SSE `synced` 边界与轮询/resync 的 REST 快照都可能只包含已落库
 * 步骤，而本地 detail 已有更长的流式 assistant/reasoning 内容（最后一拍 delta
 * 尚未落库）。全量 replace 会把已显示文本截短；本组用例锁定「bootstrap 首次
 * 加载 replace、其余同 session 快照按 seq 合并取更长」的契约。
 *
 * 反证（R260 修复前）：`startPolling` / `rebuildStream` 直接 `setDetail(server)`，
 * 本文件 polling / resync 用例在旧实现上会把 'A' 截成空串。
 *
 * R261 追加：`synced.snapshot` 是会话级累计文本，tool-loop 下按「尾部同类 step」
 * 归属会把上一轮正文重复进旧 assistant step；累计文本改为只落 detail 观测字段，
 * 终态由 REST 权威 steps 收敛。反证：把 `hasInterleavedToolStep` 分流关掉，
 * tool-loop 用例立即红（旧 assistant step 被改成累计文本）。
 * Level: 单测 / 内存替身（SSE 与 REST 均 mock）。
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchLiveSession } from '../hooks/workbench/useWorkbenchLiveSession';
import {
  mergeSyncedDetail,
  mergeWorkbenchLiveSnapshot,
  parseWorkbenchLiveSnapshot,
  type WorkbenchLiveTextDetail,
} from '../pages/workbench/stream';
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

function captured(): CapturedOptions {
  return createSseClientMock.mock.calls[0]?.[0] as CapturedOptions;
}

function detail(
  steps: WorkbenchStep[],
  overrides: Partial<WorkbenchSessionDetail> = {},
): WorkbenchSessionDetail {
  return {
    sessionId: 'sess-sync',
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

function sequentialFetch(...snapshots: WorkbenchSessionDetail[]) {
  let index = 0;
  return vi.fn(async () => snapshots[Math.min(index++, snapshots.length - 1)] ?? null);
}

function setup(
  initial: WorkbenchSessionDetail | null,
  fetchDetail: (id: string) => Promise<WorkbenchSessionDetail | null>,
) {
  const close = vi.fn();
  createSseClientMock.mockReset().mockImplementation(() => ({ close }));
  // `initial` 允许为 null 只为覆盖「bootstrap 首次加载无本地 detail」；bootstrap
  // 完成后 setDetail 会把它填上，其余用例都从非空 local detail 起步。
  const ref = { current: initial } as { current: WorkbenchSessionDetail };
  const lastSeqRef = { current: 0 };
  const setDetail = vi.fn((next: WorkbenchSessionDetail | null) => {
    if (next) ref.current = next;
  });
  const setStreamStatus = vi.fn();
  const setHistoryTruncated = vi.fn();
  const hook = renderHook(() => useWorkbenchLiveSession({
    sessionId: 'sess-sync',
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

beforeEach(() => {
  vi.stubGlobal('EventSource', class FakeEventSource {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('mergeSyncedDetail：synced REST 快照合并', () => {
  it('同 seq 同 role 保留本地更长的 assistant / reasoning 内容', () => {
    const local = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'reasoning', content: '本地更长的推理' },
      { seq: 3, role: 'assistant', content: '本地更长的回答' },
    ]);
    const server = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'reasoning', content: '短' },
      { seq: 3, role: 'assistant', content: '本地' },
    ]);

    const merged = mergeSyncedDetail(local, server);

    expect(merged.steps.find((step) => step.seq === 2)?.content).toBe('本地更长的推理');
    expect(merged.steps.find((step) => step.seq === 3)?.content).toBe('本地更长的回答');
  });

  it('服务端更长内容与新步骤被采用，stepCount 跟着增加', () => {
    const local = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'A' },
    ]);
    const server = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'ABCD' },
      { seq: 3, role: 'user', content: '继续' },
    ], { stepCount: 3 });

    const merged = mergeSyncedDetail(local, server);

    expect(merged.steps.find((step) => step.seq === 2)?.content).toBe('ABCD');
    expect(merged.steps.map((step) => step.seq)).toEqual([1, 2, 3]);
    expect(merged.stepCount).toBe(3);
  });

  it('工具调用/审批保留本地尚未落库的行，同键状态以服务端为准', () => {
    const local = detail([], {
      toolCalls: [
        { id: 'tc-local', toolName: 'read_file', status: 'in_flight' },
        { id: 'tc-same', toolName: 'write_file', status: 'in_flight' },
      ],
      approvalItems: [{ approvalKey: 'apr-local', toolName: 'shell', status: 'pending' }],
    });
    const server = detail([], {
      toolCalls: [{ id: 'tc-same', toolName: 'write_file', status: 'completed' }],
      approvalItems: [],
    });

    const merged = mergeSyncedDetail(local, server);

    expect(merged.toolCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'tc-local' }),
      expect.objectContaining({ id: 'tc-same', status: 'completed' }),
    ]));
    expect(merged.toolCallCount).toBe(2);
    expect(merged.approvalItems.map((item) => item.approvalKey)).toEqual(['apr-local']);
  });

  it('本地已落定的终态不会被滞后的 running 快照打回，conclusion=null 也不覆盖本地结论', () => {
    const local = detail([], { status: 'succeeded', conclusion: { ok: true } });
    // 生产读面：`conclusion: resultJson ?? null`，滞后的 running 快照显式带 null。
    const server = detail([], { status: 'running', conclusion: null });

    const merged = mergeSyncedDetail(local, server);

    expect(merged.status).toBe('succeeded');
    expect(merged.conclusion).toEqual({ ok: true });
  });
});

describe('mergeWorkbenchLiveSnapshot：synced.snapshot 直接合并', () => {
  it('覆盖式取更长 content/reasoning，且不缩短本地更长文本', () => {
    const local = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'ABC' },
    ]);

    const grown = mergeWorkbenchLiveSnapshot(local, { content: 'ABCD', reasoning: '推理' });
    expect(grown.steps.find((step) => step.role === 'assistant')?.content).toBe('ABCD');
    expect(grown.steps.find((step) => step.role === 'reasoning')?.content).toBe('推理');

    const shorter = mergeWorkbenchLiveSnapshot(local, { content: 'A' });
    expect(shorter.steps.find((step) => step.role === 'assistant')?.content).toBe('ABC');
  });
});

describe('parseWorkbenchLiveSnapshot：空字符串不构成权威快照', () => {
  it('content/reasoning 为空串时忽略该字段，不把空串当可补回文本', () => {
    expect(parseWorkbenchLiveSnapshot({ content: '', reasoning: '' })).toBeNull();
    expect(parseWorkbenchLiveSnapshot({ content: '' })).toBeNull();
    expect(parseWorkbenchLiveSnapshot({ content: '', reasoning: '思考' })).toEqual({ reasoning: '思考' });
    expect(parseWorkbenchLiveSnapshot({ content: '', phase: 'running' })).toEqual({ phase: 'running' });
  });
});

describe('useWorkbenchLiveSession：synced 分支端到端（hook）', () => {
  it('synced 后 REST 返回同 seq 空内容，不截短本地流式 assistant 文本 A', async () => {
    const initial = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'A' },
    ]);
    const stale = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: '' },
    ]);
    const fetchDetail = sequentialFetch(initial, stale);
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});
    expect(fetchDetail).toHaveBeenCalledTimes(1); // bootstrap

    act(() => {
      captured().events.synced({
        data: JSON.stringify({ sessionId: 'sess-sync', lastSeq: 5, status: 'running' }),
      });
    });
    await act(async () => {});

    expect(fetchDetail).toHaveBeenCalledTimes(2); // synced 仍会 fetch（无 snapshot）
    expect(ref.current.steps.find((step) => step.seq === 2)?.content).toBe('A');
  });

  it('synced 后 REST 返回更长内容和新增步骤，则采用新内容并追加步骤', async () => {
    const initial = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'A' },
    ]);
    const server = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'ABCD' },
      { seq: 3, role: 'user', content: '继续' },
    ], { stepCount: 3 });
    const fetchDetail = sequentialFetch(initial, server);
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});

    act(() => {
      captured().events.synced({
        data: JSON.stringify({ sessionId: 'sess-sync', lastSeq: 6, status: 'running' }),
      });
    });
    await act(async () => {});

    expect(ref.current.steps.find((step) => step.seq === 2)?.content).toBe('ABCD');
    expect(ref.current.steps.map((step) => step.seq)).toEqual([1, 2, 3]);
    expect(ref.current.stepCount).toBe(3);
  });

  it('synced 携带 snapshot 时直接合并 content/reasoning 并跳过额外 REST', async () => {
    const initial = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'A' },
    ]);
    const fetchDetail = sequentialFetch(initial);
    const { ref, setHistoryTruncated } = setup(initial, fetchDetail);
    await act(async () => {});
    expect(fetchDetail).toHaveBeenCalledTimes(1); // 仅 bootstrap

    act(() => {
      captured().events.synced({
        data: JSON.stringify({
          sessionId: 'sess-sync',
          lastSeq: 7,
          status: 'running',
          hasMore: true,
          truncated: true,
          snapshot: { content: 'ABC', reasoning: '推理' },
        }),
      });
    });
    await act(async () => {});

    expect(fetchDetail).toHaveBeenCalledTimes(1); // snapshot 在场，不再 REST
    expect(ref.current.steps.find((step) => step.seq === 2)?.content).toBe('ABC');
    expect(ref.current.steps.find((step) => step.role === 'reasoning')?.content).toBe('推理');
    expect(setHistoryTruncated).toHaveBeenLastCalledWith(true);
  });

  it('synced snapshot 的 content/reasoning 为空串时仍 fetch 并补齐 REST-only 数据', async () => {
    const initial = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'A' },
    ]);
    const server = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'A' },
    ], {
      artifacts: [{ id: 'art-1', name: 'report.txt', size: 12 }],
      toolCalls: [{ id: 'tc-rest', toolName: 'read_file', status: 'completed' }],
      toolCallCount: 1,
      approvals: { granted: 1 },
      approvalItems: [{ approvalKey: 'apr-rest', toolName: 'shell', status: 'granted' }],
    });
    const fetchDetail = sequentialFetch(initial, server);
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});
    expect(fetchDetail).toHaveBeenCalledTimes(1);

    act(() => {
      captured().events.synced({
        data: JSON.stringify({
          sessionId: 'sess-sync',
          lastSeq: 8,
          status: 'running',
          snapshot: { content: '', reasoning: '' },
        }),
      });
    });
    await act(async () => {});

    expect(fetchDetail).toHaveBeenCalledTimes(2); // 空串不算权威 snapshot，仍走 REST
    expect(ref.current.steps.find((step) => step.seq === 2)?.content).toBe('A');
    expect(ref.current.artifacts).toEqual([{ id: 'art-1', name: 'report.txt', size: 12 }]);
    expect(ref.current.toolCalls).toEqual([
      expect.objectContaining({ id: 'tc-rest', status: 'completed' }),
    ]);
    expect(ref.current.approvals).toEqual({ granted: 1 });
    expect(ref.current.approvalItems).toEqual([
      expect.objectContaining({ approvalKey: 'apr-rest', status: 'granted' }),
    ]);
  });

  it('非 synced 的正常 fetch 仍全量 replace（bootstrap 是权威快照）', async () => {
    const local = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'LOCAL' },
    ]);
    const server = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'SERVER' },
    ]);
    const fetchDetail = sequentialFetch(server);
    const { ref } = setup(local, fetchDetail);
    await act(async () => {});

    expect(fetchDetail).toHaveBeenCalledTimes(1);
    expect(ref.current.steps.find((step) => step.seq === 2)?.content).toBe('SERVER');
  });

  it('bootstrap 首次加载（本地无 detail）仍全量 replace，不做合并', async () => {
    const server = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'SERVER' },
    ]);
    const fetchDetail = sequentialFetch(server);
    const { ref, setDetail } = setup(null, fetchDetail);
    await act(async () => {});

    expect(fetchDetail).toHaveBeenCalledTimes(1);
    expect(setDetail).toHaveBeenCalledWith(server);
    expect(ref.current).toEqual(server);
  });

  it('resync_required 触发的 rebuild REST 快照与本地合并：保留流式 A 并追加新步骤', async () => {
    const local = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'A' },
    ]);
    const stale = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: '' },
      { seq: 3, role: 'user', content: '继续' },
    ], { stepCount: 3 });
    const fetchDetail = sequentialFetch(local, stale);
    const { ref } = setup(local, fetchDetail);
    await act(async () => {});

    act(() => {
      captured().events.resync_required({
        data: JSON.stringify({ type: 'resync_required', reason: 'subscriber_queue_overflow' }),
      });
    });
    await act(async () => {});

    expect(fetchDetail).toHaveBeenCalledTimes(2);
    expect(ref.current.steps.find((step) => step.seq === 2)?.content).toBe('A');
    expect(ref.current.steps.map((step) => step.seq)).toEqual([1, 2, 3]);
    expect(ref.current.stepCount).toBe(3);
  });
});

describe('useWorkbenchLiveSession：轮询 REST 快照合并（R260）', () => {
  function triggerPolling(): void {
    const options = captured();
    expect(options.onStatus).toBeTypeOf('function');
    act(() => {
      options.onStatus?.('reconnecting');
    });
  }

  it('轮询 REST 返回同 seq 空内容，不截短本地流式 assistant 文本 A', async () => {
    const initial = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'A' },
    ]);
    const stale = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: '' },
    ]);
    const fetchDetail = sequentialFetch(initial, stale);
    const { ref, setStreamStatus } = setup(initial, fetchDetail);
    await act(async () => {});
    expect(fetchDetail).toHaveBeenCalledTimes(1); // bootstrap

    triggerPolling();
    expect(setStreamStatus).toHaveBeenCalledWith('polling');
    await act(async () => {});

    expect(fetchDetail).toHaveBeenCalledTimes(2); // 轮询快照
    expect(ref.current.steps.find((step) => step.seq === 2)?.content).toBe('A');
  });

  it('轮询 REST 返回同 seq 短内容时保留本地更长文本，并追加新步骤/工具/审批', async () => {
    const initial = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'ABCD' },
      { seq: 3, role: 'reasoning', content: '本地更长的推理' },
    ], {
      toolCalls: [{ id: 'tc-local', toolName: 'read_file', status: 'in_flight' }],
      toolCallCount: 1,
    });
    const stale = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'AB' },
      { seq: 3, role: 'reasoning', content: '短' },
      { seq: 4, role: 'user', content: '继续' },
    ], {
      stepCount: 4,
      toolCalls: [
        { id: 'tc-local', toolName: 'read_file', status: 'completed', stateChangedAt: '2026-01-01T00:00:02.000Z' },
        { id: 'tc-rest', toolName: 'write_file', status: 'completed' },
      ],
      toolCallCount: 2,
      approvalItems: [{ approvalKey: 'apr-rest', toolName: 'shell', status: 'granted' }],
    });
    const fetchDetail = sequentialFetch(initial, stale);
    const { ref } = setup(initial, fetchDetail);
    await act(async () => {});

    triggerPolling();
    await act(async () => {});

    expect(ref.current.steps.find((step) => step.seq === 2)?.content).toBe('ABCD');
    expect(ref.current.steps.find((step) => step.seq === 3)?.content).toBe('本地更长的推理');
    expect(ref.current.steps.map((step) => step.seq)).toEqual([1, 2, 3, 4]);
    expect(ref.current.stepCount).toBe(4);
    expect(ref.current.toolCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'tc-local', status: 'completed' }),
      expect.objectContaining({ id: 'tc-rest', toolName: 'write_file' }),
    ]));
    expect(ref.current.toolCallCount).toBe(2);
    expect(ref.current.approvalItems).toEqual([
      expect.objectContaining({ approvalKey: 'apr-rest', status: 'granted' }),
    ]);
  });
});

describe('mergeWorkbenchLiveSnapshot：tool-loop 累计文本归属（R261）', () => {
  it('user → assistant(旧) → tool 后，累计 snapshot 不写进旧 assistant step，只落观测字段', () => {
    const local = detail([
      { seq: 1, role: 'user', content: '做 X' },
      { seq: 2, role: 'assistant', content: '旧回答' },
      { seq: 3, role: 'tool', content: '工具结果' },
    ]);

    const merged = mergeWorkbenchLiveSnapshot(local, {
      content: '旧回答新回答',
      reasoning: '旧推理新推理',
    });

    // 反证锚点：旧 mergeSnapshotRole 会把 seq2 改成 '旧回答新回答' 并新建 reasoning step。
    expect(merged.steps).toEqual(local.steps);
    expect(merged.steps.some((step) => (step.content ?? '').includes('新回答'))).toBe(false);
    expect(merged.stepCount).toBe(3);
    expect(merged.liveStreamText).toBe('旧回答新回答');
    expect(merged.liveReasoningText).toBe('旧推理新推理');
  });

  it('tool-loop 里新一轮 assistant step 已存在时，累计文本也不覆盖它的增量正文', () => {
    const local = detail([
      { seq: 1, role: 'user', content: '做 X' },
      { seq: 2, role: 'assistant', content: '旧回答' },
      { seq: 3, role: 'tool', content: '工具结果' },
      { seq: 4, role: 'assistant', content: '新回答' },
    ]);

    const merged = mergeWorkbenchLiveSnapshot(local, { content: '旧回答新回答' });

    expect(merged.steps).toEqual(local.steps);
    expect(merged.liveStreamText).toBe('旧回答新回答');
  });

  it('单轮（无 tool）仍按尾部同类 step 覆盖式取更长，本地更长文本不被截短', () => {
    const local = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: 'ABC' },
    ]);

    const grown = mergeWorkbenchLiveSnapshot(local, { content: 'ABCD' });
    expect(grown.steps.find((step) => step.seq === 2)?.content).toBe('ABCD');

    const shorter = mergeWorkbenchLiveSnapshot(local, { content: 'A' });
    expect(shorter.steps.find((step) => step.seq === 2)?.content).toBe('ABC');
    expect(shorter.liveStreamText).toBeUndefined();
  });

  it('终态 detail 不再接受 snapshot 改 steps（让位 REST 权威文本）', () => {
    const local = detail([
      { seq: 1, role: 'user', content: '问题' },
      { seq: 2, role: 'assistant', content: '落库回答' },
    ], { status: 'succeeded' });

    const merged = mergeWorkbenchLiveSnapshot(local, { content: '迟到累计文本' });

    expect(merged.steps).toEqual(local.steps);
    expect(merged.liveStreamText).toBeUndefined();
  });
});

describe('终态 REST 权威 steps 收敛（R261）', () => {
  it('mergeSyncedDetail：server 终态时 steps 全量采用服务端，观测字段清空', () => {
    const local: WorkbenchLiveTextDetail = {
      ...detail([
        { seq: 1, role: 'user', content: '做 X' },
        { seq: 2, role: 'assistant', content: '旧回答' },
        { seq: 3, role: 'tool', content: '工具结果' },
      ]),
      liveStreamText: '旧回答新回答',
    };
    const server = detail([
      { seq: 1, role: 'user', content: '做 X' },
      { seq: 2, role: 'assistant', content: '旧回答' },
      { seq: 3, role: 'tool', content: '工具结果' },
      { seq: 4, role: 'assistant', content: '旧回答新回答' },
    ], { status: 'succeeded', stepCount: 4 });

    const merged = mergeSyncedDetail(local, server);

    expect(merged.steps).toEqual(server.steps);
    expect(merged.stepCount).toBe(4);
    expect(merged.liveStreamText).toBeUndefined();
  });

  it('synced 带终态 status + 累计 snapshot 时不改 steps，REST 到达后由权威 steps 收敛', async () => {
    const local = detail([
      { seq: 1, role: 'user', content: '做 X' },
      { seq: 2, role: 'assistant', content: '旧回答' },
      { seq: 3, role: 'tool', content: '工具结果' },
    ]);
    const authoritative = detail([
      { seq: 1, role: 'user', content: '做 X' },
      { seq: 2, role: 'assistant', content: '旧回答' },
      { seq: 3, role: 'tool', content: '工具结果' },
      { seq: 4, role: 'assistant', content: '旧回答新回答' },
    ], { status: 'succeeded', stepCount: 4 });
    const fetchDetail = sequentialFetch(local, authoritative);
    const { ref } = setup(local, fetchDetail);
    await act(async () => {});
    expect(fetchDetail).toHaveBeenCalledTimes(1); // bootstrap

    act(() => {
      captured().events.synced({
        data: JSON.stringify({
          sessionId: 'sess-sync',
          lastSeq: 9,
          status: 'succeeded',
          snapshot: { content: '旧回答新回答' },
        }),
      });
    });
    await act(async () => {});

    expect(fetchDetail).toHaveBeenCalledTimes(2); // 终态不让 snapshot 吃掉 REST
    expect(ref.current.status).toBe('succeeded');
    expect(ref.current.steps).toEqual(authoritative.steps);
    expect((ref.current as WorkbenchLiveTextDetail).liveStreamText).toBeUndefined();
  });
});
