/**
 * P1/P2 hook guards: stale REST response and out-of-order list responses must
 * not overwrite a newer session's state. Level: 单测 / 内存替身。
 */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import { useWorkbenchSession } from '../hooks/useWorkbenchSession';
import WorkbenchSessionRail from '../components/workbench/WorkbenchSessionRail';
import {
  cancelWorkbenchSession,
  decideWorkbenchApproval,
  getWorkbenchSession,
  listWorkbenchSessions,
  postWorkbenchMessage,
} from '../api/workbench';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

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

const SESSION_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function detail(sessionId: string, text: string): WorkbenchSessionDetail {
  return {
    sessionId,
    kind: 'chat',
    status: 'running',
    stepCount: 1,
    steps: [{ seq: 1, role: 'assistant', content: text }],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.history.replaceState({}, '', '/workbench');
  vi.mocked(getWorkbenchSession).mockReset();
  vi.mocked(decideWorkbenchApproval).mockReset();
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(postWorkbenchMessage).mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
});

function SessionRailProbe() {
  const ctl = useWorkbenchSession(() => null);
  return (
    <WorkbenchSessionRail
      sessions={ctl.sessions}
      state={ctl.sessionsState}
      error={ctl.sessionsError}
      initialError={ctl.sessionsState !== 'ready'}
      activeId={ctl.sessionId}
      onNew={vi.fn()}
      onStarter={vi.fn()}
      onRestore={ctl.restore}
      onReload={ctl.reloadSessions}
      total={ctl.sessionsTotal}
      hasMore={ctl.hasMoreSessions}
      loadingMore={ctl.loadingMoreSessions}
      onLoadMore={ctl.loadMoreSessions}
    />
  );
}

