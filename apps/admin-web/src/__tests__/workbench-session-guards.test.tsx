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
    await act(async () => pending.resolve({ items: [], total: 1 }));
    expect(screen.getByText('没有匹配的会话')).toBeTruthy();
    expect(screen.queryByTestId('workbench-rail-retry')).toBeNull();
    expect(requestedPages()).toEqual([1, 2]);
    fireEvent.click(screen.getByTestId('workbench-rail-clear-filters'));
    expect(screen.getByText(initial.title)).toBeTruthy();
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
