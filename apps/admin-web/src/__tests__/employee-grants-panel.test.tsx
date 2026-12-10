/**
 * R284-B：员工授权管理面板组件用例。
 *
 * 覆盖验收口径（task-12）：
 *  · 列表渲染：userId / capabilitySubset tags / status / expiryAt / grantedAt /
 *    parentGrantId / 操作列，且仅 active 行出现「撤销」；
 *  · 创建提交 payload 形态：userId 必填、能力子集、projects/resources 逗号输入
 *    转数组、deviceBinding 逗号输入转数组；
 *  · 撤销二次确认：点撤销只弹确认不发请求；取消不发；确认后才调 revoke；
 *  · 错误态：列表失败展示 StateError 且可重试；创建失败走 showApiError(toast)。
 *
 * 归档员工的授权可管理性在 employee-detail.test.tsx 的页面级用例覆盖（面板不接收
 * archived 状态，归档仅停触发器与版本发布，不影响授权管理）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, within, act } from '@testing-library/react';
import EmployeeGrantsPanel from '../pages/employee-detail/EmployeeGrantsPanel';
import { employeesApi, type EmployeeGrant } from '../api/employees';
import type { Capability } from '../api/capabilities';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';
import { formatDateTime } from '../utils/timeFormat';

vi.mock('../api/employees', () => ({
  employeesApi: {
    listGrants: vi.fn(),
    createGrant: vi.fn(),
    revokeGrant: vi.fn(),
  },
}));

// antd Table / Select 的 rc-resize-observer 在 jsdom 无原生实现，需最小桩。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const CAPABILITIES: Capability[] = [
  {
    id: 'cap-1',
    key: 'browser',
    kind: 'skill',
    label: '浏览器',
    description: null,
    version: '1.0.0',
    source: { type: 'builtin' },
    visibility: 'global',
    scope: { mode: 'managed', guidance: 'L2' },
    manifest: {},
    enabled: true,
    createdBy: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'cap-2',
    key: 'filesystem',
    kind: 'skill',
    label: '文件系统',
    description: null,
    version: '1.0.0',
    source: { type: 'builtin' },
    visibility: 'global',
    scope: { mode: 'managed', guidance: 'L2' },
    manifest: {},
    enabled: true,
    createdBy: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

function grantFixture(overrides: Partial<EmployeeGrant> & Pick<EmployeeGrant, 'id' | 'userId' | 'status'>): EmployeeGrant {
  return {
    employeeId: 'emp-1',
    parentGrantId: null,
    principalKind: 'user',
    principalRef: null,
    capabilitySubset: [],
    scopeJson: {},
    quota: {},
    deviceBinding: [],
    expiryAt: null,
    grantedBy: 'admin',
    grantedAt: '2026-12-09T02:00:00.000Z',
    revokedAt: null,
    createdAt: '2026-12-09T02:00:00.000Z',
    updatedAt: '2026-12-09T02:00:00.000Z',
    ...overrides,
  };
}

const ACTIVE_GRANT = grantFixture({
  id: 'grant-active',
  userId: 42,
  status: 'active',
  capabilitySubset: ['browser', 'filesystem'],
  parentGrantId: '11111111-1111-4111-8111-111111111111',
  expiryAt: '2027-01-01T00:00:00.000Z',
});

const REVOKED_GRANT = grantFixture({
  id: 'grant-revoked',
  userId: 43,
  status: 'revoked',
  capabilitySubset: [],
  grantedAt: '2026-12-08T02:00:00.000Z',
  revokedAt: '2026-12-09T03:00:00.000Z',
});

function renderPanel(overrides?: {
  capabilities?: Capability[];
  capabilitiesLoadError?: unknown;
}) {
  return render(
    <EmployeeGrantsPanel
      employeeId="emp-1"
      capabilities={overrides?.capabilities ?? CAPABILITIES}
      capabilitiesLoadError={overrides?.capabilitiesLoadError ?? null}
    />,
  );
}

/** 打开创建弹窗并按标题定位（避免与上一个用例残留的确认弹窗同 role 冲突）。 */
async function openCreateModal(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: /新\s*建\s*授\s*权/ }));
  const title = await screen.findByText('新建员工授权');
  const modal = title.closest('.ant-modal');
  if (!modal) throw new Error('create modal not found');
  return modal as HTMLElement;
}

beforeEach(() => {
  vi.mocked(employeesApi.listGrants).mockReset().mockResolvedValue([]);
  vi.mocked(employeesApi.createGrant).mockReset();
  vi.mocked(employeesApi.revokeGrant).mockReset();
});

afterEach(() => {
  cleanup();
  confirmModal.destroyAll();
  vi.restoreAllMocks();
});