describe('会话栏筛选与续页', () => {
  const initial = { sessionId: 'spring', status: 'succeeded', title: '季度计划' };
  const second = { sessionId: 'summer', status: 'running', title: '季度回顾' };
  const third = { sessionId: 'autumn', status: 'running', title: '季度发布' };
  const list = vi.mocked(listWorkbenchSessions);
  const requestedPages = () => list.mock.calls.map(([params]) => params?.page);

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  });

  it('文字稳定前即匹配已读会话；空命中仍显示加载，300ms 内清空不请求下一页', async () => {
    const pending = deferred<Awaited<ReturnType<typeof listWorkbenchSessions>>>();
    list.mockResolvedValueOnce({ items: [initial, second], total: 4 }).mockReturnValueOnce(pending.promise);
    render(<SessionRailProbe />);
    const search = await screen.findByRole<HTMLInputElement>('textbox');
    expect(screen.getByText(initial.title)).toBeTruthy();
    expect(screen.getByText(second.title)).toBeTruthy();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.change(search, { target: { value: '季度计划' } });
      expect(screen.getByText(initial.title)).toBeTruthy();
      expect(screen.queryByText(second.title)).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(100));
      fireEvent.change(search, { target: { value: '找不到的会话' } });
      expect(screen.queryByText(initial.title)).toBeNull();
      expect(screen.getByText('正在加载会话…')).toBeTruthy();
      expect(screen.queryByText('没有匹配的会话')).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(199));
      fireEvent.change(search, { target: { value: '' } });
      expect(screen.getByText(initial.title)).toBeTruthy();
      expect(screen.getByText(second.title)).toBeTruthy();
      expect(screen.queryByText('正在加载会话…')).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(301));
      expect(requestedPages()).toEqual([1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('第二页在途时换词：旧页可合并，但新词未稳定前不发第三页，稳定后继续去重到末页', async () => {
    const pending = deferred<Awaited<ReturnType<typeof listWorkbenchSessions>>>();
    const followup = deferred<Awaited<ReturnType<typeof listWorkbenchSessions>>>();
    const fourth = { sessionId: 'winter', status: 'running', title: '年度复盘' };
    list.mockResolvedValueOnce({ items: [initial], total: 4 })
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(followup.promise)
      .mockResolvedValueOnce({ items: [fourth, fourth], total: 4 });
    render(<SessionRailProbe />);
    const search = await screen.findByRole<HTMLInputElement>('textbox');
    expect(screen.getByText(initial.title)).toBeTruthy();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.change(search, { target: { value: '季度' } });
      await act(async () => vi.advanceTimersByTimeAsync(300));
      expect(requestedPages()).toEqual([1, 2]);
      fireEvent.change(search, { target: { value: '月度' } });
      await act(async () => vi.advanceTimersByTimeAsync(100));
      fireEvent.change(search, { target: { value: '年度' } });
      await act(async () => pending.resolve({ items: [initial, second], total: 4 }));
      expect(requestedPages()).toEqual([1, 2]);
      expect(screen.getByText('正在加载会话…')).toBeTruthy();
      expect(screen.queryByText('没有匹配的会话')).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(299));
      expect(requestedPages()).toEqual([1, 2]);

      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(requestedPages()).toEqual([1, 2, 3]);
      await act(async () => followup.resolve({ items: [second, third], total: 4 }));
      expect(requestedPages()).toEqual([1, 2, 3, 4]);
      expect(screen.getAllByText(fourth.title)).toHaveLength(1);
      expect(screen.queryByText(initial.title)).toBeNull();
      expect(screen.queryByText('正在加载会话…')).toBeNull();
      fireEvent.change(search, { target: { value: '' } });
      expect(screen.getAllByTestId('workbench-rail-session')).toHaveLength(4);
      await act(async () => vi.advanceTimersByTimeAsync(300));
      expect(requestedPages()).toEqual([1, 2, 3, 4]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['error', 'empty', 'duplicate'])('续页 %s 保留已匹配会话，手工从同一页重试后继续跨页去重', async (mode) => {
    const retry = deferred<Awaited<ReturnType<typeof listWorkbenchSessions>>>();
    list.mockResolvedValueOnce({ items: [initial], total: 3 });
    if (mode === 'error') list.mockRejectedValueOnce(new Error('network'));
    else list.mockResolvedValueOnce({ items: mode === 'empty' ? [] : [initial], total: 3 });
    list.mockReturnValueOnce(retry.promise).mockResolvedValueOnce({ items: [third], total: 3 });
    render(<SessionRailProbe />);
    const search = await screen.findByRole<HTMLInputElement>('textbox');
    fireEvent.change(search, { target: { value: '季度' } });
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(requestedPages()).toEqual([1, 2]);
    expect(screen.getByText('更多会话加载失败，请重试。')).toBeTruthy();
    expect(screen.getByText(initial.title)).toBeTruthy();
    expect(search.value).toBe('季度');
    expect(screen.queryByTestId('workbench-session-load-more')).toBeNull();
    fireEvent.click(screen.getByTestId('workbench-rail-retry'));
    expect(requestedPages()).toEqual([1, 2, 2]);
    await act(async () => retry.resolve({ items: [initial, second, second], total: 3 }));
    expect(requestedPages()).toEqual([1, 2, 2, 3]);
    expect(screen.getAllByTestId('workbench-rail-session')).toHaveLength(3);
    expect(screen.getAllByText(second.title)).toHaveLength(1);
    expect(screen.getByText(third.title)).toBeTruthy();
    expect(screen.queryByTestId('workbench-rail-retry')).toBeNull();
  });

  it('暂无命中且续页失败时只显示重试，输入变化不触发新请求', async () => {
    list.mockResolvedValueOnce({ items: [initial], total: 2 })
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ items: [second], total: 2 });
    render(<SessionRailProbe />);
    const search = await screen.findByRole('textbox');
    fireEvent.change(search, { target: { value: '回顾' } });
    const retry = await screen.findByTestId('workbench-rail-retry');
    expect(screen.queryByText('没有匹配的会话')).toBeNull();
    expect(screen.queryByText('正在加载会话…')).toBeNull();
    expect(screen.queryByTestId('workbench-session-load-more')).toBeNull();
    fireEvent.change(search, { target: { value: '季度回顾' } });
    expect(requestedPages()).toEqual([1, 2]);
    fireEvent.click(retry);
    await screen.findByText(second.title);
    expect(requestedPages()).toEqual([1, 2, 2]);
    expect(screen.queryByText(initial.title)).toBeNull();
  });

  it('首屏去重保留首条，未筛选时由用户手动续页及重试', async () => {
    list.mockResolvedValueOnce({ items: [initial, { ...initial, title: '重复记录' }], total: 2 })
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ items: [second], total: 2 });
    render(<SessionRailProbe />);
    const more = await screen.findByTestId('workbench-session-load-more');
    expect(screen.getByText(initial.title)).toBeTruthy();
    expect(screen.queryByText('重复记录')).toBeNull();
    expect(requestedPages()).toEqual([1]);
    fireEvent.click(more);
    const retry = await screen.findByTestId('workbench-rail-retry');
    expect(screen.getAllByTestId('workbench-rail-session')).toHaveLength(1);
    expect(requestedPages()).toEqual([1, 2]);
    fireEvent.click(retry);
    await screen.findByText(second.title);
    expect(screen.getAllByTestId('workbench-rail-session')).toHaveLength(2);
    expect(requestedPages()).toEqual([1, 2, 2]);
  });

  it('跨页无命中时待加载完成后才显示空结果，total 缩小则停止续页', async () => {
    const pending = deferred<Awaited<ReturnType<typeof listWorkbenchSessions>>>();
    list.mockResolvedValueOnce({ items: [initial], total: 2 }).mockReturnValueOnce(pending.promise);
    render(<SessionRailProbe />);
    const search = await screen.findByRole('textbox');
    fireEvent.change(search, { target: { value: '月度' } });
    expect(screen.queryByText('没有匹配的会话')).toBeNull();
    expect(screen.getByText('正在加载会话…')).toBeTruthy();
    await waitFor(() => expect(requestedPages()).toEqual([1, 2]));
    await act(async () => pending.resolve({ items: [], total: 1 }));
    expect(screen.getByText('没有匹配的会话')).toBeTruthy();
    expect(screen.queryByTestId('workbench-rail-retry')).toBeNull();
    expect(requestedPages()).toEqual([1, 2]);
    fireEvent.click(screen.getByTestId('workbench-rail-clear-filters'));
    expect(screen.getByText(initial.title)).toBeTruthy();
  });
});

