/**
 * AR-389-04（R390）：任务详情 4 Tab 与 URL `?tab=` 双向记忆。
 *
 * 缺陷：4 个 Tab 只存在组件 state，切到「执行记录」后刷新/分享回默认「任务配置」
 * （R389 全站抽查 1440/1024/375 3/3 复现），与执行详情已支持的 `?tab=` 口径不一致。
 *
 * 判据：
 *  ① 深链 `?tab=executions&page=2`（模拟刷新后的首次挂载）⇒ 执行记录 Tab 选中，
 *     且执行列表请求仍按第 2 页发出（`?tab=` 与 `?page=` 共存）；
 *  ② 依次点击 4 个 Tab ⇒ URL 写入对应 `?tab=`、保留 `?page=2`，且 `replaceState`
 *     不增长 history.length（切 Tab 不污染历史）；
 *  ③ 非法/缺省 `?tab=` ⇒ 回默认「任务配置」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TaskDetailPage from '../pages/TaskDetailPage';
import { tasksApi } from '../api/tasks';
import { useAuthStore } from '../store/auth';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    webhookStatus: vi.fn().mockResolvedValue({ enabled: false, url: '' }),
    get: vi.fn(),
    executions: vi.fn(),
    stats: vi.fn(),
    schedulerStats: vi.fn(),
    versions: vi.fn().mockResolvedValue([]),
    compareVersions: vi.fn(),
    rollbackToVersion: vi.fn(),
    killExecution: vi.fn(),
  },
}));
vi.mock('../api/ai', () => ({ aiApi: { suggestSchedule: vi.fn() } }));
// 重子组件裁剪：本 spec 只关心 Tab/URL 契约。
vi.mock('../components/GlueEditor', () => ({ default: () => <div data-testid="glue-editor" /> }));
vi.mock('../components/TaskDependencyGraph', () => ({ default: () => <div data-testid="dep-graph" /> }));
vi.mock('../components/ParamsEditor', () => ({ default: () => <div data-testid="params-editor" /> }));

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

const BASE_TASK = {
  id: 'task-1',
  name: 'tab-url-job',
  runtime: 'python',
  entrypoint: 'main.py',
  triggerType: 'cron',
  cronExpression: '0 2 * * *',
  status: 'paused',
  maxRetry: 3,
  timeout: 300,
  params: {},
};

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/tasks/task-1']}>
        <Routes>
          <Route path="/tasks/:id" element={<TaskDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** 当前 URL 的查询串（我们断言的是浏览器地址栏，不是 MemoryRouter 的内部地址）。 */
function search(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

const TAB_LABELS = [
  ['glue', 'Glue 脚本'],
  ['deps', '依赖 DAG'],
  ['executions', '执行记录'],
  ['info', '任务配置'],
] as const;

beforeEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  vi.mocked(tasksApi.get).mockReset().mockResolvedValue(BASE_TASK as never);
  vi.mocked(tasksApi.executions).mockReset().mockImplementation(async (_id, p) => ({
    items: [],
    total: 40,
    page: p?.page ?? 1,
    pageSize: p?.pageSize ?? 20,
  }) as never);
  vi.mocked(tasksApi.stats).mockReset().mockResolvedValue({ recentExecutions: [], successRate: 0, avgDuration: 0, totalRuns: 0 } as never);
  vi.mocked(tasksApi.schedulerStats).mockReset().mockResolvedValue({ healthy: true, activeTimers: 0, activeCronTasks: 0, runningTaskCount: 0, totalScheduledTasks: 0, uptime: 0 } as never);
  vi.mocked(tasksApi.versions).mockReset().mockResolvedValue([] as never);
});

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

describe('AR-389-04：任务详情 Tab 与 ?tab= 双向记忆', () => {
  it('深链 ?tab=executions&page=2：刷新后恢复执行记录 Tab，页码与 Tab 共存', async () => {
    window.history.replaceState({}, '', '/tasks/task-1?tab=executions&page=2');
    renderPage();
    await screen.findAllByText('tab-url-job');

    const executionsTab = screen.getByRole('tab', { name: /执行记录/ });
    expect(executionsTab.getAttribute('aria-selected')).toBe('true');
    await waitFor(() =>
      expect(vi.mocked(tasksApi.executions)).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({ page: 2, pageSize: 20 }),
        expect.anything(),
      ),
    );
    expect(search().get('tab')).toBe('executions');
    expect(search().get('page')).toBe('2');
  });

  it('依次点击 4 个 Tab：写 ?tab= 且保留 ?page=，replace 不增长历史', async () => {
    window.history.replaceState({}, '', '/tasks/task-1?page=2');
    renderPage();
    await screen.findAllByText('tab-url-job');
    const historyLengthBefore = window.history.length;

    for (const [key, label] of TAB_LABELS) {
      fireEvent.click(screen.getByRole('tab', { name: new RegExp(label) }));
      await waitFor(() => expect(search().get('tab')).toBe(key));
      expect(search().get('page')).toBe('2');
      expect(window.history.length).toBe(historyLengthBefore);
    }
  });

  it('非法 ?tab= ⇒ 回默认「任务配置」', async () => {
    window.history.replaceState({}, '', '/tasks/task-1?tab=not-a-tab');
    renderPage();
    await screen.findAllByText('tab-url-job');

    const infoTab = screen.getByRole('tab', { name: /任务配置/ });
    expect(infoTab.getAttribute('aria-selected')).toBe('true');
  });
});
