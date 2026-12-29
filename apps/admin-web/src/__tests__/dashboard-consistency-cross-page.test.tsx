/**
 * Dashboard 跨页口径一致性（已确证缺陷）行为回归：
 * #1 失败卡 30 天窗口标注  #2 快捷入口 project 透传
 * #3 审批卡待审批/卡点分列  #4 卡住卡 sections 深链与三类明细
 * #5 /metrics/trend 读失败显示占位、不画零平线
 *
 * 测试级别：单测/内存替身（vi.mock API + MemoryRouter），非真实进程集成。
 */
import type { ReactNode } from 'react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import DashboardPage from '../pages/DashboardPage';
import { metricsApi } from '../api/metrics';
import { tasksApi, type TaskExecution } from '../api/tasks';
import { agentApi } from '../api/agent';
import { useAuthStore } from '../store/auth';
import i18n, { setLanguage } from '../i18n';

// locales 由主控独占；测试内存补齐新 key，验证「文案 + 插值」而不是裸 key。
i18n.addResourceBundle('zh', 'translation', {
  'dashboard.window.last30d': '近 30 天',
  'dashboard.attention.stuckBreakdown': '卡住 {{stalled}} / 积压 {{backlogged}} / 队列停摆 {{queueStall}}，合计 {{total}}',
  'dashboard.cockpit.approval.stalledHint': '另有卡点单 {{count}}',
  'dashboard.cockpit.approval.stalledUnknown': '卡点单数量待后端提供',
  'dashboard.trend.unavailable': '数据暂不可用',
}, true, true);

vi.mock('../api/metrics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/metrics')>();
  return {
    ...actual,
    metricsApi: {
      getSummary: vi.fn(),
      getDailyTrend: vi.fn(),
      getExecutorStats: vi.fn(),
      getRecentFailures: vi.fn(),
      getSchedulerMetrics: vi.fn(),
      getNorthStar: vi.fn(),
    },
  };
});
const mockedMetrics = vi.mocked(metricsApi, true);

vi.mock('../api/tasks', () => ({ tasksApi: { schedulerStats: vi.fn(), allExecutions: vi.fn() } }));
const mockedTasks = vi.mocked(tasksApi, true);

vi.mock('../api/agent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/agent')>();
  return {
    ...actual,
    agentApi: {
      ...actual.agentApi,
      inboxCounts: vi.fn(),
      listPendingApprovals: vi.fn(),
    },
  };
});
const mockedAgent = vi.mocked(agentApi, true);

// 图表 shape 断言：把 Area/Line 替换成可查询节点；其余保留真实实现给 KpiSparkline。
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    AreaChart: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    Area: () => <div data-testid="trend-area" />,
    Line: () => <div data-testid="trend-line" />,
  };
});

const g = globalThis as Record<string, unknown>;
class NoopEventSource {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {}
  addEventListener() {}
  close() {}
}
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }),
  });
}
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 800 });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 400 });

const PROJECT_UUID = 'aaaaaaaa-0000-4000-8000-000000000001';
const recentExecution: TaskExecution = {
  id: 'cccccccc-0000-4000-8000-000000000001',
  taskId: 'bbbbbbbb-0000-4000-8000-000000000001',
  taskName: '最近执行样本',
  status: 'success',
  triggerType: 'manual',
  createdAt: '2026-12-01T10:00:00Z',
};
const recentDetailPath = `/tasks/${recentExecution.taskId}/executions/${recentExecution.id}`;

