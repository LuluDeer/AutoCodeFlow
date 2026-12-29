/**
 * F7-d（web-perf.md，P1）：Dashboard 同端点双份轮询。
 *
 * ## 缺陷现场（`DashboardPage` 一次挂载 9 个 useQuery）
 *
 * | 行 | hook | 端点 |
 * |---|---|---|
 * | :136 | `useMetricsSummary(backendProjectId)` | `GET /metrics/summary[?projectId]` |
 * | :137 | `useMetricsSummary()`（全局） | **同端点**，只差 queryKey |
 * | :138 | `useMetricsTrend(trendDays, pid)` | `GET /metrics/trend?days=N` |
 * | :139 | `useMetricsTrend(7, pid)`（sparkline） | 同端点 |
 *
 * SSE 断流时 `sseFallbackRefetchInterval` 让 :136/:137 同时恢复 30s 轮询：
 * **同一端点每个周期稳定双发**。`:139` 在 `trendDays===7`（默认视图）时与 :138
 * 是**同一个 queryKey**，react-query 按 queryHash 合并观测者 ⇒ 7 天档本来就只发
 * 一次（审计文里「完全重复的请求」只对 14/30 档不成立，本文件按实测口径落断言：
 * 7 天档钉「恰好 1 次」，14 天档钉「两个参数各 1 次」）。
 *
 * ## 本文件钉住的契约
 *
 * a) scoped + 7 天：`/metrics/summary` 每周期只有 1 发（且都带 projectId），
 *    全局 key **零发**；`/metrics/trend` 恰好 1 发。
 * b) scoped + 切 14 天：trend 出现 7 与 14 两个不同参数各 1 次（sparkline 与主图
 *    窗口不同，两发合法），summary 仍每周期 1 发。
 * c) 非 scoped + 7 天（**控制组**）：summary/trend 都是 1 发——旧实现同样为 1
 *    （两个 summary 观测者同 key 合并），本档是「不得因修法退化成 0 或 2」的护栏。
 * d) 取消项目筛选：scoped 期间全局 summary **零发**，取消后立刻启用且只发 1 发。
 * e) 数据诚实性：scoped 且机队数据读失败 ⇒ 执行器卡显示 `— / —`，
 *    **不得**用 0 冒充真实值。
 *
 * 逐周期口径用假定时器推进 30s 实测（mount=第 0 拍，+30s=第 1 拍）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { cloneElement } from 'react';
import DashboardPage from '../pages/DashboardPage';
import { metricsApi } from '../api/metrics';
import { tasksApi } from '../api/tasks';
import { createQueryClient } from '../api/queryClient';
import { useAuthStore } from '../store/auth';
import { useProjectFilter } from '../hooks/useProjectFilter';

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

/** jsdom 无 EventSource；SSE 桩永不 open ⇒ 状态停在 connecting（「断流」= 本套件默认场景）。 */
class NoopEventSource {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {}
  addEventListener() {}
  close() {}
}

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
/** 机队夹具：1 台 online + 1 台 busy（与 summary 的 2/2 刻意不同，便于区分数据来源）。 */
const executorFixture = [
  { id: 'e1', appName: 'alpha', address: '10.0.0.1:3002', status: 'online', cpuUsage: 30, memUsage: 50, runningTaskCount: 1, lastHeartbeat: '2026-12-01T10:00:00Z' },
  { id: 'e2', appName: 'beta', address: '10.0.0.2:3002', status: 'busy', cpuUsage: 90, memUsage: 70, runningTaskCount: 4, lastHeartbeat: '2026-12-01T10:00:00Z' },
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

/**
 * 项目筛选切换器替身：走**真实的** `useProjectFilter().setProjectId`
 * （与 MainLayout 顶栏同一个写入口），只把「点一下」暴露成按钮。
 */
function ScopeSwitcher() {
  const { setProjectId } = useProjectFilter();
  return (
    <button type="button" data-testid="probe-clear-scope" onClick={() => setProjectId('all')}>
      clear-scope
    </button>
  );
}

function renderPage(entry: string) {
  // 必须用生产 QueryClient（staleTime 30s）：本文件断言的是**请求条数**，
  // 而 staleTime 直接决定「重新启用一路已停用的观测者时还发不发」。
  // 若用 staleTime:0 的手搓 client，数据一落地立即变旧，切 14 天时会额外
  // 触发一发 days=7（`shouldFetchOptionally` 的 enabled 由 false→true 分支），
  // 制造出一发生产环境不存在的请求 —— 那是夹具失真，不是被测行为。
  // retry 已在生产 client 里为 false（重试职责归一在传输层）。
  const qc = createQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[entry]}>
        <ScopeSwitcher />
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

// ── 调用计数器 ────────────────────────────────────────────────────────────
const summaryCalls = () => mockedMetrics.getSummary.mock.calls;
/** 随项目口径的 summary 请求数（带 projectId）。 */
const scopedSummaryCount = () =>
  summaryCalls().filter(([params]) => (params as { projectId?: string } | undefined)?.projectId === PROJECT_UUID).length;
/** 全局口径的 summary 请求数（不带 projectId）——F7-d 的重复源。 */
const globalSummaryCount = () =>
  summaryCalls().filter(([params]) => !(params as { projectId?: string } | undefined)?.projectId).length;
/** `/metrics/trend` 请求的 days 参数序列（`getDailyTrend(days, params, signal)`）。 */
const trendDaysRequested = () =>
  mockedMetrics.getDailyTrend.mock.calls.map(([days]) => days as number);

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.stubGlobal('EventSource', NoopEventSource);
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('F7-d a) scoped + 7 天：summary/trend 每个轮询周期各 1 发', () => {
  it('全局 summary 零发；随项目 summary 与 7 天 trend 各 1 发/30s', async () => {
    vi.useFakeTimers();
    mockWiring();
    renderPage(`/dashboard?project=${PROJECT_UUID}`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // mount（第 0 拍）：旧实现全局 summary 已发 1 发 ⇒ 这里直接红
    expect(globalSummaryCount(), '全局 summary 在按项目筛选时不得发请求').toBe(0);
    expect(scopedSummaryCount()).toBe(1);
    // 7 天档：主趋势与 sparkline 同 key，恰好 1 发
    expect(trendDaysRequested()).toEqual([7]);

    // 推进一个完整轮询周期。
    // R7（web-runtime-round2）：周期从固定 30_000 改为 jittered(30_000, queryKey)
    // = 24–36s，因此推进量取抖动**上界** 36_000；仍只会触发一拍
    // （下界 24_000 > 36_000/2），下面「一个周期只准 1 发」的计数断言语义不变。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(36_000);
    });

    expect(globalSummaryCount(), '完成 1 个周期后全局 summary 仍须为 0 发').toBe(0);
    expect(scopedSummaryCount(), '一个周期只允许 1 发随项目 summary').toBe(2);
    expect(trendDaysRequested(), '7 天 trend 一个周期只允许 1 发').toEqual([7, 7]);
  });
});

