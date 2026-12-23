/**
 * Phase 2 · EmployeeQuotaLayersPage 组件测试。
 *
 * 覆盖：列表列/查询参数、scope+scopeId 筛选与刷新、PUT payload 的 null 清规则、
 * daily>monthly 前端预校验、DELETE 二次确认与重拉、加载/错误/空三态、
 * RequireAdmin 深链 403，以及 route-registry 的 ADMIN-only 登记。
 *
 * 分级：单测 / 内存替身（client 全部为 vi.fn），不证明真 API 副作用。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EmployeeQuotaLayersPage from '../EmployeeQuotaLayersPage';
import RequireAdmin from '../../components/RequireAdmin';
import { client } from '../../api/client';
import { message } from '../../utils/toast';
import { Modal as confirmModal } from '../../utils/modal';
import { useAuthStore } from '../../store/auth';
import {
  menuRoutes,
  paletteRoutes,
  ROUTE_BY_PATH,
} from '../../routes/route-registry';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    open: vi.fn(),
    destroy: vi.fn(),
  },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const NOW = '2026-12-14T08:00:00.000Z';
const LAYER = {
  id: 'layer-1',
  scope: 'user',
  scopeId: '42',
  rules: { dailyRuns: 5, monthlyRuns: 100, maxActive: 3 },
  createdAt: NOW,
  updatedAt: NOW,
} as never;

function page(empty = false) {
  return {
    data: empty ? [] : [LAYER],
    total: empty ? 0 : 1,
    page: 1,
    pageSize: 20,
  } as never;
}

function renderPage() {
  return render(
    <MemoryRouter>
      <EmployeeQuotaLayersPage />
    </MemoryRouter>,
  );
}

function lastGetParams(): Record<string, unknown> {
  const calls = vi.mocked(client.get).mock.calls;
  const config = calls[calls.length - 1]?.[1] as { params?: Record<string, unknown> } | undefined;
  return config?.params ?? {};
}

function fillNumber(testId: string, value: string): void {
  const host = screen.getByTestId(testId);
  const input = (host.querySelector('input') ?? host) as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

function openCreateDialog(): HTMLElement {
  fireEvent.click(screen.getByTestId('quota-create'));
  return screen.getByRole('dialog');
}

beforeEach(() => {
  vi.mocked(client.get).mockReset();
  vi.mocked(client.put).mockReset();
  vi.mocked(client.delete).mockReset();
  vi.mocked(message.success).mockReset();
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('EmployeeQuotaLayersPage 列表与筛选', () => {
  it('渲染 scope / scopeId / 日 / 30 天 / 活跃 / 更新时间列，首次查询带 page/pageSize', async () => {
    vi.mocked(client.get).mockResolvedValue(page());

    const { container } = renderPage();

    expect(await screen.findByText('42')).toBeTruthy();
    const row = container.querySelector('tr[data-row-key="layer-1"]') as HTMLElement;
    expect(within(row).getByText('用户')).toBeTruthy();
    expect(within(row).getByText('5')).toBeTruthy();
    expect(within(row).getByText('100')).toBeTruthy();
    expect(within(row).getByText('3')).toBeTruthy();
    expect(container.textContent).toContain('更新时间');
    expect(lastGetParams()).toMatchObject({ page: 1, pageSize: 20 });
  });

  it('共享 PageHeader：唯一 h1 是页面标题，并带一句摘要', async () => {
    vi.mocked(client.get).mockResolvedValue(page());
    const { container } = renderPage();
    await screen.findByText('42');

    const h1s = container.querySelectorAll('h1');
    expect(h1s).toHaveLength(1);
    expect(h1s[0].textContent).toBe('配额层管理');
    expect(container.querySelectorAll('h4')).toHaveLength(0);
    expect(container.querySelectorAll('[data-testid="page-header"]')).toHaveLength(1);
    expect(container.querySelector('.acf-page-desc')?.textContent).toContain('执行配额');
  });

  it('scope / scopeId 筛选与刷新都以新参数重拉', async () => {
    vi.mocked(client.get).mockResolvedValue(page());

    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(1));

    const selectRoot = screen.getByTestId('quota-filter-scope');
    const selector = (selectRoot.querySelector('.ant-select-selector, .ant-select-content') ?? selectRoot) as HTMLElement;
    fireEvent.mouseDown(selector);
    fireEvent.click(await screen.findByText('用户', { selector: '.ant-select-item-option-content' }));
    await waitFor(() => expect(lastGetParams()).toMatchObject({ scope: 'user' }));

    fireEvent.change(screen.getByTestId('quota-filter-scopeId'), { target: { value: '42' } });
    await waitFor(() => expect(lastGetParams()).toMatchObject({ scope: 'user', scopeId: '42' }));

    const before = vi.mocked(client.get).mock.calls.length;
    fireEvent.click(screen.getByTestId('quota-refresh'));
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(before + 1));
  });
});

describe('EmployeeQuotaLayersPage 写操作', () => {
  it('保存时 PUT payload 对留空规则显式写 null，成功后重拉', async () => {
    vi.mocked(client.get).mockResolvedValue(page(true));
    vi.mocked(client.put).mockResolvedValue(LAYER);

    renderPage();
    expect(await screen.findByText('暂无配额层')).toBeTruthy();
    const dialog = openCreateDialog();

    fireEvent.change(within(dialog).getByTestId('quota-form-scopeId'), { target: { value: '42' } });
    fillNumber('quota-form-dailyRuns', '5');
    fillNumber('quota-form-maxActive', '2');
    fireEvent.click(within(dialog).getByTestId('quota-form-save'));

    await waitFor(() => {
      expect(client.put).toHaveBeenCalledWith('/employee-quota-layers/user/42', {
        dailyRuns: 5,
        monthlyRuns: null,
        maxActive: 2,
      });
    });
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));
  });

  it('日上限大于 30 天上限时前端预校验拦截，不发 PUT', async () => {
    vi.mocked(client.get).mockResolvedValue(page(true));

    renderPage();
    expect(await screen.findByText('暂无配额层')).toBeTruthy();
    const dialog = openCreateDialog();

    fireEvent.change(within(dialog).getByTestId('quota-form-scopeId'), { target: { value: '42' } });
    fillNumber('quota-form-dailyRuns', '10');
    fillNumber('quota-form-monthlyRuns', '5');
    fireEvent.click(within(dialog).getByTestId('quota-form-save'));

    const errors = await within(dialog).findAllByText('日上限不能超过 30 天上限');
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(client.put).not.toHaveBeenCalled();
  });

  it('删除需二次确认，确认后 DELETE 并重拉', async () => {
    vi.mocked(client.get).mockResolvedValue(page());
    vi.mocked(client.delete).mockResolvedValue(undefined);
    let confirmProps: Parameters<typeof confirmModal.confirm>[0] | undefined;
    const spy = vi.spyOn(confirmModal, 'confirm').mockImplementation((props) => {
      confirmProps = props;
      return { destroy() {} } as never;
    });

    renderPage();
    expect(await screen.findByText('42')).toBeTruthy();

    fireEvent.click(screen.getByTestId('quota-delete-layer-1'));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(client.delete).not.toHaveBeenCalled();

    const onOk = confirmProps?.onOk as (() => Promise<void>) | undefined;
    expect(onOk).toBeTypeOf('function');
    await act(async () => { await onOk?.(); });

    expect(client.delete).toHaveBeenCalledWith('/employee-quota-layers/user/42');
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));
  });
});

describe('EmployeeQuotaLayersPage 三态与权限', () => {
  it('首次加载在途时显示骨架', () => {
    vi.mocked(client.get).mockImplementationOnce(() => new Promise(() => {}) as never);

    renderPage();

    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    expect(screen.queryByText('暂无配额层')).toBeNull();
  });

  it('加载失败显示 StateError，重试重新发起请求', async () => {
    vi.mocked(client.get)
      .mockRejectedValueOnce(new Error('网关超时'))
      .mockResolvedValueOnce(page(true));

    renderPage();

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(screen.getByText('网关超时')).toBeTruthy();
    expect(screen.queryByText('暂无配额层')).toBeNull();

    const retry = screen.getByTestId('state-error').querySelector('.ant-btn') as HTMLButtonElement;
    fireEvent.click(retry);
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));
  });

  it('空列表显示「暂无配额层」与新建出口', async () => {
    vi.mocked(client.get).mockResolvedValue(page(true));

    renderPage();

    expect(await screen.findByText('暂无配额层')).toBeTruthy();
    expect(screen.getByTestId('quota-empty-create')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
  });

  it('普通用户深链命中 RequireAdmin 403，不发起列表请求', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'alice', role: 'user' } } as never);

    render(
      <MemoryRouter>
        <RequireAdmin>
          <EmployeeQuotaLayersPage />
        </RequireAdmin>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('require-admin-forbidden')).toBeTruthy();
    expect(screen.getByText('无权访问该页面')).toBeTruthy();
    expect(client.get).not.toHaveBeenCalled();
  });

  it('路由注册为 ADMIN-only 的侧栏/面板页面，普通用户不可见', () => {
    const descriptor = ROUTE_BY_PATH.get('/employee-quota-layers');
    expect(descriptor).toMatchObject({
      labelKey: 'nav.employeeQuotaLayers',
      descriptionKey: 'palette.pageNav.employeeQuotaLayersDesc',
      sidebar: true,
      palette: true,
      adminOnly: true,
    });
    expect(menuRoutes(true).some((r) => r.path === '/employee-quota-layers')).toBe(true);
    expect(menuRoutes(false).some((r) => r.path === '/employee-quota-layers')).toBe(false);
    expect(paletteRoutes(true).some((r) => r.path === '/employee-quota-layers')).toBe(true);
    expect(paletteRoutes(false).some((r) => r.path === '/employee-quota-layers')).toBe(false);
  });
});
