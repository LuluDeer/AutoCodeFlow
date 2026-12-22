/**
 * 积压深链（`?attention=backlog`）的「未知 ≠ 空」契约。
 *
 * 缺陷 1（在途谎报空态）：积压视图的行来自 `/agent/sessions/backlogged` 的 id 集合，
 * `load()` 在 `backlog.status !== 'ready'` 时**直接 return**（不请求、不置 loading）。
 * 于是首屏这一段——端点还没回来——页面上 `loading=false / items=[]`，落进空态分支，
 * 渲染「没有匹配的会话 + 清除筛选」。用户读到的结论是「积压是 0 条」，而事实是
 * 「还没读到」。这与 UI-08 修掉的「把加载中误报成没有数据」同一缺陷类。
 *
 * 缺陷 2（重试死键）：`load()` 在 `backlog.status === 'error'` 时抛出**缓存的**
 * `backlog.error`，而 `useAttentionBacklog` 只在 `attention` 变化时重读。页内
 * `StateError` 的「重试」调 `load()` ⇒ 再次抛同一个缓存错误，**一个请求都不发**，
 * 错误态永远不消失。按钮存在但无效。
 *
 * R33 §7 追加 (e)(f)：积压视图下点「待接管 / 卡住」徽标必须退出 backlog ——
 * `filterStatus` / `showStalled` 的 URL 补丁清 attention，页面改走普通服务端列表
 * 请求（真带 status / stalled），`hasFilters` 与空态跟着真实筛选走。
 *
 * 断言口径：
 *  (a) 端点读回之前：骨架在场，且不出现「没有匹配的会话」/「暂无 Agent 会话」；
 *  (b) 端点读回之后：骨架消失、行出现（反证骨架不是「一直显示」）；
 *  (c) 端点失败后点「重试」：真的重新请求，恢复后行出现（反证不是原地重抛）；
 *  (d) 积压空态点「清除筛选」：attention 从 URL 消失；
 *  (e) 积压点「待接管」：attention 消失，普通 list 收到 status=waiting_input；
 *  (f) 积压点「卡住」：attention 消失，普通 list 收到 stalled=1，空态/清除与 hasFilters 一致。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import i18n from '../i18n';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentSession } from '../api/agent';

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
    pendingTakeoverCount: vi.fn(),
    stalledCount: vi.fn(),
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

const EMPTY_TEXT = '暂无 Agent 会话';
const NO_MATCH_TEXT = '没有匹配的会话';

/** 观测 URL：`clearFilters` 必须把 attention 从地址栏一起摘掉，否则刷新/分享又回到积压视图。 */
let lastSearch = '';
function SearchProbe() {
  const { search } = useLocation();
  lastSearch = search;
  return null;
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

async function flush(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
}

beforeEach(() => {
  void i18n.changeLanguage('zh');
  vi.mocked(agentApi.list).mockReset().mockResolvedValue({ items: [sessionOf('s-1')], total: 1 });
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
  // (e)(f) 点的是两个计数徽标：读到非 0 才会渲染可点击的 jump 按钮。
  vi.mocked(agentApi.pendingTakeoverCount).mockReset().mockResolvedValue(2);
  vi.mocked(agentApi.stalledCount).mockReset().mockResolvedValue(3);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  void i18n.changeLanguage('zh');
});

describe('积压深链：读取在途不得谎报空态', () => {
  it('(a)(b) 端点未返回时显示骨架而不是「没有匹配的会话」，返回后才出现行', async () => {
    let release: (value: unknown) => void = () => {};
    vi.mocked(agentApi.backloggedCount).mockReset().mockImplementation(
      () => new Promise((resolve) => { release = resolve; }) as never,
    );

    render(
      <MemoryRouter initialEntries={['/agent-sessions?attention=backlog&status=pending']}>
        <AgentSessionsPage />
      </MemoryRouter>,
    );
    await flush();

    // (a) 读取在途：内容未知 ⇒ 骨架；绝不能是「没有匹配的会话 / 暂无会话」。
    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    expect(screen.queryByText(NO_MATCH_TEXT)).toBeNull();
    expect(screen.queryByText(EMPTY_TEXT)).toBeNull();

    // (b) 反证：端点读回后骨架让位给真实行。
    await act(async () => {
      release({ sessionIds: ['s-1'], count: 1, probed: 1, truncated: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await screen.findByText('s-1');
    expect(screen.queryByTestId('page-skeleton')).toBeNull();
  });
});

describe('积压深链：错误态的「重试」必须真的重发', () => {
  it('(c) 端点失败 → 点重试 → 重新请求，恢复后行出现', async () => {
    let failing = true;
    vi.mocked(agentApi.backloggedCount).mockReset().mockImplementation(async () => {
      if (failing) throw new Error('backlog endpoint down');
      return { sessionIds: ['s-1'], count: 1, probed: 1, truncated: false } as never;
    });

    render(
      <MemoryRouter initialEntries={['/agent-sessions?attention=backlog&status=pending']}>
        <AgentSessionsPage />
      </MemoryRouter>,
    );

    await screen.findByTestId('state-error');
    expect(screen.queryByText('s-1')).toBeNull();

    // 端点恢复；重试必须发出**新的**请求，而不是重抛缓存里的那个错误。
    failing = false;
    const callsBefore = vi.mocked(agentApi.backloggedCount).mock.calls.length;
    const retry = within(screen.getByTestId('state-error'))
      .getByRole('button', { name: /重\s*试/ });
    await act(async () => { retry.click(); });

    await screen.findByText('s-1');
    expect(vi.mocked(agentApi.backloggedCount).mock.calls.length).toBeGreaterThan(callsBefore);
  });
});

describe('积压深链：空态的「清除筛选」必须真的离开积压视图', () => {
  it('(d) 积压读到 0 条 → 点清除筛选 → attention 从 URL 消失、标签消失、空态回到真空态', async () => {
    vi.mocked(agentApi.backloggedCount).mockReset().mockResolvedValue({
      sessionIds: [], count: 0, probed: 0, truncated: false,
    } as never);
    vi.mocked(agentApi.list).mockReset().mockResolvedValue({ items: [], total: 0 });

    render(
      <MemoryRouter initialEntries={['/agent-sessions?attention=backlog&status=pending']}>
        <AgentSessionsPage />
        <SearchProbe />
      </MemoryRouter>,
    );

    // 先确认真的进了积压视图且读到了 0 条：此时是「筛选无匹配」，不是真空态。
    expect(await screen.findByText(NO_MATCH_TEXT)).toBeTruthy();
    expect(screen.getByTestId('agent-attention-filter')).toBeTruthy();
    expect(new URLSearchParams(lastSearch).get('attention')).toBe('backlog');

    // 缺陷：clearFilters 只清 kind/status/stalled/page，attention 留在 URL 里 ⇒
    // 筛选标签还在、空态还是「没有匹配的会话」，这个按钮点了等于没点。
    await act(async () => { screen.getAllByText('清除筛选')[0].click(); });

    await waitFor(() => expect(screen.queryByTestId('agent-attention-filter')).toBeNull());
    expect(new URLSearchParams(lastSearch).get('attention')).toBeNull();
    expect(screen.queryByText(NO_MATCH_TEXT)).toBeNull();
    expect(screen.getByText(EMPTY_TEXT)).toBeTruthy();
  });
});

describe('积压深链：状态筛选 / 卡住徽标必须退出积压并走普通列表', () => {
  it('(e) backlog 下点「待接管」→ attention 消失，普通 list 收到 status=waiting_input，保留 kind', async () => {
    vi.mocked(agentApi.backloggedCount).mockReset().mockResolvedValue({
      sessionIds: ['backlog-1'], count: 1, probed: 1, truncated: false,
    } as never);
    vi.mocked(agentApi.list).mockReset().mockImplementation(async (params) => {
      if (params?.status === 'waiting_input') return { items: [sessionOf('normal-1')], total: 1 };
      return { items: [sessionOf('backlog-1')], total: 1 };
    });

    render(
      <MemoryRouter initialEntries={['/agent-sessions?attention=backlog&status=pending&page=1&kind=incident']}>
        <AgentSessionsPage />
        <SearchProbe />
      </MemoryRouter>,
    );

    // 先确认真的进了积压视图：行来自 backlog 端点，补齐请求是 pageSize=100 的 pending 列表。
    await screen.findByText('backlog-1');
    expect(new URLSearchParams(lastSearch).get('attention')).toBe('backlog');
    expect(screen.getByTestId('agent-attention-filter')).toBeTruthy();
    expect(agentApi.list).toHaveBeenCalledWith({
      kind: 'incident', status: 'pending', page: 1, pageSize: 100,
    });

    const pendingBadge = await screen.findByTestId('pending-takeover-jump');
    const listCallsBeforeClick = vi.mocked(agentApi.list).mock.calls.length;
    await act(async () => { pendingBadge.click(); });

    // filterStatus('waiting_input') ⇒ attention 摘掉、status 写入、page 复位、互斥的 stalled 不残留。
    await waitFor(() => expect(new URLSearchParams(lastSearch).get('attention')).toBeNull());
    const q = new URLSearchParams(lastSearch);
    expect([q.get('status'), q.get('stalled'), q.get('page'), q.get('kind')])
      .toEqual(['waiting_input', null, null, 'incident']);
    await waitFor(() => expect(screen.queryByTestId('agent-attention-filter')).toBeNull());

    // 走普通列表请求（pageSize=20，不带 stalled），不再用 pageSize=100 的积压行补齐口径。
    await waitFor(() => expect(vi.mocked(agentApi.list)).toHaveBeenLastCalledWith({
      kind: 'incident', status: 'waiting_input', page: 1, pageSize: 20,
    }));
    expect(await screen.findByText('normal-1')).toBeTruthy();
    expect(screen.queryByText('backlog-1')).toBeNull();
    // 点击后不再发生 pageSize=100 的积压行补齐请求（只剩普通列表请求）。
    const refillAfterClick = vi.mocked(agentApi.list).mock.calls
      .slice(listCallsBeforeClick)
      .filter(([p]) => p?.pageSize === 100);
    expect(refillAfterClick).toEqual([]);
    // hasFilters 与真实筛选一致：status 确实生效 ⇒ 清除筛选入口在。
    expect(screen.getAllByText('清除筛选').length).toBeGreaterThan(0);
  });

  it('(f) backlog 下点「卡住」→ attention 消失，普通 list 收到 stalled=1，空态/清除与 hasFilters 一致', async () => {
    vi.mocked(agentApi.backloggedCount).mockReset().mockResolvedValue({
      sessionIds: ['backlog-1'], count: 1, probed: 1, truncated: false,
    } as never);
    vi.mocked(agentApi.list).mockReset().mockImplementation(async (params) => {
      // 积压行补齐（pending + pageSize=100）返回那一条；普通列表（stalled/无筛选）按真实筛选回 0 条。
      if (params?.status === 'pending' && params.pageSize === 100) {
        return { items: [sessionOf('backlog-1')], total: 1 };
      }
      return { items: [], total: 0 };
    });

    render(
      <MemoryRouter initialEntries={['/agent-sessions?attention=backlog&status=pending&page=1&kind=incident']}>
        <AgentSessionsPage />
        <SearchProbe />
      </MemoryRouter>,
    );

    await screen.findByText('backlog-1');
    const stalledBadge = await screen.findByTestId('stalled-jump');
    await act(async () => { stalledBadge.click(); });

    // showStalled() ⇒ attention 摘掉、stalled=1 写入、status 清掉、page 复位。
    await waitFor(() => expect(new URLSearchParams(lastSearch).get('attention')).toBeNull());
    const q = new URLSearchParams(lastSearch);
    expect([q.get('stalled'), q.get('status'), q.get('page'), q.get('kind')])
      .toEqual(['1', null, null, 'incident']);
    await waitFor(() => expect(screen.queryByTestId('agent-attention-filter')).toBeNull());

    await waitFor(() => expect(vi.mocked(agentApi.list)).toHaveBeenLastCalledWith({
      kind: 'incident', status: undefined, page: 1, pageSize: 20, stalled: 1,
    }));
    expect(await screen.findByText(NO_MATCH_TEXT)).toBeTruthy();
    expect(screen.queryByText(EMPTY_TEXT)).toBeNull();
    expect(screen.getAllByText('清除筛选').length).toBeGreaterThan(0);

    // 再点「清除筛选」：stalled/kind 全清、无 attention 残留 ⇒ hasFilters=false，
    // 空态回到真空态且清除入口消失（证明 hasFilters 跟的是真实筛选，不是悬挂的 attention）。
    await act(async () => { screen.getAllByText('清除筛选')[0].click(); });
    await waitFor(() => expect(new URLSearchParams(lastSearch).get('stalled')).toBeNull());
    const cleared = new URLSearchParams(lastSearch);
    expect([cleared.get('attention'), cleared.get('status'), cleared.get('kind'), cleared.get('page')])
      .toEqual([null, null, null, null]);
    await waitFor(() => expect(vi.mocked(agentApi.list)).toHaveBeenLastCalledWith({
      kind: undefined, status: undefined, page: 1, pageSize: 20,
    }));
    expect(await screen.findByText(EMPTY_TEXT)).toBeTruthy();
    expect(screen.queryByText(NO_MATCH_TEXT)).toBeNull();
    expect(screen.queryByText('清除筛选')).toBeNull();
  });
});