const summaryFixture = {
  totalTasks: 3, todayRuns: 12, totalExecutors: 2, onlineExecutors: 2,
  executions: { total: 120, success: 110, failed: 10, running: 1 },
  successRate: 91.7, avgDurationMs: 3200,
};
const todayKey = () => new Date().toISOString().slice(0, 10);
const trendFixture = [{ date: todayKey(), success: 3, failed: 1, timeout: 0 }];
const executorsFixture: unknown[] = [];
const failuresFixture: unknown[] = [];
const schedulerMetricsFixture = {
  counters: {
    ticks: 0, tickDurationMsTotal: 0, lastTickDurationMs: 0, lastTickAt: new Date().toISOString(),
    triggersClaimed: 0, triggersSkippedLockHeld: 0, triggersSkippedDbClaim: 0,
    triggersSkippedInactive: 0, triggersSkippedBlockStrategy: 0, triggersSkippedMaintenance: 0,
    triggersFailed: 0, dependencyTriggersClaimed: 0, dependencyTriggersSkipped: 0,
    triggerLatencyCount: 0, triggerLatencySumMs: 0,
    triggerLatencyBuckets: [0, 0, 0, 0, 0, 0, 0, 0], lastTriggerLatencyMs: 0,
    startedAt: new Date().toISOString(),
  },
  derived: {
    avgTickDurationMs: 0, tickRatePerSec: 0, triggerClaimRatePerSec: 0,
    avgTriggerLatencyMs: 0, p99TriggerLatencyMs: 0,
  },
  queue: { waiting: 0, active: 0, delayed: 0, failed: 0, completed: 0 },
  scheduler: {
    healthy: true, isLeader: true, activeTimers: 0, activeCronTasks: 0,
    runningTaskCount: 0, totalScheduledTasks: 0, uptime: 0,
  },
  instance: { pid: 1, hostname: 'test-host' },
};
const schedulerStatsFixture = {
  healthy: true, isLeader: true, activeTimers: 0, activeCronTasks: 0,
  runningTaskCount: 0, totalScheduledTasks: 0, uptime: 0,
};

const countsFixture = (extra: Record<string, unknown> = {}) => ({
  pendingApprovals: 4, waitingSessions: 2, stalled: 2, backlogged: 3,
  backlogTruncated: false, deployments: 0, queueStall: 1,
  failedSessions: 1, failedWindowHours: 24, degraded: false,
  ...extra,
});

function Probe({ id }: { id: string }) {
  const loc = useLocation();
  return <div data-testid={id}>{loc.pathname + loc.search}</div>;
}

function renderPage(entry = '/dashboard') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/executions" element={<Probe id="executions-probe" />} />
          <Route path="/tasks" element={<Probe id="tasks-probe" />} />
          <Route path="/tasks/:taskId/executions/:execId" element={<Probe id="execution-detail-probe" />} />
          <Route path="/inbox" element={<Probe id="inbox-probe" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function mockAll(counts: Record<string, unknown> = countsFixture()) {
  mockedMetrics.getSummary.mockResolvedValue(summaryFixture as never);
  mockedMetrics.getDailyTrend.mockResolvedValue(trendFixture as never);
  mockedMetrics.getExecutorStats.mockResolvedValue(executorsFixture as never);
  mockedMetrics.getRecentFailures.mockResolvedValue(failuresFixture as never);
  mockedMetrics.getSchedulerMetrics.mockResolvedValue(schedulerMetricsFixture as never);
  mockedTasks.schedulerStats.mockResolvedValue(schedulerStatsFixture as never);
  mockedTasks.allExecutions.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 8 });
  mockedAgent.inboxCounts.mockResolvedValue(counts as never);
  mockedAgent.listPendingApprovals.mockResolvedValue({
    items: [], total: counts.pendingApprovals ?? 0, sessionTotal: 2,
    truncated: false, degraded: false,
  } as never);
}

function mockRecentExecution() {
  mockAll();
  mockedTasks.allExecutions.mockResolvedValue({ items: [recentExecution], total: 1, page: 1, pageSize: 8 });
}

