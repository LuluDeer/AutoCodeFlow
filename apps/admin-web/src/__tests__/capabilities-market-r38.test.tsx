/**
 * R38 / P0-1：市场（浏览）页签用例 —— 与「治理（ADMIN）」的分离、服务端过滤/分页、
 * 详情读口与失败态。
 *
 * 验收级别：**单测 / 组件替身**（API 全部 mock，不触网）。它证明的是前端把
 * 「可见性 + 过滤 + 分页」如实交给服务端、浏览面不渲染 ADMIN 动作；真正的可见性
 * 裁决在 admin-api（见 capability-visibility.spec / capability-market-read.spec），
 * 端到端可达性由浏览器级验收覆盖。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CapabilitiesPage from '../pages/CapabilitiesPage';
import CapabilitiesMarketTab from '../pages/capabilities-page/CapabilitiesMarketTab';
import { capabilitiesApi, type Capability } from '../api/capabilities';
import { useIsMobile } from '../hooks/useIsMobile';
import i18n from '../i18n';
import type { AuthUser } from '../store/auth';

const authState = vi.hoisted(() => ({
  user: { id: 7, username: 'tester', role: 'user' } as AuthUser | null,
}));

vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: vi.fn() }));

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
    // R38 / P0-4：市场页签现在还会读「我装的」。不桩掉它，这个 spec 就会真的发
    // 一次 /me/installations 请求（本 spec 的口径是"不触网"）。
    installationsApi: {
      install: vi.fn(),
      page: vi.fn(),
      mine: vi.fn().mockResolvedValue({
        list: [],
        items: [],
        total: 0,
        page: 1,
        pageSize: 20,
        totalPages: 0,
      }),
      uninstall: vi.fn(),
    },
  };
});

vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('../store/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/auth')>();
  const fakeHook = ((
    selector?: (s: ReturnType<typeof actual.useAuthStore.getState>) => unknown,
  ) =>
    selector
      ? selector({ ...actual.useAuthStore.getState(), user: authState.user })
      : (undefined as never)) as typeof actual.useAuthStore;
  return { ...actual, useAuthStore: Object.assign(fakeHook, actual.useAuthStore) };
});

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

/** 指纹是 64 位 hex；列表只露前 12 位。 */
const HASH_BROWSER = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const HASH_SHELL = 'f0e1d2c3b4a5968778695a4b3c2d1e0f9f8e7d6c5b4a39281706f5e4d3c2b1a0';

const cap = (over: Partial<Capability> = {}): Capability => ({
  id: 'id-browser',
  key: 'browser',
  kind: 'skill',
  label: '浏览器能力',
  description: null,
  version: '1.0.0',
  source: { type: 'builtin' },
  visibility: 'global',
  scope: { mode: 'supervised', guidance: 'L2' },
  manifest: { name: 'browser' },
  contentHash: HASH_BROWSER,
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

const pageOf = (rows: Capability[], total = rows.length, page = 1, pageSize = 20) => ({
  list: rows,
  items: rows,
  total,
  page,
  pageSize,
  totalPages: Math.max(1, Math.ceil(total / pageSize)),
});

function renderMarket() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CapabilitiesMarketTab />
    </QueryClientProvider>,
  );
}

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CapabilitiesPage />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('zh');
  vi.mocked(useIsMobile).mockReturnValue(false);
  authState.user = { id: 7, username: 'tester', role: 'user' };
  vi.mocked(capabilitiesApi.page).mockReset().mockResolvedValue(pageOf([cap()]));
  vi.mocked(capabilitiesApi.list).mockReset().mockResolvedValue([cap()]);
  vi.mocked(capabilitiesApi.detail).mockReset().mockResolvedValue(cap());
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('zh');
});

