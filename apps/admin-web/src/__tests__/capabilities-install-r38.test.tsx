/**
 * R38 / P0-4：市场页签的**三态**与「我装的」列表用例。
 *
 * 验收级别：**单测 / 组件替身**（API 全 mock，不触网）。它证明的是前端把三态如实
 * 渲染、把安装/卸载/升级的**同一条**写面调对；真正的幂等、作用域越权与部分唯一索引
 * 语义在 admin-api（见 capability-installation.service.spec），端到端可达性由浏览器级验收覆盖。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CapabilitiesMarketTab from '../pages/capabilities-page/CapabilitiesMarketTab';
import { capabilitiesApi, installationsApi, type Capability } from '../api/capabilities';
import type { CapabilityInstallation } from '../types/capability-installation';
import i18n from '../i18n';

vi.mock('../api/capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/capabilities')>();
  return {
    ...actual,
    capabilitiesApi: {
      list: vi.fn(),
      page: vi.fn(),
      detail: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      resolve: vi.fn(),
      dump: vi.fn(),
      transfer: vi.fn(),
    },
    installationsApi: {
      install: vi.fn(),
      page: vi.fn(),
      mine: vi.fn(),
      uninstall: vi.fn(),
    },
  };
});

vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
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

const cap = (over: Partial<Capability> = {}): Capability => ({
  id: 'id-browser',
  key: 'browser',
  kind: 'skill',
  label: '浏览器能力',
  description: null,
  version: '1.1.0',
  source: { type: 'npm', ref: 'acf-browser' },
  visibility: 'global',
  scope: { mode: 'supervised', guidance: 'L2' },
  manifest: { name: 'browser' },
  contentHash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
  enabled: true,
  createdBy: null,
  owner: null,
  backer: null,
  versionPin: null,
  attestation: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  ...over,
});

const installation = (over: Partial<CapabilityInstallation> = {}): CapabilityInstallation => ({
  id: 'inst-1',
  capabilityId: 'id-browser',
  capabilityKey: 'browser',
  capabilityLabel: '浏览器能力',
  capabilityKind: 'skill',
  capabilitySource: { type: 'npm', ref: 'acf-browser' },
  version: '1.0.0',
  contentHash: null,
  scopeType: 'user',
  scopeId: '7',
  installedBy: 'user:7|tester',
  installedAt: '2026-01-03T00:00:00.000Z',
  enabled: true,
  uninstalledAt: null,
  latestVersion: '1.1.0',
  updateAvailable: false,
  ...over,
});

const pageOf = <T,>(rows: T[]) => ({
  list: rows,
  items: rows,
  total: rows.length,
  page: 1,
  pageSize: 20,
  totalPages: 1,
});

function renderMarket() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CapabilitiesMarketTab />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('zh');
  vi.mocked(capabilitiesApi.page).mockReset().mockResolvedValue(pageOf([cap()]));
  vi.mocked(capabilitiesApi.detail).mockReset().mockResolvedValue(cap());
  vi.mocked(installationsApi.mine).mockReset().mockResolvedValue(pageOf([]));
  vi.mocked(installationsApi.install).mockReset().mockResolvedValue(installation());
  vi.mocked(installationsApi.uninstall).mockReset().mockResolvedValue(installation());
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('zh');
});

describe('市场页签 · 安装三态（R38 / P0-4）', () => {
  it('没装过：卡片显示「未装」，行动作是「安装」', async () => {
    renderMarket();
    await screen.findByText('browser');
    expect(screen.getByTestId('market-install-state-browser').textContent).toContain('未装');
    expect(screen.getByTestId('market-install-browser').textContent).toContain('安装');
  });

  it('已装且同版本：显示「已装」', async () => {
    vi.mocked(installationsApi.mine).mockResolvedValue(
      pageOf([installation({ version: '1.1.0', updateAvailable: false })]),
    );
    renderMarket();
    await screen.findByText('browser');
    await waitFor(() =>
      expect(screen.getByTestId('market-install-state-browser').textContent).toContain('已装'),
    );
  });

  it('已装但版本落后：显示「有更新」（判定来自服务端 updateAvailable，不由前端重算）', async () => {
    vi.mocked(installationsApi.mine).mockResolvedValue(
      pageOf([installation({ version: '1.0.0', latestVersion: '1.1.0', updateAvailable: true })]),
    );
    renderMarket();
    await screen.findByText('browser');
    await waitFor(() =>
      expect(screen.getByTestId('market-install-state-browser').textContent).toContain('有更新'),
    );
  });

  it('点「安装」弹出作用域选择，确认后调安装端点（user 作用域不带 scopeId）', async () => {
    renderMarket();
    await screen.findByText('browser');
    fireEvent.click(screen.getByTestId('market-install-browser'));

    // antd 的 Modal/okButtonProps 不透传 data-testid；按 DOM 结构取弹窗页脚主按钮。
    await waitFor(() => expect(document.querySelector('.ant-modal')).toBeTruthy());
    const confirm = document.querySelector(
      '.ant-modal-footer .ant-btn-primary',
    ) as HTMLButtonElement | null;
    expect(confirm).toBeTruthy();
    fireEvent.click(confirm as HTMLButtonElement);

    await waitFor(() =>
      expect(installationsApi.install).toHaveBeenCalledWith('browser', { scopeType: 'user' }),
    );
  });
});

describe('「我装的」列表（R38 / P0-4）', () => {
  it('显示已装版本与当前版本，卸载需二次确认后才调用接口', async () => {
    vi.mocked(installationsApi.mine).mockResolvedValue(
      pageOf([installation({ version: '1.0.0', latestVersion: '1.1.0', updateAvailable: true })]),
    );
    renderMarket();

    expect(await screen.findByTestId('capabilities-installed')).toBeTruthy();
    // 列表与卡片是两次独立查询：等行渲染完再断言（卡片出现 ≠ 数据到齐）。
    expect(await screen.findByTestId('install-update-browser')).toBeTruthy();

    fireEvent.click(screen.getByTestId('install-uninstall-browser'));
    expect(installationsApi.uninstall).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: '确认卸载' }));
    await waitFor(() => expect(installationsApi.uninstall).toHaveBeenCalledWith('inst-1'));
  });

  it('取消卸载确认时不发送卸载请求', async () => {
    vi.mocked(installationsApi.mine).mockResolvedValue(pageOf([installation()]));
    renderMarket();

    fireEvent.click(await screen.findByTestId('install-uninstall-browser'));
    // AntD 默认给两个汉字按钮插入空格（“取 消”）。
    const cancel = await screen.findByRole('button', { name: /取\s*消/ });
    expect(installationsApi.uninstall).not.toHaveBeenCalled();
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole('button', { name: '确认卸载' })).toBeNull());
    expect(installationsApi.uninstall).not.toHaveBeenCalled();
  });

  it('有更新时点「升级」走同一个安装端点（就地升级，不新增第二行）', async () => {
    vi.mocked(installationsApi.mine).mockResolvedValue(
      pageOf([installation({ version: '1.0.0', latestVersion: '1.1.0', updateAvailable: true })]),
    );
    renderMarket();

    fireEvent.click(await screen.findByTestId('install-upgrade-browser'));
    await waitFor(() =>
      expect(installationsApi.install).toHaveBeenCalledWith('browser', {
        scopeType: 'user',
        version: '1.1.0',
      }),
    );
  });
});
