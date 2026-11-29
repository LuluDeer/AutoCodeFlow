/**
 * Round4-P1：首页业务定位重述验收（组件级 RTL + API 层 mock）。
 *
 * 钉住四件事：页头业务价值文案（zh/en）、两角色共用的工作台 CTA、
 * 「执行与审批概览」标题、以及默认收起但 testid 全保留的运行监控区。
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

describe('Round4-P1: homepage positioning, workbench CTA and collapsed monitoring', () => {
  it('1. zh header shows the business-value title and four-step description', async () => {
    void setLanguage('zh');
    renderDashboard();
    expect(await screen.findByText(zhDict['dashboard.title'])).toBeTruthy();
    expect(document.body.textContent).toContain(zhDict['dashboard.description']);
  });

  it('2. en header shows the auditable-evidence title and description', async () => {
    localStorage.setItem(STORAGE_KEY, 'en');
    void setLanguage('en');
    renderDashboard();
    expect(await screen.findByText(enDict['dashboard.title'])).toBeTruthy();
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

  it('5. cockpit header uses execution/approvals wording in both locales', async () => {
    renderDashboard();
    expect(await screen.findByText(zhDict['dashboard.cockpit.title'])).toBeTruthy();
    cleanup();
    localStorage.setItem(STORAGE_KEY, 'en');
    void setLanguage('en');
    renderDashboard();
    expect(await screen.findByText(enDict['dashboard.cockpit.title'])).toBeTruthy();
  });

  it('6. operations monitoring is collapsed by default (panel stays mounted)', async () => {
    renderDashboard();
    const toggle = await screen.findByTestId('dashboard-monitor-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('dashboard-monitor-panel').style.display).toBe('none');
  });

  it('7. operations monitoring expands on toggle', async () => {
    renderDashboard();
    const toggle = await screen.findByTestId('dashboard-monitor-toggle');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('dashboard-monitor-panel').style.display).toBe('flex');
  });

  it('8. legacy testids remain mounted while the monitoring section is collapsed', async () => {
    renderDashboard();
    await screen.findByTestId('boss-cockpit');
    await screen.findByTestId('kpi-today-runs');
    expect(screen.getByTestId('north-star-card')).toBeTruthy();
    expect(screen.getByTestId('kpi-running')).toBeTruthy();
    expect(screen.getByTestId('kpi-success-rate')).toBeTruthy();
    expect(screen.getByTestId('scope-group-project')).toBeTruthy();
    expect(screen.getByTestId('scope-group-global')).toBeTruthy();
  });

  it('9. zh/en positioning keys are aligned and nonempty', () => {
    const keys = [
      'dashboard.title', 'dashboard.description', 'dashboard.cockpit.title',
      'dashboard.monitor.title', 'dashboard.openWorkbench',
    ];
    for (const key of keys) {
      expect(zhDict[key]).toBeTruthy();
      expect(enDict[key]).toBeTruthy();
    }
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
  });
});