describe('useWorkbenchSession 取消回执守卫', () => {
  const cancel = vi.mocked(cancelWorkbenchSession);
  const get = vi.mocked(getWorkbenchSession);

  beforeEach(() => {
    vi.stubGlobal('EventSource', undefined);
    window.localStorage.setItem('workbench.sessionId', SESSION_A);
    get.mockImplementation(async (id) => detail(id, 'fresh') as never);
    cancel.mockReset();
  });

  it.each([
    ['成功', false],
    ['403', false],
    ['成功', true],
    ['403', true],
  ] as const)('迟到的取消 %s 不影响当前会话（切回原会话 %s）', async (outcome, returnToA) => {
    const pending = deferred<void>();
    cancel.mockImplementationOnce(async () => {
      await pending.promise;
      if (outcome === '403') throw Object.assign(new Error('Forbidden'), { __status: 403 });
      return { ok: true, sessionId: SESSION_A };
    });
    const { result } = renderHook(() => useWorkbenchSession(() => null));
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_A));
    let cancelling!: Promise<void>;
    act(() => { cancelling = result.current.cancel(); });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel.mock.calls[0]?.[0]).toBe(SESSION_A);

    act(() => result.current.restore(SESSION_B));
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_B));
    if (returnToA) {
      act(() => result.current.restore(SESSION_A));
      await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_A));
    }
    const currentDetail = result.current.detail;
    get.mockClear();
    await act(async () => {
      pending.resolve();
      expect(await cancelling).toBeUndefined();
    });
    expect(result.current.actionError).toBeNull();
    expect(get).not.toHaveBeenCalled();
    expect(result.current.detail).toBe(currentDetail);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(SESSION_A, { skipGlobalToast: true });
  });

  it('卸载后到达的成功取消回执不再读取详情', async () => {
    const pending = deferred<{ ok: boolean }>();
    cancel.mockReturnValueOnce(pending.promise);
    const { result, unmount } = renderHook(() => useWorkbenchSession(() => null));
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_A));
    let cancelling!: Promise<void>;
    act(() => { cancelling = result.current.cancel(); });
    expect(cancel).toHaveBeenCalledTimes(1);
    unmount();
    get.mockClear();
    pending.resolve({ ok: true });
    await cancelling;
    expect(get).not.toHaveBeenCalled();
  });

  it.each([
    ['ok:true', null],
    ['ok:false', null],
    ['403', '没有执行此操作的权限。'],
  ] as const)('仍在原会话时处理取消回执 %s', async (outcome, expectedError) => {
    if (outcome === '403') {
      cancel.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { __status: 403 }));
    } else {
      cancel.mockResolvedValueOnce({ ok: outcome === 'ok:true', sessionId: SESSION_A });
    }
    const { result } = renderHook(() => useWorkbenchSession(() => null));
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_A));
    get.mockClear().mockResolvedValueOnce(detail(SESSION_A, 'refreshed') as never);
    await act(async () => {
      expect(await result.current.cancel()).toBeUndefined();
    });
    expect(result.current.actionError).toBe(expectedError);
    expect(get.mock.calls).toEqual(outcome === '403' ? [] : [[SESSION_A]]);
    expect(result.current.detail?.steps[0]?.content).toBe(outcome === '403' ? 'fresh' : 'refreshed');
  });
});

