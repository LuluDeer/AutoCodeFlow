// @vitest-environment jsdom
/**
 * R5 / task-24 缺陷①：`execPage` 不随任务 id 复位（`TaskDetailPage.tsx:262`）。
 *
 * ## 缺陷
 *
 * `/tasks/:id` 是**同一条路由**：从一个任务跳到另一个任务（依赖图点击 / 深链 /
 * 面包屑回来）时 React 不重挂载 `TaskDetailPage`，`useState(1)` 的 `execPage`
 * 跟着人走。用户在任务 A 翻到第 3 页，切到只有 1 页的任务 B：
 *
 *   `GET /tasks/B/executions?page=3` → `{ items: [], total: 1 }`
 *   ⇒ 表格 `dataSource=[]` ⇒ 渲染「暂无执行记录」
 *
 * 「你在第 3 页」被谎报成「这任务从没跑过」——与 R151/F3（读取失败 ≠ 没执行过）
 * 同一类假事实，只是入口不同。
 *
 * ## 判据（确定性，不依赖时序运气）
 *
 *  ① 任务 A 翻到第 3 页 ⇒ 请求参数 `page=3`；
 *  ② 切到任务 B ⇒ 请求参数 `page=1`（**不是** 3）；
 *  ③ 任务 B 的行可见，且**不出现**「暂无执行记录」。
 *
 * 反证：把 `execPage` 改回裸 `useState(1)` ⇒ ②③ 立即红（实测）。
 *
 * ## 为什么 mock `api/client` 而不是 `api/tasks`
 *
 * 断言面是「**实际发出的请求参数**」（page 是查询参数，不是页面状态），mock 页面
 * 层 api 只能看到函数调用；mock 传输层才同时覆盖「请求形状」与「真实渲染结果」，
 * 且与本页其它读（executors/stats/webhook/artifacts）共用一份桩，避免漏 mock。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider, useNavigate } from 'react-router-dom';
import TaskDetailPage from '../pages/TaskDetailPage';
import { useAuthStore } from '../store/auth';

const http = vi.hoisted(() => ({
  get: vi.fn<(url: string, config?: unknown) => Promise<unknown>>(),
  post: vi.fn<(url: string, body?: unknown) => Promise<unknown>>(),
}));
vi.mock('../api/client', () => ({ client: http }));

// lazy 的 GlueEditor 拖 monaco；本缺陷与脚本编辑器无关 ⇒ 桩掉。
vi.mock('../components/GlueEditor', () => ({ default: () => <div data-testid="glue-editor" /> }));
vi.mock('../components/TaskDependencyGraph', () => ({ default: () => <div data-testid="dep-graph" /> }));
vi.mock('../components/ParamsEditor', () => ({ default: () => <div data-testid="params-editor" /> }));

const TASK_A = 'task-a';
const TASK_B = 'task-b';

function taskFixture(id: string, name: string) {
  return {
    id, name, runtime: 'python', codeSource: 'glue', entrypoint: 'main.py',
    status: 'paused', triggerType: 'manual', maxRetry: 0, timeout: 30, params: {},
  };
}

function NavProbe() {
  const nav = useNavigate();
  return (
    <button type="button" data-testid="nav-probe" onClick={() => nav(`/tasks/${TASK_B}`)}>
      go-b
    </button>
  );
}

function renderPage() {
  const router = createMemoryRouter([
    { path: '/tasks/:id', element: <><TaskDetailPage /><NavProbe /></> },
    { path: '/tasks', element: <div data-testid="task-list">list</div> },
  ], { initialEntries: [`/tasks/${TASK_A}`] });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={query}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

/** 已发出的 executions 请求（按调用顺序）。 */
function executionCalls(): { taskId: string; page: number }[] {
  return http.get.mock.calls
    .filter(([url]) => /\/tasks\/[^/]+\/executions$/.test(String(url)))
    .map(([url, config]) => ({
      taskId: String(url).split('/')[2],
      page: Number((config as { params?: { page?: number } } | undefined)?.params?.page ?? 1),
    }));
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({
    media, matches: false, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(),
    removeEventListener: vi.fn(), dispatchEvent: () => false,
  }) as never);
  useAuthStore.setState({ user: { id: 1, username: 'operator', role: 'admin' } });
  http.get.mockReset();
  http.post.mockReset().mockResolvedValue({});
  http.get.mockImplementation(async (url, config) => {
    const u = String(url);
    if (u === '/executors') return [];
    if (u === '/tasks/scheduler/stats') return { healthy: true, activeTimers: 0, activeCronTasks: 0, runningTaskCount: 0, totalScheduledTasks: 0, uptime: 0 };
    if (/\/tasks\/[^/]+\/webhook$/.test(u)) return { enabled: false, url: '' };
    if (/\/tasks\/[^/]+\/versions$/.test(u)) return [];
    if (/\/tasks\/[^/]+\/stats$/.test(u)) return { totalRuns: 1, successRate: 100, avgDuration: 10, recentSuccessRate: 100 };
    if (/\/tasks\/executions\/[^/]+\/artifacts$/.test(u)) return [];
    if (/\/tasks\/[^/]+\/executions$/.test(u)) {
      const taskId = u.split('/')[2];
      const page = Number((config as { params?: { page?: number } } | undefined)?.params?.page ?? 1);
      // 真实后端语义：任务 A 有 45 行（3 页），任务 B 只有 1 行（1 页）。
      // 页码越界 ⇒ items=[]（正是缺陷把「你在第 3 页」渲染成「没跑过」的机制）。
      if (taskId === TASK_A) {
        return page === 3
          ? { items: [execRow('exec-a-3', TASK_A, 'a-page3-marker')], total: 45, page: 3, pageSize: 20 }
          : { items: [execRow('exec-a-1', TASK_A, 'a-page1-marker')], total: 45, page, pageSize: 20 };
      }
      return page === 1
        ? { items: [execRow('exec-b-1', TASK_B, 'b-page1-marker')], total: 1, page: 1, pageSize: 20 }
        : { items: [], total: 1, page, pageSize: 20 };
    }
    const id = u.split('/')[2];
    return taskFixture(id, id === TASK_A ? 'task-a-name' : 'task-b-name');
  });
});

