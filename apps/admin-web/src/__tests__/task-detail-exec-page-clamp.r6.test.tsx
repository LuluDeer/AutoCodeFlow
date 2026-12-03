// @vitest-environment jsdom
/**
 * R6 / task-28a：执行记录分页越界自愈（TaskDetailPage）。
 *
 * ## 缺陷
 *
 * `execPage` 是 1 起的页码，`execTotal` 是任务级执行记录总数（与请求第几页无关）。
 * 当页码越过末页（深链 `?page=5` 而任务实际只有 2 页；或保留期清理后 total 变小），
 * 旧实现照发 `?page=5` ⇒ `items=[]` ⇒ 渲染「暂无执行记录」，把「你在一页不存在的
 * 页码」谎报成「这个任务从没跑过」（与 R5/task-24① 同一类假事实）。
 *
 * ## 判据（确定性，不依赖时序运气）
 *
 *  ① 深链 page=5、total=40（2 页）⇒ 最终请求落到 page=2，页面出现钳位提示，
 *     且不再出现「暂无执行记录」；
 *  ② page=1、total=40 ⇒ 无提示、请求保持 page=1，且**没有额外请求**；
 *  ③ A 被钳到 2 后切到 B ⇒ B 的第一次执行列表请求是 page=1，提示不残留
 *     （钳位状态不跨任务）。
 *
 * 反证：去掉 TaskDetailPage 的钳位分支 ⇒ ① 立即红（请求停在 page=5/空页）。
 *
 * ## 为什么 mock `api/client` 而不是 `api/tasks`
 *
 * 与 R5 用例同口径：断言面是「**实际发出的请求参数**」+ 真实渲染结果。mock 页面层
 * api 只能看到函数调用，看不到查询键；mock 传输层才能同时覆盖请求形状与界面。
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
const TOTAL_A = 40;
const PAGE_SIZE = 20;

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

function renderPage(initialEntry: string) {
  const router = createMemoryRouter([
    { path: '/tasks/:id', element: <><TaskDetailPage /><NavProbe /></> },
    { path: '/tasks', element: <div data-testid="task-list">list</div> },
  ], { initialEntries: [initialEntry] });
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
  // 深链用例自己 replaceState；其余用例回到无 query 的默认 URL。
  window.history.replaceState({}, '', '/');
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
      if (taskId === TASK_A) {
        // 任务 A：40 条 = 2 页。第 5 页是越界页（真实后端语义：items 空但 total 仍是任务级总数）。
        if (page === 1) return { items: [execRow('exec-a-1', TASK_A, 'a-page1-marker')], total: TOTAL_A, page, pageSize: PAGE_SIZE };
        if (page === 2) return { items: [execRow('exec-a-2', TASK_A, 'a-page2-marker')], total: TOTAL_A, page, pageSize: PAGE_SIZE };
        return { items: [], total: TOTAL_A, page, pageSize: PAGE_SIZE };
      }
      // 任务 B：只有 1 条 = 1 页。
      return page === 1
        ? { items: [execRow('exec-b-1', TASK_B, 'b-page1-marker')], total: 1, page: 1, pageSize: PAGE_SIZE }
        : { items: [], total: 1, page, pageSize: PAGE_SIZE };
    }
    const id = u.split('/')[2];
    return taskFixture(id, id === TASK_A ? 'task-a-name' : 'task-b-name');
  });
});

function execRow(id: string, taskId: string, marker: string) {
  return {
    id, taskId, taskName: taskId, status: 'failed', triggerType: 'manual',
    executorAddress: '10.0.0.1:3002', startTime: '2026-11-07T10:00:00Z',
    duration: 1000, errorMessage: marker, params: null, createdAt: '2026-11-07T10:00:00Z',
  };
}

/** 进入「执行记录」Tab（antd Tabs 非激活面板不渲染）。 */
async function openExecutionsTab() {
  fireEvent.click(await screen.findByRole('tab', { name: /执行记录/ }));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState({}, '', '/');
});

describe('R6/task-28a：执行记录分页越界自愈', () => {
  it('深链 page=5、total=40（2 页）⇒ 请求落到 page=2，并出现钳位提示', async () => {
    window.history.replaceState({}, '', `/tasks/${TASK_A}?page=5`);
    renderPage(`/tasks/${TASK_A}?page=5`);
    await screen.findAllByText('task-a-name');
    await openExecutionsTab();

    // 最终渲染的是第 2 页的行（不是空页）。
    await screen.findByText('a-page2-marker');
    expect(screen.queryByText('暂无执行记录')).toBeNull();

    // 可见提示：说明原请求页与纠正后的页码（钳位不能是无声的）。
    expect(await screen.findByText(/第 5 页超出范围（共 40 条执行记录），已自动跳到第 2 页/)).toBeTruthy();

    // 请求序：先深链的 5（用于获得 total），钳位后 2；之后不再重取 5（无循环）。
    await waitFor(() => {
      expect(executionCalls().filter((c) => c.taskId === TASK_A).map((c) => c.page)).toEqual([5, 2]);
    });
  }, 30_000);

  it('page=1、total=40 ⇒ 无提示、请求保持 page=1、无额外请求', async () => {
    renderPage(`/tasks/${TASK_A}`);
    await screen.findAllByText('task-a-name');
    await openExecutionsTab();
    await screen.findByText('a-page1-marker');

    expect(screen.queryByText(/超出范围/)).toBeNull();
    await waitFor(() => {
      expect(executionCalls().filter((c) => c.taskId === TASK_A).map((c) => c.page)).toEqual([1]);
    });
  }, 30_000);

  it('A 被钳到 2 后切到 B ⇒ B 的第一次请求是 page=1，提示不残留', async () => {
    window.history.replaceState({}, '', `/tasks/${TASK_A}?page=5`);
    renderPage(`/tasks/${TASK_A}?page=5`);
    await screen.findAllByText('task-a-name');
    await openExecutionsTab();
    await screen.findByText('a-page2-marker');
    expect(await screen.findByText(/第 5 页超出范围/)).toBeTruthy();

    await act(async () => { fireEvent.click(screen.getByTestId('nav-probe')); });
    await screen.findAllByText('task-b-name');

    // 主实体取数期间整棵 Tab 子树被 PageSkeleton 替换 ⇒ 重新打开执行记录页签。
    await openExecutionsTab();
    await screen.findByText('b-page1-marker');
    await waitFor(() => {
      const callsForB = executionCalls().filter((c) => c.taskId === TASK_B);
      expect(callsForB.length).toBeGreaterThan(0);
      expect(callsForB[0].page).toBe(1);
    });
    expect(screen.queryByText(/超出范围/)).toBeNull();
  }, 30_000);
});