describe('授权列表渲染', () => {
  it('渲染 userId / 能力子集 tags / 状态 / 过期与授权时间 / 父授权，且仅 active 行可撤销', async () => {
    vi.mocked(employeesApi.listGrants).mockResolvedValue([ACTIVE_GRANT, REVOKED_GRANT]);
    renderPanel();

    expect(await screen.findByText('42')).toBeTruthy();
    expect(screen.getByText('43')).toBeTruthy();
    expect(screen.getByText('browser')).toBeTruthy();
    expect(screen.getByText('filesystem')).toBeTruthy();
    expect(screen.getByText('生效中')).toBeTruthy();
    expect(screen.getByText('已撤销')).toBeTruthy();
    expect(screen.getByText(formatDateTime(ACTIVE_GRANT.expiryAt!))).toBeTruthy();
    expect(screen.getByText(formatDateTime(ACTIVE_GRANT.grantedAt))).toBeTruthy();
    expect(screen.getByText('永不过期')).toBeTruthy();
    expect(screen.getByText('11111111-1111-4111-8111-111111111111')).toBeTruthy();

    // 只有 active 行渲染「撤销」；revoked 行无操作入口。
    const revokeButtons = screen
      .getAllByRole('button')
      .filter((button) => /撤\s*销/.test(button.textContent ?? ''));
    expect(revokeButtons).toHaveLength(1);
  });

  it('授权行展示配额摘要：三条规则逐条打印，空配额显示「不限」', async () => {
    vi.mocked(employeesApi.listGrants).mockResolvedValue([
      grantFixture({
        id: 'grant-quota',
        userId: 44,
        status: 'active',
        quota: { dailyRuns: 20, monthlyRuns: 400, maxActive: 3 },
      }),
      grantFixture({ id: 'grant-unlimited', userId: 45, status: 'active', quota: {} }),
    ]);
    renderPanel();

    expect(await screen.findByText('每日 20 · 30 天 400 · 并发 3')).toBeTruthy();
    expect(screen.getByText('不限')).toBeTruthy();
  });

  it('空列表展示空态文案', async () => {
    renderPanel();
    expect(await screen.findByText('暂无授权')).toBeTruthy();
  });

  it('移动端（useIsMobile=true）渲染卡片列表而非表格', async () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: true,
      media: q,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      vi.mocked(employeesApi.listGrants).mockResolvedValue([
        { ...ACTIVE_GRANT, quota: { dailyRuns: 5 } },
      ]);
      renderPanel();
      expect(await screen.findByText('用户 ID: 42')).toBeTruthy();
      expect(screen.getByText('每日 5')).toBeTruthy();
      // 结构级降级：移动端不渲染 antd Table（卡片承载同一行数据）。
      expect(document.querySelector('.ant-table')).toBeNull();
      expect(screen.getByText('browser')).toBeTruthy();
      expect(screen.getByRole('button', { name: /撤\s*销/ })).toBeTruthy();
    } finally {
      window.matchMedia = original;
    }
  });
});

