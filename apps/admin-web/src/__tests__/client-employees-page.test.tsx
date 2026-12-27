import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../api/client';
import type { NodeItem } from '../api/nodes';
import { setLanguage } from '../i18n';
import ClientEmployeesPage from '../pages/ClientEmployeesPage';
import { shellMenuRoutes } from '../routes/route-registry';
import { useAuthStore } from '../store/auth';

vi.mock('../api/client', () => ({ client: { get: vi.fn() } }));

const mockGet = vi.mocked(client.get);
const admin = { id: 1, username: 'operator', role: 'admin' };
const account = { id: 2, username: 'member', role: 'user' };

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function fixture(id: string, overrides: Partial<NodeItem> = {}): NodeItem {
  return {
    id,
    deviceFingerprint: `desk-private-${id}`,
    status: 'online',
    ownerUserId: account.id,
    capabilityProfile: 'personal',
    assetOwnership: 'personal',
    resourceLimits: {},
    approvedCommands: [],
    declaredCommands: [],
    pendingCommands: [],
    clientVersion: '1.4.0',
    lastHeartbeatAt: '2026-12-09T06:00:00.000Z',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-09T06:00:00.000Z',
    ...overrides,
  };
}

function renderPage() {
  return render(<MemoryRouter><ClientEmployeesPage /></MemoryRouter>);
}

beforeEach(async () => {
  await setLanguage('zh');
  mockGet.mockReset();
  useAuthStore.setState({ user: account });
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().logout();
  vi.restoreAllMocks();
});

describe('客户端员工页', () => {
  it('管理员查看全部 personal 节点，状态区分停止派发，仅显示指纹尾段', async () => {
    useAuthStore.setState({ user: admin });
    mockGet.mockResolvedValue([
      fixture('10000000', { ownerUserId: admin.id }),
      fixture('20000000', { status: 'orphaned' }),
      fixture('30000000', { status: 'revoked', deviceFingerprint: 'short-id', ownerUserId: undefined }),
      fixture('40000000', { capabilityProfile: 'shared', assetOwnership: 'corporate' }),
    ]);

    const { container } = renderPage();
    const rows = await screen.findAllByTestId('client-employee-device');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText('10000000')).toBeTruthy();
    expect(within(rows[0]!).getByText(admin.username)).toBeTruthy();
    expect(within(rows[0]!).getByText('在线')).toBeTruthy();
    expect(within(rows[1]!).getByText('用户 #2')).toBeTruthy();
    expect(within(rows[1]!).getByText('待回收 · 不可派发')).toBeTruthy();
    expect(within(rows[2]!).getByText('已吊销 · 不可派发')).toBeTruthy();
    expect(container.innerHTML).not.toContain('desk-private-');
    expect(container.innerHTML).not.toContain('short-id');
    expect(screen.queryByText('40000000')).toBeNull();
    expect(screen.getByRole('link', { name: '打开工作台' }).getAttribute('href')).toBe('/workbench');
    expect(mockGet).toHaveBeenCalledExactlyOnceWith('/nodes', { signal: expect.any(AbortSignal), skipGlobalToast: true });
  });

  it('普通用户只读 /nodes/mine，始终裁剪到已知本人，页面在两种角色的导航可达', async () => {
    mockGet.mockResolvedValue([
      fixture('10000000', { status: 'offline' }),
      fixture('20000000', { ownerUserId: admin.id }),
    ]);

    renderPage();
    const rows = await screen.findAllByTestId('client-employee-device');
    expect(rows).toHaveLength(1);
    expect(within(rows[0]!).getByText(account.username)).toBeTruthy();
    expect(within(rows[0]!).getByText('离线')).toBeTruthy();
    expect(mockGet).toHaveBeenCalledExactlyOnceWith('/nodes/mine', { signal: expect.any(AbortSignal), skipGlobalToast: true });
    expect(shellMenuRoutes(false).map((route) => route.path)).toContain('/client-employees');
    expect(shellMenuRoutes(true).map((route) => route.path)).toContain('/client-employees');
  });

  it('账户或角色切换立即清空旧行并忽略迟到的管理员响应', async () => {
    useAuthStore.setState({ user: admin });
    let resolveAdmin: (rows: NodeItem[]) => void = () => {};
    mockGet
      .mockImplementation((path) => Promise.resolve(path === '/nodes/mine' ? [fixture('20000000')] : []))
      .mockResolvedValueOnce([fixture('10000000', { ownerUserId: admin.id })])
      .mockImplementationOnce(() => new Promise((resolve) => { resolveAdmin = resolve; }));

    renderPage();
    await screen.findByText('10000000');
    fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ }));
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    const oldSignal = mockGet.mock.calls[1]?.[1]?.signal;

    await act(async () => { useAuthStore.setState({ user: account }); });
    await screen.findByText('20000000');
    expect(oldSignal?.aborted).toBe(true);
    expect(screen.queryByText('10000000')).toBeNull();

    await act(async () => { resolveAdmin([fixture('30000000', { ownerUserId: admin.id })]); });
    expect(screen.queryByText('30000000')).toBeNull();
    expect(screen.getAllByTestId('client-employee-device')).toHaveLength(1);
  });

  it('请求失败展示可重试错误，响应原文不进入页面，空态包含登记指引', async () => {
    mockGet.mockRejectedValueOnce(new Error('desk-private-error')).mockResolvedValueOnce([]);
    const { container } = renderPage();

    const error = await screen.findByRole('alert');
    expect(error.textContent).toContain('客户端设备加载失败');
    expect(container.innerHTML).not.toContain('desk-private-error');
    fireEvent.click(within(error).getByRole('button', { name: /重\s*试/ }));

    await screen.findByText('使用此账号登录桌面端后，设备会自动登记。');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('窄屏用卡片渲染同样的脱敏字段', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query === '(max-width: 768px)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    mockGet.mockResolvedValue([fixture('10000000')]);

    const { container } = renderPage();
    const card = await screen.findByTestId('client-employee-device');
    expect(card.tagName).toBe('DIV');
    expect(within(card).getByText('10000000')).toBeTruthy();
    expect(within(card).getByText('最近心跳')).toBeTruthy();
    expect(within(card).getByText('1.4.0')).toBeTruthy();
    expect(container.innerHTML).not.toContain('desk-private-');
  });
});
