import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../api/scim';
import ScimPanel from '../pages/scim/ScimPanel';
import type { ScimTokenView } from '../pages/scim/types';
import { copyText } from '../utils/clipboard';
import { message } from '../utils/toast';

vi.mock('../api/scim', () => ({
  listScimTokens: vi.fn(), getScimSyncStatus: vi.fn(),
  createScimToken: vi.fn(), revokeScimToken: vi.fn(),
}));
vi.mock('../utils/clipboard', () => ({ copyText: vi.fn() }));
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), error: vi.fn() } }));

const timestamp = '2026-01-02T12:00:00Z';
const original: ScimTokenView = {
  id: 'old', name: '测试目录', prefix: 'demo_old', enabled: true,
  createdByUserId: 'fixture', lastUsedAt: timestamp, createdAt: timestamp, updatedAt: timestamp,
};
const secret = 'demo_new_not_a_real_token';

function renderPanel() {
  // jsdom 不触发 CSS 退场动画结束事件，关闭动画以验证真正的弹窗关闭状态。
  render(<ConfigProvider theme={{ token: { motion: false } }}><ScimPanel /></ConfigProvider>);
}

beforeEach(() => {
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  }
  // 列表只返回视图，明文只随创建响应返回。写入后的变化必须通过面板重新加载才可见。
  let tokens = [original];
  vi.mocked(api.listScimTokens).mockImplementation(async () => tokens);
  vi.mocked(api.getScimSyncStatus).mockImplementation(async () => ({
    users: { total: 47, active: 31, externalBound: 19 }, groups: { total: 12 },
    tokens: {
      total: tokens.length, enabled: tokens.filter((row) => row.enabled).length,
      lastUsedAt: timestamp,
    },
    basePath: '/fixture/scim/v2', authenticationScheme: 'Fixture Bearer',
  }));
  vi.mocked(api.createScimToken).mockImplementation(async ({ name }) => {
    const row = { ...original, id: 'new', name, prefix: 'demo_new', lastUsedAt: null };
    tokens = [...tokens, row];
    return { ...row, token: secret };
  });
  vi.mocked(api.revokeScimToken).mockImplementation(async (id) => {
    const row = tokens.find((item) => item.id === id);
    if (!row) throw new Error('未知测试令牌');
    const revoked = { ...row, enabled: false };
    tokens = tokens.map((item) => item.id === id ? revoked : item);
    return revoked;
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('ScimPanel · 目录同步与令牌操作', () => {
  it('状态加载失败可原位重试；手动刷新同步更新状态和列表', async () => {
    vi.mocked(api.getScimSyncStatus).mockRejectedValueOnce(new Error('测试目录离线'));
    renderPanel();
    const alert = await screen.findByTestId('state-error');
    expect(alert.textContent).toContain('测试目录离线');
    expect(screen.queryByText(original.name)).toBeNull();
    fireEvent.click(within(alert).getByRole('button', { name: /重\s*试/ }));

    expect(await screen.findByText(original.name)).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
    expect(screen.getByText(`${window.location.origin}/fixture/scim/v2`)).toBeTruthy();
    expect(screen.getByText('Fixture Bearer')).toBeTruthy();
    expect(screen.getByText('47')).toBeTruthy();

    vi.mocked(api.listScimTokens).mockResolvedValueOnce([]);
    vi.mocked(api.getScimSyncStatus).mockResolvedValueOnce({
      users: { total: 52, active: 38, externalBound: 21 }, groups: { total: 14 },
      tokens: { total: 0, enabled: 0, lastUsedAt: null },
      basePath: '/fixture/scim/v2', authenticationScheme: 'Fixture Bearer',
    });
    fireEvent.click(screen.getByText('刷新状态'));
    expect(await screen.findByText('暂无 SCIM 令牌')).toBeTruthy();
    expect(screen.getByText('52')).toBeTruthy();
    expect(screen.getByText('尚未使用')).toBeTruthy();
    expect(screen.queryByText(original.name)).toBeNull();
  });

  it('拒绝空白名称，去除首尾空格后生成；复制失败可重试，关闭后不再显示明文', async () => {
    renderPanel();
    await screen.findByText(original.name);
    fireEvent.click(screen.getByTestId('scim-token-rotate-old'));
    fireEvent.click(await screen.findByRole('button', { name: /取\s*消/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByTestId('scim-token-create'));
    const input = await screen.findByTestId<HTMLInputElement>('scim-token-name-input');
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(screen.getByText('确认生成'));
    expect(await screen.findByText('请输入令牌名称')).toBeTruthy();
    expect(api.createScimToken).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '  合成目录  ' } });
    fireEvent.click(screen.getByText('确认生成'));
    const output = await screen.findByTestId<HTMLTextAreaElement>('scim-token-secret');
    expect(output.readOnly).toBe(true);
    expect(output.value).toBe(secret);
    expect(api.createScimToken).toHaveBeenCalledWith({ name: '合成目录' });
    expect(api.revokeScimToken).not.toHaveBeenCalled();
    expect(message.success).toHaveBeenCalledWith('令牌已生成');
    expect(await screen.findByText('合成目录')).toBeTruthy();

    vi.mocked(copyText).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    fireEvent.click(screen.getByText('复制令牌'));
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('clipboard copy failed'));
    fireEvent.click(screen.getByText('复制令牌'));
    await waitFor(() => expect(message.success).toHaveBeenCalledWith('令牌已复制到剪贴板'));
    expect(copyText).toHaveBeenLastCalledWith(secret);
    fireEvent.click(screen.getByText('我已保存'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('demo_new')).toBeTruthy();
  });

  it('轮换预填原名称；创建失败保留输入且不吊销，重试时先创建再吊销旧令牌', async () => {
    vi.mocked(api.createScimToken).mockRejectedValueOnce(new Error('测试目录写入失败'));
    renderPanel();
    fireEvent.click(await screen.findByTestId('scim-token-rotate-old'));
    const input = await screen.findByTestId<HTMLInputElement>('scim-token-name-input');
    expect(input.value).toBe(original.name);
    fireEvent.change(input, { target: { value: '轮换目录' } });
    fireEvent.click(screen.getByText('确认轮换'));
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('测试目录写入失败'));
    expect(api.revokeScimToken).not.toHaveBeenCalled();
    expect(screen.queryByTestId('scim-token-secret')).toBeNull();
    expect(screen.getByDisplayValue('轮换目录')).toBe(input);

    fireEvent.click(screen.getByText('确认轮换'));
    expect(await screen.findByText('已吊销')).toBeTruthy();
    expect(api.createScimToken).toHaveBeenLastCalledWith({ name: '轮换目录' });
    expect(api.revokeScimToken).toHaveBeenCalledExactlyOnceWith(original.id);
    expect(vi.mocked(api.createScimToken).mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(api.revokeScimToken).mock.invocationCallOrder[0],
    );
    expect(message.success).toHaveBeenCalledWith('令牌已轮换，请保存新令牌');
    expect(screen.queryByTestId('scim-token-rotate-old')).toBeNull();
    expect(screen.getByTestId('scim-token-rotate-new')).toBeTruthy();
    expect(screen.getByTestId<HTMLTextAreaElement>('scim-token-secret').value).toBe(secret);
    fireEvent.click(screen.getByRole('button', { name: /close|关闭/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('确认后才吊销，失败解除操作锁，重试成功后移除行内操作', async () => {
    vi.mocked(api.revokeScimToken).mockRejectedValueOnce(new Error('测试吊销失败'));
    renderPanel();
    const trigger = await screen.findByTestId<HTMLButtonElement>('scim-token-revoke-old');
    async function confirmRevoke(previousAttempts: number) {
      fireEvent.click(trigger);
      await screen.findByText(/确认吊销该令牌/);
      expect(api.revokeScimToken).toHaveBeenCalledTimes(previousAttempts);
      const buttons = screen.getAllByRole('button', { name: /^吊\s*销$/ });
      const [confirm] = buttons.filter((button) => button !== trigger);
      await act(async () => { fireEvent.click(confirm); });
    }
    await confirmRevoke(0);
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('测试吊销失败'));
    await waitFor(() => expect(trigger.disabled).toBe(false));
    expect(screen.getByText('已启用')).toBeTruthy();
    await confirmRevoke(1);
    expect(await screen.findByText('已吊销')).toBeTruthy();
    expect(api.revokeScimToken).toHaveBeenCalledTimes(2);
    expect(api.revokeScimToken).toHaveBeenLastCalledWith(original.id);
    expect(message.success).toHaveBeenCalledWith('令牌已吊销');
    expect(screen.queryByTestId('scim-token-revoke-old')).toBeNull();
    expect(screen.queryByTestId('scim-token-rotate-old')).toBeNull();
  });
});
