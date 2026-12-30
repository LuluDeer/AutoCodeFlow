import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as retentionApi from '../api/dataRetention';
import { privacyApi, saveBlob, type PrivacyRequestView } from '../api/privacy';
import DataRetentionPanel from '../pages/data-retention/DataRetentionPanel';
import type { LegalHold, RetentionPolicy } from '../pages/data-retention/types';
import PrivacyPage from '../pages/privacy/PrivacyPage';
import { useAuthStore } from '../store/auth';
import { message } from '../utils/toast';

vi.mock('../api/privacy', () => ({
  privacyApi: {
    list: vi.fn(), get: vi.fn(), create: vi.fn(), approve: vi.fn(),
    reject: vi.fn(), execute: vi.fn(), download: vi.fn(),
  },
  saveBlob: vi.fn(),
}));
vi.mock('../api/dataRetention', () => ({
  listRetentionPolicies: vi.fn(), upsertRetentionPolicy: vi.fn(),
  listLegalHolds: vi.fn(), createLegalHold: vi.fn(), releaseLegalHold: vi.fn(),
  runRetentionSweep: vi.fn(),
}));
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), error: vi.fn() } }));

const privacy = vi.mocked(privacyApi, true);
const retention = vi.mocked(retentionApi, true);
const now = '2026-07-01T08:00:00Z';
const request: PrivacyRequestView = {
  id: 'abcd1234-5678', subjectUserId: '42', requestedByUserId: '42', type: 'export',
  status: 'pending', reason: null, approvedByUserId: null, approvedAt: null,
  completedAt: null, errorMessage: null, createdAt: now, updatedAt: now,
};
const page = (...items: PrivacyRequestView[]) => ({
  items, total: items.length, page: 1, pageSize: 20, totalPages: 1,
});
const policy: RetentionPolicy = {
  id: 'policy-1', dataClass: 'audit_logs', retentionDays: 30, maxBytes: '4096',
  enabled: true, truncateColumns: [], createdAt: now, updatedAt: now,
};

function mount(component: React.ReactElement) {
  render(
    <ConfigProvider theme={{ token: { motion: false } }} button={{ autoInsertSpace: false }} virtual={false}>
      {component}
    </ConfigProvider>,
  );
}

function change(field: HTMLElement, value: string) {
  fireEvent.change(field, { target: { value } });
}

async function choose(field: HTMLElement, label: string) {
  fireEvent.mouseDown(field);
  const option = await screen.findByRole('option', { name: label });
  await act(async () => { fireEvent.click(option); });
}

beforeEach(() => {
  // jsdom 不提供 AntD 弹层定位用的尺寸观察器。
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useAuthStore.setState({ user: null });
  vi.resetAllMocks();
});

