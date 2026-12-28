/** 运行深链的选择只来自当前 URL；请求乱序、回退或无效目标都不能把确认框带给另一个节点。 */
import { StrictMode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { orchestrationApi } from '../api';
import OrchestrationRunPage from '../OrchestrationRunPage';
import { nodeRun, resetApiMock, run, span, T } from './helpers';

vi.mock('../api', () => ({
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
    disposeEscalation: vi.fn(),
  },
}));

const secondId = '88888888-8888-4888-8888-888888888888';
const firstPath = `/orchestration-runs/${T.r1}?nodeRunId=${T.nr1}`;
const secondPath = `/orchestration-runs/${secondId}?nodeRunId=${T.nr2}`;

function renderRun() {
  const router = createMemoryRouter(
    [{ path: '/orchestration-runs/:id', element: <OrchestrationRunPage /> }],
    { initialEntries: [firstPath] },
  );
  render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
  return router;
}

beforeEach(resetApiMock);
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('运行深链选择与归属', () => {
  it('同 run 只有目标可以处置；处理另一行或后退切换目标、丢弃旧确认内容而不重复 GET', async () => {
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({
      ...run,
      nodeRuns: [nodeRun('blocked'), nodeRun('escalated', T.nr2)],
    });
    const router = renderRun();
    const [first, second] = await screen.findAllByTestId('orch-run-node');
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(screen.getAllByTestId('orch-intervention-actions')).toHaveLength(1);
    expect(within(second).queryByTestId('orch-intervention-actions')).toBeNull();
    fireEvent.click(within(second).getByTestId('orch-takeover-handle'));
    const takeover = await within(second).findByTestId('orch-act-takeover');
    await waitFor(() => expect(document.activeElement).toBe(second));
    expect(router.state.location.search).toBe(`?nodeRunId=${T.nr2}`);
    expect(within(first).queryByTestId('orch-intervention-actions')).toBeNull();
    fireEvent.click(takeover);
    fireEvent.change(screen.getByTestId('orch-intervention-reason'), {
      target: { value: '未确认' },
    });
    await act(() => router.navigate(-1));
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull();
    fireEvent.click(within(first).getByTestId('orch-act-resume'));
    expect((screen.getByTestId('orch-intervention-reason') as HTMLTextAreaElement).value).toBe('');
    expect(orchestrationApi.getRun).toHaveBeenCalledTimes(1);
    expect(orchestrationApi.getTrace).toHaveBeenCalledTimes(1);
    expect(orchestrationApi.disposeEscalation).not.toHaveBeenCalled();
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();
  });

  it.each([
    ['已处理', [nodeRun('running')]],
    ['不存在', []],
    ['归属别的 run', [{ ...nodeRun('escalated'), runId: secondId }]],
  ] as const)('%s 的目标只提示不可处置，不自动选择兄弟节点', async (_reason, invalid) => {
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({
      ...run,
      nodeRuns: [...invalid, nodeRun('blocked', T.nr2)],
    });
    renderRun();
    expect((await screen.findByTestId('orch-takeover-unavailable')).getAttribute('role')).toBe(
      'status',
    );
    expect(screen.queryByTestId('orch-intervention-actions')).toBeNull();
    expect(screen.getAllByTestId('orch-takeover-handle')).toHaveLength(1);
    expect(screen.getByTestId('orch-takeover-handle').closest('li')?.dataset.nodeRunId).toBe(T.nr2);
    expect(orchestrationApi.nodeAction).not.toHaveBeenCalled();
    expect(orchestrationApi.disposeEscalation).not.toHaveBeenCalled();
  });

  it('路径换 run 立即移除原表单；服务端返回的 runId 不匹配时也不显示任何写入口', async () => {
    const router = renderRun();
    fireEvent.click(await screen.findByTestId('orch-act-resume'));
    expect(screen.getByTestId('orch-intervention-dialog')).toBeTruthy();
    let resolveRun!: (value: typeof run) => void;
    vi.mocked(orchestrationApi.getRun).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRun = resolve;
      }),
    );
    await act(() => router.navigate(secondPath));
    expect(screen.queryByTestId('orch-intervention-dialog')).toBeNull();
    expect(screen.queryByTestId('orch-run-nodes')).toBeNull();
    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    await act(async () => resolveRun(run));
    await screen.findByTestId('orch-run-error');
    expect(screen.queryByTestId('orch-run-nodes')).toBeNull();
    expect(screen.queryByTestId('orch-trace-span')).toBeNull();
  });

  it('快速切路径再后退，旧 trace 即使最后才失败也不会清掉当前动作或现有时间线', async () => {
    let rejectTrace!: (error: Error) => void;
    vi.mocked(orchestrationApi.getTrace)
      .mockResolvedValueOnce([span])
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectTrace = reject;
        }),
      );
    const router = renderRun();
    await screen.findByTestId('orch-act-resume');
    await act(() => router.navigate(secondPath));
    await waitFor(() => expect(orchestrationApi.getTrace).toHaveBeenCalledTimes(2));
    await act(() => router.navigate(-1));
    await screen.findByTestId('orch-act-resume');
    await act(async () => rejectTrace(new Error('late')));
    expect(screen.queryByTestId('orch-run-error')).toBeNull();
    expect(screen.getByTestId('orch-run-node').dataset.nodeRunId).toBe(T.nr1);
    expect(screen.getByTestId('orch-trace-span').textContent).toContain(span.spanId);
    expect(orchestrationApi.getTrace).toHaveBeenCalledTimes(3);
    expect(orchestrationApi.getRun).toHaveBeenCalledTimes(3);
  });
});
