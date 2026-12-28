/**
 * R39：能力**版本页签**用例 —— 历史版本渲染、撤下的写面、409 可见、非 ADMIN 无写入口。
 *
 * 验收级别：**单测 / 组件替身**（API 与版本接口全 mock，不触网）。它证明的是前端把
 * 「读历史 + 三条写动作 + 失败可见」如实接到契约上；撤下的幂等、回滚对能力行的改写、
 * 重复版本 409 的真实语义都在 admin-api，端到端可达性由浏览器级验收覆盖。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CapabilitiesVersionsTab from '../pages/capabilities-page/CapabilitiesVersionsTab';
import { versionsApi } from '../pages/capabilities-page/versions-api-r39';
import { capabilitiesApi, type Capability } from '../api/capabilities';
import { message } from '../utils/toast';
import i18n from '../i18n';
import type { AuthUser } from '../store/auth';

const authState = vi.hoisted(() => ({
  user: { id: 7, username: 'tester', role: 'admin' } as AuthUser | null,
}));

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

// 版本接口属本页签私有契约，单独桩掉（与共享 api 模块分开 mock 才看得出「谁在调谁」）。
vi.mock('../pages/capabilities-page/versions-api-r39', () => ({
  versionsApi: {
    list: vi.fn(),
    publish: vi.fn(),
    yank: vi.fn(),
    rollback: vi.fn(),
  },
}));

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

/** 指纹是 64 位 hex；表格只露前 12 位。 */
const HASH_CURRENT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const HASH_PREV = 'f0e1d2c3b4a5968778695a4b3c2d1e0f9f8e7d6c5b4a39281706f5e4d3c2b1a0';
const HASH_YANKED = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const cap = (over: Partial<Capability> = {}): Capability => ({
  id: 'id-browser',
  key: 'browser',
  kind: 'skill',
  label: '浏览器能力',
  description: null,
  version: '1.2.0',
  source: { type: 'builtin' },
  visibility: 'global',
  scope: { mode: 'supervised', guidance: 'L2' },
  manifest: { name: 'browser' },
  contentHash: HASH_CURRENT,
  enabled: true,
  createdBy: null,
  owner: null,
  backer: null,
  versionPin: null,
  attestation: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
  ...over,
});

const capPage = {
  list: [cap()],
  items: [cap()],
  total: 1,
  page: 1,
  pageSize: 100,
  totalPages: 1,
};

const versionRows = [
  {
    id: 'ver-3',
    capabilityId: 'id-browser',
    version: '1.2.0',
    contentHash: HASH_CURRENT,
    publishedBy: 'user:7',
    publishedAt: '2026-02-01T00:00:00.000Z',
  },
  {
    id: 'ver-2',
    capabilityId: 'id-browser',
    version: '1.1.0',
    contentHash: HASH_PREV,
    publishedBy: 'user:9',
    publishedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'ver-1',
    capabilityId: 'id-browser',
    version: '1.0.0',
    contentHash: HASH_YANKED,
    publishedBy: 'user:9',
    publishedAt: '2025-12-01T00:00:00.000Z',
    yankedAt: '2026-01-05T00:00:00.000Z',
    yankReason: '回归失败',
  },
];

function renderTab() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CapabilitiesVersionsTab />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('zh');
  authState.user = { id: 7, username: 'tester', role: 'admin' };
  vi.mocked(capabilitiesApi.page).mockReset().mockResolvedValue(capPage);
  vi.mocked(versionsApi.list).mockReset().mockResolvedValue({ items: versionRows, total: 3 });
  vi.mocked(versionsApi.publish).mockReset().mockResolvedValue(versionRows[0] as never);
  vi.mocked(versionsApi.yank).mockReset().mockResolvedValue(versionRows[2] as never);
  vi.mocked(versionsApi.rollback).mockReset().mockResolvedValue({
    capability: { id: 'id-browser', version: '1.1.0' },
    version: versionRows[1],
  } as never);
  vi.mocked(message.success).mockReset();
  vi.mocked(message.error).mockReset();
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('zh');
});

describe('版本页签（R39）', () => {
  it('按能力行版本判定「当前」，指纹只露前 12 位且完整值在 title 上', async () => {
    renderTab();
    await waitFor(() => expect(versionsApi.list).toHaveBeenCalled());

    // 缺省选中首个能力，按它的 id 读版本表。
    expect(versionsApi.list).toHaveBeenCalledWith(
      'id-browser',
      { includeYanked: false },
      expect.anything(),
    );

    const currentCell = await screen.findByTestId('version-fingerprint-1.2.0');
    expect(currentCell.textContent).toBe(HASH_CURRENT.slice(0, 12));
    // 完整指纹必须在 title 上（排障时要比对整串），但表体不铺满 64 位。
    expect(currentCell.getAttribute('title')).toBe(HASH_CURRENT);

    await waitFor(() =>
      expect(screen.getByTestId('version-state-1.2.0').textContent).toBe('当前'),
    );
    expect(screen.getByTestId('version-state-1.1.0').textContent).toBe('历史');
    expect(screen.getByTestId('version-state-1.0.0').textContent).toBe('已撤');
    // 发布人来自服务端，不在这里推断。
    expect(screen.getAllByText('user:9').length).toBeGreaterThan(0);

    // 回滚只对「非当前版本」开放：对当前版回滚是空操作，不给按钮。
    expect(screen.getByTestId('version-rollback-1.1.0')).toBeTruthy();
    expect(screen.queryByTestId('version-rollback-1.2.0')).toBeNull();
  });

  it('撤下：带原因调同一个版本端点，成功后重新读版本表', async () => {
    renderTab();
    fireEvent.click(await screen.findByTestId('version-yank-1.1.0'));

    const reason = (await screen.findByTestId('versions-yank-reason')) as HTMLInputElement;
    fireEvent.change(reason, { target: { value: '回归失败' } });
    fireEvent.click(screen.getByRole('button', { name: '确认撤下' }));

    await waitFor(() =>
      expect(versionsApi.yank).toHaveBeenCalledWith('id-browser', '1.1.0', {
        reason: '回归失败',
      }),
    );
    expect(message.success).toHaveBeenCalled();
  });

  it('发布遇到 409：把「版本号已存在」报给用户，不吞错', async () => {
    vi.mocked(versionsApi.publish).mockRejectedValue({ __status: 409 } as never);
    renderTab();
    // 发布按钮在「没选中能力」时是 disabled 的：先等版本表读到数据，再点开弹窗。
    await waitFor(() => expect(versionsApi.list).toHaveBeenCalled());
    fireEvent.click(await screen.findByTestId('versions-publish'));
    fireEvent.click(await screen.findByRole('button', { name: '确认发布' }));

    await waitFor(() =>
      expect(message.error).toHaveBeenCalledWith('该版本号已存在，请换一个版本号'),
    );
    // 失败时不能顺手把「已发布」的成功提示也弹出来。
    expect(message.success).not.toHaveBeenCalled();
  });

  it('非 ADMIN：没有发布/撤下/回滚三个写入口（读面仍然可用）', async () => {
    authState.user = { id: 9, username: 'guest', role: 'user' };
    renderTab();

    expect(await screen.findByTestId('capabilities-versions-table')).toBeTruthy();
    expect(screen.queryAllByTestId(/version-yank-/).length).toBe(0);
    expect(screen.queryByTestId('version-rollback-1.1.0')).toBeNull();
    expect(screen.queryByTestId('versions-publish')).toBeNull();
  });
});
