/** 人工接管入口：导航只定位，只有运行页的待处置目标行或图抽屉能发起二次确认。 */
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
      cancelRun: vi.fn(),
      nodeAction: vi.fn(),
      disposeEscalation: vi.fn(),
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

describe('人工接管入口', () => {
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

  it('run 页「处理」只定位 blocked 节点，确认后仅调用一次节点级 resume，重拉不抢焦点', async () => {
    renderAt(`/orchestration-runs/${T.r1}`, '/orchestration-runs/:id', <OrchestrationRunPage />);
    const link = await screen.findByTestId('orch-takeover-handle');
    const row = screen.getAllByTestId('orch-run-node')[0];
    row.scrollIntoView = vi.fn();
    expect(screen.queryByTestId('orch-intervention-actions')).toBeNull();
    fireEvent.click(link);

    const resume = await within(row).findByTestId('orch-act-resume');
    expect(row.getAttribute('data-highlighted')).toBe('true');
    expect(document.activeElement).toBe(row);
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    expect(within(row).queryByTestId('orch-takeover-handle')).toBeNull();
    expect(within(row).queryByTestId('orch-act-takeover')).toBeNull();
    expect(orchestrationApi.getRun).toHaveBeenCalledTimes(1);
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();

    resume.focus();
    fireEvent.click(resume);
    const confirm = within(screen.getByTestId('orch-intervention-dialog')).getByRole('button', {
      name: '确认执行',
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('orch-intervention-reason'), { target: { value: '解除阻塞' } });
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(orchestrationApi.getTrace).toHaveBeenCalledTimes(2));
    expect(orchestrationApi.getRun).toHaveBeenCalledTimes(2);
    expect(orchestrationApi.nodeAction).toHaveBeenCalledTimes(1);
    expect(orchestrationApi.nodeAction).toHaveBeenCalledWith(T.nr1, 'resume', expect.objectContaining({ reason: '解除阻塞' }));
    expect(orchestrationApi.disposeEscalation).not.toHaveBeenCalled();
    expect(orchestrationApi.resumeRun).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(resume);
    expect(row.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('escalated 目标行直接提供三动作；显式确认接手并重拉后不再可处置', async () => {
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({
      ...run,
      nodeRuns: [nodeRun('escalated')],
    });
    renderAt(
      `/orchestration-runs/${T.r1}?nodeRunId=${T.nr1}`,
      '/orchestration-runs/:id',
      <OrchestrationRunPage />,
    );
    const row = await screen.findByTestId('orch-run-node');
    expect(within(row).queryByTestId('orch-takeover-handle')).toBeNull();
    expect(within(row).getAllByTestId(/^orch-act-/).map((button) => button.dataset.testid)).toEqual([
      'orch-act-takeover', 'orch-act-cancel', 'orch-act-resume',
    ]);
    expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull();
    expect(orchestrationApi.disposeEscalation).not.toHaveBeenCalled();
    expect(orchestrationApi.getTrace).toHaveBeenCalledTimes(1);

    fireEvent.click(within(row).getByTestId('orch-act-takeover'));
    fireEvent.change(screen.getByTestId('orch-intervention-reason'), { target: { value: '值班接手' } });
    expect(orchestrationApi.disposeEscalation).not.toHaveBeenCalled();
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({ ...run, nodeRuns: [nodeRun('taken_over')] });
    fireEvent.click(within(screen.getByTestId('orch-intervention-dialog')).getByRole('button', { name: '确认执行' }));
    await screen.findByTestId('orch-takeover-unavailable');
    expect(orchestrationApi.disposeEscalation).toHaveBeenCalledTimes(1);
    expect(orchestrationApi.disposeEscalation).toHaveBeenCalledWith(T.nr1, 'takeover', expect.objectContaining({ reason: '值班接手' }));
    expect(orchestrationApi.getRun).toHaveBeenCalledTimes(2);
    expect(orchestrationApi.getTrace).toHaveBeenCalledTimes(2);
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();
    expect(orchestrationApi.cancelRun).not.toHaveBeenCalled();
    expect(screen.queryByTestId('orch-intervention-actions')).toBeNull();
    expect(screen.queryByTestId('orch-takeover-handle')).toBeNull();
    expect(screen.getByTestId('orch-run-node').getAttribute('data-highlighted')).toBe('true');
  });
});
