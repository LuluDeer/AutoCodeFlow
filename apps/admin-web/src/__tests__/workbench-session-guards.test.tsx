/**
 * P1/P2 hook guards: stale REST response and out-of-order list responses must
 * not overwrite a newer session's state. Level: 单测 / 内存替身。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import { useWorkbenchSession } from '../hooks/useWorkbenchSession';
import {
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
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(postWorkbenchMessage).mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('useWorkbenchSession 陈旧响应守卫', () => {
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