describe('市场（浏览）页签（R38 / P0-1）', () => {
  it('非 ADMIN 只有市场页签：没有治理页签，也没有任何 ADMIN 动作按钮', async () => {
    renderPage();
    await screen.findByTestId('capabilities-market');
    expect(screen.queryByRole('tab', { name: '治理（ADMIN）' })).toBeNull();
    expect(screen.queryByRole('button', { name: /新建能力/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除能力 browser' })).toBeNull();
  });

  it('ADMIN：两个页签都在，缺省落在治理面，切回市场页签可见浏览表', async () => {
    authState.user = { id: 7, username: 'tester', role: 'admin' };
    renderPage();
    // 缺省治理面（拆分前的默认视图）：治理表格直接可见。
    expect(await screen.findByTestId('capabilities-table')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '市场（浏览）' }));
    expect(await screen.findByTestId('capabilities-market')).toBeTruthy();
    expect(screen.getByTestId('capabilities-market-table')).toBeTruthy();
  });

  it('列表按服务端返回渲染，指纹只露前 12 位', async () => {
    renderMarket();
    expect(await screen.findByText('browser')).toBeTruthy();
    expect(screen.getByTestId('cap-fingerprint-browser').textContent).toContain(
      HASH_BROWSER.slice(0, 12),
    );
    // 反证：整串 64 位不会出现在列表格里（要么点复制，要么进详情看）。
    expect(screen.getByTestId('cap-fingerprint-browser').textContent).not.toContain(
      HASH_BROWSER,
    );
  });

  it('搜索/类型/可见范围都下推到服务端，且过滤变化回到第 1 页', async () => {
    vi.mocked(capabilitiesApi.page).mockResolvedValue(pageOf([cap()], 40, 1, 20));
    renderMarket();
    await screen.findByText('browser');

    // antd Input.Search 的 data-testid 落在外层容器，真正可写的是内部 input。
    const searchInput = screen.getByTestId('market-search').querySelector('input') as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'brow' } });
    fireEvent.click(screen.getByRole('button', { name: 'search' }));
    await waitFor(() =>
      expect(capabilitiesApi.page).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: 'brow', page: 1, pageSize: 20 }),
        expect.anything(),
      ),
    );

    fireEvent.click(screen.getByTestId('market-reset'));
    await waitFor(() =>
      expect(capabilitiesApi.page).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: '', kind: '', visibility: '', page: 1 }),
        expect.anything(),
      ),
    );
  });

  it('分页器翻页把 page 交给服务端（第 2 页 = page:2）', async () => {
    vi.mocked(capabilitiesApi.page).mockResolvedValue(
      pageOf([cap(), cap({ id: 'id-shell', key: 'shell', contentHash: HASH_SHELL })], 40, 1, 20),
    );
    renderMarket();
    await screen.findByText('browser');

    // antd v6 的分页项是 <li>，可点的是其内部 <a>/<button>；先找 <li> 再点内部。
    const page2 = document.querySelector('.ant-pagination-item-2') as HTMLElement | null;
    if (!page2) throw new Error('分页器缺少第 2 页');
    fireEvent.click((page2.querySelector('a') ?? page2) as HTMLElement);
    await waitFor(() =>
      expect(capabilitiesApi.page).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2 }),
        expect.anything(),
      ),
    );
  });

  it('详情：点开抽屉读服务端详情，展示指纹全文与声明正文', async () => {
    renderMarket();
    await screen.findByText('browser');
    fireEvent.click(screen.getByTestId('cap-detail-browser'));
    await waitFor(() => expect(capabilitiesApi.detail).toHaveBeenCalledWith('browser'));
    const drawer = await screen.findByTestId('capability-market-detail');
    await waitFor(() =>
      expect(
        (drawer.querySelector('[data-testid="market-detail-fingerprint"]') as HTMLElement)
          .textContent,
      ).toContain(HASH_BROWSER),
    );
    expect(
      (drawer.querySelector('[data-testid="market-detail-manifest"]') as HTMLElement).textContent,
    ).toContain('"name": "browser"');
  });

  it('读失败：只由 Alert 承担，不渲染「没有符合条件的能力」这一假事实', async () => {
    vi.mocked(capabilitiesApi.page).mockRejectedValue(new Error('网关超时'));
    renderMarket();
    expect(await screen.findByText('能力列表加载失败')).toBeTruthy();
    expect(screen.queryByText('没有符合条件的能力')).toBeNull();
  });
});
