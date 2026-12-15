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
  it('blocked node_run 在节点抽屉中显示处理深链；点击跳 run 深链', async () => {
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
    // P4-E：那个「接管工具后续接入」的禁用占位已删除——接管与升级处置真的能用了，
    // 留一个说假话的禁用按钮只会误导。这里钉住它不会再回来。
    expect(within(drawer).queryByTestId('orch-takeover-disabled')).toBeNull();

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

  it('run 页 escalated node_run 只显示处理深链，不调用任何写接口', async () => {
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
    // run 页只做跳转：处置动作在节点抽屉里（升级处置三动作）。
    expect(screen.queryByTestId('orch-takeover-disabled')).toBeNull();
    expect(orchestrationApi.createGraph).not.toHaveBeenCalled();
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();
    expect(orchestrationApi.getTrace).toHaveBeenCalledTimes(1);
  });
});
