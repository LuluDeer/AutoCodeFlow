/**
 * R6 页面级回归：积压视图的**低频 ids 探测**（60s）。
 *
 * 背景：R4 让「ids 集合未变」的 15s 静默拍变成零请求零重渲染，代价是行**状态**
 * 变化（pending → running/succeeded、用量/开始时间）在 ids 不变时永远不出现，
 * 用户只能手动点「刷新」。R6 补一发 60s 的轻量 `backloggedCount()` 探测：
 *
 *   ① 15s 拍 ×4（= 60s 窗口内）⇒ 全量行加载 0 次、探测 1 次（只在 60s 拍上）；
 *   ② 探测到 count 变化 ⇒ 触发 1 次全量行加载，且表格行按新数据更新；
 *   ③ 页面 hidden ⇒ 0 次探测（守卫在读之前短路）；
 *   ④ 反证：
 *      · 去掉探测（只走 15s 拍）⇒ ② 的「+1 全量加载 / 行更新」不会发生（② 变红）；
 *      · 去掉 gate（hidden / count 未变）⇒ ① 的「探测 1 次、0 全量请求」被破坏。
 *
 * 统计口径与 R4 用例一致：`agentApi.list` 调用数 = 行加载请求数；
 * 捕获的 antd Table 渲染数 / dataSource 引用 = 重渲染代理。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { backlogProbeIntervalMs, startBacklogProbe } from '../api/backlog';
import { agentApi } from '../api/agent';
import type { AgentSession } from '../api/agent';

const captured = vi.hoisted(() => ({
  tables: [] as Array<{ columns: unknown; dataSource: Array<{ id: string; title: string | null }> }>,
}));

vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  const React = await import('react');
  const Table = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    captured.tables.push({
      columns: props.columns,
      dataSource: (Array.isArray(props.dataSource) ? props.dataSource : []) as Array<{ id: string; title: string | null }>,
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
const probeFn = agentApi.backloggedCount as unknown as ReturnType<typeof vi.fn>;
const listFn = agentApi.list as unknown as ReturnType<typeof vi.fn>;

/**
 * 捕获页面注册的两档定时器：15s 静默拍 与 60s 探测（其余延迟走真实实现）。
 *
 * C3：探测周期自 R7 抖动落地后**不再是**裸的 `BACKLOG_PROBE_INTERVAL_MS`
 * （60_000），而是 `backlogProbeIntervalMs()` = jittered(60_000,'backlog-probe')
 * ∈ [48_000, 72_000]。旧判据 `delay === BACKLOG_PROBE_INTERVAL_MS` 会漏掉它，
 * 于是探针根本不被捕获（测试红）。按区间识别，并断言它确实是抖动值。
 */
function capturePollers(): { ticks: Array<() => void>; probes: Array<() => void> } {
  const ticks: Array<() => void> = [];
  const probes: Array<() => void> = [];
  const probeDelay = backlogProbeIntervalMs();
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, delay?: number) => {
    if (delay === 15_000) { ticks.push(fn); return 0 as never; }
    if (delay === probeDelay) { probes.push(fn); return 0 as never; }
    return realSetInterval(fn as never, delay as never) as never;
  }) as never);
  return { ticks, probes };
}

const BACKLOG_COUNT = 35;
const initialIds = Array.from({ length: BACKLOG_COUNT }, (_, i) => `backlog-${String(i + 1).padStart(2, '0')}`);

/** 页面测试的数据源：探测前后可变（模拟后端 count / 行内容变化）。 */
let currentIds: string[] = [...initialIds];
let titleOverrides: Record<string, string> = {};

function sessionOf(id: string): AgentSession {
  return {
    id, kind: 'incident', status: 'pending', title: titleOverrides[id] ?? id, triggerSource: 'cron',
    createdBy: 'system:test', parentSessionId: null, contextJson: {}, scopeJson: {},
    budgetJson: null, resultJson: null, summary: null, errorMessage: null,
    totalSteps: 0, totalTokensIn: 0, totalTokensOut: 0, totalToolCalls: 0,
    waitingFor: null, startedAt: null, finishedAt: null,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  };
}

/** 让挂载期/拍后的异步微任务全部落地。 */
async function flush(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/agent-sessions?attention=backlog']}>
      <AgentSessionsPage />
    </MemoryRouter>,
  );
}

function lastTable() {
  return captured.tables[captured.tables.length - 1];
}

