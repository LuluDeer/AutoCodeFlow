/**
 * R1（web-runtime-round2，P1）回归：项目筛选态三张 KPI 卡在 SSE live 时不得停更。
 *
 * 缺陷成因是三处各自正确的机制叠加出的空档：
 *   1) `useMetricsSummary(projectId)` 的 queryKey 分成 scoped 子键；
 *   2) 它的 `refetchInterval` 被 `sseFallbackRefetchInterval` 按 SSE 状态门控
 *      ——流 live ⇒ `false`（不轮询）；
 *   3) 而 `useMetricsStream.onMessage` 的快照只写全局裸键（无 projectId）。
 * ⇒ live + scoped 组合下 summary 既收不到推送、也不轮询、也不聚焦重取；
 *   成功率/今日运行/任务总数三张项目口径卡冻结（执行器卡与 sparkline 走别的
 *   键，照常在跳，所以缺陷长期无声）。
 *
 * 为什么既有 `dashboard-polling-dedup.test.tsx` 全绿：jsdom 没有 EventSource，
 * `createSseClient` 静默降级为 no-op、`getSSEStatus` 永远不是 'live'，既有用例
 * 只覆盖「断流 30s 兜底」这一半。本文件把 SSE 状态钉成 live，补上逃逸的组合。
 *
 * 判据：
 *  a) live + scoped：挂载 1 发，+30s 至少 +1 发（修前恒为 1 发，必红）；
 *     且第 2 拍的值真的落到「今日运行」卡上（不是只发请求不更新 UI）。
 *  b) live + 非 scoped（控制组）：全局路径行为不变——live 停轮询，仍只有挂载 1 发。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { cloneElement } from 'react';
import DashboardPage from '../pages/DashboardPage';
import { metricsApi } from '../api/metrics';
import { tasksApi } from '../api/tasks';
import { createQueryClient } from '../api/queryClient';
import { useAuthStore } from '../store/auth';

// R1 的「live」注入点：jsdom 无 EventSource ⇒ 真实工厂永不登记状态，只有把
// getSSEStatus 固定为 live 才能覆盖「流已连上」这一半；createSseClient 用桩
// 同步回调 live（页面连接状态点也进入 live 分支）。SSE_STATUS_KEYS 等常量
// 保留真实实现，避免键漂移。
vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return {
    ...actual,
    getSSEStatus: () => 'live' as const,
    createSseClient: (options: { onStatus?: (s: 'live') => void }) => {
      options.onStatus?.('live');
      return { close() {} };
    },
  };
});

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
    },
  };
});
const mockedMetrics = vi.mocked(metricsApi, true);

vi.mock('../api/tasks', () => ({
  tasksApi: { schedulerStats: vi.fn() },
}));
const mockedTasks = vi.mocked(tasksApi, true);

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
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 800 });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 400 });

const PROJECT_UUID = '11111111-1111-1111-1111-111111111111';

const summaryFixture = {
  totalTasks: 3,
  todayRuns: 12,
  totalExecutors: 2,
  onlineExecutors: 2,
  executions: { total: 120, success: 110, failed: 10, running: 1 },
  successRate: 91.7,
  avgDurationMs: 3200,
};
const executorFixture = [
  { id: 'e1', appName: 'alpha', address: '10.0.0.1:3002', status: 'online', cpuUsage: 30, memUsage: 50, runningTaskCount: 1, lastHeartbeat: '2026-12-01T10:00:00Z' },
];
const trendFixture = [{ date: '2026-12-01', success: 3, failed: 2, timeout: 0 }];
const schedulerMetricsFixture = {
  counters: { triggerLatencyCount: 15, lastTriggerLatencyMs: 42, triggerLatencyBuckets: [10, 4, 1, 0, 0, 0, 0, 0] },
  derived: { avgTriggerLatencyMs: 100, p99TriggerLatencyMs: 80 },
  queue: { waiting: 0, active: 1, delayed: 0, failed: 0, completed: 20 },
  scheduler: { healthy: true, isLeader: true, activeTimers: 2, activeCronTasks: 1, runningTaskCount: 1, totalScheduledTasks: 3, uptime: 60 },
  instance: { pid: 1234, hostname: 'test-host' },
};
const schedulerStatsFixture = {
  healthy: true,
  activeTimers: 2,
  activeCronTasks: 1,
  runningTaskCount: 1,
  totalScheduledTasks: 3,
  uptime: 60,
};

function renderPage(entry: string) {
  // 生产 QueryClient（staleTime 30s）：与 dashboard-polling-dedup 同口径，
  // 保证断言的是线上的请求节奏而不是夹具伪造出来的节奏。
  const qc = createQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/tasks/:id" element={<div>task-detail-mock</div>} />
          <Route path="/executors/:id" element={<div>executor-detail-mock</div>} />
          <Route path="/tasks/new" element={<div>task-new-mock</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function mockWiring() {
  mockedMetrics.getSummary.mockResolvedValue(summaryFixture as never);
  mockedMetrics.getDailyTrend.mockResolvedValue(trendFixture as never);
  mockedMetrics.getExecutorStats.mockResolvedValue(executorFixture as never);
  mockedMetrics.getRecentFailures.mockResolvedValue([] as never);
  mockedMetrics.getSchedulerMetrics.mockResolvedValue(schedulerMetricsFixture as never);
  mockedTasks.schedulerStats.mockResolvedValue(schedulerStatsFixture as never);
}

const summaryCalls = () => mockedMetrics.getSummary.mock.calls;
/** 随项目口径的 summary 请求数（带 projectId）。 */
const scopedSummaryCount = () =>
  summaryCalls().filter(([params]) => (params as { projectId?: string } | undefined)?.projectId === PROJECT_UUID).length;
