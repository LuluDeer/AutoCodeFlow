/**
 * R3（web-runtime-round2，P2）回归：TaskTemplatesPage 60s 裸 setInterval 缺隐藏页守卫。
 *
 * 缺陷：`setInterval(refresh, 60_000)` 无条件 `refetch()`；`refetch()` 绕过
 * `enabled`/`staleTime` 一定打网络（本仓 DashboardPage:234 有实测记录），
 * 而 `refetchIntervalInBackground` 只作用于 TanStack 自己的调度器，管不到
 * 页面自管的 setInterval ⇒ 后台标签页 ~60 发/h 空转。
 *
 * 修法与仓内 5 处先例一致（ExecutorPackagesPage:387 / AgentSessionsPage:363 /
 * SopsPage:282 / AppDeploymentPage:283 / useAgentSessionDetail:139）：tick 内
 * `document.visibilityState !== 'visible'` 直接 return，**定时器保留**，回前台
 * 下一拍自然恢复。
 *
 * 判据：hidden 拍不得触发 refetch；visible 拍照常触发（证明定时器没被销毁）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskTemplatesPage from '../pages/TaskTemplatesPage';
import { taskTemplatesApi, type TaskTemplate } from '../api/task-templates';

vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../api/task-templates', () => ({
  taskTemplatesApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), remove: vi.fn(), instantiate: vi.fn(), importTemplate: vi.fn(), update: vi.fn(), exportDefinition: vi.fn() },
}));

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

const tpl: TaskTemplate = {
  id: '11111111-2222-4333-8444-555555555555',
  key: 'scheduled_backup',
  name: '定时备份',
  description: '周期性备份任务',
  category: '备份',
  config: { triggerType: 'cron', runtime: 'shell', entrypoint: 'backup.sh' },
  isOfficial: true,
  createdAt: '2026-09-07T00:00:00.000Z',
  updatedAt: '2026-09-07T00:00:00.000Z',
};

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TaskTemplatesPage />
    </QueryClientProvider>,
  );
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

beforeEach(() => {
  cleanup();
  vi.mocked(taskTemplatesApi.list).mockReset().mockResolvedValue([tpl] as never);
  setVisibility('visible');
});

afterEach(() => {
  cleanup();
  // 还原实例上的 visibilityState 覆写（jsdom 原型 getter 仍在）
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

describe('R3 TaskTemplatesPage · 60s 模板轮询可见性守卫', () => {
  it('hidden 拍跳过 refetch；visible 拍照常（定时器未被销毁）', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderPage();
    await screen.findByText('定时备份');
    expect(taskTemplatesApi.list).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(taskTemplatesApi.list, '后台标签页不得 refetch（修前必红）').toHaveBeenCalledTimes(1);

    setVisibility('visible');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await waitFor(() => expect(taskTemplatesApi.list, '回前台下一拍必须恢复').toHaveBeenCalledTimes(2));
  });
});
