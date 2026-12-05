/**
 * 执行器详情 · 执行历史移动端卡片视图（MOBILE-CARD-01，owner-web-execdetail-mobile）。
 *
 * ## 反证（旧代码必红）
 *
 * 改动前 `ExecutorDetailPage` 没有任何 `isMobile` 分支：390px 下仍渲染桌面
 * `<Table scroll={{ x: 780 }}>`。本文件把 `useIsMobile` 的 matchMedia 桩设为
 * 命中 `(max-width: 768px)`，断言 `executor-executions-mobile-list` 存在、
 * `.ant-table` 不存在、任务名 / 错误摘要 / 状态可见——旧实现会渲染 `.ant-table`
 * 且没有 `executor-executions-mobile-list`，第一条断言即失败。
 *
 * ## 复用口径
 *
 * 卡片里的任务名 Link、状态 Badge、开始时间、时长、退出码、错误摘要全部来自
 * 页面 `execColumns` 的同一份 `render`（不是复制渲染逻辑），因此本 spec 同时
 * 保证桌面列定义与移动卡片同源。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ExecutorDetailPage from '../pages/ExecutorDetailPage';
import { executorsApi } from '../api/executors';
import { projectsApi } from '../api/projects';
import { useAuthStore } from '../store/auth';

// R279：mock 必须保留契约层的真实纯函数（resolveEffectiveOfflineAfterMs /
// describeOfflineWindow）。整模块替换会把它抹成 undefined，页面直接崩在
// 「No export」——那是 mock 失真而不是实现坏了；这里只替 executorsApi。
vi.mock('../api/executors', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/executors')>();
  return {
    ...actual,
    executorsApi: {
      get: vi.fn(),
      getMetrics: vi.fn(),
      getExecutions: vi.fn(),
      getRuntimeConfig: vi.fn(),
      rotateToken: vi.fn(),
      remove: vi.fn(),
      removalImpact: vi.fn(),
      reloadConfig: vi.fn(),
    },
  };
});
const mockedApi = vi.mocked(executorsApi, true);

vi.mock('../api/projects', () => ({
  projectsApi: { listMyRoles: vi.fn() },
}));
const mockedProjects = vi.mocked(projectsApi, true);

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const originalMatchMedia = window.matchMedia;

/**
 * 只让 `useIsMobile` 的 `(max-width: 768px)` 查询命中，其余 antd 响应式查询
 * 保持 false——否则会把 antd 的 xs/md 断点也一起打乱。
 */
function setViewportMobile(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: matches && query.includes('max-width: 768px'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

// —— ExecutorDetailPage 夹具（对齐 executor-detail-config.test 的数据面）——
const executorFixture = {
  id: 'executor-1',
  appName: 'demo-executor',
  address: '10.0.0.9:3002',
  status: 'online',
  cpuUsage: 12.5,
  memUsage: 40.1,
  runningTaskCount: 0,
  maxConcurrentTasks: 10,
  lastHeartbeat: new Date().toISOString(),
};

const executorMetricsFixture = {
  executor: { id: 'executor-1', address: '10.0.0.9:3002', status: 'online' },
  sevenDayStats: { totalExecutions: 2, successful: 1, failed: 1, successRate: 50, averageDurationMs: 60000 },
  current: { runningTaskCount: 0 },
  history: [],
};

const execRowFixture = {
  id: 'exec-1',
  taskId: 'task-1',
  taskName: '备份任务',
  status: 'failed',
  startTime: '2026-09-07T10:00:00Z',
  duration: 60000,
  exitCode: 1,
  errorMessage: 'exit code 1',
  createdAt: '2026-09-07T10:00:00Z',
};

const execSuccessFixture = {
  id: 'exec-2',
  taskId: 'task-2',
  taskName: '巡检任务',
  status: 'success',
  startTime: '2026-09-07T11:00:00Z',
  duration: 1200,
  exitCode: 0,
  createdAt: '2026-09-07T11:00:00Z',
};

function renderPage(initial = '/executors/executor-1') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initial]}>
        <Routes>
          <Route path="/executors/:id" element={<ExecutorDetailPage />} />
          <Route path="/tasks/:taskId/executions/:execId" element={<div>execution-detail-mock</div>} />
          <Route path="/executors" element={<div>executor-list-mock</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  mockedProjects.listMyRoles.mockResolvedValue({ memberships: [] } as never);
  mockedApi.get.mockResolvedValue(executorFixture as never);
  mockedApi.getMetrics.mockResolvedValue(executorMetricsFixture as never);
  mockedApi.getExecutions.mockResolvedValue({
    total: 25,
    items: [execRowFixture, execSuccessFixture],
  } as never);
  mockedApi.getRuntimeConfig.mockResolvedValue({
    heartbeatIntervalMs: 30000,
    heartbeatTimeoutMultiplier: 3,
    heartbeatTimeoutMs: 90000,
    staleOfflineConfirmations: 2,
    effectiveOfflineAfterMs: 180000,
    listLimit: 500,
    executorTotal: 1,
  } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.matchMedia = originalMatchMedia;
});

