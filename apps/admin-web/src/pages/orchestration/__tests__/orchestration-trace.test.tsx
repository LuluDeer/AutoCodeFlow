/** P4-C trace/run 面板：只读时间线、运行实例、三态与 403（局部错误不影响 DAG）。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { orchestrationApi } from '../api';
import OrchestrationGraphDetailPage from '../OrchestrationGraphDetailPage';
import OrchestrationRunPage from '../OrchestrationRunPage';
import { httpError, renderAt, resetApiMock, runRow, T } from './helpers';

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
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderDetail() {
  return renderAt(
    `/orchestration-graphs/${T.g1}`,
    '/orchestration-graphs/:id',
    <OrchestrationGraphDetailPage />,
  );
}

describe('P4-C 运行实例与 trace（只读）', () => {
  it('运行实例列表 + trace 时间线渲染；面板内没有写操作按钮', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByTestId('orch-run-item')).toBeTruthy());
    expect(screen.getByTestId('orch-run-item').getAttribute('data-run-id')).toBe(T.r1);

    await waitFor(() => expect(screen.getByTestId('orch-trace-span')).toBeTruthy());
    expect(screen.getByTestId('orch-trace-span').getAttribute('data-kind')).toBe('intervention');
    expect(screen.getByText('人工干预')).toBeTruthy();
    expect(screen.getByTestId('orch-run-node')).toBeTruthy();

    const tracePanel = screen.getByTestId('orch-trace-panel');
    expect(within(tracePanel).queryByRole('button')).toBeNull();
    expect(orchestrationApi.createGraph).not.toHaveBeenCalled();
  });

  it('trace 请求在途 → 面板骨架', async () => {
    vi.mocked(orchestrationApi.getTrace).mockReturnValue(new Promise(() => undefined));
    renderDetail();
    await waitFor(() => expect(screen.getByTestId('orch-run-item')).toBeTruthy());
    await waitFor(() =>
      expect(within(screen.getByTestId('orch-trace-panel')).getByTestId('page-skeleton')).toBeTruthy(),
    );
  });

  it('trace 空返回 → 空态（不误报错误）', async () => {
    vi.mocked(orchestrationApi.getTrace).mockResolvedValue([]);
    renderDetail();
    await waitFor(() => expect(screen.getByText('暂无 trace span')).toBeTruthy());
    expect(screen.queryByTestId('orch-list-error')).toBeNull();
    expect(screen.queryByTestId('page-skeleton')).toBeNull();
  });

  it('trace 错误 → 可重试错误态（用相对调用数，不依赖跨 mount 绝对次数）', async () => {
    vi.mocked(orchestrationApi.getTrace).mockRejectedValue(new Error('trace failed'));
    renderDetail();
    await waitFor(() => expect(screen.getByText('Trace 时间线加载失败')).toBeTruthy());

    const before = vi.mocked(orchestrationApi.getTrace).mock.calls.length;
    const retry = within(screen.getByTestId('orch-trace-panel')).getByRole('button');
    fireEvent.click(retry);
    await waitFor(() =>
      expect(vi.mocked(orchestrationApi.getTrace).mock.calls.length).toBeGreaterThan(before),
    );
  });

  it('run 列表 403 → 局部错误态，图与 trace 仍可读', async () => {
    vi.mocked(orchestrationApi.listRuns).mockRejectedValue(httpError(403));
    renderDetail();
    await waitFor(() => expect(screen.getByText('运行实例列表加载失败')).toBeTruthy());
    expect(screen.getByTestId('orch-dag')).toBeTruthy();
    expect(screen.queryByTestId('orch-detail-error')).toBeNull();
  });

  it('run 深链 ?nodeRunId 高亮对应 node_run，且无接管写调用', async () => {
    renderAt(
      `/orchestration-runs/${T.r1}?nodeRunId=${T.nr1}`,
      '/orchestration-runs/:id',
      <OrchestrationRunPage />,
    );
    await waitFor(() => expect(screen.getByTestId('orch-run-node')).toBeTruthy());
    expect(screen.getByTestId('orch-run-node').getAttribute('data-highlighted')).toBe('true');
    expect(screen.getByTestId('orch-trace-span')).toBeTruthy();
    expect(orchestrationApi.getRun).toHaveBeenCalledWith(T.r1);
    expect(orchestrationApi.createGraph).not.toHaveBeenCalled();
  });

  it('run 加载 404 → 专用状态面板', async () => {
    vi.mocked(orchestrationApi.getRun).mockRejectedValue(httpError(404));
    renderAt(`/orchestration-runs/${T.r1}`, '/orchestration-runs/:id', <OrchestrationRunPage />);
    await waitFor(() => expect(screen.getByTestId('orch-run-error')).toBeTruthy());
    expect(screen.getByTestId('orch-run-error').getAttribute('data-result-status')).toBe('404');
  });
});