describe('Dashboard 跨页口径一致性（用户可验收路径）', () => {
  beforeEach(async () => {
    cleanup();
    vi.clearAllMocks();
    g.EventSource = NoopEventSource;
    // 非 admin：避免 NorthStarCard 引入无关的周级指标 fixture。
    useAuthStore.setState({ user: { id: 2, username: 'user', role: 'user' } as never });
    await setLanguage('zh');
  });
  afterEach(() => cleanup());

  it('#1 失败卡标注「近 30 天」（与 summary 窗口同口径）', async () => {
    mockAll();
    renderPage();
    await waitFor(() => expect(screen.getByTestId('dashboard-attention-failed')).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByTestId('dashboard-attention-failed-window').textContent).toContain('近 30 天');
  });

  it('#2 快捷入口「任务」带 project=P', async () => {
    mockAll();
    renderPage(`/dashboard?project=${PROJECT_UUID}`);
    await waitFor(() => expect(screen.getByTestId('quick-tasks')).toBeTruthy(), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('quick-tasks'));
    expect(screen.getByTestId('tasks-probe').textContent).toBe(`/tasks?project=${PROJECT_UUID}`);
  });

  it('#2 快捷入口「执行记录」带 project=P（复用 executionsHref）', async () => {
    mockAll();
    renderPage(`/dashboard?project=${PROJECT_UUID}`);
    await waitFor(() => expect(screen.getByTestId('quick-executions')).toBeTruthy(), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('quick-executions'));
    expect(screen.getByTestId('executions-probe').textContent).toBe(`/executions?project=${PROJECT_UUID}`);
  });

  it('最近执行的详情链接和点击都保留具体项目，不携带无关参数', async () => {
    mockRecentExecution();
    renderPage(`/dashboard?project=${PROJECT_UUID}&tab=report&status=failed`);

    const link = await screen.findByRole('link', { name: /详情 · 最近执行样本/ });
    expect(link).toBeInstanceOf(HTMLAnchorElement);
    expect(mockedTasks.allExecutions).toHaveBeenCalledWith({ page: 1, pageSize: 8, projectId: PROJECT_UUID }, expect.any(AbortSignal));
    const href = link.getAttribute('href');
    fireEvent.click(link);
    const target = await screen.findByTestId('execution-detail-probe');
    const expected = `${recentDetailPath}?project=${PROJECT_UUID}`;
    expect([href, target.textContent]).toEqual([expected, expected]);
  });

  it.each(['Enter', ' '])('最近执行行按 %j 打开默认项目详情，不携带无关参数', async key => {
    mockRecentExecution();
    renderPage('/dashboard?project=default&tab=report&status=failed');

    const row = await screen.findByTestId('dashboard-recent-executions-row');
    expect(row.tabIndex).toBe(0);
    expect(mockedTasks.allExecutions).toHaveBeenCalledWith({ page: 1, pageSize: 8, projectId: 'default' }, expect.any(AbortSignal));
    row.focus();
    expect(document.activeElement).toBe(row);
    fireEvent.keyDown(row, { key });

    expect((await screen.findByTestId('execution-detail-probe')).textContent).toBe(`${recentDetailPath}?project=default`);
  });

  it.each([
    ['未选择项目', '/dashboard'],
    ['全局项目', '/dashboard?project=all'],
    ['非法项目值', '/dashboard?project=%2F%2Fexample.invalid'],
  ])('最近执行在%s下保持裸详情地址', async (_label, entry) => {
    mockRecentExecution();
    renderPage(entry);

    const link = await screen.findByRole('link', { name: /详情 · 最近执行样本/ });
    expect(mockedTasks.allExecutions).toHaveBeenCalledWith({ page: 1, pageSize: 8, projectId: undefined }, expect.any(AbortSignal));
    expect(link.getAttribute('href')).toBe(recentDetailPath);
    fireEvent.click(link);
    expect((await screen.findByTestId('execution-detail-probe')).textContent).toBe(recentDetailPath);
  });

  it('运行中从项目内下钻，执行器保留全局入口，实时卡不伪造历史走势', async () => {
    mockAll();
    renderPage(`/dashboard?project=${PROJECT_UUID}`);
    const running = await screen.findByTestId('kpi-running');
    const fleet = screen.getByTestId('kpi-fleet');
    expect(fleet.getAttribute('href')).toBe('/executors');
    for (const card of [fleet, running]) expect(card.querySelector('.cx-kpi-spark')).toBeNull();
    fireEvent.click(running);
    expect(screen.getByTestId('executions-probe').textContent).toBe(`/executions?status=running&project=${PROJECT_UUID}`);
  });

  it('#3 审批卡区分「待审批 N」与「另有卡点单 M」', async () => {
    mockAll(countsFixture({ stalledTotal: 7 }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId('boss-approval-count')).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByTestId('boss-approval-count').textContent).toContain('4');
    expect(screen.getByTestId('boss-approval-stalled').textContent).toContain('另有卡点单 7');
  });

  it('#3 stalledTotal 未到位时显示「待后端提供」，不把 pending 冒充总数', async () => {
    mockAll();
    renderPage();
    await waitFor(() => expect(screen.getByTestId('boss-approval-stalled')).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByTestId('boss-approval-stalled').textContent).toContain('卡点单数量待后端提供');
  });

  it('#4 卡住卡 href 带 sections 参数，并显示 stalled/backlogged/queueStall 与合计', async () => {
    mockAll();
    renderPage();
    await waitFor(() => expect(screen.getByTestId('dashboard-attention-stuck')).toBeTruthy(), { timeout: 5000 });
    const stuck = screen.getByTestId('dashboard-attention-stuck');
    expect(stuck.getAttribute('href')).toBe('/inbox?sections=stalled,backlogged,queueStall');
    // 计数异步到达：等明细从「—」变为具体三类值后再断言，避免测到首帧。
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-attention-stuck-breakdown').textContent).toContain('卡住 2');
    }, { timeout: 5000 });
    const detail = screen.getByTestId('dashboard-attention-stuck-breakdown').textContent ?? '';
    expect(detail).toContain('卡住 2');
    expect(detail).toContain('积压 3');
    expect(detail).toContain('队列停摆 1');
    expect(detail).toContain('合计 6');
  });

  it('#5 /metrics/trend 读失败：显示占位，无 area path，无「0 次」假数据', async () => {
    mockAll();
    mockedMetrics.getDailyTrend.mockRejectedValue(new Error('500'));
    renderPage();
    await waitFor(() => expect(screen.getByTestId('dashboard-trend-unavailable')).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByTestId('dashboard-trend-unavailable').textContent).toContain('数据暂不可用');
    expect(screen.queryByTestId('trend-area')).toBeNull();
    expect(screen.queryByTestId('trend-line')).toBeNull();
    expect(document.body.textContent ?? '').not.toContain('0 次');
  });

  // R268：degraded 是聚合标志，stalled/backlogged/queueStall 三项各自 typeof==='number'
  // 即已知 ⇒ 显示合计，不再要求 degraded!==true（r268-inbox-counts 审计缺陷）。
  it('#4 R268-红. degraded=true 且 failedSessions=null 但三项已知 ⇒ stuck 显示合计 6', async () => {
    mockAll(countsFixture({ degraded: true, failedSessions: null }));
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-attention-stuck-breakdown').textContent).toContain('卡住 2');
    }, { timeout: 5000 });
    const stuck = screen.getByTestId('dashboard-attention-stuck');
    const detail = screen.getByTestId('dashboard-attention-stuck-breakdown').textContent ?? '';
    expect(detail).toContain('积压 3');
    expect(detail).toContain('队列停摆 1');
    expect(detail).toContain('合计 6');
    expect(stuck.querySelector('.cx-count')?.textContent).toContain('6');
  });

  it('#4 R268-对照组. stalled=null ⇒ stuck 未知（—），不伪造合计 6', async () => {
    mockAll(countsFixture({ stalled: null }));
    renderPage();
    // 审批卡出现 4 证明 inboxCounts 已 resolve，避免测到首帧。
    await waitFor(() => {
      expect(screen.getByTestId('boss-approval-count').textContent).toContain('4');
    }, { timeout: 5000 });
    const countText = screen.getByTestId('dashboard-attention-stuck').querySelector('.cx-count')?.textContent ?? '';
    expect(countText).toContain('—');
    expect(countText).not.toContain('6');
  });

  it('#4 R268-对照组. inboxCounts 请求错误 ⇒ stuck 未知（—），不伪造合计', async () => {
    mockAll();
    mockedAgent.inboxCounts.mockRejectedValue(new Error('500 inbox counts'));
    renderPage();
    await waitFor(() => expect(screen.getByTestId('dashboard-attention-stuck')).toBeTruthy(), { timeout: 5000 });
    const countText = screen.getByTestId('dashboard-attention-stuck').querySelector('.cx-count')?.textContent ?? '';
    expect(countText).toContain('—');
    expect(countText).not.toContain('6');
  });
});
