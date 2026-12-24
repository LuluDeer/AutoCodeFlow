/**
 * W3-3：Agent 自治面板（子代理 + 定时投递）组件测试。
 *
 * mock `api.ts` 模块函数（参考 event-subscriptions-settings.test.tsx 先例）：
 *  - 子代理列表渲染；派生表单提交调用参数对齐 SpawnSubagentDto；
 *  - 定时任务列表渲染；run-now / pause / resume 按钮触发对应 API。
 * 本文件是切片 W3-3 独占测试，不改既有测试。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  act,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import AgentAutonomyPanel from '../pages/agent-autonomy/AgentAutonomyPanel';
import { agentAutonomyApi } from '../pages/agent-autonomy/api';
import type { ScheduledDelivery, SubagentSummary } from '../pages/agent-autonomy/api';
import agentAutonomyZh from '../locales/groups/agentAutonomy.zh';

vi.mock('../pages/agent-autonomy/api', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../pages/agent-autonomy/api')>();
  return {
    ...actual,
    agentAutonomyApi: {
      listSubagents: vi.fn(),
      spawnSubagent: vi.fn(),
      getSubagent: vi.fn(),
      sendSubagentMessage: vi.fn(),
      stopSubagent: vi.fn(),
      readSubagentResult: vi.fn(),
      createDelivery: vi.fn(),
      listDeliveries: vi.fn(),
      getDelivery: vi.fn(),
      updateDelivery: vi.fn(),
      pauseDelivery: vi.fn(),
      resumeDelivery: vi.fn(),
      removeDelivery: vi.fn(),
      runDelivery: vi.fn(),
    },
  };
});

const mocked = vi.mocked(agentAutonomyApi);

// jsdom 缺口 polyfill（既有先例）：antd Table / Tabs / Modal 需要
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

const subRow = (over: Partial<SubagentSummary> = {}): SubagentSummary => ({
  id: 'b1111111-1111-4111-8111-111111111111',
  status: 'running',
  kind: 'chat',
  title: 'Bot A',
  parentSessionId: 'sess-1',
  totalSteps: 3,
  totalToolCalls: 5,
  totalTokensIn: 1200,
  totalTokensOut: 340,
  waitingFor: null,
  createdAt: '2026-12-24T01:00:00Z',
  ...over,
});

const deliveryRow = (over: Partial<ScheduledDelivery> = {}): ScheduledDelivery => ({
  id: 'd1111111-1111-4111-8111-111111111111',
  sessionId: 'sess-1',
  createdBy: 'user:1',
  prompt: '汇总今日执行结果',
  scheduleType: 'cron',
  runAt: null,
  cronExpression: '0 9 * * 1-5',
  timezone: 'Asia/Shanghai',
  enabled: true,
  nextRunAt: '2026-12-25T01:00:00Z',
  lastRunAt: null,
  lastDeliveredAt: null,
  status: 'active',
  lastError: null,
  failureCount: 0,
  createdAt: '2026-12-24T01:00:00Z',
  updatedAt: '2026-12-24T01:00:00Z',
  ...over,
});

function renderPanel(sessionId?: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AgentAutonomyPanel sessionId={sessionId} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  i18n.addResourceBundle('zh', 'translation', agentAutonomyZh, true, true);
  act(() => {
    i18n.changeLanguage('zh');
  });
});

afterEach(() => {
  cleanup();
});

describe('W3-3 AgentAutonomyPanel', () => {
  it('子代理列表：绑定会话时渲染子代理行', async () => {
    mocked.listSubagents.mockResolvedValue([subRow()]);
    renderPanel('sess-1');

    expect(await screen.findByText('Bot A')).toBeTruthy();
    expect(mocked.listSubagents).toHaveBeenCalledWith('sess-1');
  });

  it('派生子代理：表单提交以绑定会话为父会话，payload 对齐 DTO', async () => {
    mocked.listSubagents.mockResolvedValue([]);
    mocked.spawnSubagent.mockResolvedValue({
      childSessionId: 'b2222222-2222-4111-8111-222222222222',
      status: 'pending',
      kind: 'chat',
    });
    renderPanel('sess-1');

    await waitFor(() =>
      expect(screen.getByTestId('spawn-subagent')).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId('spawn-subagent'));

    const taskInput = await screen.findByPlaceholderText('交给子代理执行的任务描述');
    fireEvent.change(taskInput, { target: { value: '整理本周报告' } });
    fireEvent.click(screen.getByTestId('spawn-subagent-submit'));

    await waitFor(() => {
      expect(mocked.spawnSubagent).toHaveBeenCalledWith('sess-1', {
        task: '整理本周报告',
        label: undefined,
      });
    });
  });

  it('定时投递：run-now / pause / resume 触发对应 API', async () => {
    mocked.listDeliveries.mockResolvedValue([
      deliveryRow({ id: 'd-active', prompt: '汇总今日执行结果', status: 'active' }),
      deliveryRow({
        id: 'd-paused',
        prompt: '每周整理周报',
        status: 'paused',
        enabled: false,
      }),
    ]);
    renderPanel('sess-1');

    fireEvent.click(await screen.findByRole('tab', { name: /定时投递/ }));

    await waitFor(() => {
      expect(screen.getByText('汇总今日执行结果')).toBeTruthy();
    });

    const rows = screen.getAllByRole('row');
    const activeRow = rows.find((r) => within(r).queryByText('汇总今日执行结果'));
    const pausedRow = rows.find((r) => within(r).queryByText('每周整理周报'));
    expect(activeRow).toBeTruthy();
    expect(pausedRow).toBeTruthy();

    // 立即执行（active 行）
    fireEvent.click(screen.getByTestId('run-now-d-active'));
    await waitFor(() => expect(mocked.runDelivery).toHaveBeenCalledWith('d-active'));

    // 暂停（active 行）
    fireEvent.click(screen.getByTestId('pause-d-active'));
    await waitFor(() => expect(mocked.pauseDelivery).toHaveBeenCalledWith('d-active'));

    // 恢复（paused 行）
    fireEvent.click(screen.getByTestId('resume-d-paused'));
    await waitFor(() => expect(mocked.resumeDelivery).toHaveBeenCalledWith('d-paused'));
  });
});
