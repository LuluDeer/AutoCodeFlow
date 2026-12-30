/**
 * EmployeeDetailPage 版本倒序与发布二次确认回归。
 *
 * 验收口径（任务书 §4.3 详情页）：
 *  · 版本列表倒序（版本号、状态、发布时间、changelog）；
 *  · 发布按钮带二次确认：点「发布」只弹确认、不发请求；点确认才发 publish 请求；
 *    点取消不发请求；确认文案必须提示「发布后旧版本将标记为 deprecated」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, act, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import EmployeeDetailPage from '../pages/EmployeeDetailPage';
import { employeesApi, type EmployeeVersion } from '../api/employees';
import { capabilitiesApi } from '../api/capabilities';
import { listAuditActions } from '../api/audit-actions';
import { Modal as confirmModal } from '../utils/modal';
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
    listGrants: vi.fn(),
    createGrant: vi.fn(),
    revokeGrant: vi.fn(),
    listAppointments: vi.fn(),
    reactivate: vi.fn(),
  },
  getEmployeeOrgTree: vi.fn(),
  getEmployeeReports: vi.fn(),
}));
vi.mock('../api/capabilities', () => ({
  capabilitiesApi: { list: vi.fn() },
}));
vi.mock('../api/audit-actions', () => ({
  listAuditActions: vi.fn(),
  AUDIT_ACTION_PAGE_SIZE: 50,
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

const originalMatchMedia = window.matchMedia;

/** useIsMobile 只认 '(max-width: 768px)'；true 模拟 375 视口。 */
function setMobile(mobile: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: mobile && query === '(max-width: 768px)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const EMPLOYEE = {
  id: 'emp-1',
  name: '日报员工',
  title: '报表自动化',
  status: 'draft',
  currentVersion: null,
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-08T08:00:00.000Z',
} as never;

function versionFixture(overrides: Partial<EmployeeVersion> & Pick<EmployeeVersion, 'id' | 'version' | 'status'>): EmployeeVersion {
  return {
    employeeId: 'emp-1',
    personaPrompt: '',
    capabilitySet: [],
    memoryPolicy: {},
    triggerConfig: [],
    approvalPolicy: {},
    changelog: null,
    publishedBy: null,
    publishedAt: null,
    createdAt: '2026-12-01T08:00:00.000Z',
    ...overrides,
  };
}

// 后端契约为倒序；夹具故意乱序返回，验证页面侧按 version 降序兜底排序。
const VERSIONS = [
  versionFixture({ id: 'ver-1', version: 1, status: 'published', publishedAt: '2026-12-02T08:00:00.000Z', changelog: '首版' }),
  versionFixture({ id: 'ver-3', version: 3, status: 'draft', changelog: '第三次迭代' }),
  versionFixture({ id: 'ver-2', version: 2, status: 'deprecated', changelog: '旧版' }),
];

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-probe">{`${location.pathname}${location.search}`}</div>;
}

function renderDetail(initialEntry = '/employees/emp-1') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <LocationProbe />
      <Routes>
        <Route path="/employees/:id" element={<EmployeeDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(employeesApi.get).mockReset().mockResolvedValue(EMPLOYEE);
  vi.mocked(employeesApi.listVersions).mockReset().mockResolvedValue(VERSIONS);
  vi.mocked(employeesApi.publishVersion).mockReset().mockResolvedValue(VERSIONS[1]);
  vi.mocked(employeesApi.listGrants).mockReset().mockResolvedValue([]);
  vi.mocked(employeesApi.createGrant).mockReset();
  vi.mocked(employeesApi.revokeGrant).mockReset();
  vi.mocked(employeesApi.listAppointments)
    .mockReset()
    .mockResolvedValue({ data: [], total: 0, limit: 50 });
  vi.mocked(employeesApi.reactivate).mockReset();
  vi.mocked(capabilitiesApi.list).mockReset().mockResolvedValue([]);
  vi.mocked(listAuditActions).mockReset().mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 50 });
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.matchMedia = originalMatchMedia;
});