describe('ExecutorDetailPage 执行历史移动端卡片视图（390/768）', () => {
  it('渲染 executor-executions-mobile-list、不渲染 .ant-table，任务名/错误摘要/状态可见', async () => {
    setViewportMobile(true);
    renderPage();

    // 数据面就绪：执行历史行渲染（错误摘要是该行的可见产物）
    await screen.findByText('exit code 1');
    const list = screen.getByTestId('executor-executions-mobile-list');
    expect(list).toBeTruthy();
    // 旧代码（无 mobile 分支）在 390 仍渲染桌面 Table —— 本断言即反证。
    expect(document.querySelector('.ant-table')).toBeNull();

    // 任务名列 render：react-router Link 指向执行详情（与桌面同源）
    const taskLink = within(list).getByRole('link', { name: '备份任务' });
    expect(taskLink.getAttribute('href')).toBe('/tasks/task-1/executions/exec-1');
    // 状态列 render：failed → 「失败」Badge
    expect(within(list).getByText('失败')).toBeTruthy();
    // 错误摘要列 render：与桌面同一条错误信息
    expect(within(list).getByText('exit code 1')).toBeTruthy();
    // 第二行成功态也在同一移动列表内（验证逐行映射而非只渲染首行）
    expect(within(list).getByText('巡检任务')).toBeTruthy();
    // Pagination 使用传入 total=25（pageSize=20 ⇒ 2 页），showSizeChanger=false
    expect(list.querySelector('.ant-pagination')).toBeTruthy();
    expect(list.querySelector('.ant-pagination-item-2')).toBeTruthy();
    expect(list.querySelector('.ant-pagination-options-size-changer')).toBeNull();
  });

  it('移动端空态：Empty 展示调用方传入的 emptyText', async () => {
    setViewportMobile(true);
    mockedApi.getExecutions.mockResolvedValue({ total: 0, items: [] } as never);
    renderPage();

    const list = await screen.findByTestId('executor-executions-mobile-list');
    await within(list).findByText('该执行器暂无历史执行记录');
    expect(document.querySelector('.ant-table')).toBeNull();
  });

  it('桌面断点（>768）仍渲染桌面 Table，不渲染移动列表', async () => {
    setViewportMobile(false);
    renderPage();

    await screen.findByText('备份任务');
    expect(document.querySelector('.ant-table')).toBeTruthy();
    expect(screen.queryByTestId('executor-executions-mobile-list')).toBeNull();
  });

  it('点击卡片空白区域进入执行详情（与桌面整行点击对等）', async () => {
    setViewportMobile(true);
    renderPage();
    const card = await screen.findByTestId('executor-executions-mobile-card-exec-1');
    fireEvent.click(card);
    expect(await screen.findByText('execution-detail-mock')).toBeTruthy();
  });
});