describe('useWorkbenchSession 陈旧响应守卫', () => {
  it.each([
    ['ok:false', false],
    ['reject', false],
    ['ok:true', false],
    ['ok:false', true],
    ['ok:true', true],
  ] as const)('迟到的审批 %s 不污染已切换的会话，也不刷新新详情（切回原会话 %s）', async (outcome, returnToA) => {
    window.localStorage.setItem('workbench.sessionId', SESSION_A);
    vi.mocked(getWorkbenchSession).mockImplementation(async (id) => detail(id, 'fresh') as never);
    const pending = deferred<void>();
    vi.mocked(decideWorkbenchApproval).mockImplementationOnce(async () => {
      await pending.promise;
      if (outcome === 'reject') throw new Error('旧会话请求失败');
      return { ok: outcome === 'ok:true', sessionId: SESSION_A };
    });
    const { result } = renderHook(() => useWorkbenchSession(() => null));
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_A));
    let decision!: Promise<boolean | void>;
    act(() => { decision = result.current.decideApproval('same-key', 'grant'); });
    expect(decideWorkbenchApproval).toHaveBeenCalledTimes(1);
    act(() => result.current.restore(SESSION_B));
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_B));
    if (returnToA) {
      act(() => result.current.restore(SESSION_A));
      await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_A));
    }
    vi.mocked(getWorkbenchSession).mockClear();
    await act(async () => {
      pending.resolve();
      expect(await decision).toBeUndefined();
    });
    expect(result.current.actionError).toBeNull();
    expect(getWorkbenchSession).not.toHaveBeenCalled();
  });

  it.each([
    ['terminal', false],
    ['reject', false],
    ['success', false],
    ['terminal', true],
    ['reject', true],
    ['success', true],
  ] as const)('迟到的消息回执 %s 不污染当前会话，仍返回发送结果（切回原会话 %s）', async (outcome, returnToA) => {
    window.localStorage.setItem('workbench.sessionId', SESSION_A);
    vi.mocked(getWorkbenchSession).mockImplementation(async (id) => detail(id, 'fresh') as never);
    const pending = deferred<void>();
    vi.mocked(postWorkbenchMessage).mockImplementationOnce(async () => {
      await pending.promise;
      if (outcome === 'reject') throw Object.assign(new Error('Forbidden'), { __status: 403 });
      if (outcome === 'terminal') return { ok: false, action: 'rejected_terminal' };
      return { ok: true };
    });
    const { result } = renderHook(() => useWorkbenchSession(() => null));
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_A));
    let sending!: Promise<boolean>;
    act(() => { sending = result.current.sendMessage('queued message', 'steer'); });
    expect(vi.mocked(postWorkbenchMessage).mock.calls[0]?.slice(0, 2))
      .toEqual([SESSION_A, { content: 'queued message', mode: 'steer' }]);
    act(() => result.current.restore(SESSION_B));
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_B));
    if (returnToA) {
      act(() => result.current.restore(SESSION_A));
      await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_A));
    }
    vi.mocked(getWorkbenchSession).mockClear();
    await act(async () => {
      pending.resolve();
      expect(await sending).toBe(outcome === 'success');
    });
    expect(result.current.actionError).toBeNull();
    expect(getWorkbenchSession).not.toHaveBeenCalled();
    expect(postWorkbenchMessage).toHaveBeenCalledExactlyOnceWith(
      SESSION_A,
      { content: 'queued message', mode: 'steer' },
      { skipGlobalToast: true },
    );
  });

  it.each([
    ['terminal', '会话已结束，请新建会话'],
    ['reject', '没有执行此操作的权限。'],
    ['success', null],
  ] as const)('仍在原会话时处理消息回执 %s', async (outcome, expectedError) => {
    window.localStorage.setItem('workbench.sessionId', SESSION_A);
    vi.mocked(getWorkbenchSession).mockImplementation(async (id) => detail(id, 'fresh') as never);
    if (outcome === 'reject') {
      vi.mocked(postWorkbenchMessage).mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { __status: 403 }));
    } else if (outcome === 'terminal') {
      const terminal = { ok: false, action: 'rejected_terminal' };
      vi.mocked(postWorkbenchMessage).mockResolvedValueOnce(terminal);
    }
    const { result } = renderHook(() => useWorkbenchSession(() => null));
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION_A));
    vi.mocked(getWorkbenchSession).mockClear();
    await act(async () => {
      expect(await result.current.sendMessage('followup message')).toBe(outcome === 'success');
    });
    expect(result.current.actionError).toBe(expectedError);
    expect(vi.mocked(getWorkbenchSession).mock.calls).toEqual(outcome === 'success' ? [[SESSION_A]] : []);
  });

  it('refreshActive 等待期切会话，旧 A 快照不覆盖 B 时间线', async () => {
    window.history.replaceState({}, '', `/workbench?session=${SESSION_A}`);
    window.localStorage.setItem('workbench.sessionId', SESSION_A);
    const stale = deferred<WorkbenchSessionDetail>();
    let bootstrapCalls = 0;
    vi.mocked(getWorkbenchSession).mockImplementation(async (id) => {
      if (id === SESSION_A) {
        bootstrapCalls += 1;
        if (bootstrapCalls === 1) return detail(SESSION_A, 'A-old') as never;
        return stale.promise as never;
      }
      return detail(SESSION_B, 'B-fresh') as never;
    });

    function HookProbe() {
      const ctl = useWorkbenchSession(() => null);
      return (
        <div>
          <span data-testid="timeline">{ctl.detail?.steps[0]?.content ?? 'empty'}</span>
          <button type="button" data-testid="send" onClick={() => void ctl.sendMessage('x')}>send</button>
          <button type="button" data-testid="restore" onClick={() => ctl.restore(SESSION_B)}>restore</button>
        </div>
      );
    }

    render(<HookProbe />);
    await waitFor(() => expect(screen.getByTestId('timeline').textContent).toBe('A-old'));

    fireEvent.click(screen.getByTestId('send'));
    await waitFor(() => expect(getWorkbenchSession).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByTestId('restore'));
    await waitFor(() => expect(screen.getByTestId('timeline').textContent).toBe('B-fresh'));

    stale.resolve(detail(SESSION_A, 'STALE-A'));
    await waitFor(() => expect(getWorkbenchSession).toHaveBeenCalledWith(SESSION_B));
    expect(screen.getByTestId('timeline').textContent).toBe('B-fresh');
    expect(screen.getByTestId('timeline').textContent).not.toContain('STALE-A');
  });

  it('loadMore 先发后到不覆盖 reload 后的列表', async () => {
    const firstPage = Array.from({ length: 50 }, (_, i) => ({
      sessionId: `old-${i}`,
      status: 'succeeded',
      title: null,
      createdAt: '2026-08-01T00:00:00.000Z',
    }));
    const finalPage = [{
      sessionId: 'final-1',
      status: 'succeeded',
      title: null,
      createdAt: '2026-08-02T00:00:00.000Z',
    }];
    const pageTwo = deferred<{ items: typeof firstPage; total: number }>();
    let pageOneCalls = 0;
    vi.mocked(listWorkbenchSessions).mockImplementation(async (params) => {
      if (params?.page === 2) return pageTwo.promise;
      pageOneCalls += 1;
      if (pageOneCalls === 1) return { items: firstPage, total: 120 };
      return { items: finalPage, total: 1 };
    });

    function HookProbe() {
      const ctl = useWorkbenchSession(() => null);
      return (
        <div>
          <button type="button" data-testid="more" onClick={ctl.loadMoreSessions}>more</button>
          <button type="button" data-testid="reload" onClick={ctl.reloadSessions}>reload</button>
          <span data-testid="count">{ctl.sessions.length}</span>
          <span data-testid="ids">{ctl.sessions.map((s) => s.sessionId).join(',')}</span>
        </div>
      );
    }

    render(<HookProbe />);
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('50'));

    fireEvent.click(screen.getByTestId('more'));
    await waitFor(() => expect(listWorkbenchSessions).toHaveBeenCalledWith({ page: 2, pageSize: 50 }));
    fireEvent.click(screen.getByTestId('reload'));
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('1'));

    pageTwo.resolve({ items: firstPage, total: 120 });
    await waitFor(() => expect(screen.getByTestId('ids').textContent).toBe('final-1'));
    expect(screen.getByTestId('ids').textContent).not.toContain('old-0');
  });
});
