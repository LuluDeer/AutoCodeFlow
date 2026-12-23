/**
 * Round4-P1：首页业务定位重述验收（组件级 RTL + API 层 mock）。
 *
 * 钉住四件事：页头业务价值文案（zh/en）、两角色共用的工作台 CTA、
 * 「执行与审批概览」标题、以及默认全部可见的运行监控模块（所有 testid 保留）。
 * 英文用例名 + 字典取值：避免给 i18n 扫描器新增硬编码中文界面串。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cloneElement } from 'react';
import DashboardPage from '../pages/DashboardPage';
import { metricsApi } from '../api/metrics';
import { tasksApi } from '../api/tasks';
import { agentApi } from '../api/agent';
import * as activationApi from '../api/capability-activation';
import { useAuthStore } from '../store/auth';
import { setLanguage, STORAGE_KEY } from '../i18n';
import zh from '../locales/zh';
import en from '../locales/en';

vi.mock('../api/metrics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/metrics')>();
  return {
    ...actual,
    metricsApi: {
      getSummary: vi.fn(), getDailyTrend: vi.fn(), getExecutorStats: vi.fn(),
      getRecentFailures: vi.fn(), getSchedulerMetrics: vi.fn(), getNorthStar: vi.fn(),
    },
  };
});
const mockedMetrics = vi.mocked(metricsApi, true);
vi.mock('../api/tasks', () => ({ tasksApi: { schedulerStats: vi.fn() } }));
const mockedTasks = vi.mocked(tasksApi, true);
vi.mock('../api/agent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/agent')>();
  return {
    ...actual,
    agentApi: { ...actual.agentApi, inboxCounts: vi.fn(), listPendingApprovals: vi.fn() },
  };
});
const mockedAgent = vi.mocked(agentApi, true);
vi.mock('../api/capability-activation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/capability-activation')>();
  return { ...actual, getActivationStats: vi.fn() };
});
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement<Record<string, unknown>> }) =>
      cloneElement(children, { width: 200, height: 36 }),
  };
});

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
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 800 });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 400 });
class NoopEventSource {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {}
  addEventListener() {}
  close() {}
}
g.EventSource = NoopEventSource;

const today = new Date().toISOString().slice(0, 10);
const summary = {
  totalTasks: 3, todayRuns: 12, totalExecutors: 2, onlineExecutors: 2,
  executions: { total: 120, success: 110, failed: 10, running: 1 },
  successRate: 91.7, avgDurationMs: 3200,
};
const dict = (value: unknown) => value as Record<string, string>;
const zhDict = dict(zh);
const enDict = dict(en);

function renderDashboard(role: 'admin' | 'user' = 'admin') {
  useAuthStore.setState({ user: { id: role === 'admin' ? 1 : 2, username: role, role } as never });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/workbench" element={<div data-testid="positioning-workbench-probe">workbench</div>} />
          <Route path="/inbox" element={<div>inbox</div>} />
          <Route path="/tasks/:id" element={<div>task</div>} />
          <Route path="/executors/:id" element={<div>executor</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.setItem(STORAGE_KEY, 'zh');
  void setLanguage('zh');
  mockedMetrics.getSummary.mockResolvedValue(summary as never);
  mockedMetrics.getDailyTrend.mockResolvedValue([{ date: today, success: 3, failed: 1, timeout: 0 }] as never);
  mockedMetrics.getExecutorStats.mockResolvedValue([] as never);
  mockedMetrics.getRecentFailures.mockResolvedValue([] as never);
  mockedMetrics.getSchedulerMetrics.mockResolvedValue({ counters: {}, derived: {}, queue: {} } as never);
  mockedMetrics.getNorthStar.mockResolvedValue({
    as_of: today, business_confirmed: { totals: {} }, business_results_proxy: { totals: {} }, warnings: [],
  } as never);
  mockedTasks.schedulerStats.mockResolvedValue({ healthy: true, totalScheduledTasks: 3 } as never);
  mockedAgent.inboxCounts.mockResolvedValue({ pendingApprovals: 0 } as never);
  mockedAgent.listPendingApprovals.mockResolvedValue({ items: [], total: 0 } as never);
  mockedGetActivationStats();
});
function mockedGetActivationStats() {
  vi.mocked(activationApi.getActivationStats, true).mockResolvedValue({} as never);
}
afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
});

/** 元素自身及祖先都没有内联 display:none（无 jest-dom，手工判可见）。 */
function isVisible(el: HTMLElement | null): boolean {
  let node = el;
  while (node) {
    if (node.style.display === 'none') return false;
    node = node.parentElement;
  }
  return el !== null;
}

