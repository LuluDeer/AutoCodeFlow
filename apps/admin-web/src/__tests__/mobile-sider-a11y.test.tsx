/**
 * A11Y-P1：移动侧栏从「仅 transform 移出」升级为真正的 dialog 抽屉。
 * 断言关闭态 inert/aria-hidden、打开态焦点进入 + Tab 焦点环、三种关闭路径归还焦点。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import MainLayout from '../layouts/MainLayout';
import { authApi } from '../api/auth';
import { useAuthStore } from '../store/auth';

vi.mock('../api/auth', () => ({ authApi: { me: vi.fn() } }));
vi.mock('../components/CommandPalette', () => ({ default: () => <div /> }));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
const user = { id: 1, username: 'alice', role: 'admin' };

function renderLayout() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route path="*" element={<MainLayout />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const drawer = () => screen.getByTestId('mobile-sider');
const toggle = () => screen.getByTestId('mobile-menu-toggle');
const root = () => document.querySelector('.ant-layout') as HTMLElement;
const focusables = () => Array.from(drawer().querySelectorAll<HTMLElement>(FOCUSABLE));

async function openDrawer() {
  fireEvent.click(toggle());
  await waitFor(() => expect(drawer().getAttribute('role')).toBe('dialog'));
}

beforeEach(() => {
  localStorage.clear();
  window.matchMedia = ((q: string) => ({
    matches: true, // ≤768px
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  useAuthStore.getState().setAuth('a11y-drawer-access', 'a11y-drawer-refresh', user);
  vi.mocked(authApi.me).mockReset().mockRejectedValue(new Error('skip profile'));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAuthStore.getState().logout();
});

describe('A11Y-P1 移动侧栏焦点/可见性', () => {
  it('关闭态：抽屉 inert + aria-hidden，CSS 同时摘除 visibility；汉堡声明 aria-controls', () => {
    renderLayout();
    expect(drawer().hasAttribute('inert')).toBe(true);
    expect(drawer().getAttribute('aria-hidden')).toBe('true');
    expect(toggle().getAttribute('aria-controls')).toBe('mobile-sider-drawer');

    const css = readFileSync(join(__dirname, '..', 'index.css'), 'utf-8');
    expect(css).toMatch(/\.ant-layout-sider\s*\{[^}]*visibility:\s*hidden/);
    expect(css).toMatch(/\.mobile-sider-open\s+\.ant-layout-sider\s*\{[^}]*visibility:\s*visible/);
  });

  it('打开态：role=dialog + aria-modal，焦点进入首导航项，背景 inert', async () => {
    renderLayout();
    await openDrawer();
    expect(drawer().getAttribute('aria-modal')).toBe('true');
    expect(drawer().getAttribute('aria-label')).toBe('主导航');

    const nav = screen.getByTestId('mobile-sider-nav');
    const firstNavItem = nav.querySelector<HTMLElement>(FOCUSABLE);
    expect(firstNavItem).toBeTruthy();
    expect(document.activeElement).toBe(firstNavItem);

    const background = root().querySelector('.ant-layout') as HTMLElement | null;
    expect(background).toBeTruthy();
    expect(background!.hasAttribute('inert')).toBe(true);
    expect(background!.getAttribute('aria-hidden')).toBe('true');
    expect(document.querySelector('.a11y-skip-link')?.getAttribute('tabindex')).toBe('-1');
  });

  it('抽屉内可筛选；第一次 Escape 清除筛选，再次 Escape 才收起抽屉', async () => {
    renderLayout();
    await openDrawer();
    const filter = screen.getByRole('textbox', { name: '筛选菜单' }) as HTMLInputElement;
    filter.focus();
    fireEvent.change(filter, { target: { value: 'no-match' } });
    expect(screen.getByText('未找到匹配结果')).toBeTruthy();
    fireEvent.keyDown(filter, { key: 'Escape' });
    expect(filter.value).toBe('');
    expect(drawer().getAttribute('role')).toBe('dialog');
    fireEvent.keyDown(filter, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(toggle()));
  });

  it('Tab / Shift+Tab 在抽屉内循环，不落到背景控件', async () => {
    renderLayout();
    await openDrawer();
    const items = focusables();
    expect(items.length).toBeGreaterThan(1);

    items[items.length - 1].focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(items[items.length - 1]);
  });

  it.each([
    ['Esc', () => fireEvent.keyDown(document, { key: 'Escape' })],
    ['遮罩', () => fireEvent.click(screen.getByTestId('mobile-sider-mask'))],
    ['关闭按钮', () => fireEvent.click(screen.getByTestId('mobile-sider-close'))],
  ])('%s 关闭后焦点归还汉堡入口', async (_name, close) => {
    renderLayout();
    await openDrawer();
    expect(document.activeElement).not.toBe(toggle());

    close();
    await waitFor(() => expect(root().className).not.toContain('mobile-sider-open'));
    await waitFor(() => expect(document.activeElement).toBe(toggle()));
    expect(drawer().hasAttribute('inert')).toBe(true);
  });
});