describe('隐私请求', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: { id: 7, username: 'reviewer', role: 'admin' } });
    privacy.list.mockResolvedValue(page(request));
  });

  it('普通用户只能申请自己的导出，不能审批、执行或发起删除', async () => {
    useAuthStore.setState({ user: { id: 42, username: 'member', role: 'user' } });
    privacy.list.mockResolvedValueOnce(page({ ...request, id: 'prior', status: 'approved' }));
    privacy.create.mockResolvedValue(request);
    mount(<PrivacyPage />);
    await screen.findByText('已批准');
    expect(screen.queryByText('执行')).toBeNull();
    expect(screen.queryByText('发起匿名化删除')).toBeNull();
    fireEvent.click(screen.getByText('申请导出我的数据'));
    await screen.findByText('待审批');
    expect(privacy.create).toHaveBeenCalledWith({ type: 'export' });
    expect(screen.queryByText(/^(批准|驳回|下载导出)$/)).toBeNull();
  });

  it.each([
    { label: '批准', action: 'approve', status: 'approved', result: '已批准' },
    { label: '驳回', action: 'reject', status: 'rejected', result: '已驳回' },
  ] as const)('管理员确认「$label」后刷新状态及可用操作', async ({ label, action, status, result }) => {
    const updated = { ...request, status };
    privacy[action].mockResolvedValue(updated);
    privacy.list.mockResolvedValueOnce(page(request)).mockResolvedValue(page(updated));
    mount(<PrivacyPage />);
    fireEvent.click(await screen.findByText(label));
    const confirm = await screen.findByRole('button', { name: 'OK' });
    expect(privacy[action]).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await screen.findByText(result);
    expect(privacy[action]).toHaveBeenCalledWith(request.id);
    expect(screen.queryByText('批准')).toBeNull();
    expect(Boolean(screen.queryByText('执行'))).toBe(status === 'approved');
  });

  it('在详情执行已批准的导出，重新读取快照并按主体和请求短 ID 下载', async () => {
    const approved = { ...request, status: 'approved', approvedByUserId: '7' } as const;
    const done = { ...approved, status: 'completed', completedAt: now } as const;
    const blob = new Blob(['{"entries":3}']);
    privacy.list.mockResolvedValueOnce(page(approved)).mockResolvedValue(page(done));
    privacy.get.mockResolvedValueOnce(approved).mockResolvedValue({ ...done, result: { entries: 3 } });
    privacy.execute.mockResolvedValue(done);
    privacy.download.mockResolvedValue(blob);
    mount(<PrivacyPage />);
    fireEvent.click(await screen.findByText('详情'));
    const drawer = within(await screen.findByRole('dialog'));
    fireEvent.click(drawer.getByText('执行'));
    await drawer.findByText(/"entries": 3/);
    expect(privacy.execute).toHaveBeenCalledWith(request.id);
    expect(privacy.get).toHaveBeenNthCalledWith(2, request.id);
    expect(drawer.queryByText('执行')).toBeNull();
    fireEvent.click(drawer.getByText('下载导出'));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(blob, 'privacy-export-42-abcd1234.json'));
    expect(privacy.download).toHaveBeenCalledWith(request.id);
  });

  it('匿名化删除提交目标、理由与确认串，刷新为待审批并展示审计保留提示', async () => {
    const erasure = { ...request, type: 'erasure', requestedByUserId: '7', reason: '注销' } as const;
    privacy.list.mockResolvedValueOnce(page()).mockResolvedValue(page(erasure));
    privacy.create.mockResolvedValue(erasure);
    privacy.get.mockResolvedValue(erasure);
    mount(<PrivacyPage />);
    fireEvent.click(screen.getByText('发起匿名化删除'));
    const modal = within(await screen.findByRole('dialog'));
    change(modal.getByLabelText('目标用户 ID'), '42');
    change(modal.getByLabelText('申请理由'), ' 注销 ');
    change(modal.getByLabelText('二次确认'), ' ERASE 42 ');
    fireEvent.click(modal.getByText('提交删除申请'));
    await screen.findByText('待审批');
    expect(privacy.create).toHaveBeenCalledWith({
      type: 'erasure', subjectUserId: '42', reason: '注销', confirm: 'ERASE 42',
    });
    fireEvent.click(screen.getByText('详情'));
    await screen.findByText(/审计记录保留为匿名主体/);
    expect(screen.getByText('注销')).toBeTruthy();
  });

  it('加载失败可重试，组合状态与类型过滤并查看失败原因', async () => {
    const failed = { ...request, type: 'erasure', status: 'failed', errorMessage: '受保全限制' } as const;
    privacy.list.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(page(request))
      .mockResolvedValueOnce(page()).mockResolvedValue(page(failed));
    privacy.get.mockResolvedValue(failed);
    mount(<PrivacyPage />);
    await screen.findByText('隐私请求加载失败');
    fireEvent.click(screen.getByText('重试'));
    await screen.findByText('待审批');
    const [status, type] = screen.getAllByRole('combobox');
    await choose(status, '失败');
    await screen.findByText('暂无隐私请求');
    await choose(type, '匿名化删除');
    fireEvent.click(await screen.findByText('详情'));
    expect(privacy.list).toHaveBeenLastCalledWith(
      { status: 'failed', type: 'erasure', page: 1, pageSize: 20 }, expect.any(AbortSignal),
    );
    await screen.findByText('受保全限制');
    expect(screen.queryByText('下载导出')).toBeNull();
  });
});

