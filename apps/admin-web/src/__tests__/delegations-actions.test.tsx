import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ApprovalDelegationsPage from '../pages/approval-delegations/ApprovalDelegationsPage';
import EmployeeDelegationsPage from '../pages/employee-delegations/EmployeeDelegationsPage';

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock('../api/client', () => ({ client: http }));
vi.mock('../utils/toast', () => ({ message: toast }));
vi.mock('../store/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/auth')>();
  return {
    ...actual,
    useAuthStore: (select: (state: { user: { id: number } }) => unknown) => select({ user: { id: 7 } }),
  };
});

beforeEach(() => {
  vi.resetAllMocks();
  document.querySelectorAll('[data-danger-popconfirm]').forEach((n) => n.remove());
  if (!window.ResizeObserver) {
    window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
});

function mount(page: React.ReactNode, path = '/') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ConfigProvider virtual={false} theme={{ token: { motion: false } }} button={{ autoInsertSpace: false }}>
        {page}
      </ConfigProvider>
    </MemoryRouter>,
  );
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
async function clickWhenReady(name: string) {
  const ready = await screen.findByRole('button', { name });
  await act(async () => { fireEvent.click(ready); });
}
const fill = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const start = '2026-01-10T08:00:00.000Z';
const end = '2026-01-12T08:00:00.000Z';
const approval = {
  id: 'a1', delegatorUsername: '李主管', delegateUserId: '42', delegateUsername: '周同事',
  sourceScope: 'agent_approval', startsAt: start, endsAt: end, reason: '出差',
  enabled: true, status: 'active', lastNotifiedAt: null,
};
const mine = { given: [approval], received: [] };

describe('审批外出委托', () => {
  it('列表出错后可重试，收到的委托只读，切回自己的委托可停用', async () => {
    http.get.mockRejectedValueOnce(new Error('委托暂不可用')).mockResolvedValueOnce({
      given: [approval], received: [{ ...approval, id: 'a2', delegatorUsername: '王经理', delegateUsername: null }],
    }).mockResolvedValue({ given: [{ ...approval, enabled: false, status: 'disabled' }], received: [] });
    http.patch.mockRejectedValueOnce(new Error('停用冲突')).mockResolvedValue({});
    mount(<ApprovalDelegationsPage />);
    expect(await screen.findByText('委托暂不可用')).toBeTruthy();
    expect(toast.error).toHaveBeenCalledWith('委托暂不可用');
    click(/重试/);
    expect(await screen.findByText('周同事')).toBeTruthy();
    expect(http.get).toHaveBeenCalledWith('/approval-delegations/mine', expect.anything());
    fireEvent.click(screen.getByRole('tab', { name: '收到的委托 (1)' }));
    expect(screen.getByText('王经理')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: '我的委托 (1)' }));
    click('停用');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('停用冲突'));
    expect(screen.getByText('生效中')).toBeTruthy();
    await clickWhenReady('停用');
    expect(await screen.findByText('已停用')).toBeTruthy();
    expect(http.patch).toHaveBeenCalledWith('/approval-delegations/a1', { enabled: false }, expect.anything());
    expect(toast.success).toHaveBeenCalledWith('委托已更新');
    expect(await screen.findByRole('button', { name: '启用' })).toBeTruthy();
  });

  it('新建校验必填项，按指定时间窗提交并刷新列表', async () => {
    const dates = ['2026-01-10 08:00:00', '2026-01-12 08:00:00'];
    const [startsAt, endsAt] = dates.map((s) => new Date(s.replace(' ', 'T')).toISOString());
    const created = { ...approval, startsAt, endsAt, sourceScope: 'all', reason: null };
    http.get.mockResolvedValueOnce({ given: [], received: [] }).mockResolvedValue({ given: [created], received: [] });
    http.post.mockResolvedValue(created);
    mount(<ApprovalDelegationsPage />);
    await screen.findByText('你还没有给出任何委托');
    click(/新建委托/);
    click('保存');
    expect(await screen.findAllByText('请填写该项')).toHaveLength(2);
    expect(http.post).not.toHaveBeenCalled();
    fill(screen.getByPlaceholderText('42'), '42');
    for (const [index, label] of ['Start date', 'End date'].entries()) {
      const input = screen.getByPlaceholderText(label);
      fireEvent.focus(input);
      fill(input, dates[index]);
      fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
    }
    click('保存');
    await screen.findByText('周同事');
    expect(screen.getByRole('cell', { name: '全部审批' })).toBeTruthy();
    expect(http.post).toHaveBeenCalledWith('/approval-delegations', {
      delegateUserId: '42', startsAt, endsAt, sourceScope: 'all', enabled: true,
    }, expect.anything());
    expect(toast.success).toHaveBeenCalledWith('委托已创建');
  });

  it('编辑回填原时间窗并保存新事由', async () => {
    http.get.mockResolvedValue(mine);
    http.patch.mockResolvedValue(approval);
    mount(<ApprovalDelegationsPage />);
    await screen.findByText('周同事');
    click('编辑');
    fill(await screen.findByDisplayValue('出差'), '  年假  ');
    click('保存');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('委托已更新'));
    expect(http.patch).toHaveBeenCalledWith('/approval-delegations/a1', {
      delegateUserId: '42', startsAt: start, endsAt: end,
      reason: '年假', sourceScope: 'agent_approval', enabled: true,
    }, expect.anything());
    expect(http.get).toHaveBeenCalledTimes(2);
  });

  it('提醒区分请求失败、未送达原因和发送成功', async () => {
    http.get.mockResolvedValue(mine);
    http.post.mockRejectedValueOnce(new Error('发送超时'))
      .mockResolvedValueOnce({ delivered: false, reason: '未绑定渠道' })
      .mockResolvedValueOnce({ delivered: true });
    mount(<ApprovalDelegationsPage />);
    await screen.findByText('尚未提醒');
    click('提醒受托人');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('发送超时'));
    await clickWhenReady('提醒受托人');
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith('提醒未送达：未绑定渠道'));
    await clickWhenReady('提醒受托人');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('已发送提醒'));
    expect(http.post).toHaveBeenCalledWith('/approval-delegations/a1/notify', undefined, expect.anything());
    expect(http.get).toHaveBeenCalledTimes(3);
  });

  it('二次确认后才删除，失败保留行，重试成功后刷新为空列表', async () => {
    http.get.mockResolvedValueOnce(mine).mockResolvedValue({ given: [], received: [] });
    http.delete.mockRejectedValueOnce(new Error('删除被拒绝')).mockResolvedValue(undefined);
    mount(<ApprovalDelegationsPage />);
    await screen.findByText('周同事');
    const confirm = async (previousAttempts: number) => {
      await clickWhenReady('删除');
      const popup = await screen.findByRole('tooltip');
      expect(http.delete).toHaveBeenCalledTimes(previousAttempts);
      await act(async () => { fireEvent.click(within(popup).getByRole('button', { name: /删\s*除/ })); });
    };
    await confirm(0);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('删除被拒绝'));
    expect(screen.getByText('周同事')).toBeTruthy();
    await confirm(1);
    await waitFor(() => expect(screen.queryByText('周同事')).toBeNull());
    expect(http.delete).toHaveBeenCalledWith('/approval-delegations/a1', expect.anything());
    expect(toast.success).toHaveBeenCalledWith('已删除');
    expect(screen.getByRole('tab', { name: '我的委托 (0)' })).toBeTruthy();
  });
});

