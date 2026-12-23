/**
 * R30/I11：员工详情面包屑收口（jsdom）。
 *
 * 断言 MainLayout + 自渲染 PageHeader 的详情页在同一 DOM 中只有 1 个
 * `.ant-breadcrumb`，且是页面自渲染的「数字员工 / 员工名」；头部自动面包屑
 * 不再出现（MainLayout 的 pageSelfRendersBreadcrumb 已含 /employees/:id）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MainLayout, { pageSelfRendersBreadcrumb } from '../layouts/MainLayout';
import PageHeader from '../components/PageHeader';
import { authApi } from '../api/auth';
import { useAuthStore } from '../store/auth';
import i18n from '../i18n';

vi.mock('../api/auth', () => ({ authApi: { me: vi.fn() } }));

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

function EmployeeBreadcrumbProbe() {
  const { id } = useParams<{ id: string }>();
  return (
    <PageHeader
      title={`${id}`}
      breadcrumb={[
        { title: i18n.t('nav.employees'), to: '/employees' },
        { title: `员工 ${id}` },
      ]}
    />
  );
}

function renderLayoutAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={<MainLayout />}>
            <Route path="employees/:id" element={<EmployeeBreadcrumbProbe />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  useAuthStore.getState().setAuth('r30-access', 'r30-refresh', {
    id: 1,
    username: 'admin',
    role: 'admin',
  } as never);
  vi.mocked(authApi.me).mockReset().mockRejectedValue(new Error('skip profile'));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAuthStore.getState().logout();
});

describe('R30/I11 员工详情面包屑唯一', () => {
  it('pageSelfRendersBreadcrumb 覆盖 /employees/:id（列表页仍走自动面包屑）', () => {
    expect(pageSelfRendersBreadcrumb('/employees/emp-1')).toBe(true);
    expect(pageSelfRendersBreadcrumb('/employees/emp-1/')).toBe(true);
    expect(pageSelfRendersBreadcrumb('/employees')).toBe(false);
  });

  it('MainLayout + 自渲染 PageHeader 的 DOM 只有 1 个 .ant-breadcrumb，且不含裸路径段', async () => {
    renderLayoutAt('/employees/emp-1');
    await screen.findByTestId('page-header');
    await waitFor(() => expect(document.querySelectorAll('.ant-breadcrumb')).toHaveLength(1));

    const crumbs = document.querySelectorAll('.ant-breadcrumb');
    expect(crumbs[0].textContent).toContain(i18n.t('nav.employees'));
    expect(crumbs[0].textContent).toContain('员工 emp-1');
    expect(crumbs[0].textContent).not.toContain('/employees');
    // 顶栏自动面包屑槽位存在，但里面没有第二个 .ant-breadcrumb。
    const slot = document.querySelector('.header-breadcrumb');
    expect(slot).toBeTruthy();
    expect(slot?.querySelector('.ant-breadcrumb')).toBeNull();
  });
});
