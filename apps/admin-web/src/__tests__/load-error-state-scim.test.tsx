/**
 * SCIM 面板：首次加载失败时不得保留「暂无 SCIM 令牌」空态与接入指引，
 * 必须在主内容区渲染页内错误占位（加载失败文案 + 重试按钮）；点击重试重新请求
 * 并恢复列表 / 空态。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import * as api from '../api/scim';
import ScimPanel from '../pages/scim/ScimPanel';
import type { ScimSyncStatus, ScimTokenView } from '../pages/scim/types';

vi.mock('../api/scim', () => ({
  listScimTokens: vi.fn(),
  getScimSyncStatus: vi.fn(),
  createScimToken: vi.fn(),
  revokeScimToken: vi.fn(),
}));
vi.mock('../utils/clipboard', () => ({ copyText: vi.fn() }));
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), error: vi.fn() } }));

const timestamp = '2026-01-02T12:00:00Z';
const tokenRow: ScimTokenView = {
  id: 'tok-1',
  name: '企业目录',
  prefix: 'demo_tok',
  enabled: true,
  createdByUserId: 'fixture',
  lastUsedAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const statusFixture: ScimSyncStatus = {
  users: { total: 47, active: 31, externalBound: 19 },
  groups: { total: 12 },
  tokens: { total: 1, enabled: 1, lastUsedAt: timestamp },
  basePath: '/fixture/scim/v2',
  authenticationScheme: 'Fixture Bearer',
};

function renderPanel() {
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <ScimPanel />
    </ConfigProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  act(() => {
    i18n.changeLanguage('zh');
  });
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  }
  vi.mocked(api.getScimSyncStatus).mockResolvedValue(statusFixture);
  vi.mocked(api.listScimTokens).mockResolvedValue([tokenRow]);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('ScimPanel 加载失败错误态', () => {
  it('加载失败 → 渲染错误占位与重试，不显示空态/表格/指引；重试成功后恢复列表并清掉错误态', async () => {
    vi.mocked(api.listScimTokens)
      .mockRejectedValueOnce(new Error('Request failed with status code 500'))
      .mockResolvedValueOnce([tokenRow]);

    renderPanel();

    const alert = await screen.findByTestId('state-error');
    expect(alert.textContent).toContain('加载失败');
    expect(alert.textContent).toContain('500');
    const retry = within(alert).getByRole('button', { name: /重\s*试/ });
    expect(retry).toBeTruthy();
    // 错误态替代表格与指引：不能把读取失败伪装成「暂无 SCIM 令牌」
    expect(screen.queryByText('暂无 SCIM 令牌')).toBeNull();
    expect(screen.queryByText('接入指引')).toBeNull();
    expect(document.querySelector('.ant-table')).toBeNull();

    fireEvent.click(retry);

    expect(await screen.findByText(tokenRow.name)).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
    expect(document.querySelector('.ant-table')).toBeTruthy();
    expect(screen.getByText('接入指引')).toBeTruthy();
    await waitFor(() => expect(api.listScimTokens).toHaveBeenCalledTimes(2));
    expect(api.getScimSyncStatus).toHaveBeenCalledTimes(2);
  });

  it('加载失败后重试成功为空列表 → 恢复「暂无 SCIM 令牌」空态且错误态消失', async () => {
    vi.mocked(api.listScimTokens)
      .mockRejectedValueOnce(new Error('500 Internal Server Error'))
      .mockResolvedValueOnce([]);

    renderPanel();

    const alert = await screen.findByTestId('state-error');
    expect(screen.queryByText('暂无 SCIM 令牌')).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: /重\s*试/ }));

    expect(await screen.findByText('暂无 SCIM 令牌')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
    expect(document.querySelector('.ant-table')).toBeTruthy();
  });
});
