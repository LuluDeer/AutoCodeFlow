/**
 * 应用部署 · 移动端卡片视图（MOBILE-CARD-01，owner-web-appdeploy-mobile）。
 *
 * ## 反证（旧代码必红）
 *
 * 改动前 `AppDeploymentPage` 没有任何 `isMobile` 分支：390px 下仍渲染桌面
 * `<Table scroll={{ x: 795 }}>`。本文件把 `useIsMobile` 的 matchMedia 桩设为
 * 命中 ≤768px，断言 `app-deploy-mobile-list` 存在、`.ant-table` 不存在、
 * 执行器可读名与主要动作按钮可见——旧实现会渲染 `.ant-table` 且没有
 * `app-deploy-mobile-list`，第一条断言即失败。
 *
 * ## 复用口径
 *
 * 卡片里的执行器/状态/操作三个单元格来自页面 `columns` 的同一份 `render`
 * （不是复制审批/停止/删除逻辑），因此本 spec 也间接保证动作按钮仍可见。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AppDeploymentPage from '../pages/AppDeploymentPage';
import { deploymentsApi } from '../api/applications';
import { executorsApi } from '../api/executors';
import { useAuthStore } from '../store/auth';

vi.mock('../api/applications', () => ({
  deploymentsApi: {
    list: vi.fn(),
    deploy: vi.fn(),
    stop: vi.fn(),
    upgrade: vi.fn(),
    remove: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    cancel: vi.fn(),
  },
  applicationsApi: { upgradeAll: vi.fn() },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn(), picker: vi.fn() },
}));

// antd Table/Card 在 jsdom 里需要的浏览器 API 缺口（仓库既有测试同款 shim）。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const originalMatchMedia = window.matchMedia;

/**
 * 只让 `useIsMobile` 的 `(max-width: 768px)` 查询命中，其余 antd 响应式查询
 * 保持 false——否则会把 antd 的 xs/md 断点也一起打乱。
 */
function setViewportMobile(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: matches && query.includes('max-width: 768px'),
    media: query,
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
  executorId: 'ex-1',
  executorAddress: 'executor-a:3001',
  status: 'running',
  runMode: 'daemon',
  deployedVersion: '1.2.3',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AppDeploymentPage applicationId="app-1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  useAuthStore.setState({ user: { id: 1, username: 'bob', role: 'admin' } });
  vi.mocked(deploymentsApi.list).mockReset().mockResolvedValue({
    data: [dep()],
    total: 1,
  } as never);
  vi.mocked(executorsApi.picker).mockReset().mockResolvedValue({
    items: [{ id: 'ex-1', appName: 'runner-01', address: 'executor-a:3001', status: 'online' }],
    total: 1,
    truncated: false,
    limit: 2000,
  } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.matchMedia = originalMatchMedia;
});

describe('AppDeploymentPage 移动端卡片视图（390/768）', () => {
  it('渲染 app-deploy-mobile-list、不渲染 .ant-table，执行器名/状态/主要动作可见', async () => {
    setViewportMobile(true);
    renderPage();

    const list = await screen.findByTestId('app-deploy-mobile-list');
    expect(list).toBeTruthy();
    // 旧代码（无 mobile 分支）在 390 仍渲染桌面 Table —— 本断言即反证。
    expect(document.querySelector('.ant-table')).toBeNull();

    // 执行器列 render：可读名 + 版本标签（均来自桌面同一份 render）
    expect(within(list).getByText('runner-01')).toBeTruthy();
    expect(within(list).getByText('v1.2.3')).toBeTruthy();

    // 状态列 render：running → 「运行中」Tag
    expect(within(list).getByText('运行中')).toBeTruthy();

    // 操作列 render：运行中行给 admin 的「升级 / 停止」按钮
    expect(within(list).getByRole('button', { name: /停止/ })).toBeTruthy();
    expect(within(list).getByRole('button', { name: /升级/ })).toBeTruthy();
  });

  it('桌面断点（>768）仍渲染桌面 Table，不渲染移动列表', async () => {
    setViewportMobile(false);
    renderPage();

    await screen.findByText('runner-01');
    expect(document.querySelector('.ant-table')).toBeTruthy();
    expect(screen.queryByTestId('app-deploy-mobile-list')).toBeNull();
  });
});
