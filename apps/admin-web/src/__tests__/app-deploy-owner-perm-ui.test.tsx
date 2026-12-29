/**
 * 设备属主部署写面权限回归（后端 @Roles(USER,ADMIN) + ExecutorOwnershipGuard）：
 *  - 属主 USER 对自己绑定设备的部署行可升级/停止/删除/重新部署，可新建部署；
 *  - 非属主 USER 仍禁用并给出「仅该执行器绑定用户或管理员」提示；
 *  - 无绑定设备的 USER 新建部署禁用且提示绑定执行器/联系管理员；
 *  - upgrade-all 仍仅 ADMIN；
 *  - 审批文案不再谎称「需另一位管理员」，待审批 Alert 给出审批人与入口指引。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AppDeploymentPage from '../pages/AppDeploymentPage';
import ApplicationListPage from '../pages/ApplicationListPage';
import { deploymentsApi, applicationsApi } from '../api/applications';
import { executorsApi } from '../api/executors';
import { useAuthStore } from '../store/auth';
import zh from '../locales/zh';
import en from '../locales/en';

vi.mock('../api/applications', () => ({
  applicationsApi: { list: vi.fn(), upgradeAll: vi.fn() },
  deploymentsApi: {
    list: vi.fn(),
    stats: vi.fn(),
    deploy: vi.fn(),
    apply: vi.fn(),
    stop: vi.fn(),
    upgrade: vi.fn(),
    remove: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    cancel: vi.fn(),
  },
  mutexGroupsApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn(), picker: vi.fn(), mine: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const dep = (overrides: Record<string, unknown> = {}) => ({
  id: 'dep-1',
  applicationId: 'app-1',
  executorId: 'exec-owned',
  executorAddress: '10.0.0.1:3001',
  status: 'running',
  runMode: 'daemon',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

const mockList = (rows: ReturnType<typeof dep>[], total = rows.length) => {
  vi.mocked(deploymentsApi.list).mockReset().mockResolvedValue({ data: rows, total } as never);
};

const btn = (label: string) => {
  const el = screen.getAllByText(label).map((n) => n.closest('button')).find(Boolean);
  if (!el) throw new Error(`button not found: ${label}`);
  return el as HTMLButtonElement;
};

const pageBtn = (label: string) => {
  const el = screen
    .getAllByText(label)
    .map((n) => n.closest('button'))
    .find((b) => b && !b.closest('.ant-modal'));
  if (!el) throw new Error(`page button not found: ${label}`);
  return el as HTMLButtonElement;
};

/** 悬停取 AntD Tooltip 文案（Tooltip 默认不把 title 挂在 DOM 上）。 */
const hoverTooltip = async (target: HTMLElement) => {
  fireEvent.mouseLeave(target);
  fireEvent.mouseOver(target);
  const visible = () => document.querySelector('.ant-tooltip:not(.ant-tooltip-hidden)')?.textContent;
  await waitFor(() => expect(visible()).toBeTruthy());
  return visible() ?? '';
};

