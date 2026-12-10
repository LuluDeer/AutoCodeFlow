/**
 * R4 页面级回归：积压视图 15s 轮询在 ids 集合未变时必须是「整拍零请求 + 整表零重渲染」。
 *
 * 对应审计 R4（docs/archive/audits/2026-12-01-optimization/web-runtime-round2.md）：
 * 改造前每拍都会 `fetchBacklogRows` 重拉 ≤200 行全字段会话（1–2 发 pageSize=100）。
 * 这里用 agentApi.list 调用数统计请求数，用 antd Table 的渲染次数与 dataSource
 * 引用统计「整表重渲染」（Table 未包 React.memo，父组件一旦 setItems 它必然重渲染，
 * 所以 Table 渲染数 = setItems 生效数的上界代理）。
 * 另有「点刷新 ⇒ 重新发请求」的反证，说明零请求来自缓存而不是页面不发请求。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentSession } from '../api/agent';

const captured = vi.hoisted(() => ({
  tables: [] as Array<{ columns: unknown; dataSource: unknown[] }>,
}));

// 记录每一次 antd Table 渲染收到的 columns/dataSource（其余 antd 组件保持真实实现）。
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

const realSetInterval = globalThis.setInterval;

function capturePollers(): Array<() => void> {
  const pollers: Array<() => void> = [];
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, delay?: number) => {
    if (delay === 15_000) {
      pollers.push(fn);
      return 0 as never;
    }
    return realSetInterval(fn as never, delay as never) as never;
  }) as never);
  return pollers;
}

const BACKLOG_COUNT = 35;
const backlogIds = Array.from({ length: BACKLOG_COUNT }, (_, i) => `backlog-${String(i + 1).padStart(2, '0')}`);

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

beforeEach(() => {
  void i18n.changeLanguage('zh');
  captured.tables.length = 0;
  (agentApi.backloggedCount as unknown as ReturnType<typeof vi.fn>).mockReset().mockResolvedValue({
    sessionIds: backlogIds, count: BACKLOG_COUNT, probed: BACKLOG_COUNT, truncated: false,
  });
  vi.mocked(agentApi.list).mockReset().mockImplementation(async (params) => {
    const rows = backlogIds.map(sessionOf);
    const page = params?.page ?? 1;
    const size = params?.pageSize ?? 20;
    return { items: rows.slice((page - 1) * size, page * size), total: rows.length };
  });
  vi.mocked(agentApi.detail).mockReset().mockImplementation(async (id) => ({
    session: sessionOf(id), steps: [], toolCalls: [], children: [],
  }));
  vi.mocked(agentApi.listApprovals).mockReset().mockResolvedValue([]);
  vi.mocked(agentApi.listPendingApprovals).mockReset().mockResolvedValue({
    items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false,
  } as never);
  vi.mocked(agentApi.resume).mockReset().mockResolvedValue({ ok: true });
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

describe('R4 积压视图 15s 轮询', () => {
  it('ids 集合未变 ⇒ 拍内 0 请求 + Table 0 次重渲染（dataSource 引用不变）', async () => {
    const pollers = capturePollers();
    render(
      <MemoryRouter initialEntries={['/agent-sessions?attention=backlog']}>
        <AgentSessionsPage />
      </MemoryRouter>,
    );

    await screen.findByText('backlog-01');
    // 首屏只按 100/页 拉 1 发（35 条 ≤ 100）。
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(1));
    // 等挂载期异步（预算/待审批/徽标）落定，避免把它们的提交算进轮询拍。
    for (let i = 0; i < 4; i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }

    const listCallsBefore = vi.mocked(agentApi.list).mock.calls.length;
    const probeCallsBefore = (agentApi.backloggedCount as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    const tableRendersBefore = captured.tables.length;
    const dataSourceBefore = captured.tables[captured.tables.length - 1].dataSource;

    // 触发最新一拍的 15s 轮询（load 身份会随 backlog 状态变化重建，取最后一个）。
    const tick = pollers[pollers.length - 1];
    expect(tick).toBeTruthy();
    await act(async () => { tick(); });
    for (let i = 0; i < 2; i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }

    expect(vi.mocked(agentApi.list).mock.calls.length).toBe(listCallsBefore);
    // 轮询不再探测 backlog 端点（徽标自身的刷新走 refreshToken，与 load 无关）。
    expect((agentApi.backloggedCount as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(probeCallsBefore);
    // 0 setItems 的直接可观测后果：Table 没有重渲染，dataSource 还是同一个数组。
    expect(captured.tables.length).toBe(tableRendersBefore);
    expect(captured.tables[captured.tables.length - 1].dataSource).toBe(dataSourceBefore);
  });

  it('反证：点「刷新」走非静默强制重拉 ⇒ 列表请求 +1（零请求来自缓存，不是页面不发请求）', async () => {
    capturePollers();
    render(
      <MemoryRouter initialEntries={['/agent-sessions?attention=backlog']}>
        <AgentSessionsPage />
      </MemoryRouter>,
    );
    await screen.findByText('backlog-01');
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });

    const before = vi.mocked(agentApi.list).mock.calls.length;
    await act(async () => {
      screen.getByText(/刷\s*新/).click();
    });
    await waitFor(() => expect((agentApi.list as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before));
  });
});
