/**
 * P1/P2（本轮）：任务详情不依赖「依赖」Tab 的 SSE hook 才刷新执行终态；
 * stats 读失败必须局部 StateError + 重试，不再整排静默消失。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskDetailPage from '../pages/TaskDetailPage';
import { tasksApi } from '../api/tasks';
import { taskTemplatesApi } from '../api/task-templates';
import { useAuthStore } from '../store/auth';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    webhookStatus: vi.fn().mockResolvedValue({ enabled: false, url: '' }),
    get: vi.fn(), executions: vi.fn(), stats: vi.fn(),
    versions: vi.fn().mockResolvedValue([]), compareVersions: vi.fn(),
    rollbackToVersion: vi.fn(), killExecution: vi.fn(),
    schedulerStats: vi.fn().mockResolvedValue({}),
  },
}));
vi.mock('../api/ai', () => ({ aiApi: { suggestSchedule: vi.fn() } }));
vi.mock('../api/task-templates', () => ({
  taskTemplatesApi: { create: vi.fn().mockResolvedValue({ id: 'tpl-1' }) },
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useBlocker: () => ({ state: 'unblocked' as const, proceed: () => {}, reset: () => {} }),
  useParams: () => ({ id: 'task-1' }),
  Link: (props: { to: string; children: React.ReactNode }) => <a href={props.to}>{props.children}</a>,
}));
vi.mock('../components/GlueEditor', () => ({ default: () => <div data-testid="glue-editor" /> }));
vi.mock('../components/TaskDependencyGraph', () => ({ default: () => <div data-testid="dep-graph" /> }));
vi.mock('../components/ParamsEditor', () => ({ default: () => <div data-testid="params-editor" /> }));
vi.mock('../pages/task-detail/ExecutionsTab', () => ({
  default: (props: { executions: { id: string; status: string }[] }) => (
    <div data-testid="exec-tab">{props.executions.map((e) => <span key={e.id}>{e.status}</span>)}</div>
  ),
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const TASK = {
  id: 'task-1', name: 'windowed-job', runtime: 'python', entrypoint: 'main.py',
  triggerType: 'manual', status: 'active', maxRetry: 3, timeout: 300, params: {},
};
const RUNNING = { items: [{ id: 'e-1', status: 'running' }], total: 1, page: 1, pageSize: 20 };

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TaskDetailPage />
    </QueryClientProvider>,
  );
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

beforeEach(() => {
  cleanup();
  setVisibility('visible');
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  vi.mocked(tasksApi.get).mockReset().mockResolvedValue(TASK as never);
  vi.mocked(tasksApi.executions).mockReset().mockResolvedValue(RUNNING as never);
  vi.mocked(tasksApi.stats).mockReset().mockResolvedValue({
    recentExecutions: [], successRate: 0, succeeded: 0, failed: 0,
    recentSuccessRate: 0, avgDuration: 0, totalRuns: 0,
  } as never);
  vi.mocked(taskTemplatesApi.create).mockReset().mockResolvedValue({ id: 'tpl-1' } as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  // 还原实例上的 visibilityState 覆写（jsdom 原型 getter 仍在）
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

describe('任务详情执行新鲜度（不点依赖 Tab）', () => {
  it('running 行存在时挂 15s 定时器并重取执行列表', async () => {
    const intervalSpy = vi.spyOn(window, 'setInterval');
    renderPage();
    await waitFor(() => expect(tasksApi.executions).toHaveBeenCalledTimes(1));
    const poll = intervalSpy.mock.calls.find((c) => c[1] === 15_000)?.[0] as
      | (() => void)
      | undefined;
    expect(poll, '未找到 15s 执行轮询').toBeTruthy();
    await act(async () => { poll?.(); await Promise.resolve(); });
    await waitFor(() =>
      expect(vi.mocked(tasksApi.executions).mock.calls.length).toBeGreaterThanOrEqual(2),
    );
    intervalSpy.mockRestore();
  });

  it('R3：失焦（visibilityState=hidden）时 15s 拍跳过 refetch；回前台下一拍恢复', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderPage();
    await waitFor(() => expect(tasksApi.executions).toHaveBeenCalledTimes(1));

    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(tasksApi.executions, '后台标签页不得 refetch（修前必红）').toHaveBeenCalledTimes(1);

    setVisibility('visible');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await waitFor(() =>
      expect(tasksApi.executions, '回前台下一拍必须恢复').toHaveBeenCalledTimes(2),
    );
  });
});

describe('任务详情「保存为模板」元信息', () => {
  async function openTemplateModal() {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /更多/ }));
    await screen.findByRole('menu');
    fireEvent.click(screen.getByText('保存为模板'));
    await screen.findByTestId('tpl-name-input');
  }

  it('P2：再次打开清空说明/分类，不沿用上一份模板元信息', async () => {
    await openTemplateModal();
    fireEvent.change(screen.getByTestId('tpl-desc-input'), { target: { value: '上一份说明' } });
    fireEvent.change(screen.getByTestId('tpl-category-input'), { target: { value: '巡检' } });
    fireEvent.click(screen.getByTestId('tpl-save-confirm'));
    await waitFor(() => expect(taskTemplatesApi.create).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByRole('button', { name: /更多/ }));
    await screen.findByRole('menu');
    fireEvent.click(screen.getByText('保存为模板'));
    await screen.findByTestId('tpl-name-input');
    expect((screen.getByTestId('tpl-desc-input') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByTestId('tpl-category-input') as HTMLInputElement).value).toBe('');
  });

  it('P2：模板名必填校验失败给出浮层反馈', async () => {
    await openTemplateModal();
    fireEvent.change(screen.getByTestId('tpl-name-input'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('tpl-save-confirm'));
    await waitFor(() =>
      expect(document.querySelector('.ant-message')?.textContent ?? '').toContain('请输入模板名称'),
    );
    expect(taskTemplatesApi.create).not.toHaveBeenCalled();
  });
});

describe('任务详情 stats 局部错误态', () => {
  it('stats 读失败显示 StateError 与重试，点击后重新拉取', async () => {
    vi.mocked(tasksApi.stats).mockReset()
      .mockRejectedValueOnce(new Error('stats boom'))
      .mockResolvedValue({
        recentExecutions: [], successRate: 0, succeeded: 0, failed: 0,
        recentSuccessRate: 0, avgDuration: 0, totalRuns: 0,
      } as never);
    renderPage();
    expect(await screen.findByTestId('state-error')).toBeTruthy();
    fireEvent.click(screen.getByText('重试'));
    await waitFor(() => expect(tasksApi.stats).toHaveBeenCalledTimes(2));
  });
});