describe('数据保留', () => {
  beforeEach(() => {
    retention.listRetentionPolicies.mockResolvedValue([policy]);
    retention.listLegalHolds.mockResolvedValue([]);
  });

  it('加载重试后可取消编辑；拒绝非整数，保存有效天数和开关并保留容量上限', async () => {
    const updated = { ...policy, retentionDays: 60, enabled: false };
    retention.listRetentionPolicies.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([policy]).mockResolvedValue([updated]);
    retention.upsertRetentionPolicy.mockResolvedValue(updated);
    mount(<DataRetentionPanel />);
    await screen.findByText('加载数据保留配置失败');
    fireEvent.click(screen.getByText('重试'));
    fireEvent.click(await screen.findByText('编辑'));
    change(screen.getByRole('spinbutton'), '12');
    fireEvent.click(screen.getByText('取消'));
    expect(screen.getByText('30')).toBeTruthy();
    fireEvent.click(screen.getByText('编辑'));
    change(screen.getByRole('spinbutton'), '1.5');
    fireEvent.click(screen.getByText('保存'));
    expect(message.error).toHaveBeenCalledWith('保留天数须为 1 至 36500 的整数');
    expect(retention.upsertRetentionPolicy).not.toHaveBeenCalled();
    change(screen.getByRole('spinbutton'), '60');
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByText('保存'));
    await screen.findByText('60');
    expect(screen.getByText('已停用')).toBeTruthy();
    expect(retention.upsertRetentionPolicy).toHaveBeenCalledWith('audit_logs', {
      retentionDays: 60, enabled: false, maxBytes: '4096',
    });
  });

  it('保存失败时保留草稿，允许不重新输入直接重试', async () => {
    const updated = { ...policy, retentionDays: 45 };
    retention.listRetentionPolicies.mockResolvedValueOnce([policy]).mockResolvedValue([updated]);
    retention.upsertRetentionPolicy.mockRejectedValueOnce(new Error('策略冲突')).mockResolvedValue(updated);
    mount(<DataRetentionPanel />);
    fireEvent.click(await screen.findByText('编辑'));
    change(screen.getByRole('spinbutton'), '45');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存' })); });
    expect(message.error).toHaveBeenCalledWith('策略冲突');
    expect(screen.getByRole<HTMLInputElement>('spinbutton').value).toBe('45');
    expect(retention.listRetentionPolicies).toHaveBeenCalledTimes(1);
    // 错误提示早于 finally 中的状态提交；AntD 在 loading 时拦截点击但不设 disabled。
    const retry = await waitFor(() => {
      const button = screen.getByRole('button', { name: '保存' });
      expect(button.classList.contains('ant-btn-loading')).toBe(false);
      return button;
    });
    fireEvent.click(retry);
    expect(retention.upsertRetentionPolicy).toHaveBeenCalledTimes(2);
    expect(retention.upsertRetentionPolicy.mock.calls[1]).toEqual(retention.upsertRetentionPolicy.mock.calls[0]);
    await screen.findByRole('cell', { name: '45' });
  });

  it('创建法律保留单后清空表单，解除后撤下操作入口', async () => {
    const hold: LegalHold = {
      id: 'hold-5', subjectId: 'task-7', subjectType: 'task', reason: '争议调查', status: 'active',
      createdByUserId: '7', releasedAt: null, createdAt: now, updatedAt: now,
    };
    const released = { ...hold, status: 'released', releasedAt: now } as const;
    retention.listLegalHolds.mockResolvedValueOnce([]).mockResolvedValueOnce([hold]).mockResolvedValue([released]);
    retention.createLegalHold.mockResolvedValue(hold);
    retention.releaseLegalHold.mockResolvedValue(released);
    mount(<DataRetentionPanel />);
    await screen.findByText('审计日志');
    await choose(screen.getByRole('combobox'), '任务');
    change(screen.getByPlaceholderText('主体标识'), ' task-7 ');
    change(screen.getByPlaceholderText('保全事由'), ' 争议调查 ');
    fireEvent.click(screen.getByText('创建保留单'));
    await screen.findByText('生效中');
    expect(retention.createLegalHold).toHaveBeenCalledWith({ subjectType: 'task', subjectId: 'task-7', reason: '争议调查' });
    expect(screen.getByPlaceholderText<HTMLInputElement>('主体标识').value).toBe('');
    fireEvent.click(screen.getByText('解除'));
    expect(retention.releaseLegalHold).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: '确认解除' }));
    await screen.findByText('已解除');
    expect(retention.releaseLegalHold).toHaveBeenCalledWith(hold.id);
    expect(screen.queryByText('解除')).toBeNull();
  });

  it('解除法律保留需二次确认，取消后不发送请求', async () => {
    const hold: LegalHold = {
      id: 'hold-6', subjectId: 'task-8', subjectType: 'task', reason: '争议调查', status: 'active',
      createdByUserId: '7', releasedAt: null, createdAt: now, updatedAt: now,
    };
    retention.listLegalHolds.mockResolvedValue([hold]);
    mount(<DataRetentionPanel />);
    await screen.findByText('生效中');
    fireEvent.click(screen.getByText('解除'));
    await screen.findByRole('button', { name: '确认解除' });
    expect(retention.releaseLegalHold).not.toHaveBeenCalled();
    // R103-Q3：dangerPopconfirm 自带 ConfigProvider（默认 autoInsertSpace=true），
    // 两字中文按钮渲染为「取 消」；用 \s* 兼容，断言意图不变。
    fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '确认解除' })).toBeNull());
    expect(retention.releaseLegalHold).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('解除'));
    fireEvent.click(await screen.findByRole('button', { name: '确认解除' }));
    await waitFor(() => expect(retention.releaseLegalHold).toHaveBeenCalledWith(hold.id));
  });

  it('预演执行扫描不需要二次确认，直接发送预演请求', async () => {
    retention.runRetentionSweep.mockResolvedValue({
      dryRun: true, ranAt: now, totalDeleted: 17, totalSkippedByHold: 4,
      results: [{ dataClass: 'task_executions', deleted: 17, skippedByHold: 4,
        enabled: true, retentionDays: 30, cutoff: now }],
    });
    mount(<DataRetentionPanel />);
    await screen.findByText('审计日志');
    fireEvent.click(screen.getByText('执行扫描'));
    await waitFor(() => expect(retention.runRetentionSweep).toHaveBeenCalledWith(true));
    expect(screen.queryByRole('button', { name: '确认清理' })).toBeNull();
  });

  it('默认只预演并展示保全跳过数，取消预演后执行扫描才重新加载配置', async () => {
    retention.runRetentionSweep.mockImplementation(async (dryRun = false) => ({
      dryRun, ranAt: now, totalDeleted: dryRun ? 17 : 13, totalSkippedByHold: 4,
      results: [{ dataClass: 'task_executions', deleted: dryRun ? 17 : 13, skippedByHold: 4,
        enabled: true, retentionDays: 30, cutoff: now }],
    }));
    mount(<DataRetentionPanel />);
    await screen.findByText('审计日志');
    fireEvent.click(screen.getByText('执行扫描'));
    const row = await screen.findByRole('row', { name: /任务执行记录/ });
    expect(within(row).getByText('17')).toBeTruthy();
    expect(within(row).getByText('4')).toBeTruthy();
    expect(retention.runRetentionSweep).toHaveBeenCalledWith(true);
    expect(retention.listRetentionPolicies).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.queryByText(/预演只统计/)).toBeNull();
    fireEvent.click(screen.getByText('执行扫描'));
    // 真实清理必须二次确认，确认文案说明不可逆；未确认前不发请求。
    expect(await screen.findByText(/不可逆/)).toBeTruthy();
    expect(retention.runRetentionSweep).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '确认清理' }));
    await screen.findByRole('cell', { name: '13' });
    expect(retention.runRetentionSweep).toHaveBeenLastCalledWith(false);
    expect(retention.listRetentionPolicies).toHaveBeenCalledTimes(2);
    expect(retention.listLegalHolds).toHaveBeenCalledTimes(2);
  });
});
