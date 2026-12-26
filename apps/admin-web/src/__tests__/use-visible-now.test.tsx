/**
 * PERF-FE-3 · PERF-10：后台标签页空转定时器与 REST 轮询止血单测。
 *
 * Level: 单测 / 内存替身（jsdom + Vitest fake timers，无真网络/真浏览器）。
 * 覆盖：
 *   ① `useVisibleNow`：前台 1s 推进、后台 hidden 停止 tick、回前台立即刷新并恢复、
 *      初始 hidden 挂载不启表、`active=false` 不挂 timer/listener、卸载零泄漏；
 *   ② `orchestration/view.ts#useNowMs`：复用 `useVisibleNow` 具备相同后台暂停语义；
 *   ③ `createRestPolling`：前台 2s 轮询、切后台立即暂停并清表、回前台立即拉取、
 *      hidden 态 start() 不发请求、请求在途切后台不续约且回前台不并发重入、
 *      手动 stop / 终态 / 提升回 SSE 均严格移除 `visibilitychange` 监听。
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVisibleNow } from '../hooks/useVisibleNow';
import { createRestPolling } from '../hooks/workbench/detail-error';
import { useNowMs } from '../pages/orchestration/view';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const BASE_TIME = Date.parse('2026-06-01T10:00:00.000Z');

function setVisibility(state: DocumentVisibilityState, dispatch = true): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  if (dispatch) {
    document.dispatchEvent(new Event('visibilitychange'));
  }
}

function resetVisibility(): void {
  delete (document as unknown as Record<string, unknown>).visibilityState;
}

function makeDetail(status: WorkbenchSessionDetail['status'] = 'running'): WorkbenchSessionDetail {
  return {
    sessionId: '11111111-1111-4111-8111-111111111111',
    title: '测试会话',
    kind: 'chat',
    status,
    createdAt: '2026-06-01T10:00:00.000Z',
    steps: [],
    pendingApprovals: [],
  } as unknown as WorkbenchSessionDetail;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BASE_TIME);
  setVisibility('visible', false);
});

afterEach(() => {
  cleanup();
  resetVisibility();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('useVisibleNow', () => {
  it('前台按 1s 推进，切至后台停止 tick，切回前台立即刷新并恢复 tick', () => {
    let renders = 0;
    const { result, unmount } = renderHook(() => {
      renders += 1;
      return useVisibleNow(true);
    });

    expect(result.current).toBe(BASE_TIME);
    expect(vi.getTimerCount()).toBe(1);

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(result.current).toBe(BASE_TIME + 2_000);

    // 切到后台：立刻清掉定时器，不再触发重渲染
    act(() => {
      setVisibility('hidden');
    });
    expect(vi.getTimerCount()).toBe(0);
    const rendersWhileHidden = renders;

    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(result.current).toBe(BASE_TIME + 2_000);
    expect(renders).toBe(rendersWhileHidden);

    // 切回前台：无需等下一拍，立即刷新为最新时间戳并恢复 1s tick
    act(() => {
      setVisibility('visible');
    });
    expect(result.current).toBe(BASE_TIME + 32_000);
    expect(vi.getTimerCount()).toBe(1);

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(result.current).toBe(BASE_TIME + 33_000);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('挂载时即处于 hidden 不启动定时器，切回 visible 后立即校准并开始 tick', () => {
    setVisibility('hidden', false);
    const { result, unmount } = renderHook(() => useVisibleNow(true));

    expect(result.current).toBe(BASE_TIME);
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current).toBe(BASE_TIME);

    act(() => {
      setVisibility('visible');
    });
    expect(result.current).toBe(BASE_TIME + 10_000);
    expect(vi.getTimerCount()).toBe(1);

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(result.current).toBe(BASE_TIME + 11_000);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('active=false 不挂定时器与监听；切为 true 时立即刷新，再切回 false 严格清理', () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');

    const { result, rerender, unmount } = renderHook(
      ({ active }: { active: boolean }) => useVisibleNow(active),
      { initialProps: { active: false } },
    );

    expect(result.current).toBe(BASE_TIME);
    expect(vi.getTimerCount()).toBe(0);
    expect(addSpy.mock.calls.filter(([type]) => type === 'visibilitychange')).toHaveLength(0);

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(result.current).toBe(BASE_TIME);

    rerender({ active: true });
    expect(result.current).toBe(BASE_TIME + 5_000);
    expect(vi.getTimerCount()).toBe(1);
    const added = addSpy.mock.calls.filter(([type]) => type === 'visibilitychange');
    expect(added).toHaveLength(1);

    rerender({ active: false });
    expect(vi.getTimerCount()).toBe(0);
    const removed = removeSpy.mock.calls.filter(([type]) => type === 'visibilitychange');
    expect(removed).toHaveLength(1);
    expect(removed[0]?.[1]).toBe(added[0]?.[1]);

    unmount();
  });

  it('卸载严格清理定时器与 visibilitychange 监听，零泄漏', () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');

    const { unmount } = renderHook(() => useVisibleNow(true));

    const added = addSpy.mock.calls.filter(([type]) => type === 'visibilitychange');
    expect(added).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);

    unmount();

    expect(vi.getTimerCount()).toBe(0);
    const removed = removeSpy.mock.calls.filter(([type]) => type === 'visibilitychange');
    expect(removed).toHaveLength(1);
    expect(removed[0]?.[1]).toBe(added[0]?.[1]);

    // 卸载后再切换可见性不会重新挂起任何定时器
    act(() => {
      setVisibility('hidden');
      setVisibility('visible');
      vi.advanceTimersByTime(5_000);
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('orchestration useNowMs 复用 useVisibleNow，后台暂停且回前台立即刷新', () => {
    const { result, unmount } = renderHook(() => useNowMs(true));
    expect(result.current).toBe(BASE_TIME);

    act(() => {
      setVisibility('hidden');
      vi.advanceTimersByTime(15_000);
    });
    expect(result.current).toBe(BASE_TIME);
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      setVisibility('visible');
    });
    expect(result.current).toBe(BASE_TIME + 15_000);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('createRestPolling 后台停询与恢复', () => {
  it('前台 2s 轮询，切后台暂停停询，切回前台立刻拉取并恢复 2s 周期', async () => {
    const load = vi.fn(async () => makeDetail('running'));
    const polling = createRestPolling({
      intervalMs: 2_000,
      load,
      apply: (d) => d,
      isTerminal: (d) => d.status === 'succeeded',
      canPromote: () => false,
      onPromote: vi.fn(),
    });

    polling.start();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    // 前台 2s 触发第 2 拍
    await vi.advanceTimersByTimeAsync(2_000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);

    // 切后台：立刻清掉定时器，20s 内零请求
    setVisibility('hidden');
    expect(vi.getTimerCount()).toBe(0);
    expect(polling.isActive()).toBe(true);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(load).toHaveBeenCalledTimes(2);

    // 切回前台：无需等 2s，立刻发起第 3 次拉取
    setVisibility('visible');
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(3);

    // 恢复正常 2s 周期
    await vi.advanceTimersByTimeAsync(2_000);
    expect(load).toHaveBeenCalledTimes(4);

    polling.stop();
    expect(polling.isActive()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('页面初始为 hidden 时 start() 不发请求，切回 visible 立刻拉取', async () => {
    setVisibility('hidden', false);
    const load = vi.fn(async () => makeDetail('running'));
    const polling = createRestPolling({
      intervalMs: 2_000,
      load,
      apply: (d) => d,
      isTerminal: () => false,
      canPromote: () => false,
      onPromote: vi.fn(),
    });

    polling.start();
    await Promise.resolve();
    expect(polling.isActive()).toBe(true);
    expect(load).toHaveBeenCalledTimes(0);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(load).toHaveBeenCalledTimes(0);

    setVisibility('visible');
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    polling.stop();
  });

  it('请求在途切后台时结束后不续约定时器；回前台立刻拉取且不并发重入', async () => {
    const first = deferred<WorkbenchSessionDetail | null>();
    const second = deferred<WorkbenchSessionDetail | null>();
    const load = vi
      .fn<() => Promise<WorkbenchSessionDetail | null>>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
      .mockImplementation(async () => makeDetail('running'));

    const polling = createRestPolling({
      intervalMs: 2_000,
      load,
      apply: (d) => d,
      isTerminal: () => false,
      canPromote: () => false,
      onPromote: vi.fn(),
    });

    polling.start();
    expect(load).toHaveBeenCalledTimes(1);

    // 首拍在途时切到后台，请求返回后不得继续调度下一拍
    setVisibility('hidden');
    first.resolve(makeDetail('running'));
    await Promise.resolve();
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(load).toHaveBeenCalledTimes(1);

    // 切回前台立刻发出第 2 拍
    setVisibility('visible');
    expect(load).toHaveBeenCalledTimes(2);

    // 第 2 拍在途时快速 hidden → visible 抖动不得并发重入第 3 拍
    setVisibility('hidden');
    setVisibility('visible');
    expect(load).toHaveBeenCalledTimes(2);

    second.resolve(makeDetail('running'));
    await Promise.resolve();
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(load).toHaveBeenCalledTimes(3);

    polling.stop();
  });

  it('stop()、终态停止、提升回 SSE 均严格移除 visibilitychange 监听，零泄漏', async () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');

    // 场景 A：手动 stop()
    const loadA = vi.fn(async () => makeDetail('running'));
    const pollingA = createRestPolling({
      intervalMs: 2_000,
      load: loadA,
      apply: (d) => d,
      isTerminal: () => false,
      canPromote: () => false,
      onPromote: vi.fn(),
    });
    pollingA.start();
    await Promise.resolve();
    const addedA = addSpy.mock.calls.filter(([type]) => type === 'visibilitychange');
    expect(addedA).toHaveLength(1);

    pollingA.stop();
    pollingA.stop(); // 幂等
    const removedA = removeSpy.mock.calls.filter(([type]) => type === 'visibilitychange');
    expect(removedA).toHaveLength(1);
    expect(removedA[0]?.[1]).toBe(addedA[0]?.[1]);

    setVisibility('hidden');
    setVisibility('visible');
    await Promise.resolve();
    expect(loadA).toHaveBeenCalledTimes(1);

    // 场景 B：终态自动停止
    const pollingB = createRestPolling({
      intervalMs: 2_000,
      load: vi.fn(async () => makeDetail('succeeded')),
      apply: (d) => d,
      isTerminal: (d) => d.status === 'succeeded',
      canPromote: () => false,
      onPromote: vi.fn(),
    });
    pollingB.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(pollingB.isActive()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(removeSpy.mock.calls.filter(([type]) => type === 'visibilitychange')).toHaveLength(2);

    // 场景 C：健康轮询提升回 SSE
    const onPromote = vi.fn();
    const pollingC = createRestPolling({
      intervalMs: 2_000,
      load: vi.fn(async () => makeDetail('running')),
      apply: (d) => d,
      isTerminal: () => false,
      canPromote: () => true,
      onPromote,
    });
    pollingC.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(onPromote).toHaveBeenCalledTimes(1);
    expect(pollingC.isActive()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(removeSpy.mock.calls.filter(([type]) => type === 'visibilitychange')).toHaveLength(3);
  });
});