describe('版本列表倒序', () => {
  it('夹具乱序返回时，表格按版本号 3 → 2 → 1 降序渲染', async () => {
    renderDetail();

    await screen.findAllByText('第三次迭代');

    const versionTags = Array.from(document.querySelectorAll('.ant-tag'))
      .map((el) => el.textContent?.trim())
      .filter((text): text is string => /^v\d+$/.test(text ?? ''));
    expect(versionTags).toEqual(['v3', 'v2', 'v1']);
  });
});

describe('发布二次确认', () => {
  it('点「发布」只弹确认不发请求；取消不发；确认后才 publishVersion', async () => {
    const spy = vi.spyOn(confirmModal, 'confirm');
    renderDetail();

    const publishButton = await screen.findByTestId('publish-version-button');
    publishButton.click();

    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    // 确认文案必须提示旧版本将被标记 deprecated
    const content = String(spy.mock.calls[0][0].content);
    expect(content).toMatch(/deprecated|旧版本/);
    // 弹窗打开瞬间 publish 端点未被调用
    expect(employeesApi.publishVersion).not.toHaveBeenCalled();

    // 取消：不发请求
    spy.mock.calls[0][0].onCancel?.();
    expect(employeesApi.publishVersion).not.toHaveBeenCalled();

    // 真实弹窗只 settle 一次：重新点「发布」打开第二个独立确认实例。
    fireEvent.click(publishButton);
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));

    // 确认：才发 publish 请求，参数为员工 id + 选中草稿版本 id
    await act(async () => {
      await spy.mock.calls[1][0].onOk?.();
    });
    await waitFor(() => {
      expect(employeesApi.publishVersion).toHaveBeenCalledTimes(1);
    });
    expect(employeesApi.publishVersion).toHaveBeenCalledWith('emp-1', 'ver-3');
  });
});

/**
 * R282-D 回归：归档员工的草稿版本发布入口。
 *
 * 后端 b3787967 给 publish() 补了归档守卫（归档员工一律 400「已归档的员工
 * 不可发布版本」），但详情页仍按「草稿即可发布」渲染可点击的「发布」按钮：
 * 用户点确认、走完二次确认后才被后端拒绝。归档后「新建版本」已禁用（同页
 * 已有 tooltip），发布入口必须同口径。
 */
describe('归档员工的草稿版本', () => {
  it('发布按钮禁用，且归档提示与后端守卫同口径（不可再新建版本或发布）', async () => {
    const archivedEmployee = { ...(EMPLOYEE as unknown as Record<string, unknown>), status: 'archived' };
    vi.mocked(employeesApi.get).mockResolvedValue(archivedEmployee as never);
    renderDetail();

    // currentVersion=null ⇒ 默认选中倒序第一条（ver-3 draft），编辑器渲染发布入口
    const publishButton = (await screen.findByTestId('publish-version-button')) as HTMLButtonElement;
    expect(publishButton.disabled).toBe(true);

    // 归档提示不再宣称「不可再编辑」（草稿 PATCH 后端仍允许），而是点名真实后果
    expect(screen.getByText(/不可再新建版本或发布/)).toBeTruthy();
  });

  it('归档员工仍可管理授权：授权面板照常加载，新建授权入口可用', async () => {
    const archivedEmployee = { ...(EMPLOYEE as unknown as Record<string, unknown>), status: 'archived' };
    vi.mocked(employeesApi.get).mockResolvedValue(archivedEmployee as never);
    renderDetail();

    const grantsTab = await screen.findByRole('tab', { name: /授权与权限/ });
    fireEvent.click(grantsTab);

    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledWith('emp-1'));
    const createButton = (await screen.findByRole('button', {
      name: /新\s*建\s*授\s*权/,
    })) as HTMLButtonElement;
    expect(createButton.disabled).toBe(false);
  });
});

/**
 * S4：员工详情 7 段卡片收敛为 4 个 Tab，Tab 状态写 URL ?tab=。
 * 验收口径：深链直接恢复目标 Tab；点击切换回写 URL；面包屑/标题不暴露裸 ID。
 */
