/** P4-C 人工接管入口骨架：blocked/escalated 才出现，深链可达，禁用态明确，零写操作。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { orchestrationApi } from '../api';
import OrchestrationGraphDetailPage from '../OrchestrationGraphDetailPage';
import OrchestrationRunPage from '../OrchestrationRunPage';
import { nodeRun, renderAt, resetApiMock, run, runRow, T } from './helpers';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    orchestrationApi: {
      listGraphs: vi.fn(),
      createGraph: vi.fn(),
      getGraph: vi.fn(),
      listRuns: vi.fn(),
      getRun: vi.fn(),
      getTrace: vi.fn(),
      pauseRun: vi.fn(),
      resumeRun: vi.fn(),
      nodeAction: vi.fn(),
    },
  };
});

beforeEach(() => {
  resetApiMock();
  vi.mocked(orchestrationApi.listRuns).mockResolvedValue({ data: [runRow], total: 1, page: 1, pageSize: 50 });
  vi.mocked(orchestrationApi.getRun).mockResolvedValue({
    ...run,
    nodeRuns: [nodeRun('blocked'), nodeRun('running', T.nr2)],
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('P4-C 人工接管入口骨架', () => {
  it('blocked node_run 在节点抽屉中显示处理入口与明确禁用态；点击跳 run 深链', async () => {
    renderAt(
      `/orchestration-graphs/${T.g1}`,
      '/orchestration-graphs/:id',
      <OrchestrationGraphDetailPage />,
    );
    await waitFor(() => expect(screen.getAllByTestId('orch-run-node').length).toBeGreaterThan(0));
    fireEvent.click(document.querySelector('[data-testid="orch-node"][data-node-key="employee-a"]') as Element);

    const drawer = screen.getByTestId('orch-node-drawer');
    await waitFor(() => expect(within(drawer).getByTestId('orch-takeover-skeleton')).toBeTruthy());
    expect(within(drawer).getByTestId('orch-takeover-handle').textContent?.replace(/\s/g, '')).toBe('处理');
    const disabled = within(drawer).getByTestId('orch-takeover-disabled') as HTMLButtonElement;
    expect(disabled.disabled).toBe(true);
    expect(disabled.textContent).toContain('接管工具 P4-C 后续接入');

    fireEvent.click(within(drawer).getByTestId('orch-takeover-handle'));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe(
        `/orchestration-runs/${T.r1}?nodeRunId=${T.nr1}`,
      ),
    );
    expect(orchestrationApi.createGraph).not.toHaveBeenCalled();
  });

  it('非 blocked/escalated 节点不显示接管入口', async () => {
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({
      ...run,
      nodeRuns: [nodeRun('running')],
    });
    renderAt(`/orchestration-runs/${T.r1}`, '/orchestration-runs/:id', <OrchestrationRunPage />);
    await waitFor(() => expect(screen.getAllByTestId('orch-run-node').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('orch-takeover-skeleton')).toBeNull();
  });

  it('run 页 escalated node_run 显示骨架，但不调用任何写接口', async () => {
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({
      ...run,
      nodeRuns: [nodeRun('escalated')],
    });
    renderAt(
      `/orchestration-runs/${T.r1}?nodeRunId=${T.nr1}`,
      '/orchestration-runs/:id',
      <OrchestrationRunPage />,
    );
    await waitFor(() => expect(screen.getByTestId('orch-takeover-skeleton')).toBeTruthy());
    expect(screen.getByTestId('orch-takeover-handle')).toBeTruthy();
    expect((screen.getByTestId('orch-takeover-disabled') as HTMLButtonElement).disabled).toBe(true);
    expect(orchestrationApi.createGraph).not.toHaveBeenCalled();
    expect(orchestrationApi.getTrace).toHaveBeenCalledTimes(1);
  });
});
