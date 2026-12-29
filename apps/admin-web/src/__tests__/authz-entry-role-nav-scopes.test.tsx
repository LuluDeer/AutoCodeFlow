/**
 * 应用授权与执行器入口的 UI 门控 / 导航 / 权限文案回归。
 *
 * 覆盖三条用户路径：
 *  ① 普通用户直达 /executors/install → 403 提示页，不进安装向导；
 *  ② /me/authorizations 在 USER 侧栏「个人空间」分组与命令面板可达；
 *  ③ 我的授权列表把 6 个 scope 翻成中文标签，未知 scope 原样回显、Tag title 留原始 key。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { buildShellMenu } from '../layouts/buildShellMenu';
import MyAuthorizationsPage from '../pages/app-authorizations/MyAuthorizationsPage';
import { appAuthzApi, type MyAuthorizationItem } from '../pages/app-authorizations/api';
import { router } from '../router';
import { paletteRoutes, shellMenuRoutes } from '../routes/route-registry';
import { useAuthStore } from '../store/auth';

vi.mock('../pages/app-authorizations/api', () => ({
  appAuthzApi: {
    loadConsent: vi.fn(),
    submitDecision: vi.fn(),
    listAuthorizations: vi.fn(),
    revokeAuthorization: vi.fn(),
  },
}));

const api = vi.mocked(appAuthzApi, true);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ token: 'jwt-fixture', user: null, profileError: null });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ token: null, user: null, profileError: null });
});

describe('执行器安装向导入口门控', () => {
  it('普通用户访问 /executors/install 渲染 403 而非向导', async () => {
    useAuthStore.setState({
      token: 'jwt-fixture',
      user: { id: 2, username: 'dev', role: 'user' },
      profileError: null,
    });
    const rootRoute = router.routes.find((r) => r.path === '/');
    const installRoute = rootRoute?.children?.find((r) => r.path === 'executors/install');
    expect(installRoute, 'router.tsx 应登记 executors/install 路由').toBeTruthy();

    const memory = createMemoryRouter(
      [{ path: '/', children: [installRoute!] }],
      { initialEntries: ['/executors/install'] },
    );
    render(<RouterProvider router={memory} />);

    expect(await screen.findByTestId('require-admin-forbidden')).toBeTruthy();
    expect(screen.queryByTestId('install-network-mode')).toBeNull();
    expect(screen.queryByText('暂无可用安装包')).toBeNull();
  });
});

describe('我的授权导航入口', () => {
  it('/me/authorizations 出现在 USER 个人空间分组与命令面板', () => {
    const userShell = shellMenuRoutes(false).map((r) => r.path);
    expect(userShell).toContain('/me/authorizations');
    expect(paletteRoutes(false).map((r) => r.path)).toContain('/me/authorizations');

    const userMenu = buildShellMenu((k) => k, false);
    const userPaths = userMenu.map((item) => item.key);
    expect(userPaths).toContain('/me/authorizations');
    expect(userPaths.indexOf('/me/authorizations')).toBeGreaterThan(userPaths.indexOf('/me/credentials'));
    expect(userPaths.indexOf('/me/authorizations')).toBeLessThan(userPaths.indexOf('/me/notification-prefs'));

    const adminMenu = buildShellMenu((k) => k, true);
    const personal = adminMenu.find((item) => 'children' in item && item.key === 'g-adm-personal');
    expect(personal && 'children' in personal ? personal.children.map((c) => c.key) : []).toContain('/me/authorizations');

    const descriptor = shellMenuRoutes(false).find((r) => r.path === '/me/authorizations');
    expect(descriptor?.adminOnly).toBe(false);
    expect(descriptor?.labelKey).toBe('nav.myAuthorizations');
  });
});

describe('我的授权 scope 本地化', () => {
  const rowOf = (scopes: string[]): MyAuthorizationItem => ({
    id: 'authz-1',
    appName: '报表机器人',
    clientId: 'cli_123',
    scopes,
    grantedAt: '2026-12-20T08:00:00Z',
    lastUsedAt: null,
    revokedAt: null,
  });

  const KNOWN = {
    'task:read': '读我的任务',
    'task:trigger': '触发我的任务',
    'execution:read': '读我的执行日志',
    'capability:read': '读我可见的技能目录',
    'a2a:task:create': '以我的名义派活给数字员工',
    'a2a:task:read': '读我派的活',
  };

  it('显示 6 个中文 scope 标签，未知 scope 原样回显且 title 保留原始 key', async () => {
    api.listAuthorizations.mockResolvedValue({
      items: [rowOf([...Object.keys(KNOWN), 'custom:scope'])],
      total: 1,
    });

    render(<MyAuthorizationsPage />);

    expect(await screen.findByText('报表机器人')).toBeTruthy();
    for (const [key, label] of Object.entries(KNOWN)) {
      const tag = screen.getByText(label);
      expect(tag.getAttribute('title'), `${label} 的 title 应保留原始 key`).toBe(key);
      expect(screen.queryByText(key)).toBeNull();
    }
    expect(screen.getByText('custom:scope')).toBeTruthy();
  });
});
