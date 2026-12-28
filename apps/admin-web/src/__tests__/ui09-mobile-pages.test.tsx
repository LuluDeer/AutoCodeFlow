/**
 * UI-09 补齐：控制台（DashboardPage）/ 执行详情（ExecutionDetailPage）
 * 移动端（375px）适配回归。
 *
 * 侦察结论（本套件的断言口径来源）：
 *  · ExecutionDetailPage 内**没有 antd Table**——日志是 <pre>、时间线是
 *    Steps、重试链/产物是自绘 flex 与 List。故本页不存在「表格次要列 +
 *    scroll.x」可断言面（既有三页表格的同类断言在 mobile-ui09.test.tsx）。
 *    本页真实溢出点是：日志卡工具条顶出卡头、参数 Tag（antd Tag 默认
 *    nowrap）被长 URL 撑到上千像素、超长任务名面包屑不收缩（跨列
 *    Descriptions.Item 的 span 超列告警已由 span="filled" 迁移收敛，
 *    见 antd-deprecation-clean.test.tsx）。
 *  · DashboardPage 真实溢出点是 xs 两列并排（每卡内容宽 ~144px）时
 *    28px 统计值顶破卡片。
 *  jsdom 无布局引擎：断言「渲染产物」（类名/colSpan/属性）与 CSS 源文本，
 *  不假装能断言像素宽度；像素级验证由真实浏览器 375px 实测承担。
 *
 * 第二轮扩面：任务表单（TaskFormPage，sticky 提交条可达）/ 任务详情
 * （TaskDetailPage）/ 应用详情（ApplicationDetailPage）三条 375px 走查
 * （断言只锚定既有结构，不依赖任何正在开发中的新控件）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, createMemoryRouter, RouterProvider } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cloneElement } from 'react';
import { readFileSync } from 'node:fs';
import DashboardPage from '../pages/DashboardPage';
import ExecutionDetailPage, { UI09_DESCRIPTIONS_COLUMN } from '../pages/ExecutionDetailPage';
import TaskFormPage from '../pages/TaskFormPage';
import TaskDetailPage from '../pages/TaskDetailPage';
import ApplicationDetailPage from '../pages/ApplicationDetailPage';
import { useAuthStore } from '../store/auth';
import { metricsApi } from '../api/metrics';
import { tasksApi } from '../api/tasks';
import { executorsApi } from '../api/executors';
import { applicationsApi } from '../api/applications';
import { projectsApi } from '../api/projects';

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

// tasksApi 同时服务 DashboardPage（schedulerStats）、ExecutionDetailPage
// （execution/get/executions）、TaskDetailPage（get/stats/webhookStatus 等）
// 与 ApplicationDetailPage（list），一次 mock 覆盖四页用到的面。
vi.mock('../api/tasks', () => ({
  tasksApi: {
    schedulerStats: vi.fn(),
    execution: vi.fn(),
    executionLogs: vi.fn(),
    get: vi.fn(),
    executions: vi.fn(),
    killExecution: vi.fn(),
    trigger: vi.fn(),
    analyzeExecution: vi.fn(),
    // —— 第二轮扩面新增覆盖面（既有用例不消费，纯补充）——
    list: vi.fn(),
    listAll: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    stats: vi.fn(),
    updateGlue: vi.fn(),
    allExecutions: vi.fn(),
    webhookStatus: vi.fn(),
  },
}));
const mockedTasks = vi.mocked(tasksApi, true);

vi.mock('../api/artifacts', () => ({
  artifactsApi: { listArtifacts: vi.fn(), downloadArtifact: vi.fn() },
}));
vi.mock('../api/execution-reports', () => ({
  executionReportsApi: { report: vi.fn() },
}));

// —— 第二轮扩面：TaskFormPage / TaskDetailPage / ApplicationDetailPage 的
//    数据面隔离（对齐 task-form-page.test / mobile-ui09.test 的 mock 口径）——
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn(), getGroups: vi.fn(), getTags: vi.fn() },
}));
vi.mock('../api/applications', () => ({
  applicationsApi: {
    list: vi.fn(),
    get: vi.fn(),
    update: vi.fn(),
    getVersionHistory: vi.fn(),
    rollback: vi.fn(),
    getReleases: vi.fn(),
    syncTasks: vi.fn(),
    upgradeAll: vi.fn(),
  },
  deploymentsApi: {
    list: vi.fn(),
    get: vi.fn(),
    deploy: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    cancel: vi.fn(),
    stop: vi.fn(),
    remove: vi.fn(),
    upgrade: vi.fn(),
  },
}));
vi.mock('../api/projects', () => ({ projectsApi: { list: vi.fn() } }));
vi.mock('../api/task-templates', () => ({
  taskTemplatesApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), remove: vi.fn(), instantiate: vi.fn() },
}));
vi.mock('../api/ai', () => ({
  aiApi: { suggestSchedule: vi.fn(), analyzeApp: vi.fn() },
}));
// GlueEditor（monaco）重依赖裁剪——jsdom 缺 queryCommandSupported 等浏览器 API
vi.mock('../components/GlueEditor', () => ({ default: () => <div data-testid="glue-editor" /> }));
vi.mock('../components/TaskDependencyGraph', () => ({ default: () => <div data-testid="dep-graph" /> }));
vi.mock('../components/ParamsEditor', () => ({ default: () => <div data-testid="params-editor" /> }));
vi.mock('../components/ExecutionCompare', () => ({
  COMPARE_MAX: 3,
  ExecutionCompareModal: () => null,
}));

// recharts ResponsiveContainer 依赖布局测量（对齐 dashboard-ui04 先例：
// 注入显式宽高，其余导出用真实现）
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement<Record<string, unknown>> }) =>
      cloneElement(children, { width: 200, height: 36 }),
  };
});

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

// UI-09 行为断言的关键桩：按测试需要伪造断点命中，驱动 antd useBreakpoint
// 走 xs / md 两条 分支（真实浏览器里由媒体查询决定，jsdom 只能打桩）。
// R12-fix（admin-web-build 间歇性 Uncaught ReferenceError: window is not
// defined）：matchMedia 桩从**模块顶层**移入 beforeEach——coverage 仪器化 +
// 并发 worker 下，模块 import 时机可能落在 jsdom 环境尚未就绪的窗口期，
// 顶层访问 window 即成 uncaught exception（第二轮/第四轮 CI 同模式失败、
// 第三轮偶然通过 = 时序 flaky）。测试体内访问 window 才是安全位置。
let mediaMode: 'xs' | 'md' = 'xs';
function stubMatchMedia(mode: 'xs' | 'md') {
  window.matchMedia = ((q: string) => {
    const matches = mode === 'xs'
      ? q.includes('max-width: 575px')
      : /min-width: (576|768)px/.test(q);
    return {
      matches,
      media: q,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
  }) as unknown as typeof window.matchMedia;
}

// UI-14: DashboardPage 挂 useMetricsStream（SSE）——jsdom 无 EventSource
class NoopEventSource {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {}
  addEventListener() {}
  close() {}
}

const LONG_NAME = 'production-cluster-nightly-full-backup-and-verify-with-a-very-long-descriptive-suffix';
const LONG_PARAM = 'https://git.example.com/a/very/long/repository/path/that/never/ends/and/keeps/going/repo.git#refs/heads/feature-branch';

const summaryFixture = {
  totalTasks: 12345678,
  todayRuns: 9876543,
  totalExecutors: 999,
  onlineExecutors: 998,
  executions: { total: 120, success: 110, failed: 10, running: 1234 },
  successRate: 91.7,
  avgDurationMs: 987654321,
};

const execFixture = {
  id: 'e1',
  taskId: 't1',
  taskName: LONG_NAME,
  status: 'failed',
  triggerType: 'manual',
  logs: 'line-1\nline-2',
  failureReason: 'script_error',
  errorMessage: 'exit code 1: cannot import numpy',
  retryCount: 0,
  exitCode: 1,
  duration: 60000,
  executorAddress: '10.0.0.1:3002',
  taskVersion: 'v1.2.3',
  startTime: '2026-09-11T10:00:00Z',
  endTime: '2026-09-11T10:01:00Z',
  createdAt: '2026-09-11T10:00:00Z',
};

const taskFixture = {
  id: 't1',
  name: LONG_NAME,
  maxRetry: 3,
  retryDelay: 5,
  params: { gitRepo: LONG_PARAM, region: 'cn-north-1' },
};

function makeQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderWithProviders(node: React.ReactElement, path: string) {
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/dashboard" element={node} />
          <Route path="/tasks/:taskId/executions/:execId" element={node} />
          <Route path="/executions" element={<div>executions-mock</div>} />
          <Route path="/tasks/:id" element={<div>task-detail-mock</div>} />
          <Route path="/tasks/new" element={<div>task-new-mock</div>} />
          <Route path="/executors/:id" element={<div>executor-detail-mock</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('EventSource', NoopEventSource);
  mediaMode = 'xs';
  stubMatchMedia(mediaMode);
  mockedMetrics.getSummary.mockResolvedValue(summaryFixture as never);
  mockedMetrics.getDailyTrend.mockResolvedValue([
    { date: new Date().toISOString().slice(0, 10), success: 5, failed: 1, timeout: 0 },
  ] as never);
  mockedMetrics.getExecutorStats.mockResolvedValue([] as never);
  mockedMetrics.getRecentFailures.mockResolvedValue([] as never);
  mockedMetrics.getSchedulerMetrics.mockResolvedValue({
    counters: { triggerLatencyCount: 0 },
    derived: {},
    queue: {},
    scheduler: {},
    instance: {},
  } as never);
  mockedTasks.schedulerStats.mockResolvedValue({
    healthy: true,
    activeTimers: 1,
    activeCronTasks: 1,
    runningTaskCount: 0,
    totalScheduledTasks: 1,
    uptime: 60,
  } as never);
  mockedTasks.execution.mockResolvedValue(execFixture as never);
  mockedTasks.get.mockResolvedValue(taskFixture as never);
  mockedTasks.executions.mockResolvedValue({
    items: [{ id: 'e1', retryCount: 0, status: 'failed' }],
    total: 1,
    page: 1,
    pageSize: 100,
  } as never);
  // —— 第二轮扩面页面的公共数据面（各 describe 可再覆盖）——
  useAuthStore.setState({ user: { id: 1, username: 'alice', role: 'admin' } as never });
  mockedTasks.stats.mockResolvedValue({
    recentExecutions: [],
    successRate: 0,
    avgDuration: 0,
    totalRuns: 0,
  } as never);
  mockedTasks.webhookStatus.mockResolvedValue({ enabled: false, url: '' } as never);
  mockedTasks.listAll.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 } as never);
  mockedTasks.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 } as never);
  // TaskFormPage 的 run() helper 对请求立即 .then——三个候选源必须给默认值
  vi.mocked(executorsApi.list).mockResolvedValue([] as never);
  vi.mocked(executorsApi.getGroups).mockResolvedValue([] as never);
  vi.mocked(executorsApi.getTags).mockResolvedValue([] as never);
  vi.mocked(applicationsApi.list).mockResolvedValue([] as never);
  vi.mocked(projectsApi.list).mockResolvedValue([] as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAuthStore.getState().logout();
});

describe('UI-09 DashboardPage 375px 产物', () => {
  it('KPI 统计卡挂 ui09-kpi-stat（窄屏降字号防大数值顶破 168px 卡片）', async () => {
    renderWithProviders(<DashboardPage />, '/dashboard');
    // IA-v2 执行中心：首排两张数值统计卡「今日执行 / 运行中」取代旧「任务总数 / 在线执行器」；
    // 另有第三张「在线执行器」卡落在折叠的全局运行概览内（面板保持挂载）。
    await screen.findAllByText('今日执行');
    await screen.findAllByText('运行中');
    const stats = document.querySelectorAll('.ui09-kpi-stat');
    expect(stats.length).toBe(3);
    const todayRuns = screen.getByTestId('kpi-today-runs');
    const running = screen.getByTestId('kpi-running');
    expect(todayRuns.querySelector('.ui09-kpi-stat')).toBeTruthy();
    expect(running.querySelector('.ui09-kpi-stat')).toBeTruthy();
    // 大数值真实渲染（不是被空态/骨架替代）。
    expect(todayRuns.textContent).toContain('9,876,543');
  });

  it('页头 SSE 连接状态点与关键卡片正常渲染（窄屏页头允许换行）', async () => {
    renderWithProviders(<DashboardPage />, '/dashboard');
    expect(screen.getByTestId('metrics-stream-status')).toBeTruthy();
    // PageHeader 的布局容器显式允许换行，表达窄屏操作区不横向溢出的意图。
    // VISUAL-REFRESH：flex-wrap 从内联 style 迁至 .acf-page-header-row 语义 class
    // （jsdom 不计算 CSS，故断言 class 承载而非读取 style.flexWrap）。
    const pageHeader = screen.getByTestId('page-header');
    const headerLayout = pageHeader.children[0] as HTMLElement;
    expect(headerLayout.classList.contains('acf-page-header-row')).toBe(true);
    await screen.findByText('执行趋势');
    // 趋势图数据到达后才从骨架切到 recharts（ResponsiveContainer 已注入尺寸）
    await waitFor(() => {
      expect(document.querySelectorAll('.dash5-chart svg.recharts-surface').length).toBeGreaterThan(0);
    });
  });
});

describe('UI-09 ExecutionDetailPage 375px 产物', () => {
  it('页面根挂 ui09-exec-detail 作用域；本页无表格（UI-09 表格规则不适用）', async () => {
    renderWithProviders(<ExecutionDetailPage />, '/tasks/t1/executions/e1');
    await screen.findByText('执行信息');
    expect(document.querySelector('.ui09-exec-detail')).toBeTruthy();
    // 侦察结论守卫：本页无 antd Table（若未来引入表格，需按 mobile-ui09
    // 既有模式补 scroll.x + 次要列 ui09-hide-mobile，本断言会失败提醒）
    expect(document.querySelector('.ant-table')).toBeNull();
  });

  it('超长任务名面包屑：挂 ui09-crumb-ellipsis 省略号类且 title 保全文', async () => {
    renderWithProviders(<ExecutionDetailPage />, '/tasks/t1/executions/e1');
    await screen.findByText('执行信息');
    const crumb = document.querySelector('.ui09-crumb-ellipsis');
    expect(crumb).toBeTruthy();
    expect(crumb!.textContent).toBe(LONG_NAME);
    expect(crumb!.getAttribute('title')).toBe(LONG_NAME);
  });

  it('执行日志卡：工具条挂 ui09-log-toolbar-card / ui09-log-toolbar（窄屏换行独占整行）', async () => {
    renderWithProviders(<ExecutionDetailPage />, '/tasks/t1/executions/e1');
    // “执行日志”同时是 Tab 和 Card 标题：Tab 用精确 role/name，Card
    // 则从日志区域的稳定产物 log-pre 向上限定范围，避免文本查询歧义。
    const logsTab = await screen.findByRole('tab', { name: /^执行日志$/ });
    expect(logsTab.getAttribute('aria-selected')).toBe('true');
    const logPre = await screen.findByTestId('log-pre');
    const logCard = logPre.closest('.ui09-log-toolbar-card');
    expect(logCard).not.toBeNull();
    expect(logCard?.querySelector('.ui09-log-toolbar')).not.toBeNull();
  });

  it('执行信息跨列项独占整行：失败分类/错误信息在独立单列 Descriptions，各断点恒整行', async () => {
    // UI 打磨回归：跨列项（失败分类/错误信息）在独立的 column={1} Descriptions 中
    // 渲染——xs 与 md 行为一致，错误信息始终占满整行。当年改写的动因是
    // `Descriptions.Item.span` 只接受 number（传响应式对象无效）；antd 6.6.5 起该
    // 限制已解除（span 支持 'filled'/断点对象），本套件锚定的是**当前布局选择**
    // （独立单列块）而非 API 限制——若未来合并回主网格，请同步改写本断言。
    mediaMode = 'xs';
    const first = renderWithProviders(<ExecutionDetailPage />, '/tasks/t1/executions/e1');
    await screen.findByText('执行信息');
    const descsXs = document.querySelectorAll('.ant-descriptions');
    expect(descsXs.length).toBeGreaterThanOrEqual(2);
    const errLabelXs = within(descsXs[descsXs.length - 1] as HTMLElement).getByText('错误信息');
    expect(errLabelXs.closest('td')?.getAttribute('colspan') ?? '1').toBe('1');
    first.unmount();

    mediaMode = 'md';
    stubMatchMedia(mediaMode);
    renderWithProviders(<ExecutionDetailPage />, '/tasks/t1/executions/e1');
    await screen.findByText('执行信息');
    const descsMd = document.querySelectorAll('.ant-descriptions');
    expect(descsMd.length).toBeGreaterThanOrEqual(2);
    // 主信息网格（第一个 Descriptions）不再包含错误信息行
    expect(within(descsMd[0] as HTMLElement).queryByText('错误信息')).toBeNull();
    const errLabelMd = within(descsMd[descsMd.length - 1] as HTMLElement).getByText('错误信息');
    expect(errLabelMd.closest('td')).toBeTruthy();
  });

  it('参数与产物 Tab：参数 Tag 挂 ui09-param-tag（窄屏允许长 URL 折行）', async () => {
    renderWithProviders(<ExecutionDetailPage />, '/tasks/t1/executions/e1?tab=context');
    await screen.findByText(/region = cn-north-1/);
    const tags = document.querySelectorAll('.ui09-param-tag');
    expect(tags.length).toBe(2);
    // 长 URL 参数在 Tag 文本中（截断展示由 CSS 承担，内容不丢）
    expect(Array.from(tags).some((t) => t.textContent?.includes(LONG_PARAM))).toBe(true);
  });

  it('UI09_DESCRIPTIONS_COLUMN 与页面声明同源（导出供本套件锚定列数配置）', () => {
    expect(UI09_DESCRIPTIONS_COLUMN).toEqual({ xs: 1, sm: 2, md: 3 });
  });
});

describe('UI-09 新增工具类样式源（index.css）', () => {
  it('≤768px 媒体查询含本轮新增的页级工具类，且既有规则未被破坏', () => {
    // jsdom 不解析 CSS 文件：直接读源文件文本断言规则存在（对齐 mobile-ui09 先例）
    const css = readFileSync('src/index.css', 'utf-8');
    expect(css).toContain('@media (max-width: 768px)');
    // 本轮新增
    expect(css).toContain('.ui09-kpi-stat');
    expect(css).toContain('.ui09-exec-detail .ant-breadcrumb li');
    expect(css).toContain('.ui09-crumb-ellipsis');
    expect(css).toContain('.ui09-log-toolbar-card');
    expect(css).toContain('.ui09-param-tag');
    // 既有规则回归守卫（只追加、不改动既有类与断点）
    expect(css).toContain('.ui09-hide-mobile');
    expect(css).toContain('.mobile-sider-open .ant-layout-sider');
  });
});

// ---------------------------------------------------------------------------
// 第二轮扩面：TaskFormPage / TaskDetailPage / ApplicationDetailPage 375px 走查
//
// 断言口径（与上文一致）：只锚定**既有**渲染产物（data-testid / 内联样式 /
// 文本），不依赖任何正在开发中的新控件。TaskFormPage 消费 useBlocker——
// 必须走 createMemoryRouter（数据路由），普通 MemoryRouter 下会抛
// "useBlocker() may be used only in the context of a data router"。
// ---------------------------------------------------------------------------

function renderOnDataRouter(node: React.ReactElement, path: string) {
  const router = createMemoryRouter(
    [
      { path: '/tasks/new', element: node },
      { path: '/tasks/:id/edit', element: node },
      { path: '/tasks/:id', element: node },
      { path: '/applications/:id', element: node },
    ],
    { initialEntries: [path] },
  );
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe('UI-09 TaskFormPage 375px 产物', () => {
  it('表单渲染 + sticky 提交条可达（提交按钮可见可点、锚点齐全）', async () => {
    renderOnDataRouter(<TaskFormPage />, '/tasks/new');
    // 数据面就绪：执行器/应用/项目候选任一返回即可（这里等待提交条出现）
    const bar = await screen.findByTestId('task-form-submit-bar');
    // sticky 提交条常驻视口底部——375px 长表单无需滚动到底即可达提交按钮
    expect(bar.style.position).toBe('sticky');
    // jsdom 把内联 bottom: 0 归一化为 '0px'
    expect(['0', '0px']).toContain(bar.style.bottom);
    // 提交按钮：admin 可见可点（i18n zh：taskForm.submit.create）
    // （本套件未装 jest-dom：以「查询命中 + disabled 属性为 false」表达可见可点）
    const submit = within(bar).getByRole('button', { name: /创建任务/ }) as HTMLButtonElement;
    expect(submit).toBeTruthy();
    expect(submit.disabled).toBe(false);
    // 分区锚点齐全（移动端「锚点跳转」导航的挂载面）
    expect(screen.getByTestId('section-basic')).toBeTruthy();
    expect(screen.getByTestId('section-trigger')).toBeTruthy();
  });
});

describe('UI-09 TaskDetailPage 375px 产物', () => {
  it('页头（长任务名标题）与任务配置默认 Tab 渲染；状态行 Badge 渲染', async () => {
    renderOnDataRouter(<TaskDetailPage />, '/tasks/t1');
    // PageHeader 标题 = tasksApi.get 的任务名（复用本文件 LONG_NAME 夹具）
    const header = await screen.findByTestId('page-header');
    expect(header.textContent).toContain(LONG_NAME);
    // 默认落在「任务配置」Tab（mobile-ui09 已覆盖其执行记录表格，此处不重复）
    await screen.findByRole('tab', { name: /^任务配置$/ });
    // 状态行（Badge + Tag 群，窄屏由 Space wrap 换行）正常挂载。
    // 不查 .ant-space-wrap——antd 6.6.5 无该类名（本文件上方 Dashboard 用例
    // 注释同源结论），以状态行可见产物 Badge/Tag 为准。
    const statusRow = header.parentElement as HTMLElement;
    expect(statusRow.querySelector('.ant-badge') ?? statusRow.querySelector('.ant-tag')).toBeTruthy();
  });
});

describe('UI-09 ApplicationDetailPage 375px 产物', () => {
  it('应用详情页头 + 五个 Tab 渲染（概览默认激活）', async () => {
    vi.mocked(applicationsApi.get).mockResolvedValue({
      id: 'app-1',
      name: '演示应用',
      description: '用于移动端走查',
      status: 'active',
    } as never);
    vi.mocked(executorsApi.list).mockResolvedValue([] as never);
    vi.mocked(projectsApi.list).mockResolvedValue([] as never);
    renderOnDataRouter(<ApplicationDetailPage />, '/applications/app-1');
    const header = await screen.findByTestId('page-header');
    expect(header.textContent).toContain('演示应用');
    // Tab 全集渲染（概览/部署/任务/版本/发布追溯），默认激活概览
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.length).toBeGreaterThanOrEqual(5);
    const activeTab = tabs.find((t) => t.getAttribute('aria-selected') === 'true');
    expect(activeTab?.textContent).toContain('概览');
  });
});
