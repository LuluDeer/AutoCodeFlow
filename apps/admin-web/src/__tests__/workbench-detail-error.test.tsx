/**
 * R10-02 / R10-10：工作台会话详情的错误态、重试与轮询上限；加载中的头部计数占位。
 *
 * Level: 单测 / 内存替身（API 与 SSE 全 mock）。
 * 覆盖：
 *   ① 详情首查 500 → ≤1 次渲染内出现错误块（StateError 范式）+ 重试按钮，标题不再
 *      伪装成「等待开始 · <sessionId>」；
 *   ② 点「重试」后接口恢复 200 → 详情（steps/标题）正常渲染，错误块消失；
 *   ③ 详情持续 500 时 25s 内 getWorkbenchSession 调用 ≤6 次且错误可见后保持稳定；
 *   ④ 会话列表加载中头部计数为「—」，ready 后恢复真实计数。
 */
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { DetailRetryController } from '../hooks/workbench/detail-error';
import { useWorkbenchLiveSession } from '../hooks/workbench/useWorkbenchLiveSession';
import { getWorkbenchSession, listWorkbenchSessions } from '../api/workbench';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';
import { useAuthStore } from '../store/auth';
import { renderWorkbench } from './workbench-legacy-helper';

const { createSseClientMock } = vi.hoisted(() => ({
  createSseClientMock: vi.fn(),
}));

vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

vi.mock('../api/workbench', () => ({
  previewPlan: vi.fn(),
  commitPlan: vi.fn(),
  createWorkbenchSession: vi.fn(),
  getWorkbenchSession: vi.fn(),
  listWorkbenchSessions: vi.fn(),
  createWorkbenchChatSession: vi.fn(),
  postWorkbenchMessage: vi.fn(),
  cancelWorkbenchSession: vi.fn(),
  decideWorkbenchApproval: vi.fn(),
  convertSessionToSop: vi.fn(),
}));

const SESSION_ID = '44444444-4444-4444-8444-444444444444';

