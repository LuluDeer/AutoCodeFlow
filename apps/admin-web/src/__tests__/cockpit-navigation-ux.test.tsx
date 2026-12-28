import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listEmployeeWorkItems, type WorkItem } from '../api/employee-work-items';
import { setLanguage } from '../i18n';
import CockpitPage from '../pages/workbench/cockpit/CockpitPage';
import { useAuthStore } from '../store/auth';

vi.mock('../api/employees', () => ({
  employeesApi: { list: vi.fn().mockResolvedValue({ items: [], total: 0 }) },
  getEmployeeOrgTree: vi.fn().mockResolvedValue({ nodes: [], roots: [] }),
}));
vi.mock('../api/employee-work-items', () => ({ listEmployeeWorkItems: vi.fn() }));
vi.mock('../api/employee-decisions', () => ({
  listEmployeeDecisions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
}));

const work = vi.mocked(listEmployeeWorkItems);
const item: WorkItem = {
  id: 'work-1', employeeId: 'employee-1', employeeName: '小语', cloneOwnerName: 'alice',
  businessObjectId: 'biz-1', businessObjectName: '季度招聘方案', priority: 2,
  state: 'blocked', source: 'human', slaExpired: true, dueAt: '2026-10-10T10:00:00Z',
  acceptanceCriteria: { note: '核对招聘计划并提交审批' }, parentWorkItemId: 'parent',
  createdAt: '2026-10-01T10:00:00Z', updatedAt: '2026-10-02T10:00:00Z',
};

function Location() {
  return <output data-testid="location">{useLocation().search}</output>;
}

function openCockpit(width: number) {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: width <= Number(/max-width:\s*(\d+)px/.exec(media)?.[1]),
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
  }));
  render(
    <MemoryRouter initialEntries={['/workbench?view=cockpit&section=work-items&workPage=2&orgQuery=alice']}>
      <CockpitPage />
      <Location />
    </MemoryRouter>,
  );
  const user = userEvent.setup();
  return {
    tab: () => act(async () => { await user.tab(); }),
    keyboard: (keys: string) => act(async () => { await user.keyboard(keys); }),
  };
}

