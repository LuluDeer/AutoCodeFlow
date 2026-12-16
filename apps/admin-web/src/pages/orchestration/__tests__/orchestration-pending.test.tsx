import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { orchestrationApi, type EscalationPendingItem, type EscalationPendingPage } from '../api';
import EscalationPendingPanel from '../components/EscalationPendingPanel';
import OrchestrationGraphsPage from '../OrchestrationGraphsPage';
import { graphRow, renderAt, T } from './helpers';

vi.mock('../api', () => ({
  orchestrationApi: { listGraphs: vi.fn(), listEscalationPending: vi.fn() },
}));

const list = vi.mocked(orchestrationApi.listEscalationPending);
const first = { cursor: '', pageSize: 5 };

function item(index: number): EscalationPendingItem {
  return {
    nodeRunId: `node-${index}`,
    runId: T.r1,
    nodeId: T.nr1,
    state: 'escalated',
    attempt: 1,
    dedupeKey: `key-${index}`,
    nodeKey: `employee-${index}`,
    nodeType: 'employee_node',
    runState: 'running',
    traceId: null,
    assignedEmployeeId: null,
    ownerUserId: null,
    slaAt: null,
    breachedAt: null,
    escalatedForMs: null,
    availableActions: ['takeover', 'cancel', 'resume'],
  };
}

const start: EscalationPendingPage = {
  data: [1, 2, 3, 4, 5].map(item), total: 6, page: 1, pageSize: 5, nextCursor: 'after-5',
};
// 游标分页的响应 page 始终为 1，不能据此判断是否能向前翻页。
const end: EscalationPendingPage = { ...start, data: [item(6)], nextCursor: null };

function panel(refreshKey?: number) {
  return <MemoryRouter><EscalationPendingPanel refreshKey={refreshKey} /></MemoryRouter>;
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('升级待处置面板：独立加载与翻页', () => {
  it('待办失败可单独刷新，既不清空图列表也不重查图列表', async () => {
    vi.mocked(orchestrationApi.listGraphs).mockResolvedValue({
      data: [graphRow], total: 1, page: 1, pageSize: 50,
    });
    list.mockRejectedValueOnce(new Error('failed')).mockResolvedValueOnce(start);
    renderAt('/orchestration-graphs', '/orchestration-graphs', <OrchestrationGraphsPage />);

    const error = await screen.findByTestId('orch-escalation-pending-error');
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toContain('待处置节点加载失败');
    expect(await screen.findByText(graphRow.name)).toBeTruthy();
    fireEvent.click(within(error).getByRole('button', { name: '刷新' }));
    expect(await screen.findByText('employee-1')).toBeTruthy();
    expect(screen.queryByTestId('orch-escalation-pending-error')).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
    expect(orchestrationApi.listGraphs).toHaveBeenCalledTimes(1);
    expect(screen.getByText(graphRow.name)).toBeTruthy();
  });

  it('第六条用服务端游标读取，末页禁用向后翻页，上一页按栈中的起点重查', async () => {
    // COUNT 与取行并非同一快照；总数无论偏小还是偏大都不能推翻游标。
    list.mockResolvedValueOnce({ ...start, total: 5 })
      .mockResolvedValueOnce({ ...end, total: 11 })
      .mockResolvedValueOnce(start);
    render(panel());
    fireEvent.click(await screen.findByTestId('orch-page-next'));
    expect(await screen.findByText('employee-6')).toBeTruthy();
    expect(screen.queryByText('employee-1')).toBeNull();
    expect(screen.getByText('运行中')).toBeTruthy();
    expect(screen.getByTestId('orch-escalation-pending-age').textContent).toContain('已升级 —');
    expect(screen.getByTestId('orch-page-status').textContent).toBe('第 2 页');
    expect((screen.getByTestId('orch-page-next') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('orch-page-prev'));
    expect(await screen.findByText('employee-1')).toBeTruthy();
    expect(list.mock.calls.map(([params]) => params)).toEqual([
      first, { cursor: 'after-5', pageSize: 5 }, first,
    ]);
  });

  it('末页待办已被处理时回到起点，首屏也为空则隐藏且不循环请求', async () => {
    const empty = { ...end, data: [], total: 0 };
    list.mockResolvedValueOnce(start).mockResolvedValue(empty);
    render(panel());
    fireEvent.click(await screen.findByTestId('orch-page-next'));
    await waitFor(() => expect(screen.queryByTestId('orch-escalation-pending')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(list).toHaveBeenCalledTimes(3);
    expect(list.mock.calls[2][0]).toEqual(first);
  });

  it('刷新从起点重查，取消在途续页；忽略不遵守取消信号的旧响应', async () => {
    let finish!: (data: EscalationPendingPage) => void;
    const pending = new Promise<EscalationPendingPage>((resolve) => { finish = resolve; });
    list.mockResolvedValueOnce(start).mockReturnValueOnce(pending)
      .mockResolvedValueOnce({ ...end, data: [item(7)], total: 1 });
    const { rerender, unmount } = render(panel());
    fireEvent.click(await screen.findByTestId('orch-page-next'));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    const oldSignal = list.mock.calls[1][1];
    expect(oldSignal?.aborted).toBe(false);
    rerender(panel(1));
    expect(oldSignal?.aborted).toBe(true);
    expect(await screen.findByText('employee-7')).toBeTruthy();
    expect(list.mock.calls[2][0]).toEqual(first);
    await act(async () => { finish(end); });
    expect(screen.queryByText('employee-6')).toBeNull();
    expect(screen.getByText('employee-7')).toBeTruthy();
    unmount();
    expect(list.mock.calls[2][1]?.aborted).toBe(true);
  });

  it('旧版无游标时按页码往返，导航范围不超过接口允许的 100 页', async () => {
    const legacy = { data: start.data, total: 501, page: 1, pageSize: 5 };
    list.mockResolvedValueOnce(legacy)
      .mockResolvedValueOnce({ ...legacy, data: end.data, page: 2 })
      .mockResolvedValueOnce(legacy);
    render(panel());
    fireEvent.click(await screen.findByTestId('orch-page-next'));
    expect(await screen.findByText('employee-6')).toBeTruthy();
    expect(screen.getByTestId('orch-page-status').textContent).toBe('第 2 / 100 页');
    expect(list.mock.calls[1][0]).toEqual({ page: 2, pageSize: 5 });
    fireEvent.click(screen.getByTestId('orch-page-prev'));
    expect(await screen.findByText('employee-1')).toBeTruthy();
    expect(list.mock.calls[2][0]).toEqual({ page: 1, pageSize: 5 });
  });
});