describe('Round4-P1: homepage positioning, workbench CTA and always-visible monitoring', () => {
  it('1. zh header shows the sidebar-aligned dashboard title and four-step description', async () => {
    void setLanguage('zh');
    renderDashboard();
    // R30/I11：页头 H1 与侧栏「执行总览」同源（nav.dashboard），不再借用分组名。
    const header = await screen.findByTestId('page-header');
    expect(header.textContent).toContain(zhDict['nav.dashboard']);
    expect(header.querySelectorAll('h1')).toHaveLength(1);
    expect(header.querySelector('h1')?.textContent).toBe(zhDict['nav.dashboard']);
    expect(document.body.textContent).toContain(zhDict['dashboard.description']);
  });

  it('2. en header shows the sidebar-aligned dashboard title and description', async () => {
    localStorage.setItem(STORAGE_KEY, 'en');
    void setLanguage('en');
    renderDashboard();
    const header = await screen.findByTestId('page-header');
    expect(header.textContent).toContain(enDict['nav.dashboard']);
    expect(header.querySelectorAll('h1')).toHaveLength(1);
    expect(header.querySelector('h1')?.textContent).toBe(enDict['nav.dashboard']);
    expect(document.body.textContent).toContain(enDict['dashboard.description']);
  });

  it('3. ADMIN sees the workbench CTA and lands on /workbench', async () => {
    renderDashboard('admin');
    const cta = await screen.findByTestId('dashboard-workbench-cta');
    expect(cta.textContent).toContain(zhDict['dashboard.openWorkbench']);
    fireEvent.click(cta);
    expect(await screen.findByTestId('positioning-workbench-probe')).toBeTruthy();
  });

  it('4. USER sees the same workbench CTA and lands on /workbench', async () => {
    renderDashboard('user');
    const cta = await screen.findByTestId('dashboard-workbench-cta');
    expect(cta.textContent).toContain(zhDict['dashboard.openWorkbench']);
    fireEvent.click(cta);
    expect(await screen.findByTestId('positioning-workbench-probe')).toBeTruthy();
  });

  it('5. 行动区标题「现在需要处理」在 zh/en 双语文案可见', async () => {
    renderDashboard();
    const attention = await screen.findByTestId('dashboard-attention');
    expect(attention.getAttribute('aria-label')).toBe(zhDict['dashboard.attention.title']);
    expect(attention.textContent).toContain(zhDict['dashboard.attention.title']);
    cleanup();
    localStorage.setItem(STORAGE_KEY, 'en');
    void setLanguage('en');
    renderDashboard();
    const attentionEn = await screen.findByTestId('dashboard-attention');
    expect(attentionEn.getAttribute('aria-label')).toBe(enDict['dashboard.attention.title']);
    expect(attentionEn.textContent).toContain(enDict['dashboard.attention.title']);
  });

  it('5b. 行动区给出 CTA、失败/运行入口与「最近执行」区块', async () => {
    renderDashboard();
    const attention = await screen.findByTestId('dashboard-attention');
    // CTA 就在行动区内，文案为「去工作台发起」
    expect(attention.querySelector('[data-testid="dashboard-workbench-cta"]')!.textContent)
      .toContain(zhDict['dashboard.openWorkbench']);
    // 失败/运行两个可跳转入口（多值失败深链 + 运行中）
    expect(attention.querySelector('[data-testid="dashboard-attention-failed"]')).toBeTruthy();
    expect(attention.querySelector('[data-testid="dashboard-attention-running"]')).toBeTruthy();
    // 「最近执行」是行动区之后的独立区块，带「查看完整列表」出口
    const recent = screen.getByLabelText(zhDict['taskList.lastRunAll']);
    expect(recent).toBeTruthy();
    expect(recent.textContent).toContain(zhDict['taskList.lastRunAll']);
    expect(recent.textContent).toContain(zhDict['palette.viewFullList']);
  });

  it('5c. 行动区空态：全部为 0 且读面正常时给出明确空态，不伪装成「未知」', async () => {
    // 覆盖为「全 0 + 读面已知」：无待审批、无失败、无卡住、无运行中。
    mockedMetrics.getSummary.mockResolvedValue({
      ...summary, executions: { total: 0, success: 0, failed: 0, running: 0 },
    } as never);
    mockedAgent.inboxCounts.mockResolvedValue({
      pendingApprovals: 0, stalled: 0, backlogged: 0, queueStall: 0, degraded: false,
    } as never);
    renderDashboard();
    const clear = await screen.findByTestId('dashboard-attention-clear');
    expect(clear.textContent).toContain('当前没有待你处理的事项');
    expect(screen.queryByTestId('dashboard-attention-unknown')).toBeNull();
  });

  it('6. operations monitoring is visible by default (no collapse, mounted + shown)', async () => {
    renderDashboard();
    const latency = await screen.findByTestId('scheduler-latency-card');
    expect(latency).toBeTruthy();
    expect(isVisible(latency)).toBe(true);
    // 无折叠钩子：面板/Toggle/Collapse 三个旧锚点整体缺席。
    expect(screen.queryByTestId('dashboard-monitor-panel')).toBeNull();
    expect(screen.queryByTestId('dashboard-monitor-toggle')).toBeNull();
    expect(screen.queryByTestId('dashboard-monitor-collapse')).toBeNull();
  });

  it('7. all monitoring rows are laid out and visible by default', async () => {
    renderDashboard();
    await screen.findByTestId('boss-cockpit');
    // 第二 Row：执行器热力 / 调度延迟 / 起步引导，三列同排默认可见。
    expect(isVisible(await screen.findByTestId('scheduler-latency-card'))).toBe(true);
    expect(isVisible(await screen.findByTestId('executor-heat-empty'))).toBe(true);
    expect(isVisible(screen.getByLabelText(zhDict['dashboard.quick.title']))).toBe(true);
    // 第三 Row：最近执行时间线（可见）与最近失败（空态锚）。
    expect(isVisible(screen.getByLabelText(zhDict['taskList.lastRunAll']))).toBe(true);
    expect(await screen.findByTestId('recent-failures-empty')).toBeTruthy();
    // ADMIN 北极星独立整行常驻可见。
    expect(isVisible(screen.getByTestId('north-star-card'))).toBe(true);
  });

  it('8. legacy testids remain mounted with all modules visible by default', async () => {
    renderDashboard();
    await screen.findByTestId('boss-cockpit');
    await screen.findByTestId('kpi-today-runs');
    expect(screen.getByTestId('north-star-card')).toBeTruthy();
    expect(screen.getByTestId('kpi-running')).toBeTruthy();
    expect(screen.getByTestId('kpi-success-rate')).toBeTruthy();
    expect(screen.getByTestId('scope-group-project')).toBeTruthy();
    expect(screen.getByTestId('scope-group-global')).toBeTruthy();
  });

  it('9. zh/en 定位与执行总览关键文案 key 对齐且非空', () => {
    const keys = [
      // 新 IA：执行总览页头（与侧栏同源）/ 行动区 / 最近执行 / 运行监控
      'nav.dashboard', 'nav.group.execution', 'dashboard.attention.title', 'dashboard.monitor.title',
      'taskList.lastRunAll', 'palette.viewFullList', 'dashboard.openWorkbench',
      // 兼容锚点（sr-only）仍在字典中，保留对齐校验
      'dashboard.title', 'dashboard.description', 'dashboard.cockpit.title',
    ];
    for (const key of keys) {
      expect(zhDict[key]).toBeTruthy();
      expect(enDict[key]).toBeTruthy();
    }
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
  });
});