/** 全局口径的 summary 请求数（不带 projectId）。 */
const globalSummaryCount = () =>
  summaryCalls().filter(([params]) => !(params as { projectId?: string } | undefined)?.projectId).length;

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('R1 a) SSE live + scoped：项目口径 summary 至少 30s 刷新一次', () => {
  it('挂载后推进 30s，scoped summary 至少多发 1 次（修前为 0，必红）且数值落到 KPI 卡', async () => {
    vi.useFakeTimers();
    // 第 1 拍（挂载）与第 2 拍（+30s）返回不同的今日运行数：既证明「发了请求」，
    // 也证明「返回值真的写进了卡」——否则三张卡仍然停更。
    mockedMetrics.getSummary
      .mockResolvedValueOnce(summaryFixture as never)
      .mockResolvedValue({ ...summaryFixture, todayRuns: 13 } as never);
    mockedMetrics.getDailyTrend.mockResolvedValue(trendFixture as never);
    mockedMetrics.getExecutorStats.mockResolvedValue(executorFixture as never);
    mockedMetrics.getRecentFailures.mockResolvedValue([] as never);
    mockedMetrics.getSchedulerMetrics.mockResolvedValue(schedulerMetricsFixture as never);
    mockedTasks.schedulerStats.mockResolvedValue(schedulerStatsFixture as never);

    renderPage(`/dashboard?project=${PROJECT_UUID}`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(scopedSummaryCount(), '挂载首取').toBe(1);
    expect(globalSummaryCount(), 'scoped 时全局键保持停用').toBe(0);
    expect(within(screen.getByTestId('kpi-today-runs')).getByText('12')).toBeTruthy();

    // SSE live（mock getSSEStatus 恒 'live'）下推进一个轮询周期
    await act(async () => {
      await vi.advanceTimersByTimeAsync(36_000);
    });

    expect(
      scopedSummaryCount(),
      'SSE live 时 scoped summary 不得被门控停掉：一个周期至少 +1 发（修前恒为 1）',
    ).toBeGreaterThanOrEqual(2);
    expect(globalSummaryCount(), '全局键仍不得被唤醒').toBe(0);
    // TanStack 的观察者通知走 setTimeout(0) 批次：vi.waitFor 负责把它冲进 React，
    // 断言「第 2 拍的数据确实落到「今日运行」卡」（三张项目口径卡不再冻结）。
    await vi.waitFor(() =>
      expect(
        within(screen.getByTestId('kpi-today-runs')).getByText('13'),
        '第 2 拍的数据必须落到 KPI 卡，而不是只发请求不更新 UI',
      ).toBeTruthy(),
    );
  });
});

describe('R1 b) SSE live + 非 scoped（控制组：全局路径行为不变）', () => {
  it('流 live 时全局 summary 仍停轮询：只有挂载 1 发，30s 后仍 1 发', async () => {
    vi.useFakeTimers();
    mockWiring();
    renderPage('/dashboard');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(scopedSummaryCount()).toBe(0);
    expect(summaryCalls()).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(36_000);
    });

    expect(summaryCalls(), '未筛选路径继续由 SSE 门控（live ⇒ false），行为不变').toHaveLength(1);
  });
});
