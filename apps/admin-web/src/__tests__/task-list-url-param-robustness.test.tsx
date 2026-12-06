/**
 * URL 枚举参数健壮性回归：TaskListPage 的 ?status= / ?trigger= / ?lastStatus=。
 *
 * 反证对象：后端 `ListTasksQueryDto` 对这三项挂的是 `@IsEnum`
 * （TaskStatus: active/paused/deleted；TaskTriggerType: cron/fixed_rate/api/manual；
 * ExecutionStatus 八值）。非法值必吃 400。修复前这三项从 URL 取出后原样进
 * `GET /tasks`，一个手改/过期分享链接就能把列表页打成错误态；`__proto__` /
 * `constructor` 这类原型污染键也会原样进请求。
 *
 * 断言落在**请求边界**（api.list 的入参），不读源码文本：畸形值不进请求、
 * 合法深链（含后端枚举全值而非 UI 下拉子集）不回归。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useSearchParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskListPage from '../pages/TaskListPage';
import { tasksApi, type Task, type TaskListParams } from '../api/tasks';
import { useAuthStore } from '../store/auth';
import { setLanguage } from '../i18n';

vi.mock('../api/tasks', async () => {
  const actual = await vi.importActual<typeof import('../api/tasks')>('../api/tasks');
  return {
    ...actual,
    tasksApi: {
      list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(),
      trigger: vi.fn(), pause: vi.fn(), resume: vi.fn(),
      batchTrigger: vi.fn(), batchPause: vi.fn(), batchResume: vi.fn(), batchDelete: vi.fn(),
    },
  };
});
const api = vi.mocked(tasksApi, true);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
window.matchMedia = ((q: string) => ({
  matches: false, media: q, onchange: null,
  addListener: () => {}, removeListener: () => {},
  addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const makeTask = (over: Partial<Task> = {}): Task => ({
  id: 't-1', name: '备份任务', runtime: 'python', entrypoint: 'main.py',
  status: 'active', triggerType: 'cron', cronExpression: '0 2 * * *',
  maxRetry: 3, timeout: 300, priority: 2,
  createdAt: '2026-09-01T08:00:00Z', updatedAt: '2026-09-07T08:00:00Z',
  ...over,
});

function renderPage(entry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/tasks" element={<TaskListPage />} />
          <Route path="/tasks/new" element={<div>new-mock</div>} />
          <Route path="/task-templates" element={<div>templates-mock</div>} />
          <Route path="/tasks/:id" element={<div>detail-mock</div>} />
          <Route path="/tasks/:id/edit" element={<div>edit-mock</div>} />
          <Route path="/tasks/:taskId/executions/:execId" element={<div>exec-detail-mock</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** 首帧 + URL→state 二次同步发出的所有请求参数；逐条断言，避免只看最后一次漏掉首帧。 */
const sentParams = (): TaskListParams[] =>
  api.list.mock.calls.map(([params]) => (params ?? {}) as TaskListParams);

beforeEach(async () => {
  await setLanguage('zh');
  cleanup();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  api.list.mockResolvedValue({ items: [makeTask()], total: 1, page: 1, pageSize: 20 } as never);
});
afterEach(() => cleanup());

describe('TaskListPage URL 枚举参数白名单', () => {
  it('畸形值 + 原型污染键不进 GET /tasks（不会触发后端 @IsEnum 400）', async () => {
    renderPage('/tasks?status=__proto__&trigger=constructor&lastStatus=bogus');
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    await waitFor(() => {
      const params = sentParams();
      expect(params.length).toBeGreaterThan(0);
      expect(params.every((p) => p.status === undefined && p.triggerType === undefined && p.lastStatus === undefined)).toBe(true);
    });
  });

  it('合法深链原样透传，枚举语义不回归', async () => {
    renderPage('/tasks?status=paused&trigger=cron&lastStatus=failed');
    await waitFor(() => expect(sentParams().some((p) => p.status === 'paused' && p.triggerType === 'cron' && p.lastStatus === 'failed')).toBe(true));
  });

  it('后端枚举全值（非 UI 下拉子集）仍可深链：deleted / api / killed', async () => {
    renderPage('/tasks?status=deleted&trigger=api&lastStatus=killed');
    await waitFor(() => expect(sentParams().some((p) => p.status === 'deleted' && p.triggerType === 'api' && p.lastStatus === 'killed')).toBe(true));
  });

  it('URL→state 二次同步也归一：外部改 URL 成畸形值不会让请求带坏枚举', async () => {
    const Mutator = () => {
      const [, setSearchParams] = useSearchParams();
      return (
        <button
          type="button"
          data-testid="mutate-url"
          onClick={() => setSearchParams({ status: '<script>', trigger: 'evil', lastStatus: 'xyz' })}
        >
          mutate
        </button>
      );
    };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/tasks']}>
          <Routes>
            <Route path="/tasks" element={<><Mutator /><TaskListPage /></>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="mutate-url"]')!.click();
    });
    await waitFor(() => {
      const params = sentParams();
      expect(params.length).toBeGreaterThan(0);
      expect(params.every((p) => p.status === undefined && p.triggerType === undefined && p.lastStatus === undefined)).toBe(true);
    });
  });
});
