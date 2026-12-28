import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as policies from '../api/executorNetworkPolicies';
import ExecutorNetworkPoliciesPanel from '../pages/executor-network-policies/ExecutorNetworkPoliciesPanel';
import type { ExecutorNetworkPolicyView } from '../pages/executor-network-policies/types';
import { message } from '../utils/toast';

vi.mock('../api/executorNetworkPolicies', () => ({
  listExecutorNetworkPolicies: vi.fn(),
  getEffectiveExecutorNetworkPolicy: vi.fn(),
  upsertGlobalExecutorNetworkPolicy: vi.fn(),
  upsertExecutorNetworkPolicy: vi.fn(),
  deleteExecutorNetworkPolicy: vi.fn(),
}));
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), error: vi.fn() } }));

const api = vi.mocked(policies);
const globalRow = {
  id: 'baseline', scope: 'global', executorId: null,
  proxyUrl: 'https://global.example.test', noProxy: null,
  caCert: '***REDACTED***', caCertConfigured: true,
  allowHosts: ['docs.example.test'], denyPrivateNetwork: true, enabled: false,
  updatedBy: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
} satisfies ExecutorNetworkPolicyView;
const override = {
  ...globalRow, id: 'override', scope: 'executor', executorId: 'worker-a',
  enabled: true, proxyUrl: 'https://worker.example.test', caCert: null, caCertConfigured: false,
  allowHosts: ['api.example.test'],
} satisfies ExecutorNetworkPolicyView;

function mountPanel() {
  return render(
    <ConfigProvider theme={{ token: { motion: false } }} button={{ autoInsertSpace: false }}>
      <ExecutorNetworkPoliciesPanel />
    </ConfigProvider>,
  );
}

function change(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

async function clickButton(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});
afterAll(() => { vi.unstubAllGlobals(); });

beforeEach(() => {
  vi.resetAllMocks();
  api.listExecutorNetworkPolicies.mockResolvedValue({ items: [globalRow] });
  api.getEffectiveExecutorNetworkPolicy.mockResolvedValue({ ...globalRow, source: 'global', processEnv: {} });
});

