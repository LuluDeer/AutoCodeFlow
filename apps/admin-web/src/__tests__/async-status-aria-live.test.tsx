/**
 * A11Y-ASYNC-01/02：异步状态变化的读屏播报反证。
 *
 * 修前真相：
 *   1) 批量终止进度 done/total 只写进 antd Button 的可见标签；antd v6 的
 *      loading 只转圈 + 吞点击，不下发 aria-busy，也不会重读变化后的按钮名
 *      ⇒ 读屏用户在整个编排期间听不到任何进度。
 *   2) Dashboard 的 SSE 重连 chip 只有可见文字与颜色点，无 role/aria-live
 *      ⇒ live → reconnecting 的降级对用户静默。
 *
 * 这两条都是「视觉有状态、AT 无通道」的确认缺陷，不是为改而改的预防性补丁。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { cloneElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import ExecutionsBatchKillButton from '../components/executions/ExecutionsBatchKillButton';
import DashboardPage from '../pages/DashboardPage';
import { createQueryClient } from '../api/queryClient';
import { useAuthStore } from '../store/auth';

// SSE 状态钉成 reconnecting：不依赖 EventSource/票据/网络，直接断言页面上
// 「重连中」这一异步状态对读屏是否可播报。
vi.mock('../hooks/useMetricsStream', () => ({
  useMetricsStream: () => 'reconnecting',
  useMetricsStreamDegraded: () => false,
}));

vi.mock('../api/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/queries')>();
  const empty = { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
  return {
    ...actual,
    useMetricsSummary: () => empty,
    useMetricsTrend: () => empty,
    useExecutorStats: () => empty,
    useRecentFailures: () => empty,
    useSchedulerMetrics: () => empty,
    useSchedulerStats: () => empty,
    useExecutionsList: () => empty,
  };
});

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement<Record<string, unknown>> }) =>
      cloneElement(children, { width: 200, height: 36 }),
  };
});

afterEach(() => cleanup());

describe('A11Y-ASYNC-01 批量终止进度', () => {
  it('在途时礼貌播报 done/total 且按钮暴露 aria-busy；结束后通道清空', () => {
    const { rerender } = render(
      <ExecutionsBatchKillButton
        count={5}
        busy
        progress={{ done: 2, total: 5 }}
        onConfirm={() => {}}
      />,
    );

    const live = screen.getByTestId('execs-batch-kill-progress-announcement');
    expect(live.getAttribute('role')).toBe('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toContain('终止中 2/5');
    expect(screen.getByRole('button').getAttribute('aria-busy')).toBe('true');

    rerender(
      <ExecutionsBatchKillButton
        count={5}
        busy={false}
        progress={null}
        onConfirm={() => {}}
      />,
    );
    expect(screen.getByTestId('execs-batch-kill-progress-announcement').textContent).toBe('');
    expect(screen.getByRole('button').getAttribute('aria-busy')).toBe('false');
  });
});

describe('A11Y-ASYNC-02 SSE 重连状态', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' }, token: 'test-token' });
  });

  it('Dashboard 重连 chip 是可见文字 + role=status + aria-live=polite', () => {
    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/dashboard']}>
          <DashboardPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const chip = screen.getByTestId('metrics-stream-status');
    expect(chip.textContent).toContain('重连中');
    expect(chip.getAttribute('role')).toBe('status');
    expect(chip.getAttribute('aria-live')).toBe('polite');
  });
});