function execRow(id: string, taskId: string, marker: string) {
  return {
    id, taskId, taskName: taskId, status: 'failed', triggerType: 'manual',
    executorAddress: '10.0.0.1:3002', startTime: '2026-09-07T10:00:00Z',
    duration: 1000, errorMessage: marker, params: null, createdAt: '2026-09-07T10:00:00Z',
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('R5/task-24①：execPage 必须随任务 id 复位', () => {
  it('任务 A 停在第 3 页后切到任务 B：请求回到 page=1，且不谎报「暂无执行记录」', async () => {
    renderPage();
    await screen.findAllByText('task-a-name');

    // 切到「执行记录」Tab
    fireEvent.click(await screen.findByRole('tab', { name: /执行记录/ }));
    await screen.findByText('a-page1-marker');

    // 翻到第 3 页（antd 分页项 li[title="3"]）
    const page3 = await waitFor(() => {
      const el = document.querySelector('.ant-pagination-item[title="3"]') as HTMLElement | null;
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click((page3.querySelector('a, button') ?? page3) as HTMLElement);
    await screen.findByText('a-page3-marker');
    expect(executionCalls().some((c) => c.taskId === TASK_A && c.page === 3)).toBe(true);

    // 同路由切到任务 B（组件不重挂载 —— 这正是缺陷成立的前提）
    await act(async () => { fireEvent.click(screen.getByTestId('nav-probe')); });
    await screen.findAllByText('task-b-name');

    // ② 新任务的第一次执行列表请求必须是第 1 页
    await waitFor(() => {
      const callsForB = executionCalls().filter((c) => c.taskId === TASK_B);
      expect(callsForB.length).toBeGreaterThan(0);
      expect(callsForB[0].page).toBe(1);
    });

    // ③ 重新打开「执行记录」页签（主实体取数期间整棵 Tab 子树被 PageSkeleton
    // 替换 ⇒ 页签回到默认的第一页签；`execPage` 是本页 state，不受子树重挂影响）。
    fireEvent.click(await screen.findByRole('tab', { name: /执行记录/ }));

    // 行可见 + 绝不出现「暂无执行记录」（那是把翻页状态谎报成「没跑过」）
    await screen.findByText('b-page1-marker');
    expect(screen.queryByText('暂无执行记录')).toBeNull();
  }, 30_000);
});