describe('执行器出网策略面板', () => {
  it('列表失败可重试，手动刷新后无策略可预览系统默认值', async () => {
    api.listExecutorNetworkPolicies.mockRejectedValueOnce(new Error('策略列表暂不可用'));
    const { unmount } = mountPanel();
    const signal = api.listExecutorNetworkPolicies.mock.calls[0][0];
    expect(await screen.findByText('策略列表暂不可用')).toBeTruthy();
    fireEvent.click(screen.getByText('重试'));
    await screen.findByDisplayValue(globalRow.proxyUrl);
    expect(screen.queryByText('策略列表暂不可用')).toBeNull();
    expect(screen.getByText(/已配置 CA 证书/)).toBeTruthy();
    expect(screen.queryByDisplayValue(globalRow.caCert)).toBeNull();

    api.listExecutorNetworkPolicies.mockResolvedValueOnce({ items: [] });
    fireEvent.click(screen.getAllByText('刷新')[0]);
    expect(await screen.findByText(/尚未保存全局策略/)).toBeTruthy();
    expect(screen.getByText('暂无执行器覆写策略')).toBeTruthy();
    api.getEffectiveExecutorNetworkPolicy.mockResolvedValueOnce({
      ...globalRow, source: 'default', proxyUrl: null, caCert: null, caCertConfigured: false,
      allowHosts: [], processEnv: {},
    });
    await clickButton('刷新');
    expect(await screen.findByText('系统默认（未配置）')).toBeTruthy();
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
  });

  it('代理地址无效时只显示表单校验提示，不发起保存', async () => {
    mountPanel();
    change(await screen.findByDisplayValue(globalRow.proxyUrl), 'missing-protocol');
    fireEvent.click(screen.getByText('保存全局策略'));
    await screen.findByText(/代理地址必须是合法的/);
    expect(api.upsertGlobalExecutorNetworkPolicy).not.toHaveBeenCalled();
    expect(message.error).not.toHaveBeenCalled();
  });

  it('全局保存失败保留草稿，重试成功后回读列表和预览', async () => {
    const saved = { ...globalRow, proxyUrl: 'https://new.example.test' };
    api.upsertGlobalExecutorNetworkPolicy.mockRejectedValueOnce(new Error('全局保存失败'))
      .mockResolvedValue(saved);
    const { unmount } = mountPanel();
    const proxy = await screen.findByDisplayValue(globalRow.proxyUrl);
    change(proxy, `  ${saved.proxyUrl}  `);
    await clickButton('保存全局策略');
    expect(message.error).toHaveBeenCalledWith('全局保存失败');
    expect(proxy).toHaveProperty('value', `  ${saved.proxyUrl}  `);
    expect(api.getEffectiveExecutorNetworkPolicy).not.toHaveBeenCalled();
    expect(message.success).not.toHaveBeenCalled();

    api.listExecutorNetworkPolicies.mockResolvedValueOnce({ items: [saved] });
    api.getEffectiveExecutorNetworkPolicy.mockResolvedValueOnce({ ...saved, source: 'global', processEnv: {} });
    await clickButton('保存全局策略');
    expect(screen.getByText('全局策略')).toBeTruthy();
    expect(api.upsertGlobalExecutorNetworkPolicy).toHaveBeenLastCalledWith({
      proxyUrl: saved.proxyUrl, noProxy: null, allowHosts: ['docs.example.test'],
      denyPrivateNetwork: true, enabled: false,
    });
    expect(message.success).toHaveBeenCalledWith('保存成功');
    expect(api.getEffectiveExecutorNetworkPolicy).toHaveBeenCalledWith(undefined);
    expect(proxy).toHaveProperty('value', saved.proxyUrl);
    expect(screen.getByText(saved.proxyUrl)).toBeTruthy();
    expect(screen.getByText('策略未启用，不注入任何环境变量')).toBeTruthy();
    unmount();
  });

  it('新增覆写要求非空标识，沿用全局开关且继承字段不随请求发送', async () => {
    const created = { ...override, proxyUrl: null, allowHosts: [], enabled: false };
    api.upsertExecutorNetworkPolicy.mockResolvedValue(created);
    mountPanel();
    await screen.findByDisplayValue(globalRow.proxyUrl);
    fireEvent.click(screen.getByText('新增覆写'));
    const drawer = within(await screen.findByRole('dialog'));
    const id = drawer.getByPlaceholderText('输入执行器地址或 ID');
    change(id, '   ');
    fireEvent.click(drawer.getByText('保存'));
    expect(message.error).toHaveBeenCalledWith('请输入执行器标识');
    expect(api.upsertExecutorNetworkPolicy).not.toHaveBeenCalled();

    change(id, '  worker-a  ');
    api.listExecutorNetworkPolicies.mockResolvedValueOnce({ items: [globalRow, created] });
    fireEvent.click(drawer.getByText('保存'));
    await screen.findByText('worker-a');
    expect(api.upsertExecutorNetworkPolicy).toHaveBeenCalledWith('worker-a', {
      denyPrivateNetwork: true, enabled: false,
    });
    expect(screen.getByText('停用')).toBeTruthy();
    expect(screen.getByText('显式清空（不继承）')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('全局策略')).toBeTruthy();
  });

  it('编辑已有覆写锁定标识，写入失败保留输入，取消后表格仍显示原值', async () => {
    api.listExecutorNetworkPolicies.mockResolvedValue({ items: [globalRow, override] });
    api.upsertExecutorNetworkPolicy.mockRejectedValueOnce(new Error('覆写保存失败'));
    mountPanel();
    fireEvent.click(await screen.findByTestId('override-edit-worker-a'));
    const drawer = within(await screen.findByRole('dialog'));
    expect(drawer.getByDisplayValue('worker-a').hasAttribute('disabled')).toBe(true);
    const proxy = drawer.getByDisplayValue(override.proxyUrl);
    const draft = 'https://draft.example.test';
    change(proxy, draft);
    fireEvent.click(drawer.getByText('保存'));
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('覆写保存失败'));
    expect(api.upsertExecutorNetworkPolicy).toHaveBeenCalledWith('worker-a', {
      proxyUrl: draft, noProxy: null, caCert: null, allowHosts: ['api.example.test'],
      enabled: true, denyPrivateNetwork: true,
    });
    expect(drawer.getByDisplayValue(draft)).toBe(proxy);
    fireEvent.click(drawer.getByText('取消'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(override.proxyUrl)).toBeTruthy();
    fireEvent.click(screen.getByText('新增覆写'));
    const fresh = within(await screen.findByRole('dialog'));
    expect(fresh.getByPlaceholderText('输入执行器地址或 ID')).toHaveProperty('value', '');
    expect(fresh.queryByDisplayValue(draft)).toBeNull();
    fireEvent.click(fresh.getByRole('button', { name: /close/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.listExecutorNetworkPolicies).toHaveBeenCalledTimes(1);
  });

  it('预览失败可刷新；确认删除覆写后按相同标识重新查询生效策略', async () => {
    api.listExecutorNetworkPolicies.mockResolvedValueOnce({ items: [globalRow, override] });
    api.getEffectiveExecutorNetworkPolicy.mockRejectedValueOnce(new Error('预览暂不可用'))
      .mockResolvedValueOnce({ ...override, source: 'executor', processEnv: { HTTPS_PROXY: override.proxyUrl } });
    api.deleteExecutorNetworkPolicy.mockResolvedValue({ ok: true });
    mountPanel();
    await screen.findByText('worker-a');
    change(screen.getByPlaceholderText('不填则预览全局生效策略'), '  worker-a ');
    await clickButton('刷新');
    await screen.findByText('预览暂不可用');
    await clickButton('刷新');
    await screen.findByText('执行器覆写');
    expect(screen.queryByText('预览暂不可用')).toBeNull();
    expect(screen.getByText(/HTTPS_PROXY/).textContent).toContain(override.proxyUrl);
    expect(api.getEffectiveExecutorNetworkPolicy).toHaveBeenNthCalledWith(2, 'worker-a');

    fireEvent.click(screen.getByText('删除'));
    await screen.findByText(/确认删除该执行器的覆写策略/);
    expect(api.deleteExecutorNetworkPolicy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('OK'));
    await screen.findByText('暂无执行器覆写策略');
    expect(api.deleteExecutorNetworkPolicy).toHaveBeenCalledWith('worker-a');
    expect(api.getEffectiveExecutorNetworkPolicy).toHaveBeenNthCalledWith(3, 'worker-a');
    expect(await screen.findByText('全局策略')).toBeTruthy();
    expect(screen.queryByText(/HTTPS_PROXY/)).toBeNull();
  });

  it('删除失败时提示原因，不清空覆写行或刷新预览', async () => {
    api.listExecutorNetworkPolicies.mockResolvedValue({ items: [override] });
    api.deleteExecutorNetworkPolicy.mockRejectedValueOnce(new Error('删除失败'));
    mountPanel();
    fireEvent.click(await screen.findByText('删除'));
    fireEvent.click(await screen.findByText('OK'));
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('删除失败'));
    expect(screen.getByText('worker-a')).toBeTruthy();
    expect(api.listExecutorNetworkPolicies).toHaveBeenCalledTimes(1);
    expect(api.getEffectiveExecutorNetworkPolicy).not.toHaveBeenCalled();
    expect(message.success).not.toHaveBeenCalled();
  });
});