describe('S4 Tab 深链与面包屑', () => {
  it('P3-UI：新增「工作项」「组织」两个 Tab 可见', async () => {
    renderDetail();

    expect(await screen.findByRole('tab', { name: /工作项/ })).toBeTruthy();
    expect(await screen.findByRole('tab', { name: /组织/ })).toBeTruthy();
  });

  it('?tab=grants 深链直接恢复「授权与权限」Tab', async () => {
    renderDetail('/employees/emp-1?tab=grants');

    const grantsTab = await screen.findByRole('tab', { name: /授权与权限/ });
    await waitFor(() => expect(grantsTab.getAttribute('aria-selected')).toBe('true'));
    expect(await screen.findByTestId('emp-tab-grants')).toBeTruthy();
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledWith('emp-1'));
    expect(screen.getByTestId('location-probe').textContent).toBe('/employees/emp-1?tab=grants');
  });

  it('点击 Tab 会把 ?tab= 写回 URL，并保留其他查询参数', async () => {
    renderDetail('/employees/emp-1?project=proj-1');

    const auditTab = await screen.findByRole('tab', { name: /审计与记忆/ });
    fireEvent.click(auditTab);

    await waitFor(() =>
      expect(screen.getByTestId('location-probe').textContent).toBe(
        '/employees/emp-1?project=proj-1&tab=audit',
      ),
    );
    expect(await screen.findByTestId('emp-tab-audit')).toBeTruthy();
  });

  it('非法 ?tab= 回退概览，不渲染空白内容区', async () => {
    renderDetail('/employees/emp-1?tab=history');

    const overviewTab = await screen.findByRole('tab', { name: /概览/ });
    await waitFor(() => expect(overviewTab.getAttribute('aria-selected')).toBe('true'));
    expect(await screen.findByTestId('emp-tab-overview')).toBeTruthy();
  });

  it('页头面包屑只出现一条，显示员工名称且不含裸 ID', async () => {
    renderDetail();
    await screen.findAllByText('日报员工');

    const crumbs = document.querySelectorAll('.acf-page-crumb');
    expect(crumbs).toHaveLength(1);
    expect(crumbs[0].textContent).toContain('日报员工');
    expect(crumbs[0].textContent).not.toContain('emp-1');
    expect(document.querySelector('.acf-page-title')?.textContent).toBe('日报员工');
    expect(document.querySelector('.acf-page-title')?.textContent).not.toContain('emp-1');
  });
});

/**
 * R10-05：版本列表失败与员工本体失败必须分离。
 * 口径：错误块只有面板级一条、文案点名「版本列表」、重试只重试 versions。
 */
describe('R10-05 版本列表错误态', () => {
  it('只让 versions 500 时仅一条面板级错误块，重试只重试版本列表', async () => {
    vi.mocked(employeesApi.listVersions)
      .mockRejectedValueOnce(new Error('internal server error'))
      .mockResolvedValueOnce(VERSIONS);

    renderDetail();

    // 员工本体 200：姓名 / 标题照常显示，基本信息表单仍在。
    await screen.findAllByText('日报员工');
    const errors = await screen.findAllByTestId('state-error');
    expect(errors).toHaveLength(1);
    expect(errors[0].textContent).toContain('版本列表加载失败');
    expect(screen.getByText('报表自动化')).toBeTruthy();

    fireEvent.click(within(errors[0]).getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(employeesApi.listVersions).toHaveBeenCalledTimes(2));
    // 页面级刷新没有搭车重拉员工本体。
    expect(employeesApi.get).toHaveBeenCalledTimes(1);
    await screen.findAllByText('第三次迭代');
  });
});

/** R10-06：375 视口概览 Tab 的版本表必须卡片化，不得再撑出整页横滑。 */
describe('R10-06 版本列表移动卡片', () => {
  it('≤768px 渲染 3 张版本卡、无表格，版本/状态/时间/操作可达', async () => {
    setMobile(true);
    renderDetail();

    const cards = await screen.findAllByTestId('version-mobile-card');
    expect(cards).toHaveLength(3);
    expect(document.querySelector('.ant-table')).toBeNull();

    expect(within(cards[0]).getByText('v3')).toBeTruthy();
    expect(within(cards[0]).getByText('草稿')).toBeTruthy();
    expect(within(cards[0]).getByText('第三次迭代')).toBeTruthy();
    expect(within(cards[0]).getByRole('button', { name: /查\s*看/ })).toBeTruthy();
  });
});