describe('F7-d b) scoped + 切 14 天：两个参数各 1 发', () => {
  it('14 天主趋势与 7 天 sparkline 并存合法，summary 仍只有随项目一路', async () => {
    mockWiring();
    renderPage(`/dashboard?project=${PROJECT_UUID}`);
    await waitFor(() => expect(screen.getByTestId('kpi-today-runs')).toBeTruthy());

    expect(trendDaysRequested()).toEqual([7]);

    fireEvent.click(await screen.findByText('14天'));

    await waitFor(() => expect(trendDaysRequested()).toContain(14));
    // 7（sparkline）与 14（主图）各一次——不得因为窗口不同而重复发同参数
    expect(trendDaysRequested().filter(d => d === 14)).toHaveLength(1);
    expect(trendDaysRequested().filter(d => d === 7)).toHaveLength(1);
    // summary 仍只有随项目一路（切趋势窗口不该唤醒全局 key）
    expect(globalSummaryCount()).toBe(0);
    expect(scopedSummaryCount()).toBe(1);
  });
});

describe('F7-d c) 非 scoped + 7 天（控制组：旧实现即绿，防退化）', () => {
  it('summary 1 发、trend 1 发，且一个周期只各 +1', async () => {
    vi.useFakeTimers();
    mockWiring();
    renderPage('/dashboard');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(summaryCalls()).toHaveLength(1);
    expect(globalSummaryCount()).toBe(1);
    expect(trendDaysRequested()).toEqual([7]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(36_000);
    });

    expect(summaryCalls(), '未选项目时两个 summary 观测者同 key，只准 1 发/周期').toHaveLength(2);
    expect(trendDaysRequested()).toEqual([7, 7]);
  });
});

