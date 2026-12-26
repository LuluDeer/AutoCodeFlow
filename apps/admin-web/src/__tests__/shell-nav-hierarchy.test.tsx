import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeShellItem, buildShellMenu } from '../layouts/buildShellMenu';
import MainLayout from '../layouts/MainLayout';
import { shellMenuRoutes } from '../routes/route-registry';
import { useAuthStore } from '../store/auth';

const storageKey = 'autoflow-menu-open-keys';
const menu = (admin = true) => buildShellMenu((key) => key, admin);

describe('按角色划分的导航层级', () => {
  it.each([true, false])('admin=%s：每个可见目的地恰好出现一次，无空组', (admin) => {
    const entries = menu(admin);
    const paths = entries.flatMap((entry) => {
      if (!('children' in entry)) return [entry.key];
      expect(entry.children.length).toBeGreaterThan(0);
      return entry.children.map((item) => item.key);
    });
    expect(paths.sort()).toEqual(shellMenuRoutes(admin).map((route) => route.path).sort());
  });

  it('管理配置不与工作台并列，执行中心不再承载全部协作与治理入口', () => {
    const entries = menu();
    expect(entries.filter((item) => !('children' in item)).map((item) => item.key))
      .toEqual(['/workbench', '/inbox', '/executions']);
    expect(activeShellItem(entries, '/scim').selectedGroupKey).toBe('g-adm-sys');
    expect(activeShellItem(entries, '/executor-network-policies').selectedGroupKey).toBe('g-adm-res');
    expect(activeShellItem(entries, '/kb-retrieval').selectedGroupKey).toBe('g-adm-knowledge');
    expect(activeShellItem(entries, '/notification-templates').selectedGroupKey).toBe('g-adm-sys');
    expect(activeShellItem(entries, '/inbound-triggers').selectedGroupKey).toBe('g-adm-integrations');
    expect(activeShellItem(entries, '/evidence-packs').selectedGroupKey).toBe('g-adm-quality');
    expect(activeShellItem(entries, '/sandbox-policies').selectedGroupKey).toBe('g-adm-quality');
    expect(activeShellItem(entries, '/memory-governance').selectedGroupKey).toBe('g-adm-quality');
    expect(activeShellItem(menu(false), '/scim').selectedKey).toBe('');
    for (const adminPath of ['/notification-templates', '/inbound-triggers', '/evidence-packs', '/sandbox-policies', '/memory-governance']) {
      expect(activeShellItem(menu(false), adminPath).selectedKey).toBe('');
    }
  });

  it.each([
    ['/settings/llm-gateway', '/settings/llm-gateway'],
    ['/agent-evals/candidates/', '/agent-evals/candidates'],
    ['/me/credentials', '/me/credentials'],
    ['/tasks/42/edit', '/tasks'],
    ['/executors/install', '/executors'],
    ['/sops/from-video', '/sops'],
    ['/tasks-external', ''],
  ])('深链 %s 定位到最长可见路径段 %s', (pathname, selectedKey) => {
    expect(activeShellItem(menu(), pathname).selectedKey).toBe(selectedKey);
  });
});

describe('导航自动定位与手动偏好', () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.getState().setAuth('nav-access', 'nav-refresh', { id: 1, username: 'test', role: 'admin' });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('matchMedia', (media: string) => ({
      matches: false, media, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
    }));
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().logout();
    vi.unstubAllGlobals();
  });

  function mount(path: string) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}><MainLayout /></MemoryRouter>
      </QueryClientProvider>,
    );
    return within(screen.getByTestId('mobile-sider-nav'));
  }

  it('工作台默认收起，点击打开分组后切换图标栏与刷新仍记住选择', () => {
    const nav = mount('/workbench');
    expect(nav.getByRole('menuitem', { current: 'page' }).textContent).toBe('工作台');
    expect(nav.queryAllByRole('menuitem', { expanded: true })).toHaveLength(0);
    fireEvent.click(nav.getByText('资源'));
    fireEvent.click(screen.getByTestId('sider-toggle'));
    fireEvent.click(screen.getByTestId('sider-toggle'));
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual(['g-adm-res']);
    cleanup();
    expect(mount('/workbench').getByRole('menuitem', { name: /资源/, expanded: true })).toBeTruthy();
  });

  it('兼容旧键：直达嵌套页只临时展开当前组，不因手动切换别组或返回工作台而污染记忆', () => {
    localStorage.setItem(storageKey, JSON.stringify(['g-adm-sop', 'g-ghost', 'g-adm-sop']));
    const nav = mount('/settings/llm-gateway');
    expect(nav.getByRole('menuitem', { current: 'page' }).textContent).toMatch(/LLM|模型/);
    expect(nav.getByRole('menuitem', { name: /模型与集成/, expanded: true })).toBeTruthy();
    expect(nav.getByRole('menuitem', { name: /SOP 与模板/, expanded: true })).toBeTruthy();
    fireEvent.click(nav.getByText('资源'));
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual(['g-adm-sop', 'g-adm-res']);
    fireEvent.click(nav.getByText('工作台'));
    expect(nav.getByRole('menuitem', { name: /模型与集成/, expanded: false })).toBeTruthy();
  });

  it('顶栏 Kill-Switch 开关仅在已登录态挂载（管理员空闲态显示电源触发器，未登录态不渲染）', () => {
    mount('/workbench');
    expect(screen.getByTestId('kill-switch-header-trigger')).toBeTruthy();
    cleanup();
    useAuthStore.getState().logout();
    mount('/workbench');
    expect(screen.queryByTestId('kill-switch-header-trigger')).toBeNull();
    expect(screen.queryByTestId('kill-switch-active-pill')).toBeNull();
  });
});