function detail(overrides: Partial<WorkbenchSessionDetail> = {}): WorkbenchSessionDetail {
  return {
    sessionId: SESSION_ID,
    title: '恢复后的会话',
    kind: 'chat',
    status: 'running',
    stepCount: 1,
    steps: [{ seq: 1, role: 'assistant', content: '详情恢复后的回答' }],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((r, j) => { resolve = r; reject = j; });
  return { promise, resolve, reject };
}

function httpError(status: number): Error {
  return Object.assign(new Error(`HTTP ${status}`), { __status: status });
}

function retryHarness() {
  const load = vi.fn<() => Promise<WorkbenchSessionDetail | null>>().mockRejectedValue(httpError(500));
  const onLoaded = vi.fn();
  const onError = vi.fn();
  const onAuthError = vi.fn((error: unknown) => {
    const status = (error as { __status?: number })?.__status;
    return status === 403 || status === 404;
  });
  const onRetryingChange = vi.fn();
  const controller = new DetailRetryController({ load, onLoaded, onError, onAuthError, onRetryingChange });
  return { controller, load, onLoaded, onError, onAuthError, onRetryingChange };
}

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.history.replaceState({}, '', `/workbench?session=${SESSION_ID}`);
  window.localStorage.setItem('workbench.sessionId', SESSION_ID);
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.stubGlobal('EventSource', class FakeEventSource {});
  createSseClientMock.mockReset().mockImplementation((options: { onStatus?: (s: string) => void }) => {
    options.onStatus?.('live');
    return { close: vi.fn() };
  });
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(getWorkbenchSession).mockReset().mockResolvedValue(detail() as never);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('R10-02 工作台会话详情错误态', () => {
  it('首查 500 → 右栏错误块 + 重试按钮，标题不再显示「等待开始」', async () => {
    vi.mocked(getWorkbenchSession).mockRejectedValue(httpError(500) as never);

    renderWorkbench(<WorkbenchPage />);

    const block = await screen.findByTestId('workbench-detail-error');
    expect(block.textContent).toContain('会话详情获取失败（不代表会话不存在）');
    expect(block.querySelector('[data-testid="state-error"]')).toBeTruthy();
    expect(block.querySelector('button')).toBeTruthy();
    expect(document.querySelector('.cxwb-center-title')?.textContent).toBe('会话详情不可用');
    expect(screen.queryByText(/等待开始 · /)).toBeNull();
  });

  it('错误态点「重试」：有 loading 反馈，接口恢复 200 后详情正常渲染', async () => {
    let fail = true;
    let retryGate: Promise<WorkbenchSessionDetail> | null = null;
    vi.mocked(getWorkbenchSession).mockImplementation(async () => {
      if (fail) throw httpError(500);
      if (retryGate) return retryGate as never;
      return detail() as never;
    });

    renderWorkbench(<WorkbenchPage />);
    const block = await screen.findByTestId('workbench-detail-error');

    fail = false;
    const gate = deferred<WorkbenchSessionDetail>();
    retryGate = gate.promise;
    fireEvent.click(block.querySelector('button') as HTMLButtonElement);
    expect(await screen.findByTestId('workbench-detail-retrying')).toBeTruthy();

    gate.resolve(detail());
    await waitFor(() => expect(screen.getByText('详情恢复后的回答')).toBeTruthy());
    expect(screen.queryByTestId('workbench-detail-error')).toBeNull();
    expect(document.querySelector('.cxwb-center-title')?.textContent).toBe('恢复后的会话');
  });

  it('自动请求在途时点重试：手查接管后不会被多余的自动快照覆盖', async () => {
    vi.useFakeTimers();
    const automatic = deferred<WorkbenchSessionDetail>();
    const manual = deferred<WorkbenchSessionDetail>();
    const getDetail = vi.mocked(getWorkbenchSession)
      .mockRejectedValueOnce(httpError(500))
      .mockImplementationOnce(() => automatic.promise as never)
      .mockImplementationOnce(() => manual.promise as never)
      .mockResolvedValue(detail({
        steps: [{ seq: 1, role: 'assistant', content: '旧自动快照的回答' }],
      }) as never);

    renderWorkbench(<WorkbenchPage />);
    await act(async () => {});
    const block = screen.getByTestId('workbench-detail-error');
    expect(getDetail).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getDetail).toHaveBeenCalledTimes(2);
    fireEvent.click(block.querySelector('button') as HTMLButtonElement);
    expect(getDetail).toHaveBeenCalledTimes(2);

    await act(async () => { automatic.reject(httpError(500)); });
    expect(getDetail).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('workbench-detail-retrying')).toBeTruthy();
    expect(block.getAttribute('aria-busy')).toBe('true');

    await act(async () => { manual.resolve(detail()); });
    expect(screen.getByText('详情恢复后的回答')).toBeTruthy();
    expect(screen.queryByTestId('workbench-detail-error')).toBeNull();
    expect(screen.queryByTestId('workbench-detail-retrying')).toBeNull();
    expect(createSseClientMock).toHaveBeenCalledTimes(1);

    // 必须等手查成功后才推进零延时 timer；在途时推进会被 inFlight 吞掉，掩盖回归。
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect.soft(getDetail).toHaveBeenCalledTimes(3);
    expect.soft(screen.queryByText('详情恢复后的回答')).not.toBeNull();
    expect.soft(screen.queryByText('旧自动快照的回答')).toBeNull();
    expect.soft(createSseClientMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('workbench-detail-error')).toBeNull();
    expect(screen.queryByTestId('workbench-detail-retrying')).toBeNull();
  });
});