beforeEach(async () => {
  await setLanguage('zh');
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  work.mockReset().mockResolvedValue({ data: [], total: 0, page: 2, pageSize: 20 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('驾驶舱分区导航', () => {
  it('桌面深链标识当前页，Tab + Enter 切回默认分区不丢其他参数，正常空态不提示重试', async () => {
    const user = openCockpit(1440);
    const nav = screen.getByRole('navigation', { name: '驾驶舱面板导航' });
    const current = within(nav).getByRole('button', { name: '工作项', current: 'page' });
    const panel = screen.getByRole('region', { name: '工作项' });
    expect(current.getAttribute('aria-controls')).toBe(panel.id);
    await screen.findByText(/暂无工作项/);
    expect(screen.queryByRole('button', { name: /重试/ })).toBeNull();
    screen.getByTestId('cockpit-refresh').focus();
    await user.tab();
    expect(document.activeElement).toBe(within(nav).getByRole('button', { name: '分身台账' }));
    await user.keyboard('{Enter}');
    expect(within(nav).getByRole('button', { name: '分身台账', current: 'page' })).toBe(document.activeElement);
    expect(current.hasAttribute('aria-current')).toBe(false);
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('?view=cockpit&workPage=2&orgQuery=alice'));
    expect(screen.queryByRole('button', { name: /重试/ })).toBeNull();
  });

  it('平板 Tab 直接到选中的分区，方向键切换分区与说明', async () => {
    const user = openCockpit(1024);
    screen.getByTestId('cockpit-refresh').focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: '工作项', checked: true }));
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: '组织树', checked: true })).toBeTruthy();
    expect(screen.getByRole('region', { name: '组织树' }).textContent).toContain('汇报关系');
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('section=org'));
  });

  it('手机只在导航已吸顶时将新分区带回视口，保留分页和筛选', async () => {
    const user = openCockpit(375);
    const nav = screen.getByRole('navigation', { name: '驾驶舱面板导航' });
    const layout = nav.parentElement!;
    layout.scrollIntoView = vi.fn();
    vi.spyOn(layout, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -700, 327, 2200));
    screen.getByTestId('cockpit-refresh').focus();
    await user.tab();
    const select = within(nav).getByRole('combobox');
    expect(document.activeElement).toBe(select);
    // rc-select 的列表导航读取 which，jsdom 的 userEvent.keyboard 不会填充它。
    fireEvent.keyDown(select, { key: 'Enter', keyCode: 13, which: 13 });
    await screen.findByRole('listbox');
    fireEvent.keyUp(select, { key: 'Enter', keyCode: 13, which: 13 });
    fireEvent.keyDown(select, { key: 'ArrowDown', keyCode: 40, which: 40 });
    fireEvent.keyDown(select, { key: 'Enter', keyCode: 13, which: 13 });
    expect(await screen.findByRole('heading', { name: '组织树', level: 2 })).toBeTruthy();
    expect(layout.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('location').textContent).toBe('?view=cockpit&section=org&workPage=2&orgQuery=alice');
    await act(async () => { fireEvent.click(screen.getByTestId('cockpit-refresh')); });
    expect(layout.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('窄屏工作项保留负责人、状态、截止、可展开详情和翻页', async () => {
    work.mockResolvedValue({ data: [item], total: 41, page: 2, pageSize: 20 });
    openCockpit(390);
    const card = await screen.findByTestId('cockpit-work-mobile-card');
    expect(screen.queryByRole('table')).toBeNull();
    for (const label of ['小语', 'alice', '核对招聘计划并提交审批', '季度招聘方案', '优先级: 2', '人工', '阻塞', '已超时']) {
      expect(card.textContent).toContain(label);
    }
    fireEvent.click(within(card).getByText('工作项详情'));
    expect(card.querySelector('details')?.open).toBe(true);
    expect(within(card).getByTestId('cockpit-work-detail').textContent).toContain('父工作项: parent');
    const list = screen.getByTestId('cockpit-work-mobile-cards');
    list.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByTestId('cockpit-work-frame').querySelector('.ant-pagination-next button')!);
    await waitFor(() => expect(work).toHaveBeenCalledWith('', { page: 3, pageSize: 20 }));
    expect(work).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('location').textContent).toContain('workPage=3');
    expect(list.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('加载失败提供重试，重试成功可回到正常空态', async () => {
    work.mockRejectedValueOnce(new Error('503'));
    openCockpit(375);
    const retry = await screen.findByRole('button', { name: /重试/ });
    expect(work).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    expect(await screen.findByText(/暂无工作项/)).toBeTruthy();
    expect(work).toHaveBeenCalledTimes(2);
    expect(work).toHaveBeenLastCalledWith('', { page: 2, pageSize: 20 });
    expect(screen.queryByRole('button', { name: /重试/ })).toBeNull();
  });

  it('有旧数据时刷新失败仍保留卡片，重试成功后按新结果清空', async () => {
    work.mockResolvedValueOnce({ data: [item], total: 21, page: 2, pageSize: 20 })
      .mockRejectedValueOnce(new Error('503'));
    openCockpit(375);
    await screen.findByTestId('cockpit-work-mobile-card');
    fireEvent.click(screen.getByTestId('cockpit-work-refresh'));
    const banner = await screen.findByTestId('cockpit-work-frame-stale-error');
    expect(screen.getByTestId('cockpit-work-mobile-card').textContent).toContain('季度招聘方案');
    fireEvent.click(within(banner).getByRole('button', { name: /重\s*试/ }));
    await screen.findByText(/暂无工作项/);
    expect(screen.queryByTestId('cockpit-work-frame-stale-error')).toBeNull();
    expect(screen.queryByTestId('cockpit-work-mobile-card')).toBeNull();
    expect(work).toHaveBeenCalledTimes(3);
  });
});
