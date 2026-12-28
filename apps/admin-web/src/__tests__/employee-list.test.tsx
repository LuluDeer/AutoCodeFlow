/**
 * EmployeeListPage 列表渲染 / 空态 / 错误态回归。
 *
 * 验收口径（任务书 §4.3 列表页）：
 *  · 列 = 名称 / 岗位 / 状态 / 当前版本 / 更新时间；操作 = 新建、归档；
 *  · 空态、加载态、错误态齐全；列表请求失败不得伪装成「真的 0 个员工」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EmployeeListPage from '../pages/EmployeeListPage';
import { employeesApi } from '../api/employees';
import { useAuthStore } from '../store/auth';

vi.mock('../api/employees', () => ({
  employeesApi: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    archive: vi.fn(),
    listVersions: vi.fn(),
    createVersion: vi.fn(),
    updateVersion: vi.fn(),
    publishVersion: vi.fn(),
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

/** useIsMobile 桩：仅 `(max-width: 768px)` 命中移动端分支。 */
function stubMatchMedia(isMobile: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: isMobile && q.includes('max-width: 768px'),
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const NOW = '2026-12-08T08:00:00.000Z';

const EMPLOYEE_FIXTURE = {
  id: 'emp-1',
  name: '日报员工',
  title: '报表自动化',
  status: 'published',
  currentVersion: { id: 'ver-1', version: 2, status: 'published' },
  updatedAt: NOW,
  createdAt: NOW,
} as never;

beforeEach(() => {
  stubMatchMedia(false);
  vi.mocked(employeesApi.list).mockReset();
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('EmployeeListPage 列表渲染', () => {
  it('列表返回信封行时渲染名称 / 岗位 / 状态 / 当前版本，不出现空态引导', async () => {
    vi.mocked(employeesApi.list).mockResolvedValue({
      items: [EMPLOYEE_FIXTURE],
      total: 1,
    } as never);

    render(
      <MemoryRouter>
        <EmployeeListPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('日报员工')).toBeTruthy();
    expect(screen.getByText('报表自动化')).toBeTruthy();
    expect(screen.getByText('已发布')).toBeTruthy();
    expect(screen.getByText('v2')).toBeTruthy();
    expect(screen.queryByText('暂无数字员工，点击右上角「新建员工」开始')).toBeNull();
  });

  it('卡头使用工具条变体：搜索框与状态筛选同属一个 .cx-card-tools 行容器', async () => {
    vi.mocked(employeesApi.list).mockResolvedValue({
      items: [EMPLOYEE_FIXTURE],
      total: 1,
    } as never);

    const { container } = render(
      <MemoryRouter>
        <EmployeeListPage />
      </MemoryRouter>,
    );

    await screen.findByText('日报员工');
    const head = container.querySelector('.cx-card-head');
    expect(head?.classList.contains('cx-card-head--toolbar')).toBe(true);
    const tools = head?.querySelector('.cx-card-tools');
    expect(tools).toBeTruthy();
    expect(head?.firstElementChild).toBe(tools);
    expect(tools?.querySelector('.ant-input-affix-wrapper')).toBeTruthy();
    expect(tools?.querySelector('.ant-select')).toBeTruthy();
  });

  it('空列表渲染真空态与创建引导，不出现错误块', async () => {
    vi.mocked(employeesApi.list).mockResolvedValue({ items: [], total: 0 } as never);

    render(
      <MemoryRouter>
        <EmployeeListPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('暂无数字员工，点击右上角「新建员工」开始')).toBeTruthy();
    expect(screen.getByText('创建第一个员工')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
  });

  it.each([false, true])('搜索忽略首尾空格，无匹配时可一键恢复列表（移动端：%s）', async (mobile) => {
    stubMatchMedia(mobile);
    vi.mocked(employeesApi.list).mockResolvedValue({ items: [EMPLOYEE_FIXTURE], total: 1 } as never);
    render(<MemoryRouter><EmployeeListPage /></MemoryRouter>);
    await screen.findByText('日报员工');
    const search = screen.getByPlaceholderText('搜索名称、岗位') as HTMLInputElement;
    fireEvent.change(search, { target: { value: '  报表  ' } });
    expect(screen.getByText('日报员工')).toBeTruthy();
    fireEvent.change(search, { target: { value: '无关岗位' } });
    expect(screen.getByText('无匹配员工')).toBeTruthy();
    expect(screen.queryByText('创建第一个员工')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(search.value).toBe('');
    expect(screen.getByText('日报员工')).toBeTruthy();
    expect(employeesApi.list).toHaveBeenCalledTimes(1);
  });

  it('创建弹窗拦截纯空白名称，修改后通过关联表单提交', async () => {
    vi.mocked(employeesApi.list).mockResolvedValue({ items: [], total: 0 } as never);
    vi.mocked(employeesApi.create).mockReset().mockResolvedValue(EMPLOYEE_FIXTURE);
    render(<MemoryRouter><EmployeeListPage /></MemoryRouter>);
    fireEvent.click(await screen.findByText('创建第一个员工'));
    const dialog = within(await screen.findByRole('dialog'));
    const name = dialog.getByPlaceholderText('名称') as HTMLInputElement;
    const submit = dialog.getByRole('button', { name: /创\s*建/ }) as HTMLButtonElement;
    expect(submit.form).toBe(name.form);
    expect(submit.type).toBe('submit');
    fireEvent.change(name, { target: { value: '   ' } });
    fireEvent.submit(name.form!);
    expect(await dialog.findByText('请输入员工名称')).toBeTruthy();
    expect(employeesApi.create).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: '日报员工' } });
    fireEvent.submit(name.form!);
    await waitFor(() => expect(employeesApi.create).toHaveBeenCalledWith({ name: '日报员工' }));
  });

  it('列表请求失败渲染 StateError，空态文案不出现，重试重新发起请求', async () => {
    vi.mocked(employeesApi.list)
      .mockRejectedValueOnce(new Error('网关超时'))
      .mockResolvedValueOnce({ items: [], total: 0 } as never);

    render(
      <MemoryRouter>
        <EmployeeListPage />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(screen.getByText('网关超时')).toBeTruthy();
    expect(screen.queryByText(/暂无数字员工/)).toBeNull();

    screen.getByText('重试').click();
    await waitFor(() => {
      expect(employeesApi.list).toHaveBeenCalledTimes(2);
    });
  });

  it('375：移动卡片呈现名称/状态/更新时间/操作，桌面表格不渲染（AR-381-04）', async () => {
    stubMatchMedia(true);
    vi.mocked(employeesApi.list).mockResolvedValue({
      items: [EMPLOYEE_FIXTURE],
      total: 1,
    } as never);

    const { container } = render(
      <MemoryRouter>
        <EmployeeListPage />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('employee-mobile-list')).toBeTruthy();
    const card = await screen.findByTestId('employee-mobile-card-emp-1');
    expect(within(card).getByText('日报员工')).toBeTruthy();
    expect(within(card).getByText('已发布')).toBeTruthy();
    expect(card.textContent).toContain('更新时间');
    expect(within(card).getByText('详情')).toBeTruthy();
    expect(within(card).getByText('归档')).toBeTruthy();
    // 卡片容器挂 cx-mobile-cards：Switch 命中区/分页宽度规则的作用域锚点。
    expect(container.querySelector('.cx-mobile-cards')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
