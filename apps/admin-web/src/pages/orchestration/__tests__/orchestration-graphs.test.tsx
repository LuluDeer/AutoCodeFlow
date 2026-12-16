/** 编排图列表页：分页与刷新、键盘访问、新建、按 ID 深链、加载/空/403 三态。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { orchestrationApi } from '../api';
import type { GraphRow, PageResult } from '../api';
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
      listEscalationPending: vi.fn(),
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

const firstPage: PageResult<GraphRow> = { data: [graphRow], total: 51, page: 1, pageSize: 50 };
const lastPage: PageResult<GraphRow> = {
  data: [{ ...graphRow, id: T.g2, name: 'Graph 51', status: 'archived' }],
  total: 51,
  page: 2,
  pageSize: 50,
};

function deferred<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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
    expect(screen.getByText('已启用')).toBeTruthy();
    expect(screen.getByText('p4c-demo-v1')).toBeTruthy();
    expect(screen.getByText('共 1 张图')).toBeTruthy();

    fireEvent.click(screen.getByText('p4c-demo-v1'));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe(`/orchestration-graphs/${T.g1}`),
    );
  });

  it.each(['{Enter}', '[Space]'])('原生表格每行仅图名按钮接收 Tab，%s 打开详情', async (key) => {
    const user = userEvent.setup();
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    const region = await screen.findByRole('region', { name: '编排图' });
    const table = within(region).getByRole('table');
    const row = within(table).getByRole('row', { name: new RegExp(graph.name) });
    const button = within(row).getByRole('button', { name: graph.name });
    expect(row.tabIndex).toBe(-1);
    region.focus();
    await user.tab();
    expect(document.activeElement).toBe(button);
    await act(async () => user.keyboard(key));
    expect((await screen.findByTestId('location')).textContent).toBe(`/orchestration-graphs/${T.g1}`);
  });

  it('新建弹窗按生成 DTO 字段提交 payload，成功后进入详情', async () => {
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    await waitFor(() => expect(screen.getByTestId('orch-graph-open')).toBeTruthy());
    // 已创建的图必须直接打开，不能被一次额外的慢列表请求卡住。
    vi.mocked(orchestrationApi.listGraphs).mockReturnValue(new Promise(() => undefined));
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

  it('弹窗确认与表单回车同步触发只发一次创建；失败后原草稿可重试', async () => {
    const request = deferred<typeof graph>();
    vi.mocked(orchestrationApi.createGraph).mockReturnValueOnce(request.promise);
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    fireEvent.click(screen.getByTestId('orch-create-open'));
    const dialog = within(screen.getByRole('dialog'));
    const name = dialog.getByTestId('orch-form-name') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'New graph' } });
    fireEvent.change(dialog.getByTestId('orch-form-owner'), { target: { value: T.e1 } });
    fireEvent.change(dialog.getByTestId('orch-form-dedupe'), { target: { value: 'new-graph-v1' } });
    const confirm = dialog.getByRole('button', { name: '创建' });
    act(() => {
      fireEvent.click(confirm);
      fireEvent.submit(name.form!);
    });
    await waitFor(() => expect(orchestrationApi.createGraph).toHaveBeenCalledTimes(1));
    fireEvent.click(dialog.getByRole('button', { name: '取消' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    await act(async () => request.reject(httpError(409, 'create failed')));
    expect(dialog.getByRole('alert').textContent).toContain('create failed');
    expect(name.value).toBe('New graph');
    fireEvent.click(confirm);
    expect((await screen.findByTestId('location')).textContent).toBe(`/orchestration-graphs/${T.g1}`);
    expect(orchestrationApi.createGraph).toHaveBeenCalledTimes(2);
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

describe('编排图分页与刷新', () => {
  const list = vi.mocked(orchestrationApi.listGraphs);
  const nav = () => within(screen.getByRole('navigation', { name: '编排图' }));

  it('切到第二页不再显示第一页；失败保留翻页入口，重试第二页，页头刷新才联动待处置', async () => {
    const secondPage = deferred<PageResult<GraphRow>>();
    list.mockResolvedValueOnce(firstPage).mockReturnValueOnce(secondPage.promise).mockResolvedValue(lastPage);
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    await screen.findByText(graph.name);
    expect(list).toHaveBeenCalledWith({ page: 1, pageSize: 50 }, expect.any(AbortSignal));
    expect(screen.getByText('共 51 张图')).toBeTruthy();
    expect(nav().getByTestId('orch-page-prev').hasAttribute('disabled')).toBe(true);
    fireEvent.click(nav().getByTestId('orch-page-next'));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(list).toHaveBeenLastCalledWith({ page: 2, pageSize: 50 }, expect.any(AbortSignal));
    expect(screen.queryByText(graph.name)).toBeNull();
    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    expect(nav().getByTestId('orch-page-prev').hasAttribute('disabled')).toBe(true);

    await act(async () => secondPage.reject(httpError(500)));
    const error = screen.getByTestId('orch-list-error');
    expect(screen.queryByTestId('orch-list-empty')).toBeNull();
    expect(nav().getByTestId('orch-page-prev').hasAttribute('disabled')).toBe(false);
    fireEvent.click(within(error).getByRole('button'));
    await screen.findByText('Graph 51');
    expect(list).toHaveBeenNthCalledWith(3, { page: 2, pageSize: 50 }, expect.any(AbortSignal));
    expect(screen.getByText('已归档')).toBeTruthy();
    expect(nav().getByTestId('orch-page-next').hasAttribute('disabled')).toBe(true);
    expect(orchestrationApi.listEscalationPending).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('orch-refresh'));
    await waitFor(() => expect(orchestrationApi.listEscalationPending).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(nav().getByTestId('orch-page-prev').hasAttribute('disabled')).toBe(false));
    expect(list).toHaveBeenNthCalledWith(4, { page: 2, pageSize: 50 }, expect.any(AbortSignal));
    list.mockResolvedValue(firstPage);
    fireEvent.click(nav().getByTestId('orch-page-prev'));
    await screen.findByText(graph.name);
    expect(list).toHaveBeenLastCalledWith({ page: 1, pageSize: 50 }, expect.any(AbortSignal));
    expect(orchestrationApi.listEscalationPending).toHaveBeenCalledTimes(2);
  });

  it('请求乱序：即使传输层忽略取消，旧成功、失败都不能覆盖新结果或提前结束加载', async () => {
    const oldSuccess = deferred<PageResult<GraphRow>>();
    const oldFailure = deferred<PageResult<GraphRow>>();
    const latest = deferred<PageResult<GraphRow>>();
    list.mockReturnValueOnce(oldSuccess.promise)
      .mockReturnValueOnce(oldFailure.promise)
      .mockReturnValueOnce(latest.promise);
    const view = renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('orch-refresh'));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByTestId('orch-refresh'));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
    expect(list.mock.calls.map(([, signal]) => signal?.aborted)).toEqual([true, true, false]);
    await act(async () => oldFailure.reject(httpError(403)));
    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('orch-list-error')).toBeNull();
    await act(async () => latest.resolve(firstPage));
    await act(async () => oldSuccess.resolve({ ...firstPage, data: [], total: 0 }));
    expect(screen.getByText(graph.name)).toBeTruthy();
    expect(screen.getByText('共 51 张图')).toBeTruthy();
    view.unmount();
    expect(list.mock.calls[2][1]?.aborted).toBe(true);
  });

  it('末页消失时回到最后有效页，不能把越界空结果当成空库', async () => {
    list.mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce({ ...lastPage, data: [], total: 1 })
      .mockRejectedValueOnce(httpError(500));
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);
    await screen.findByText(graph.name);
    fireEvent.click(nav().getByTestId('orch-page-next'));
    const error = await screen.findByTestId('orch-list-error');
    expect(screen.queryByRole('navigation', { name: '编排图' })).toBeNull();
    fireEvent.click(within(error).getByRole('button'));
    await screen.findByText('共 1 张图');
    expect(list.mock.calls.map(([params]) => params?.page)).toEqual([1, 2, 1, 1]);
    expect(screen.queryByTestId('orch-list-empty')).toBeNull();
    expect(screen.queryByRole('navigation', { name: '编排图' })).toBeNull();
  });
});
