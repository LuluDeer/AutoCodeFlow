/**
 * R277 帧级 seq 去重（hook 级组合对照）：
 * durable 事件的 seq 与 role-conflict 改写后的 step seq 属于两个命名空间，reducer
 * （stream.ts）的 `alreadyApplied` 在撞号改写后失效。同一 durable seq 在「两次断流
 * + 同 seq 重放 + synced/终态 + resync_required」组合中二次投递，会把 assistant
 * 正文翻倍（甲 → 甲甲）。本文件把审计的 r277-red-combined.test.ts 序列落到授权
 * spec，作为 handleFrame 帧级去重的先红后绿判据；另附两组对照，证明无 seq 的
 * 实时 delta 与较新 seq 的正常帧仍必须追加。
 *
 * 验收级别：单测 / 内存替身（SSE client 与 REST 均 mock，真实 hook 帧解析链路）。
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchLiveSession } from '../hooks/workbench/useWorkbenchLiveSession';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const { createSseClientMock } = vi.hoisted(() => ({ createSseClientMock: vi.fn() }));
vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

type Captured = {
  onStatus?: (s: string) => void;
  events: Record<string, (e: { data: string }) => void>;
  query?: () => Record<string, number>;
};

function clients(): Captured[] {
  return createSseClientMock.mock.calls.map((c) => c[0] as Captured);
}

function client(i: number): Captured {
  const c = clients()[i];
  if (!c) throw new Error(`no client #${i}`);
  return c;
}

function detail(): WorkbenchSessionDetail {
  return {
    sessionId: 's', kind: 'chat', status: 'running', stepCount: 1,
    steps: [{ seq: 1, role: 'user', content: 'Q' }],
    toolCallCount: 0, toolCalls: [], approvals: {}, approvalItems: [], artifacts: [],
  };
}

function eventFrame(seq: number, kind: string, payload: Record<string, unknown>) {
  return {
    data: JSON.stringify({
      sessionId: 's', seq, kind, payload, createdAt: '2026-01-01T00:00:00Z',
    }),
  };
}

function deltaFrame(text: string) {
  // 后端实时 delta 没有 seq（AgentDeltaFrame），走 SSE `delta` 具名事件。
  return { data: JSON.stringify({ type: 'token_delta', text }) };
}

function syncedFrame(lastSeq: number, status: string) {
  return { data: JSON.stringify({ sessionId: 's', lastSeq, status }) };
}

function resyncFrame() {
  return { data: JSON.stringify({ type: 'resync_required', reason: 'subscriber_queue_overflow' }) };
}

function setup() {
  const close = vi.fn();
  createSseClientMock.mockReset().mockImplementation(() => ({ close }));
  const ref: { current: WorkbenchSessionDetail | null } = { current: detail() };
  const lastSeqRef = { current: 0 };
  const setDetail = vi.fn((n: WorkbenchSessionDetail | null) => { ref.current = n; });
  const fetchDetail = vi.fn(async () => detail()); // 健康 running 快照，供轮询提升/补齐
  renderHook(() => useWorkbenchLiveSession({
    sessionId: 's', detailRef: ref, lastSeqRef, setDetail,
    setStreamStatus: vi.fn(), fetchDetail, onUnauthorized: vi.fn(),
  }));
  return { close, ref, lastSeqRef, setDetail, fetchDetail };
}

beforeEach(() => { vi.stubGlobal('EventSource', class FakeEventSource {}); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('R277 组合竞态：同 durable seq 重放不得翻倍正文', () => {
  it('两次断流 + 同 seq 重放 + synced/终态 + resync 后正文仍是「甲」', async () => {
    const { ref, lastSeqRef } = setup();
    await act(async () => {}); // bootstrap -> stream #1
    expect(clients()).toHaveLength(1);

    // stream #1：durable token_delta seq=1 撞上 user step seq=1 → role-conflict 改写
    act(() => { client(0).events.event(eventFrame(1, 'token_delta', { text: '甲' })); });
    expect(ref.current?.steps.find((s) => s.seq === 2)?.content).toBe('甲');
    act(() => { client(0).events.synced(syncedFrame(1, 'running')); });
    await act(async () => {});
    expect(lastSeqRef.current).toBe(1);

    // 断流 #1 → 健康轮询提升 → stream #2（fromSeq=1）
    await act(async () => { client(0).onStatus?.('reconnecting'); });
    expect(clients()).toHaveLength(2);
    expect(client(1).query?.()).toEqual({ fromSeq: 1 });

    // stream #2：同一 durable seq=1 再次投递（重放与实时队列重叠）。
    // 红例现状：alreadyApplied 在改写 seq 后失效 → 正文翻倍为「甲甲」。
    act(() => { client(1).events.event(eventFrame(1, 'token_delta', { text: '甲' })); });
    expect(ref.current?.steps.find((s) => s.seq === 2)?.content).toBe('甲'); // 先红后绿

    // 512 风格队列溢出 → resync 重建 → stream #3
    act(() => { client(1).events.resync_required(resyncFrame()); });
    expect(clients()).toHaveLength(3);

    // 断流 #2 → 健康轮询提升 → stream #4
    await act(async () => { client(2).onStatus?.('reconnecting'); });
    expect(clients()).toHaveLength(4);

    // stream #4：重放终态 + 权威终态 synced
    act(() => {
      client(3).events.event(eventFrame(2, 'session_finished', { status: 'succeeded' }));
      client(3).events.synced(syncedFrame(2, 'succeeded'));
    });
    await act(async () => {});
    expect(ref.current?.status).toBe('succeeded');

    // 终态权威 detail 中正文不得翻倍，且步数不增加。
    expect(ref.current?.steps.find((s) => s.seq === 2)?.content).toBe('甲');
    expect(ref.current?.steps.filter((s) => s.role === 'assistant')).toHaveLength(1);
  });

  it('对照组：无 seq 的实时 delta 在 synced 之后仍逐帧追加', async () => {
    const { ref, lastSeqRef } = setup();
    await act(async () => {});
    const { events } = client(0);

    act(() => { events.event(eventFrame(2, 'token_delta', { text: '甲' })); });
    act(() => { events.synced(syncedFrame(2, 'running')); });
    await act(async () => {});
    expect(lastSeqRef.current).toBe(2);
    expect(ref.current?.steps.find((s) => s.seq === 2)?.content).toBe('甲');

    // 无 seq 帧不受帧级去重影响：游标已是 2 仍继续续写。
    act(() => { events.delta(deltaFrame('乙')); });
    act(() => { events.delta(deltaFrame('丙')); });
    expect(ref.current?.steps.find((s) => s.seq === 2)?.content).toBe('甲乙丙');
    expect(lastSeqRef.current).toBe(2); // 无 seq 不推进游标
  });

  it('对照组：较新 seq 正常追加并推进游标，同 seq 重放才被挡', async () => {
    const { ref, lastSeqRef } = setup();
    await act(async () => {});
    const { events } = client(0);

    act(() => { events.synced(syncedFrame(1, 'running')); });
    await act(async () => {});
    expect(lastSeqRef.current).toBe(1);

    // 较新 seq=2 越过游标：正常追加且游标前移。
    act(() => { events.event(eventFrame(2, 'token_delta', { text: '乙' })); });
    expect(ref.current?.steps.find((s) => s.seq === 2)?.content).toBe('乙');
    expect(lastSeqRef.current).toBe(2);

    // 同 seq=2 重放：帧级去重命中，正文不翻倍。
    act(() => { events.event(eventFrame(2, 'token_delta', { text: '乙' })); });
    expect(ref.current?.steps.find((s) => s.seq === 2)?.content).toBe('乙');
    expect(ref.current?.steps.filter((s) => s.role === 'assistant')).toHaveLength(1);
  });
});
