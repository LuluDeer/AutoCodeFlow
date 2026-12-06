/**
 * 反证测试（query-cache 审计）：任务写操作成功后必须失效全部受影响读面。
 *
 * 本轮抽查发现的真实缺口（两处入口都「写成功 → 零失效」，与主路径口径不一致）：
 *  ① TaskDetailPage.handleDelete：删除后只 nav('/tasks')。从列表点进详情再删除，
 *     列表缓存仍在 30s staleTime 内渲染已删任务（无报错，纯陈旧数据）。
 *  ② TaskListPage.handleClone：克隆创建后只 nav 到新详情。返回列表时 30s 内
 *     看不到新副本。对照 useTaskFormSubmit 的 create 分支本就 await invalidateTaskData。
 *
 * 用例 cores：真实渲染页面 → 触发写操作 → 读 `QueryClient.invalidateQueries`
 * **实际收到的 queryKey**（不是源码文本）。断言 invalidation 覆盖
 * tasks.all / executions.all / metrics.all 三个前缀（invalidateTaskData 的契约）。
 * 修复前这两条用例必然红（spy 零调用）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskDetailPage from '../pages/TaskDetailPage';
import TaskListPage from '../pages/TaskListPage';
import { tasksApi, type Task } from '../api/tasks';
import { useAuthStore } from '../store/auth';
import i18n from '../i18n';

vi.mock('../api/tasks', async () => {
  const actual = await vi.importActual<typeof import('../api/tasks')>('../api/tasks');
  return {
    summarizeBatch: actual.summarizeBatch,
    tasksApi: {
      list: vi.fn(), get: vi.fn(), create: vi.fn(), delete: vi.fn(),
      executions: vi.fn(), stats: vi.fn(), schedulerStats: vi.fn(),
      pause: vi.fn(), resume: vi.fn(), trigger: vi.fn(), killExecution: vi.fn(),
      webhookStatus: vi.fn(), webhookEnable: vi.fn(), webhookRotate: vi.fn(), webhookDisable: vi.fn(),
      batchTrigger: vi.fn(), batchPause: vi.fn(), batchResume: vi.fn(), batchDelete: vi.fn(),
    },
  };
});
vi.mock('../api/ai', () => ({ aiApi: { suggestSchedule: vi.fn() } }));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn().mockResolvedValue([]), picker: vi.fn().mockResolvedValue({ items: [] }) },
}));

const api = vi.mocked(tasksApi, true);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const makeTask = (over: Partial<Task> = {}): Task => ({
  id: 'task-1', name: '备份任务', runtime: 'python', entrypoint: 'src/main.py',
  status: 'active', triggerType: 'cron', cronExpression: '0 2 * * *',
  maxRetry: 3, timeout: 300, priority: 2,
  createdAt: '2026-09-01T08:00:00Z', updatedAt: '2026-09-07T08:00:00Z',
  ...over,
});

/** 三个受影响读面的键——invalidateTaskData 的对外契约。 */
const READ_FACES = [['tasks'], ['executions'], ['metrics']] as const;

function invalidatedKeysOf(spy: ReturnType<typeof vi.spyOn>): (readonly unknown[] | undefined)[] {
  return spy.mock.calls.map((c: unknown[]) => (c[0] as { queryKey?: readonly unknown[] })?.queryKey);
}
function expectAllReadFacesInvalidated(spy: ReturnType<typeof vi.spyOn>) {
  const keys = invalidatedKeysOf(spy);
  for (const face of READ_FACES) {
    expect(keys, `未失效读面 ${JSON.stringify(face)}`).toContainEqual(face);
  }
}

function renderWith(entry: string, detail: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const spy = vi.spyOn(qc, 'invalidateQueries');
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/tasks" element={detail ? <div>list-mock</div> : <TaskListPage />} />
          <Route path="/tasks/:id" element={detail ? <TaskDetailPage /> : <div>detail-mock</div>} />
          <Route path="/tasks/new" element={<div>form-mock</div>} />
          <Route path="/task-templates" element={<div>templates-mock</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { qc, spy, ...view };
}

beforeEach(() => {
  cleanup();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('① TaskDetailPage 删除任务：成功后必须失效任务/执行/统计三面', () => {
  it('删除确认后 spy 收到 tasks.all + executions.all + metrics.all', async () => {
    const src = makeTask();
    api.get.mockResolvedValue(src);
    api.delete.mockResolvedValue(undefined as never);
    api.executions.mockResolvedValue({ items: [], total: 0 } as never);
    api.stats.mockResolvedValue({ recentExecutions: [], successRate: 0, avgDuration: 0, totalRuns: 0 } as never);
    api.schedulerStats.mockResolvedValue({
      healthy: true, activeTimers: 0, activeCronTasks: 0, runningTaskCount: 0, totalScheduledTasks: 0, uptime: 0,
    } as never);

    const { spy } = renderWith('/tasks/task-1', true);
    expect((await screen.findAllByText('备份任务')).length).toBeGreaterThan(0);

    // 打开删除 Popconfirm → 点确认（okText = t('taskDetail.delete') = "删除"）
    const delBtn = document.querySelector('button[aria-label="删除"]') as HTMLButtonElement;
    expect(delBtn).toBeTruthy();
    fireEvent.click(delBtn);
    const title = await screen.findByText(i18n.t('taskDetail.confirmDelete'));
    const layer = title.closest('.ant-popover') as HTMLElement;
    expect(layer).toBeTruthy();
    // antd 会在两个汉字间插空格（「删 除」），按语义 class 选确认按钮更稳。
    const ok = layer.querySelector('.ant-popconfirm-buttons button.ant-btn-primary') as HTMLButtonElement;
    expect(ok).toBeTruthy();

    // 只看本次写操作触发的失效（挂载期其它 hook 可能失效过）
    spy.mockClear();
    fireEvent.click(ok);
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('task-1'));
    expectAllReadFacesInvalidated(spy);
  });
});

describe('② TaskListPage 克隆任务：创建成功后必须失效任务/执行/统计三面', () => {
  it('克隆 create 成功后 spy 收到 tasks.all + executions.all + metrics.all', async () => {
    const src = makeTask({ id: 'task-9', name: '数据同步' });
    api.list.mockResolvedValue({ items: [src], total: 1, page: 1, pageSize: 20 });
    api.get.mockResolvedValue(src);
    api.create.mockResolvedValue(makeTask({ id: 'task-new', name: '数据同步-copy-1234' }));

    const { spy } = renderWith('/tasks', false);
    await screen.findAllByText(/数据同步/);

    const cloneBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.querySelector('.anticon-copy'),
    ) as HTMLButtonElement | undefined;
    expect(cloneBtn).toBeTruthy();

    spy.mockClear();
    fireEvent.click(cloneBtn!);
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    expectAllReadFacesInvalidated(spy);
  });
});
