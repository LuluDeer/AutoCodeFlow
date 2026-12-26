import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PendingApprovalTable } from '../pages/approval-center/components/PendingApprovalTable';
import PolicySnapshotDrawer from '../pages/approval-center/PolicySnapshotDrawer';
import * as api from '../pages/approval-center/api';
import type { ApprovalItem, ApprovalPolicySnapshot } from '../pages/approval-center/types';
import { message } from '../utils/toast';

vi.mock('../pages/approval-center/api', () => ({
  fetchApprovalItems: vi.fn(), batchDecide: vi.fn(), listApprovalPolicySnapshots: vi.fn(),
  recordApprovalPolicySnapshot: vi.fn(), verifyApprovalPolicySnapshot: vi.fn(),
}));
vi.mock('../utils/toast', () => ({
  message: { warning: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

beforeEach(() => {
  vi.resetAllMocks();
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  }
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(component: React.ReactNode) {
  render(
    <ConfigProvider theme={{ token: { motion: false } }} virtual={false}>
      <MemoryRouter>{component}</MemoryRouter>
    </ConfigProvider>,
  );
}

const change = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const click = (text: string | RegExp) => fireEvent.click(screen.getByText(text));
const createdAt = '2026-09-12T01:00:00Z';
const agent: ApprovalItem = {
  source: 'agent_approval', id: '42', entityId: 'session-1', title: '发布构建', summary: '生产环境',
  requesterId: 'alice', employeeId: 'worker-9', createdAt, expiresAt: null, escalationCount: 3,
  ageSeconds: 7390, decisionBasis: 'delegation', onBehalfOfUserId: '7', onBehalfOfUsername: 'bob',
};
const grant: ApprovalItem = {
  ...agent, source: 'employee_grant_request', title: '申请权限', summary: null, requesterId: null,
  escalationCount: 0, ageSeconds: 659, decisionBasis: 'admin', onBehalfOfUserId: null, onBehalfOfUsername: null,
};
const pending = (items: ApprovalItem[], page = 1, total = items.length) => ({ items, total, page, pageSize: 20 });
const fetchItems = vi.mocked(api.fetchApprovalItems);
const decide = vi.mocked(api.batchDecide);

describe('统一待办', () => {
  it('加载失败后可重试，展示代办、等待时长与详情，筛选后按条件刷新', async () => {
    fetchItems.mockRejectedValueOnce(new Error('待办不可用')).mockResolvedValue(pending([agent, grant]));
    mount(<PendingApprovalTable />);
    expect((await screen.findByRole('alert')).textContent).toContain('待办不可用');
    click('重试');
    await screen.findByText('代办: bob');
    expect(screen.getByText('2 小时')).toBeTruthy();
    expect(screen.getByText('10 分钟')).toBeTruthy();
    click(agent.title);
    const detail = within(await screen.findByRole('dialog'));
    expect(detail.getByText('worker-9')).toBeTruthy();
    expect(detail.getByText('已催 3 次')).toBeTruthy();
    fireEvent.click(detail.getByRole('button', { name: 'Close' }));

    const search = screen.getByPlaceholderText('搜索标题 / 摘要');
    change(search, '  发布  ');
    fireEvent.keyDown(search, { key: 'Enter', code: 'Enter', keyCode: 13 });
    change(screen.getByRole('spinbutton'), '30');
    fireEvent.mouseDown(screen.getByText('全部来源'));
    fireEvent.click(await screen.findByRole('option', { name: 'Agent 工具审批' }));
    fetchItems.mockResolvedValue(pending([agent]));
    click('刷新');
    await waitFor(() => expect(screen.queryByText(grant.title)).toBeNull());
    expect(fetchItems).toHaveBeenLastCalledWith({
      source: 'agent_approval', keyword: '发布', minAgeMinutes: 30, page: 1, pageSize: 20,
    });
  });

  it('跨页选取相同 id 的不同来源，确认后批量批准，展示部分失败并清空选择', async () => {
    fetchItems.mockResolvedValueOnce(pending([agent], 1, 21)).mockResolvedValue(pending([grant], 2, 21));
    const first = { source: agent.source, id: agent.id };
    const second = { source: grant.source, id: grant.id };
    decide.mockResolvedValue({
      succeeded: 1, failed: 1, total: 2,
      results: [{ ...first, ok: true }, { ...second, ok: false, errorCode: 'CONFLICT', message: '已被处理' }],
    });
    mount(<PendingApprovalTable />);
    const approve = screen.getByRole('button', { name: '批量批准' });
    expect(approve.hasAttribute('disabled')).toBe(true);
    const row = await screen.findByRole('row', { name: /发布构建/ });
    fireEvent.click(within(row).getByRole('checkbox'));
    click('2');
    const next = await screen.findByRole('row', { name: /申请权限/ });
    expect(fetchItems).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
    fireEvent.click(within(next).getByRole('checkbox'));
    fireEvent.click(approve);
    await screen.findByText(/确认批准选中的 2 条待办/);
    expect(decide).not.toHaveBeenCalled();
    click('OK');
    const result = within(await screen.findByRole('dialog'));
    expect(decide).toHaveBeenCalledWith({ decision: 'approve', items: expect.arrayContaining([first, second]) });
    expect(decide.mock.calls[0]![0].items).toHaveLength(2);
    expect(result.getByText('成功 1 条')).toBeTruthy();
    expect(result.getByText('失败 1 条')).toBeTruthy();
    expect(result.getByText('CONFLICT')).toBeTruthy();
    expect(result.getByText('已被处理')).toBeTruthy();
    expect(screen.getByText('已选 0 条')).toBeTruthy();
    expect(approve.hasAttribute('disabled')).toBe(true);
    expect(fetchItems).toHaveBeenCalledTimes(3);
    fireEvent.click(result.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('拒绝时拦截空白原因，提交失败保留输入，重试成功后刷新待办', async () => {
    fetchItems.mockResolvedValueOnce(pending([agent])).mockResolvedValue(pending([]));
    const item = { source: agent.source, id: agent.id };
    decide.mockRejectedValueOnce(new Error('提交失败')).mockResolvedValue({
      succeeded: 1, failed: 0, total: 1, results: [{ ...item, ok: true }],
    });
    mount(<PendingApprovalTable />);
    const row = await screen.findByRole('row', { name: /发布构建/ });
    fireEvent.click(within(row).getByRole('checkbox'));
    click('批量拒绝');
    const draft = within(await screen.findByRole('dialog'));
    change(draft.getByRole('textbox'), '未提交草稿');
    fireEvent.click(draft.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '批量拒绝' }));
    const modal = within(await screen.findByRole('dialog'));
    const reason = modal.getByRole('textbox');
    expect(reason).toHaveProperty('value', '');
    const submit = modal.getByRole('button', { name: '批量拒绝' });
    change(reason, '   ');
    fireEvent.click(submit);
    expect(message.warning).toHaveBeenCalledWith('拒绝原因必填');
    expect(decide).not.toHaveBeenCalled();
    change(reason, '  缺少复核  ');
    fireEvent.click(submit);
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('提交失败'));
    expect(modal.getByRole('textbox')).toHaveProperty('value', '  缺少复核  ');
    expect(fetchItems).toHaveBeenCalledTimes(1);
    const retry = await modal.findByRole('button', { name: '批量拒绝' });
    fireEvent.click(retry);
    expect(decide).toHaveBeenCalledTimes(2);
    await screen.findByText('成功 1 条');
    expect(decide).toHaveBeenLastCalledWith({ decision: 'deny', items: [item], reason: '缺少复核' });
    expect(screen.queryByText(agent.title)).toBeNull();
    expect(screen.getByText('已选 0 条')).toBeTruthy();
  });
});

const previous = 'a'.repeat(64);
const current = 'b'.repeat(64);
const snapshot: ApprovalPolicySnapshot = {
  id: 's1', approvalKey: 'apr-1', sessionId: null, policyFingerprint: previous,
  snapshotKind: 'policy_snapshot', policyJson: {}, actorUserId: 'auditor', createdAt,
};
const drift: ApprovalPolicySnapshot = {
  ...snapshot, id: 's2', snapshotKind: 'drift_detected', policyFingerprint: current,
  actorUserId: null, policyJson: { previousHash: previous },
};
const history = (...items: ApprovalPolicySnapshot[]) => ({
  items, total: items.length, page: 1, pageSize: 100, totalPages: 1,
});
const list = vi.mocked(api.listApprovalPolicySnapshots);
const record = vi.mocked(api.recordApprovalPolicySnapshot);
const verify = vi.mocked(api.verifyApprovalPolicySnapshot);

describe('审批策略指纹', () => {
  // 校验失败的提示先于 loading 清除；重新取得恢复可用的按钮，避免重试点击被忽略。
  async function submit(name: string) {
    const button = await waitFor(() => {
      const current = screen.getByRole('button', { name });
      expect(current.matches(':disabled, .ant-btn-loading')).toBe(false);
      return current;
    });
    await act(async () => { fireEvent.click(button); });
  }

  it('阻止缺键和非法指纹，证据加载失败可重试，记录后重新展示漂移前后值', async () => {
    list.mockRejectedValueOnce(new Error('证据暂不可用')).mockResolvedValueOnce(history(snapshot))
      .mockResolvedValue(history(snapshot, drift));
    record.mockRejectedValueOnce(new Error('记录失败'))
      .mockResolvedValue({ fingerprint: current, driftDetected: true, snapshotId: 's2' });
    mount(<PolicySnapshotDrawer open onClose={vi.fn()} />);
    await screen.findByText('暂无策略指纹证据');
    click('记录指纹');
    click('校验指纹');
    expect(message.warning).toHaveBeenCalledWith('请输入审批单键');
    expect(record).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    change(screen.getByLabelText('审批单键'), '  apr-1  ');
    await screen.findByText('证据暂不可用');
    expect(list).toHaveBeenCalledWith('apr-1', { pageSize: 100 }, expect.any(AbortSignal));
    click('重试');
    await screen.findByText('策略快照');
    expect(screen.getByText('记录人: auditor')).toBeTruthy();
    change(screen.getByLabelText(/期望指纹/), 'A'.repeat(64));
    click('校验指纹');
    expect(message.warning).toHaveBeenCalledWith('请输入 64 位小写十六进制指纹');
    expect(verify).not.toHaveBeenCalled();
    await submit('记录指纹');
    expect(message.error).toHaveBeenCalledWith('记录失败');
    expect(list).toHaveBeenCalledTimes(2);
    await submit('记录指纹');
    expect(record).toHaveBeenCalledTimes(2);
    await screen.findByText('检测到漂移');
    expect(record).toHaveBeenCalledWith('apr-1');
    expect(message.warning).toHaveBeenCalledWith('检测到策略漂移，已追加漂移证据');
    expect(screen.getByText(`前值指纹: ${previous}`)).toBeTruthy();
    expect(screen.getByText(`当前指纹: ${current}`)).toBeTruthy();
  });

  it('校验失败后可重试，显示不一致和匹配的统计，清空审批单键重置结果', async () => {
    list.mockResolvedValue(history(snapshot));
    const counts = { currentFingerprint: current, snapshotCount: 3, driftCount: 1 };
    verify.mockRejectedValueOnce(new Error('校验暂不可用'))
      .mockResolvedValueOnce({ ...counts, matched: false, expectedFingerprint: previous })
      .mockResolvedValueOnce({ ...counts, matched: true, expectedFingerprint: current });
    mount(<PolicySnapshotDrawer open initialApprovalKey="apr-1" onClose={vi.fn()} />);
    await screen.findByText('策略快照');
    const input = screen.getByLabelText(/期望指纹/);
    change(input, previous);
    await submit('校验指纹');
    expect(message.error).toHaveBeenCalledWith('校验暂不可用');
    await submit('校验指纹');
    expect(verify).toHaveBeenCalledTimes(2);
    await screen.findByText('指纹不一致');
    expect(verify).toHaveBeenCalledWith('apr-1', previous);
    expect(screen.getByText('快照数 3')).toBeTruthy();
    expect(screen.getByText('漂移数 1')).toBeTruthy();
    expect(screen.getByText(`当前指纹: ${current}`)).toBeTruthy();
    change(input, current);
    await submit('校验指纹');
    await screen.findByText('指纹一致');
    expect(verify).toHaveBeenLastCalledWith('apr-1', current);
    change(screen.getByLabelText('审批单键'), '');
    expect(screen.queryByText('指纹一致')).toBeNull();
    expect(screen.getByText('暂无策略指纹证据')).toBeTruthy();
  });

  it('切换审批单后忽略旧响应，手动查询只刷新当前审批单', async () => {
    let resolveOld!: (data: ReturnType<typeof history>) => void;
    list.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce(history()).mockResolvedValue(history(snapshot));
    mount(<PolicySnapshotDrawer open initialApprovalKey="old" onClose={vi.fn()} />);
    const key = await screen.findByLabelText('审批单键');
    const signal = list.mock.calls[0]![2];
    change(key, 'apr-1');
    await screen.findByText('暂无策略指纹证据');
    expect(signal?.aborted).toBe(true);
    await act(async () => resolveOld(history({ ...snapshot, approvalKey: 'old' })));
    expect(screen.queryByText('策略快照')).toBeNull();
    click('查询证据链');
    await screen.findByText('策略快照');
    expect(list).toHaveBeenLastCalledWith('apr-1', { pageSize: 100 }, undefined);
  });
});
