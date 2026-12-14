/** P4-C 列表页：渲染、新建 payload、按 ID 深链、加载/空/403 三态。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { orchestrationApi } from '../api';
import OrchestrationGraphsPage from '../OrchestrationGraphsPage';
import {
  cleanup as cleanupHelper,
  graph,
  graphRow,
  httpError,
  renderAt,
  resetApiMock,
  T,
} from './helpers';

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
  vi.mocked(orchestrationApi.listGraphs).mockResolvedValue({
    data: [graphRow],
    total: 1,
    page: 1,
    pageSize: 50,
  });
});

afterEach(() => {
  cleanup();
  cleanupHelper();
  vi.clearAllMocks();
});

describe('P4-C 编排图列表', () => {
  it('渲染名称/版本/状态/去重键/更新时间，点击进入详情', async () => {
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    await waitFor(() => expect(screen.getByTestId('orch-graph-open')).toBeTruthy());
    expect(screen.getByTestId('orch-graph-open').textContent).toBe(graph.name);
    expect(screen.getByText('active')).toBeTruthy();
    expect(screen.getByText('p4c-demo-v1')).toBeTruthy();
    expect(screen.getByText('共 1 张图')).toBeTruthy();

    fireEvent.click(screen.getByTestId('orch-graph-open'));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe(`/orchestration-graphs/${T.g1}`),
    );
  });

  it('新建弹窗按生成 DTO 字段提交 payload，成功后进入详情', async () => {
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    await waitFor(() => expect(screen.getByTestId('orch-graph-open')).toBeTruthy());
    fireEvent.click(screen.getByTestId('orch-create-open'));

    fireEvent.change(await screen.findByTestId('orch-form-name'), { target: { value: 'New graph' } });
    fireEvent.change(screen.getByTestId('orch-form-owner'), { target: { value: T.e1 } });
    fireEvent.change(screen.getByTestId('orch-form-dedupe'), { target: { value: 'new-graph-v1' } });
    const dialog = screen.getByTestId('orch-create-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));

    await waitFor(() =>
      expect(orchestrationApi.createGraph).toHaveBeenCalledWith({
        name: 'New graph',
        version: 1,
        ownerEmployeeId: T.e1,
        dedupeKey: 'new-graph-v1',
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe(`/orchestration-graphs/${T.g1}`),
    );
  });

  it('按 ID 深链：后端列表端点不可用时仍可打开已有图', async () => {
    vi.mocked(orchestrationApi.listGraphs).mockRejectedValue(httpError(404));
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    await waitFor(() => expect(screen.getByTestId('orch-list-error')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('按 ID 打开'), { target: { value: T.g2 } });
    fireEvent.click(screen.getByTestId('orch-open-by-id'));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe(`/orchestration-graphs/${T.g2}`),
    );
  });

  it('首屏请求在途 → 骨架；成功空结果 → 空态（不误报错误）', async () => {
    vi.mocked(orchestrationApi.listGraphs).mockReturnValue(new Promise(() => undefined));
    const first = renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    first.unmount();

    vi.mocked(orchestrationApi.listGraphs).mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 50 });
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    await waitFor(() => expect(screen.getByTestId('orch-list-empty')).toBeTruthy());
    expect(screen.queryByTestId('orch-list-error')).toBeNull();
  });

  it('403 → 专用状态面板，点重试再次请求', async () => {
    vi.mocked(orchestrationApi.listGraphs).mockRejectedValue(httpError(403));
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    await waitFor(() => expect(screen.getByTestId('orch-list-error')).toBeTruthy());
    expect(screen.getByTestId('orch-list-error').getAttribute('data-result-status')).toBe('403');
    expect(screen.getByText('无权查看编排图')).toBeTruthy();

    const retry = screen.getByTestId('orch-list-error').querySelector('button');
    expect(retry).toBeTruthy();
    fireEvent.click(retry!);
    await waitFor(() => expect(orchestrationApi.listGraphs).toHaveBeenCalledTimes(2));
  });
});