beforeEach(() => {
  vi.mocked(executorsApi.picker).mockReset().mockResolvedValue({
    items: [
      { id: 'exec-owned', appName: 'my-box', address: '10.0.0.1:3001', status: 'online' },
      { id: 'exec-other', appName: 'other-box', address: '10.0.0.2:3001', status: 'online' },
    ],
    total: 2,
    truncated: false,
    limit: 2000,
  } as never);
  vi.mocked(executorsApi.mine).mockReset().mockResolvedValue([] as never);
  vi.mocked(deploymentsApi.upgrade).mockReset().mockResolvedValue({} as never);
  vi.mocked(deploymentsApi.stop).mockReset().mockResolvedValue({} as never);
  vi.mocked(deploymentsApi.remove).mockReset().mockResolvedValue({} as never);
  vi.mocked(deploymentsApi.deploy).mockReset().mockResolvedValue({} as never);
  vi.mocked(applicationsApi.upgradeAll).mockReset().mockResolvedValue({ ok: true } as never);
  useAuthStore.setState({ user: { id: 3, username: 'dev', role: 'user' } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('设备属主部署写面按钮权限', () => {
  it('属主 USER：绑定设备行上升级/停止可用，终态行删除与重新部署可用', async () => {
    vi.mocked(executorsApi.mine).mockResolvedValue([{ id: 'exec-owned' }] as never);
    mockList([
      dep({ id: 'dep-run', status: 'running', executorId: 'exec-owned' }),
      dep({ id: 'dep-fail', status: 'failed', executorId: 'exec-owned' }),
    ]);
    render(<AppDeploymentPage applicationId="app-1" />);

    await waitFor(() => expect(vi.mocked(executorsApi.mine)).toHaveBeenCalled());
    await screen.findByText('升级');
    expect(btn('升级').disabled).toBe(false);
    expect(btn('停止').disabled).toBe(false);
    expect(btn('删除').disabled).toBe(false);
    expect(btn('重新部署').disabled).toBe(false);
    expect(btn('升级所有').disabled).toBe(true);

    // 点击升级能真正触发后端允许的请求
    fireEvent.click(btn('升级'));
    await waitFor(() => expect(document.querySelector('.ant-popconfirm')).toBeTruthy());
    const okBtn = await waitFor(() => {
      const found = [...document.querySelectorAll('.ant-popconfirm button')]
        .find((b) => /升\s*级/.test(b.textContent ?? ''));
      expect(found).toBeTruthy();
      return found!;
    });
    fireEvent.click(okBtn);
    await waitFor(() => expect(deploymentsApi.upgrade).toHaveBeenCalledWith('dep-run'));
  });

  it('非属主 USER：绑定他人设备的行全部禁用，tooltip 指明执行器绑定用户或管理员', async () => {
    vi.mocked(executorsApi.mine).mockResolvedValue([{ id: 'exec-owned' }] as never);
    mockList([
      dep({ id: 'dep-run', status: 'running', executorId: 'exec-other' }),
      dep({ id: 'dep-fail', status: 'failed', executorId: 'exec-other' }),
    ]);
    render(<AppDeploymentPage applicationId="app-1" />);

    await waitFor(() => expect(vi.mocked(executorsApi.mine)).toHaveBeenCalled());
    await screen.findByText('升级');
    expect(btn('升级').disabled).toBe(true);
    expect(btn('停止').disabled).toBe(true);
    expect(btn('删除').disabled).toBe(true);
    expect(btn('重新部署').disabled).toBe(true);

    expect(await hoverTooltip(btn('升级'))).toContain('仅该执行器绑定用户或管理员');
    expect(await hoverTooltip(btn('停止'))).toContain('仅该执行器绑定用户或管理员');
    expect(await hoverTooltip(btn('删除'))).toContain('仅该执行器绑定用户或管理员');
    expect(await hoverTooltip(btn('重新部署'))).toContain('仅该执行器绑定用户或管理员');
  });

  it('无绑定设备的 USER：新建部署/空态立即部署禁用，tooltip 说明绑定执行器或联系管理员', async () => {
    mockList([]);
    render(<AppDeploymentPage applicationId="app-1" />);

    await waitFor(() => expect(vi.mocked(executorsApi.mine)).toHaveBeenCalled());
    expect(pageBtn('新建部署').disabled).toBe(true);
    expect(await hoverTooltip(pageBtn('新建部署'))).toMatch(/绑定执行器|联系管理员/);
    expect(pageBtn('立即部署').disabled).toBe(true);
    expect(await hoverTooltip(pageBtn('立即部署'))).toMatch(/绑定执行器|联系管理员/);
    expect(await hoverTooltip(pageBtn('新建部署'))).not.toContain('仅管理员可部署');
  });

  it('有绑定设备的 USER：可打开新建部署弹窗；升级所有仍仅 ADMIN', async () => {
    vi.mocked(executorsApi.mine).mockResolvedValue([{ id: 'exec-owned' }] as never);
    mockList([dep({ status: 'running' })]);
    render(<AppDeploymentPage applicationId="app-1" />);

    await waitFor(() => expect(vi.mocked(executorsApi.mine)).toHaveBeenCalled());
    await waitFor(() => expect(pageBtn('新建部署').disabled).toBe(false));
    expect(pageBtn('升级所有').disabled).toBe(true);
    expect(await hoverTooltip(pageBtn('升级所有'))).toContain('仅管理员可');
    fireEvent.click(pageBtn('新建部署'));
    expect(await screen.findByText('智能调度：留空则自动选择负载最低的执行器')).toBeTruthy();
  });

  it('ADMIN：全部写能力保持不变（含 upgrade-all）', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
    mockList([
      dep({ id: 'dep-run', status: 'running', executorId: 'exec-other' }),
      dep({ id: 'dep-fail', status: 'failed', executorId: 'exec-other' }),
    ]);
    render(<AppDeploymentPage applicationId="app-1" />);

    await screen.findByText('升级');
    expect(btn('升级').disabled).toBe(false);
    expect(btn('停止').disabled).toBe(false);
    expect(btn('删除').disabled).toBe(false);
    expect(btn('重新部署').disabled).toBe(false);
    expect(pageBtn('升级所有').disabled).toBe(false);
    expect(pageBtn('新建部署').disabled).toBe(false);
  });
});

describe('审批文案与待审批引导', () => {
  it('应用审批 tooltip 不再说「需另一位管理员」，含设备属主且 zh/en 对称', () => {
    const zhTip = (zh as Record<string, string>)['appList.field.approvalRequiredTooltip'];
    const enTip = (en as Record<string, string>)['appList.field.approvalRequiredTooltip'];
    expect(zhTip).not.toMatch(/需另一位管理员批准/);
    expect(zhTip).toContain('设备属主');
    expect(enTip).toMatch(/owner/i);
  });

  it('待审批 Alert 指明审批人与审批入口，并含第二人规则', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
    mockList([
      dep({
        status: 'pending',
        approvalStatus: 'pending_approval',
        approvalMeta: { requestedBy: 7, requestedByName: 'alice', requestedAt: '2026-09-08T00:00:00Z' },
      }),
    ]);
    render(<AppDeploymentPage applicationId="app-1" />);

    const alert = await screen.findByText(/等待审批/);
    expect(alert.textContent).toMatch(/第二人规则/);
    expect(alert.textContent).toMatch(/绑定用户|设备属主/);
    expect(alert.textContent).toMatch(/部署实例|待办收件箱|inbox/i);
  });
});

describe('应用列表页快速部署按属主开放', () => {
  const renderList = () =>
    render(
      <MemoryRouter>
        <ApplicationListPage />
      </MemoryRouter>,
    );

  beforeEach(() => {
    vi.mocked(applicationsApi.list).mockReset().mockResolvedValue([
      {
        id: 'app-1',
        name: 'order-service',
        version: '1.0.0',
        runtime: 'node',
        status: 'active',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ] as never);
    vi.mocked(deploymentsApi.stats).mockReset().mockResolvedValue([] as never);
  });

  it('有绑定设备的 USER：新建部署 enabled；无绑定 USER：disabled 且提示绑定/联系管理员', async () => {
    vi.mocked(executorsApi.mine).mockResolvedValue([{ id: 'exec-owned' }] as never);
    renderList();
    await screen.findByText('order-service');
    await waitFor(() => expect(vi.mocked(executorsApi.mine)).toHaveBeenCalled());
    await waitFor(() => expect(pageBtn('新建部署').disabled).toBe(false));
    cleanup();

    vi.mocked(executorsApi.mine).mockResolvedValue([] as never);
    renderList();
    await screen.findByText('order-service');
    await waitFor(() => expect(vi.mocked(executorsApi.mine)).toHaveBeenCalled());
    await waitFor(() => expect(pageBtn('新建部署').disabled).toBe(true));
    expect(await hoverTooltip(pageBtn('新建部署'))).toMatch(/绑定执行器|联系管理员/);
  });
});