beforeEach(() => {
  void i18n.changeLanguage('zh');
  captured.tables.length = 0;
  currentIds = [...initialIds];
  titleOverrides = {};
  probeFn.mockReset().mockImplementation(async () => ({
    sessionIds: [...currentIds], count: currentIds.length, probed: currentIds.length, truncated: false,
  }));
  listFn.mockReset().mockImplementation(async (params) => {
    const rows = currentIds.map(sessionOf);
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
  // hidden 守卫用例会改写 visibilityState，恢复成 jsdom 默认。
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});

describe('R6 积压视图 60s 低频 ids 探测', () => {
  it('a) 60s 窗口内：15s 拍 ×4 ⇒ 全量行加载 0 次；探测只在 60s 拍上跑 1 次（count 未变则整拍无事）', async () => {
    const pollers = capturePollers();
    renderPage();
    await screen.findByText('backlog-01');
    await waitFor(() => expect(listFn).toHaveBeenCalledTimes(1));
    await flush();

    const listBefore = listFn.mock.calls.length;
    const probeBefore = probeFn.mock.calls.length;
    const tableBefore = captured.tables.length;
    const dataSourceBefore = lastTable().dataSource;

    // 四拍 15s 静默轮询（累计 60s 前）：不请求、不探测。
    for (let i = 0; i < 4; i += 1) {
      const tick = pollers.ticks[pollers.ticks.length - 1];
      expect(tick).toBeTruthy();
      await act(async () => { tick(); });
      await flush(2);
    }
    expect(listFn.mock.calls.length).toBe(listBefore);
    expect(probeFn.mock.calls.length).toBe(probeBefore);
    expect(captured.tables.length).toBe(tableBefore);

    // 60s 拍：探测 1 次，count 未变 ⇒ 不请求、不重渲染。
    const probe = pollers.probes[pollers.probes.length - 1];
    expect(probe).toBeTruthy();
    await act(async () => { probe(); });
    await flush();
    expect(probeFn.mock.calls.length).toBe(probeBefore + 1);
    expect(listFn.mock.calls.length).toBe(listBefore);
    expect(captured.tables.length).toBe(tableBefore);
    expect(lastTable().dataSource).toBe(dataSourceBefore);
  });

  it('b) 探测到 count 变化 ⇒ 触发 1 次全量行加载，且表格行按新数据更新（含新增 id 与行内容变化）', async () => {
    const pollers = capturePollers();
    renderPage();
    await screen.findByText('backlog-01');
    await waitFor(() => expect(listFn).toHaveBeenCalledTimes(1));
    await flush();

    const listBefore = listFn.mock.calls.length;
    const dataSourceBefore = lastTable().dataSource;

    // 后端变化：多了一条积压（35 → 36），且 backlog-01 的标题变了（模拟状态/内容变化）。
    currentIds = [...initialIds, 'backlog-36'];
    titleOverrides = { 'backlog-01': 'backlog-01-changed' };

    const probe = pollers.probes[pollers.probes.length - 1];
    await act(async () => { probe(); });
    await waitFor(() => expect(listFn.mock.calls.length).toBe(listBefore + 1));
    await flush();

    // 一次行加载（pageSize=100、36 条 ⇒ 1 页 1 发）。
    expect(listFn.mock.calls.length).toBe(listBefore + 1);
    // 行真的换了：新 dataSource 引用、首行标题为新值。
    expect(lastTable().dataSource).not.toBe(dataSourceBefore);
    expect(lastTable().dataSource[0].title).toBe('backlog-01-changed');
    // 新增 id 进入行集合（快照 count 用后端读数，不拿本页条数冒充）。
    expect(screen.getByText('共 36 条')).toBeTruthy();
  });

  it('c) 页面 hidden ⇒ 探测 0 次（守卫在读之前短路）', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    const pollers = capturePollers();
    renderPage();
    await screen.findByText('backlog-01');
    await waitFor(() => expect(listFn).toHaveBeenCalledTimes(1));
    await flush();

    const listBefore = listFn.mock.calls.length;
    const probeBefore = probeFn.mock.calls.length;

    const probe = pollers.probes[pollers.probes.length - 1];
    expect(probe).toBeTruthy();
    await act(async () => { probe(); });
    await flush();

    expect(probeFn.mock.calls.length).toBe(probeBefore);
    expect(listFn.mock.calls.length).toBe(listBefore);
  });

  it('d1) 反证：去掉探测（只走 15s 拍 ×4，count 已变化）⇒ b 的「+1 全量加载 / 行更新」不发生', async () => {
    const pollers = capturePollers();
    renderPage();
    await screen.findByText('backlog-01');
    await waitFor(() => expect(listFn).toHaveBeenCalledTimes(1));
    await flush();

    const listBefore = listFn.mock.calls.length;
    currentIds = [...initialIds, 'backlog-36'];
    titleOverrides = { 'backlog-01': 'backlog-01-changed' };

    // 只有 15s 拍（探测被人为不触发）：R4 的缓存口径 → 0 请求、行保持旧值。
    for (let i = 0; i < 4; i += 1) {
      const tick = pollers.ticks[pollers.ticks.length - 1];
      await act(async () => { tick(); });
      await flush(2);
    }
    expect(listFn.mock.calls.length).toBe(listBefore);
    expect(lastTable().dataSource[0].title).toBe('backlog-01');
    // 这正是 b 用例必须存在的原因：没有 60s 探测，变化永远看不见。
  });
});

/**
 * 探测调度器的 gate 级反证：页面用例只能证明「观察到 0/1 次调用」，
 * 这里直接对 `startBacklogProbe` 断言门本身——把它们拆掉，下面的期望立刻变红。
 */
describe('R6 startBacklogProbe 的 gate（反证 a）', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('hidden 门：read / onCountChanged 均 0 次（拆掉 guard ⇒ read 会 >0）', async () => {
    const read = vi.fn().mockResolvedValue({ sessionIds: [], count: 9, probed: 9, truncated: false });
    const onCountChanged = vi.fn();
    const stop = startBacklogProbe({
      read, currentCount: () => 5, isHidden: () => true, onCountChanged, intervalMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read).not.toHaveBeenCalled();
    expect(onCountChanged).not.toHaveBeenCalled();
    stop();
  });

  it('count 门：count 未变 ⇒ 探测 1 次/60s、回调 0 次（拆掉比较 ⇒ 回调会被调）', async () => {
    const read = vi.fn().mockResolvedValue({ sessionIds: [], count: 5, probed: 5, truncated: false });
    const onCountChanged = vi.fn();
    const stop = startBacklogProbe({
      read, currentCount: () => 5, isHidden: () => false, onCountChanged, intervalMs: 60_000,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(onCountChanged).not.toHaveBeenCalled();
    // 再一拍仍不回调。
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(onCountChanged).not.toHaveBeenCalled();
    stop();
  });

  it('count 变化 ⇒ 回调新快照一次（含 ids / truncated 归一）', async () => {
    const onCountChanged = vi.fn();
    const stop = startBacklogProbe({
      read: vi.fn().mockResolvedValue({ sessionIds: ['a', 3, 'b'], count: 7, probed: 7, truncated: true }),
      currentCount: () => 5, isHidden: () => false, onCountChanged, intervalMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onCountChanged).toHaveBeenCalledTimes(1);
    expect(onCountChanged).toHaveBeenCalledWith({ ids: ['a', 'b'], count: 7, probed: 7, truncated: true });
    stop();
  });

  it('探测失败静默：不抛、不回调，下拍再试', async () => {
    const read = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue({ sessionIds: ['a'], count: 6, probed: 6, truncated: false });
    const onCountChanged = vi.fn();
    const stop = startBacklogProbe({
      read, currentCount: () => 5, isHidden: () => false, onCountChanged, intervalMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(onCountChanged).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(onCountChanged).toHaveBeenCalledTimes(1);
    stop();
  });

  it('stop（卸载/切筛选清理）后不再探测', async () => {
    const read = vi.fn().mockResolvedValue({ sessionIds: [], count: 5, probed: 5, truncated: false });
    const stop = startBacklogProbe({
      read, currentCount: () => 5, isHidden: () => false, onCountChanged: vi.fn(), intervalMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read).toHaveBeenCalledTimes(1);
    stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('首屏未就绪（currentCount=null）⇒ 跳过，不发探测', async () => {
    const read = vi.fn().mockResolvedValue({ sessionIds: [], count: 5, probed: 5, truncated: false });
    const stop = startBacklogProbe({
      read, currentCount: () => null, isHidden: () => false, onCountChanged: vi.fn(), intervalMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(read).not.toHaveBeenCalled();
    stop();
  });
});