describe('DetailRetryController 手查接管与退出', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it.each([403, 404])('自动请求返回 %i：错误退出，不补排队手查', async (status) => {
    const h = retryHarness();
    const automatic = deferred<WorkbenchSessionDetail>();
    h.load.mockImplementationOnce(() => automatic.promise);
    h.controller.start();
    h.controller.retry();

    const error = httpError(status);
    automatic.reject(error);
    await vi.advanceTimersByTimeAsync(25_000);

    expect(h.onAuthError).toHaveBeenCalledExactlyOnceWith(error);
    expect(h.load).toHaveBeenCalledTimes(1);
    expect(h.onError).not.toHaveBeenCalled();
    expect(h.onRetryingChange).not.toHaveBeenCalled();
  });

  it('排队手查失败后只按 0/2/4 秒自动重试，loading 复位', async () => {
    const h = retryHarness();
    const automatic = deferred<WorkbenchSessionDetail>();
    const manual = deferred<WorkbenchSessionDetail>();
    h.load.mockImplementationOnce(() => automatic.promise).mockImplementationOnce(() => manual.promise);
    h.controller.start();
    h.controller.retry();

    automatic.reject(httpError(500));
    await Promise.resolve();
    expect(h.load).toHaveBeenCalledTimes(2);
    expect(h.onRetryingChange.mock.calls).toEqual([[true]]);
    expect.soft(vi.getTimerCount()).toBe(0);

    const manualError = httpError(500);
    manual.reject(manualError);
    await Promise.resolve();
    expect(h.onError).toHaveBeenLastCalledWith(manualError);
    expect(h.onRetryingChange.mock.calls).toEqual([[true], [false]]);
    expect(h.load).toHaveBeenCalledTimes(2);
    expect.soft(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(0);
    expect(h.load).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1999);
    expect(h.load).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.load).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(3999);
    expect(h.load).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.load).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(h.load).toHaveBeenCalledTimes(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('在途请求已成功时吸收排队手查', async () => {
    const h = retryHarness();
    const automatic = deferred<WorkbenchSessionDetail>();
    h.load.mockImplementationOnce(() => automatic.promise);
    h.controller.start();
    h.controller.retry();

    const snapshot = detail();
    automatic.resolve(snapshot);
    await vi.advanceTimersByTimeAsync(25_000);

    expect(h.onLoaded).toHaveBeenCalledExactlyOnceWith(snapshot);
    expect(h.load).toHaveBeenCalledTimes(1);
    expect(h.onRetryingChange).not.toHaveBeenCalled();
  });

  it.each([true, false])('dispose 丢弃在途回执和排队手查（请求成功=%s）', async (success) => {
    const h = retryHarness();
    const pending = deferred<WorkbenchSessionDetail>();
    h.load.mockImplementationOnce(() => pending.promise);
    h.controller.start();
    h.controller.retry();
    h.controller.dispose();

    if (success) pending.resolve(detail());
    else pending.reject(httpError(404));
    await vi.advanceTimersByTimeAsync(25_000);

    expect(h.load).toHaveBeenCalledTimes(1);
    expect(h.onLoaded).not.toHaveBeenCalled();
    expect(h.onError).not.toHaveBeenCalled();
    expect(h.onAuthError).not.toHaveBeenCalled();
    expect(h.onRetryingChange).not.toHaveBeenCalled();
  });

  it('dispose 取消已预约的自动重试', async () => {
    const h = retryHarness();
    h.controller.start();
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(1);
    h.controller.dispose();

    await vi.advanceTimersByTimeAsync(25_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.load).toHaveBeenCalledTimes(1);
  });
});

describe('R10-02 详情失败后的轮询上限', () => {
  it('持续 500：25s 内请求 ≤6 次，错误块可见后不再高频轮询', async () => {
    vi.useFakeTimers();
    const fetchDetail = vi.fn(async () => {
      throw httpError(500);
    });
    const detailRef = { current: null as WorkbenchSessionDetail | null };
    const onDetailError = vi.fn();

    renderHook(() => useWorkbenchLiveSession({
      sessionId: SESSION_ID,
      detailRef,
      lastSeqRef: { current: 0 },
      setDetail: vi.fn(),
      setStreamStatus: vi.fn(),
      setHistoryTruncated: vi.fn(),
      fetchDetail,
      onUnauthorized: vi.fn(),
      onDetailError,
    }));

    // 首查 + 首档 0ms 自动重试。
    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(onDetailError).toHaveBeenCalled();
    expect(fetchDetail.mock.calls.length).toBeLessThanOrEqual(2);

    // 覆盖 2s / 4s 两档退避，之后停止自动轮询。
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    const countAt20s = fetchDetail.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });

    expect(fetchDetail.mock.calls.length).toBe(countAt20s);
    expect(fetchDetail.mock.calls.length).toBeLessThanOrEqual(6);
    expect(detailRef.current).toBeNull();
  });
});

describe('R10-10 加载中的头部计数占位', () => {
  it('sessionsState=loading 时显示「—」，ready 后恢复真实计数', async () => {
    window.history.replaceState({}, '', '/workbench');
    window.localStorage.clear();
    const pending = deferred<{ items: Array<Record<string, unknown>>; total: number }>();
    vi.mocked(listWorkbenchSessions).mockReset().mockImplementation(() => pending.promise as never);

    renderWorkbench(<WorkbenchPage />);

    await waitFor(() => {
      expect(document.querySelector('.cxwb-meta')?.textContent).toBe('— 个会话 · — 个进行中');
    });
    expect(screen.queryByText(/0 个会话/)).toBeNull();

    pending.resolve({
      items: [
        { sessionId: 's-running', title: '运行中', kind: 'chat', status: 'running', createdAt: null },
        { sessionId: 's-done', title: '已完成', kind: 'chat', status: 'succeeded', createdAt: null },
      ],
      total: 2,
    });
    await waitFor(() => {
      expect(document.querySelector('.cxwb-meta')?.textContent).toBe('2 个会话 · 1 个进行中');
    });
  });
});