describe('创建授权', () => {
  it('提交 payload：userId 必填，能力子集多选，projects/resources/deviceBinding 逗号输入转数组', async () => {
    vi.mocked(employeesApi.listGrants)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([grantFixture({ id: 'grant-new', userId: 42, status: 'active', capabilitySubset: ['browser'] })]);
    vi.mocked(employeesApi.createGrant).mockResolvedValue(
      grantFixture({ id: 'grant-new', userId: 42, status: 'active', capabilitySubset: ['browser'] }),
    );

    renderPanel();
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(1));

    const modal = await openCreateModal();

    fireEvent.change(within(modal).getByLabelText('用户 ID'), { target: { value: '42' } });
    // antd Select（v6）：在 combobox 上 mouseDown 展开下拉，再点选项。
    fireEvent.mouseDown(within(modal).getByLabelText('能力子集'));
    fireEvent.click(await screen.findByText('浏览器 (browser)'));

    fireEvent.change(within(modal).getByLabelText('项目 ID'), {
      target: { value: ' p1, p2 ,, p1 ' },
    });
    fireEvent.change(within(modal).getByLabelText('资源 ID'), { target: { value: 'r1' } });
    fireEvent.change(within(modal).getByLabelText('设备指纹（可选）'), {
      target: { value: ' dev-a, dev-b ' },
    });

    fireEvent.click(within(modal).getByRole('button', { name: /创\s*建/ }));

    await waitFor(() => expect(employeesApi.createGrant).toHaveBeenCalledTimes(1));
    expect(employeesApi.createGrant).toHaveBeenCalledWith('emp-1', {
      userId: 42,
      capabilitySubset: ['browser'],
      scopeJson: { projects: ['p1', 'p2'], resources: ['r1'] },
      deviceBinding: ['dev-a', 'dev-b'],
    });
    // 创建成功后重新拉取列表，新行出现。
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('42')).toBeTruthy();
  });

  it('提交 payload：有值配额逐条写入 quota，空输入不写键', async () => {
    const created = grantFixture({
      id: 'grant-quota-new',
      userId: 42,
      status: 'active',
      quota: { dailyRuns: 20, monthlyRuns: 400, maxActive: 3 },
    });
    vi.mocked(employeesApi.listGrants)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([created]);
    vi.mocked(employeesApi.createGrant).mockResolvedValue(created);

    renderPanel();
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(1));
    const modal = await openCreateModal();

    fireEvent.change(within(modal).getByLabelText('用户 ID'), { target: { value: '42' } });
    fireEvent.change(within(modal).getByLabelText('每日会话上限'), { target: { value: '20' } });
    fireEvent.change(within(modal).getByLabelText('30 天会话上限'), { target: { value: '400' } });
    fireEvent.change(within(modal).getByLabelText('并发会话上限'), { target: { value: '3' } });
    fireEvent.click(within(modal).getByRole('button', { name: /创\s*建/ }));

    await waitFor(() => expect(employeesApi.createGrant).toHaveBeenCalledTimes(1));
    expect(employeesApi.createGrant).toHaveBeenCalledWith('emp-1', {
      userId: 42,
      quota: { dailyRuns: 20, monthlyRuns: 400, maxActive: 3 },
    });
  });

  it('每日上限大于 30 天上限时走 Form 校验拦截，不发请求', async () => {
    renderPanel();
    const modal = await openCreateModal();

    fireEvent.change(within(modal).getByLabelText('用户 ID'), { target: { value: '42' } });
    fireEvent.change(within(modal).getByLabelText('每日会话上限'), { target: { value: '30' } });
    fireEvent.change(within(modal).getByLabelText('30 天会话上限'), { target: { value: '20' } });
    fireEvent.click(within(modal).getByRole('button', { name: /创\s*建/ }));

    expect(await within(modal).findByText('每日上限不能大于 30 天上限')).toBeTruthy();
    expect(employeesApi.createGrant).not.toHaveBeenCalled();
  });

  it('未填 userId 时字段校验拦截，不发请求', async () => {
    renderPanel();
    const modal = await openCreateModal();
    fireEvent.click(within(modal).getByRole('button', { name: /创\s*建/ }));
    expect(await within(modal).findByText('请输入用户 ID')).toBeTruthy();
    expect(employeesApi.createGrant).not.toHaveBeenCalled();
  });

  it('创建失败走 showApiError：Toast 提示错误信息', async () => {
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
    vi.mocked(employeesApi.createGrant).mockRejectedValue(new Error('越岗：capability 不在员工能力集合内'));
    renderPanel();

    const modal = await openCreateModal();
    fireEvent.change(within(modal).getByLabelText('用户 ID'), { target: { value: '42' } });
    fireEvent.click(within(modal).getByRole('button', { name: /创\s*建/ }));

    await waitFor(() => expect(errorSpy).toHaveBeenCalledTimes(1));
    expect(String(errorSpy.mock.calls[0][0])).toContain('越岗');
    // 失败时 Modal 保持打开，用户可修正后重试。
    expect(screen.getByText('新建员工授权')).toBeTruthy();
  });
});

describe('撤销授权', () => {
  it('点撤销只弹主题化确认（danger）不发请求；取消不发；确认后才 revoke 并刷新', async () => {
    const spy = vi.spyOn(confirmModal, 'confirm');
    vi.mocked(employeesApi.listGrants)
      .mockResolvedValueOnce([ACTIVE_GRANT])
      .mockResolvedValueOnce([{ ...ACTIVE_GRANT, status: 'revoked', revokedAt: '2026-12-09T04:00:00.000Z' }]);
    vi.mocked(employeesApi.revokeGrant).mockResolvedValue({
      ...ACTIVE_GRANT,
      status: 'revoked',
      revokedAt: '2026-12-09T04:00:00.000Z',
    });

    renderPanel();
    const revokeButton = await screen.findByRole('button', { name: /撤\s*销/ });
    fireEvent.click(revokeButton);

    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    const props = spy.mock.calls[0][0];
    expect(props.okButtonProps?.danger).toBe(true);
    expect(String(props.title)).toContain('确认撤销');
    expect(employeesApi.revokeGrant).not.toHaveBeenCalled();

    // 取消：不发请求。
    props.onCancel?.();
    expect(employeesApi.revokeGrant).not.toHaveBeenCalled();

    // 确认：才发 revoke，参数为员工 id + grant id，并刷新列表。
    await act(async () => {
      await props.onOk?.();
    });
    await waitFor(() => expect(employeesApi.revokeGrant).toHaveBeenCalledTimes(1));
    expect(employeesApi.revokeGrant).toHaveBeenCalledWith('emp-1', 'grant-active');
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('已撤销')).toBeTruthy();
  });
});

describe('错误态', () => {
  it('列表加载失败展示 StateError，重试重新请求', async () => {
    vi.mocked(employeesApi.listGrants)
      .mockRejectedValueOnce(new Error('网络错误'))
      .mockResolvedValueOnce([ACTIVE_GRANT]);
    renderPanel();

    expect(await screen.findByText('授权列表加载失败')).toBeTruthy();
    expect(screen.getByText(/网络错误/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('42')).toBeTruthy();
  });

  it('能力列表加载失败时创建弹窗内提示，但授权列表仍可用', async () => {
    renderPanel({ capabilitiesLoadError: new Error('capability down') });
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(1));
    const modal = await openCreateModal();
    expect(within(modal).getByText('能力列表加载失败，暂无法选择能力')).toBeTruthy();
  });
});
