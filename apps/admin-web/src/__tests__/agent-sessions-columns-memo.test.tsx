/**
 * R5 页面级回归：AgentSessionsPage 的 sessionColumns 必须是 useMemo 稳定引用
 * ——无关 state（新建会话弹窗）变化时不得重建列数组。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentSession } from '../api/agent';

const captured = vi.hoisted(() => ({
  tables: [] as Array<{ columns: unknown; dataSource: unknown[] }>,
}));

vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  const React = await import('react');
  const Table = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    captured.tables.push({
      columns: props.columns,
      dataSource: Array.isArray(props.dataSource) ? (props.dataSource as unknown[]) : [],
    });
    return React.createElement(actual.Table as never, { ...props, ref } as never);
  });
  (Table as unknown as { displayName: string }).displayName = 'Table';
  return { ...actual, Table };
});

vi.mock('../api/agent', () => ({
  agentApi: {
    listSessionGrants: vi.fn().mockResolvedValue([]),
    list: vi.fn(),
    detail: vi.fn(),
    resume: vi.fn(),
    budget: vi.fn(),
    create: vi.fn(),
    listApprovals: vi.fn(),
    grantApproval: vi.fn(),
    denyApproval: vi.fn(),
    exportSession: vi.fn(),
    backloggedCount: vi.fn(),
    listPendingApprovals: vi.fn(),
  },
  AGENT_SESSION_STATUSES: ['pending', 'running', 'waiting_input', 'succeeded', 'failed', 'aborted', 'budget_exceeded'],
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function sessionOf(id: string): AgentSession {
  return {
    id, kind: 'incident', status: 'pending', title: id, triggerSource: 'cron',
    createdBy: 'system:test', parentSessionId: null, contextJson: {}, scopeJson: {},
    budgetJson: null, resultJson: null, summary: null, errorMessage: null,
    totalSteps: 0, totalTokensIn: 0, totalTokensOut: 0, totalToolCalls: 0,
    waitingFor: null, startedAt: null, finishedAt: null,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  };
}

const rows = Array.from({ length: 20 }, (_, i) => sessionOf(`s-${String(i + 1).padStart(2, '0')}`));

beforeEach(() => {
  void i18n.changeLanguage('zh');
  captured.tables.length = 0;
  vi.mocked(agentApi.list).mockReset().mockResolvedValue({ items: rows, total: rows.length });
  vi.mocked(agentApi.detail).mockReset().mockImplementation(async (id) => ({
    session: sessionOf(id), steps: [], toolCalls: [], children: [],
  }));
  vi.mocked(agentApi.listApprovals).mockReset().mockResolvedValue([]);
  vi.mocked(agentApi.listPendingApprovals).mockReset().mockResolvedValue({
    items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false,
  } as never);
  vi.mocked(agentApi.budget).mockReset().mockResolvedValue({
    maxSteps: 40, maxTokens: 1000, wallClockMs: 60000, maxToolCalls: 20,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  void i18n.changeLanguage('zh');
});

describe('R5 AgentSessionsPage 列数组 useMemo', () => {
  it('无关 state（新建会话弹窗）变化时 sessionColumns 引用稳定', async () => {
    const onRender = vi.fn();
    render(
      <MemoryRouter>
        <Profiler id="agent-sessions-page" onRender={onRender}>
          <AgentSessionsPage />
        </Profiler>
      </MemoryRouter>,
    );
    await screen.findByText('s-01');
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });

    const before = captured.tables[captured.tables.length - 1].columns;
    onRender.mockClear();

    await act(async () => {
      fireEvent.click(screen.getByText('新建会话'));
    });

    expect(onRender).toHaveBeenCalled(); // 确实发生了一次无关 state 的提交
    const after = captured.tables[captured.tables.length - 1].columns;
    expect(after).toBe(before);
  });

  it('操作列 fixed=right、width=90：横向滚动时仍贴右', async () => {
    render(
      <MemoryRouter>
        <AgentSessionsPage />
      </MemoryRouter>,
    );
    await screen.findByText('s-01');
    await waitFor(() => expect(captured.tables.length).toBeGreaterThan(0));

    const columns = captured.tables[captured.tables.length - 1].columns as Array<{
      title?: string;
      fixed?: string;
      width?: number;
    }>;
    const actions = columns.find((c) => c.title === '操作');
    expect(actions).toBeTruthy();
    expect(actions!.fixed).toBe('right');
    expect(actions!.width).toBe(90);

    // 渲染侧：antd v6 右固定列的类名（旧版 -right 已更名为 -end）。
    const actionTh = (Array.from(document.querySelectorAll('.ant-table-thead th')) as HTMLElement[])
      .find((th) => (th.textContent ?? '').trim() === '操作');
    expect(actionTh).toBeTruthy();
    expect(actionTh!.className).toContain('ant-table-cell-fix-end');
  });
});