describe('F7-d d) 取消项目筛选：全局 summary 被启用', () => {
  it('scoped 期间 0 发；清掉 project 后启用且只发 1 发，随后仍每周期 1 发', async () => {
    vi.useFakeTimers();
    mockWiring();
    renderPage(`/dashboard?project=${PROJECT_UUID}`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(globalSummaryCount()).toBe(0);
    expect(scopedSummaryCount()).toBe(1);

    // 从这里开始只数「切换之后」新产生的请求
    mockedMetrics.getSummary.mockClear();

    // 清筛选 = useProjectFilter 写 URL（backendProjectId 由有值变空）
    await act(async () => {
      fireEvent.click(screen.getByTestId('probe-clear-scope'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(globalSummaryCount(), '取消筛选后全局 summary 必须立刻启用').toBe(1);
    expect(summaryCalls(), '启用当拍只准 1 发（不得新旧两个 key 各发一次）').toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(36_000);
    });
    expect(summaryCalls(), '未过滤后每周期仍只 1 发').toHaveLength(2);
  });
});

describe('F7-d f) 页头「刷新」不得绕过 enabled 重新制造重复请求', () => {
  const flushQueryUpdates = () => vi.advanceTimersByTimeAsync(10);
  const trendRequests = () => mockedMetrics.getDailyTrend.mock.calls
    .map(([days, params]) => [days, params?.projectId])
    .sort(([a], [b]) => Number(a) - Number(b));

  it('热缓存下点刷新只请求一次全局 summary 且不取消，收到响应后更新 KPI', async () => {
    vi.useFakeTimers();
    mockWiring();
    mockedMetrics.getExecutorStats.mockRejectedValue(new Error('executors 502'));
    renderPage('/dashboard');
    await act(flushQueryUpdates);

    const refresh = screen.getByRole('button', { name: /刷新/ });
    const todayRuns = screen.getByTestId('kpi-today-runs-value');
    const fleet = screen.getByTestId('kpi-online-executors-value');
    expect(todayRuns.textContent).toBe('12');
    expect(fleet.textContent).toBe('2 / 2');
    expect(refresh.classList.contains('ant-btn-loading')).toBe(false);
    expect(globalSummaryCount()).toBe(1);

    let finishSummary!: (data: typeof summaryFixture) => void;
    const reply = new Promise<typeof summaryFixture>(resolve => { finishSummary = resolve; });
    const onAbort = vi.fn();
    mockedMetrics.getSummary.mockClear().mockImplementation((_params, signal) => new Promise((resolve, reject) => {
      signal?.addEventListener('abort', () => {
        onAbort();
        reject(new Error('summary request aborted'));
      }, { once: true });
      void reply.then(resolve);
    }));
    const refreshAttempts = () => summaryCalls().map(([params, signal]) => ({
      projectId: params?.projectId,
      aborted: signal?.aborted,
    }));
    await act(async () => {
      fireEvent.click(refresh);
      await flushQueryUpdates();
    });

    const pending = {
      attempts: refreshAttempts(),
      aborts: onAbort.mock.calls.length,
      loading: refresh.classList.contains('ant-btn-loading'),
      today: todayRuns.textContent,
    };
    await act(async () => {
      finishSummary({ ...summaryFixture, todayRuns: 73, onlineExecutors: 3, totalExecutors: 4 });
      await flushQueryUpdates();
    });
    // 等 KPI 数字动画走完，仍远早于最短的轮询周期（24s）。
    await act(() => vi.advanceTimersByTimeAsync(500));

    expect(pending).toEqual({ attempts: [{ projectId: undefined, aborted: false }], aborts: 0, loading: true, today: '12' });
    expect(refreshAttempts()).toEqual([{ projectId: undefined, aborted: false }]);
    expect(onAbort).not.toHaveBeenCalled();
    expect(refresh.classList.contains('ant-btn-loading')).toBe(false);
    expect(todayRuns.textContent).toBe('73');
    expect(fleet.textContent).toBe('3 / 4');
  });

  it.each([PROJECT_UUID, 'default'])('项目 %s 下点刷新：全局 summary 仍 0 发，只重取当前项目一次', async (projectId) => {
    mockWiring();
    renderPage(`/dashboard?project=${projectId}`);
    await waitFor(() => expect(screen.getByTestId('kpi-today-runs')).toBeTruthy());
    expect(globalSummaryCount()).toBe(0);

    mockedMetrics.getSummary.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /刷新/ }));
    await waitFor(() => expect(summaryCalls().map(([params]) => params?.projectId)).toEqual([projectId]));

    // refetch() 会绕过 enabled 直接打网络（实测），所以 refetchAll 必须自己门控：
    // 否则 scoped 用户每点一次刷新就复活一条已消除的重复请求。
    expect(globalSummaryCount(), '刷新按钮不得唤醒已停用的全局 summary').toBe(0);
  });

  it.each([
    [14, PROJECT_UUID],
    [30, 'default'],
  ] as const)('%i 天档刷新同时重取项目 %s 的 7 天迷你趋势，并等两者完成', async (days, projectId) => {
    vi.useFakeTimers();
    mockWiring();
    renderPage(`/dashboard?project=${projectId}`);
    await act(flushQueryUpdates);
    await act(async () => {
      fireEvent.click(screen.getByText(`${days}天`));
      await flushQueryUpdates();
    });
    expect(trendRequests()).toEqual([[7, projectId], [days, projectId]]);

    let finishMain!: (data: typeof trendFixture) => void;
    let finishSpark!: (data: typeof trendFixture) => void;
    const main = new Promise<typeof trendFixture>(resolve => { finishMain = resolve; });
    const spark = new Promise<typeof trendFixture>(resolve => { finishSpark = resolve; });
    mockedMetrics.getDailyTrend.mockClear().mockImplementation(windowDays => windowDays === 7 ? spark : main);
    mockedMetrics.getSummary.mockClear();

    const refresh = screen.getByRole('button', { name: /刷新/ });
    expect(refresh.classList.contains('ant-btn-loading')).toBe(false);
    fireEvent.click(refresh);
    await act(async () => {
      finishMain(trendFixture);
      await flushQueryUpdates();
    });
    expect(trendRequests()).toEqual([[7, projectId], [days, projectId]]);
    expect(refresh.classList.contains('ant-btn-loading')).toBe(true);

    await act(async () => {
      finishSpark(trendFixture);
      await flushQueryUpdates();
    });
    expect(refresh.classList.contains('ant-btn-loading')).toBe(false);
    expect(trendRequests()).toEqual([[7, projectId], [days, projectId]]);
    expect(globalSummaryCount()).toBe(0);
  });

  it('7 天档刷新仍只发一条同项目趋势请求，不唤醒备用观测者', async () => {
    vi.useFakeTimers();
    mockWiring();
    renderPage(`/dashboard?project=${PROJECT_UUID}`);
    await act(flushQueryUpdates);
    expect(trendRequests()).toEqual([[7, PROJECT_UUID]]);
    mockedMetrics.getDailyTrend.mockClear();
    mockedMetrics.getSummary.mockClear();

    const refresh = screen.getByRole('button', { name: /刷新/ });
    await act(async () => {
      fireEvent.click(refresh);
      await flushQueryUpdates();
    });

    expect(trendRequests()).toEqual([[7, PROJECT_UUID]]);
    expect(refresh.classList.contains('ant-btn-loading')).toBe(false);
    expect(globalSummaryCount()).toBe(0);
  });
});