const row = {
  id: 'd1', fromUserId: 7, fromEmployeeName: '策划组', toEmployeeName: '执行组',
  title: '交接排期', status: 'pending', createdAt: start, dueAt: end, childSummary: { total: 1 },
};
const list = { data: [row], total: 1 };
const employeePath = '/employee-delegations';

describe('内部委派', () => {
  it('翻页后按状态筛选回到首页，详情请求失败仍可关闭抽屉', async () => {
    http.get.mockResolvedValueOnce({ ...list, total: 21 }).mockResolvedValueOnce({ ...list, total: 21 })
      .mockResolvedValueOnce(list).mockRejectedValue(new Error('详情不可用'));
    mount(<EmployeeDelegationsPage />);
    fireEvent.click(await screen.findByText('2'));
    await waitFor(() => expect(http.get).toHaveBeenLastCalledWith(employeePath,
      expect.objectContaining({ params: expect.objectContaining({ page: 2 }) })));
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: '待接收' }));
    await waitFor(() => expect(http.get).toHaveBeenLastCalledWith(employeePath,
      expect.objectContaining({ params: { page: 1, pageSize: 20, box: 'received', status: 'pending' } })));
    click('交接排期');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('详情不可用'));
    expect(http.get).toHaveBeenLastCalledWith('/employee-delegations/d1');
    click(/Close/i);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('重试保留分页与状态，切换视角和进入子单重置页码，返回时清除父单', async () => {
    http.get.mockRejectedValueOnce(new Error('委派列表不可用'))
      .mockResolvedValueOnce({ ...list, total: 21 }).mockResolvedValueOnce(list)
      .mockResolvedValueOnce({ data: [{ ...row, id: 'd2', title: '子任务' }], total: 1 })
      .mockResolvedValue(list);
    mount(<EmployeeDelegationsPage />, '/?box=sent&status=pending&page=2');
    await screen.findByText('委派列表不可用');
    click(/重试/);
    await screen.findByText('交接排期');
    const checkList = (box: string, page: number, parentDelegationId?: string) => {
      expect(http.get).toHaveBeenLastCalledWith(employeePath, expect.objectContaining({
        params: { box, page, pageSize: 20, status: 'pending', parentDelegationId },
      }));
    };
    checkList('sent', 2);
    fireEvent.click(screen.getByRole('tab', { name: '全部' }));
    await waitFor(() => checkList('all', 1));
    click('1 条子单');
    await screen.findByText('子任务');
    checkList('all', 1, 'd1');
    expect(screen.queryByRole('dialog')).toBeNull();
    click('返回全部委派');
    await screen.findByText('交接排期');
    checkList('all', 1);
  });

  it('发起委派提交员工 ID 与去空白正文，请求失败保留输入，成功后展示新单', async () => {
    http.get.mockResolvedValueOnce({ data: [], total: 0 })
      .mockResolvedValueOnce({ data: [{ id: 'e1', name: '策划组' }, { id: 'e2', name: '执行组' }], total: 2 })
      .mockResolvedValue(list);
    http.post.mockRejectedValueOnce(new Error('暂不能发起')).mockResolvedValue(row);
    mount(<EmployeeDelegationsPage />, '/?box=sent');
    await screen.findByText('暂无委派事项');
    click(/发起委派/);
    const dialog = within(await screen.findByRole('dialog'));
    const [from, to] = dialog.getAllByRole('combobox');
    fireEvent.mouseDown(from);
    fireEvent.click(await screen.findByRole('option', { name: '策划组' }));
    fireEvent.mouseDown(to);
    fireEvent.click(await screen.findByRole('option', { name: '执行组' }));
    fill(dialog.getByLabelText('标题'), ' 交接排期 ');
    fill(dialog.getByLabelText('交接说明'), ' 确认人手 ');
    click('提交委派');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('暂不能发起'));
    expect(dialog.getByLabelText('标题')).toHaveProperty('value', ' 交接排期 ');
    await clickWhenReady('提交委派');
    await screen.findByText('交接排期');
    expect(http.post).toHaveBeenLastCalledWith(employeePath, {
      fromEmployeeId: 'e1', toEmployeeId: 'e2', title: '交接排期', handoffNote: '确认人手',
      expectedOutcome: null, dueAt: null,
    });
    expect(toast.success).toHaveBeenCalledWith('委派已发起');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('发起人撤回失败时可重试，成功后同步刷新抽屉与列表状态', async () => {
    const cancelled = { ...row, status: 'cancelled' };
    http.get.mockResolvedValueOnce(list).mockResolvedValueOnce({ ...row, handoffNote: '核对排期' })
      .mockResolvedValueOnce({ data: [cancelled], total: 1 }).mockResolvedValueOnce(cancelled);
    http.post.mockRejectedValueOnce(new Error('撤回冲突')).mockResolvedValue(cancelled);
    mount(<EmployeeDelegationsPage />, '/?box=sent');
    fireEvent.click(await screen.findByText('执行组'));
    await screen.findByText('核对排期');
    click('撤回');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('撤回冲突'));
    expect(http.get).toHaveBeenCalledTimes(2);
    await clickWhenReady('撤回');
    await waitFor(() => expect(screen.getAllByText('已撤回')).toHaveLength(2));
    expect(http.post).toHaveBeenLastCalledWith('/employee-delegations/d1/cancel');
    expect(http.get).toHaveBeenLastCalledWith('/employee-delegations/d1');
    expect(toast.success).toHaveBeenCalledWith('委派已撤回');
    expect(screen.queryByRole('button', { name: '撤回' })).toBeNull();
  });

  it('通过圆桌来源深链打开委派详情，并可跳回圆桌来源', async () => {
    const linked = {
      ...row,
      fromEmployeeName: '策划组',
      toEmployeeName: '执行组',
      handoffNote: '来自圆桌决议',
      roundtableProjectId: 'p1',
      roundtableRoomId: 'rt-1',
      roundtableTurnId: null,
      roundtableActionItemId: 'act-1',
      events: [],
    };
    http.get.mockImplementation((url: string) =>
      Promise.resolve(url === '/employee-delegations/d1' ? linked : list),
    );
    mount(<EmployeeDelegationsPage />, '/employee-delegations?delegationId=d1');
    const sourceBtn = await screen.findByRole('button', {
      name: '查看圆桌来源',
    });
    expect(http.get).toHaveBeenCalledWith('/employee-delegations/d1');
    expect(await screen.findByText('来自圆桌决议')).toBeTruthy();
    fireEvent.click(sourceBtn);
  });
});