describe('F7-d e) 执行器数：省请求不得变成丢指标', () => {
  /**
   * 夹具：`executorFixture` 共 2 行 —— 1 行 `status='online'`、1 行 `busy`。
   * `GET /metrics/executors` 无 where/无 limit（后端 `executorRepo.find` 全表），
   * 与 `getSummary` 的 `repo.count()` / `count({ status: ONLINE })` 读同一张表、
   * 同一 `status` 判定 ⇒ 派生出的 `1 / 2` 与后端口径等价，不是近似值。
   */
  it('scoped + 无 SSE 快照 ⇒ 执行器数仍等于 executorStats 夹具值（1 / 2），且零额外请求', async () => {
    mockWiring();

    renderPage(`/dashboard?project=${PROJECT_UUID}`);

    expect(await screen.findByTestId('kpi-today-runs')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('1 / 2')).toBeTruthy());
    // 数字来自常挂的全局执行器端点，所以这一路 genuinely 0 发
    expect(globalSummaryCount(), '派生旁路了全局 summary，不得再补发').toBe(0);
    // 不得用随项目 summary 的机队字段（2 / 2），也不得用 0 冒充
    expect(screen.queryByText('0 / 0')).toBeNull();
  });

  it('控制组：非 scoped ⇒ 同样走派生值（同一全局口径，不因筛选与否而变）', async () => {
    mockWiring();

    renderPage('/dashboard');

    expect(await screen.findByTestId('kpi-today-runs')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('1 / 2')).toBeTruthy());
    expect(screen.queryByText('0 / 0')).toBeNull();
  });

  it('回落：执行器清单读失败 + 无全局 summary ⇒ 显示既有空态 — / —，不是 0 / 0', async () => {
    mockWiring();
    mockedMetrics.getExecutorStats.mockRejectedValue(new Error('executors 502'));

    renderPage(`/dashboard?project=${PROJECT_UUID}`);

    expect(await screen.findByTestId('kpi-today-runs')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('— / —')).toBeTruthy());
    expect(screen.queryByText('0 / 0')).toBeNull();
  });

  it('回落：执行器清单不可用但缓存已有全局 summary 快照 ⇒ 用该快照（9 / 12）', async () => {
    mockWiring();
    mockedMetrics.getExecutorStats.mockRejectedValue(new Error('executors 502'));

    // 模拟 metrics/stream 已把全局 summary 写进缓存（`useMetricsStream` 的裸键）。
    // 清单不可用时回落到它——「globalSummary 仅作回落」的另一半。
    const qc = createQueryClient();
    qc.setQueryData(['metrics', 'summary'], { ...summaryFixture, onlineExecutors: 9, totalExecutors: 12 });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/dashboard?project=${PROJECT_UUID}`]}>
          <Routes>
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/tasks/:id" element={<div>task-detail-mock</div>} />
            <Route path="/executors/:id" element={<div>executor-detail-mock</div>} />
            <Route path="/tasks/new" element={<div>task-new-mock</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId('kpi-today-runs')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('9 / 12')).toBeTruthy());
  });
});
