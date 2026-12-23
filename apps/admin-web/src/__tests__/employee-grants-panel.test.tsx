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
import { EmployeeGrantQuotaModal } from '../pages/employee-detail/EmployeeGrantCreateModal';
import { employeesApi, type EmployeeGrant } from '../api/employees';
import { usersApi, type User } from '../api/users';
import type { Capability } from '../api/capabilities';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';
import { formatDateTime } from '../utils/timeFormat';

vi.mock('../api/employees', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/employees')>();
  return {
    ...actual,
    employeesApi: {
      listGrants: vi.fn(),
      createGrant: vi.fn(),
      revokeGrant: vi.fn(),
      updateEmployeeGrantQuota: vi.fn(),
      get: vi.fn(),
      batchCreateGrants: vi.fn(),
      batchRevokeGrants: vi.fn(),
    },
  };
});

vi.mock('../api/users', () => ({
  usersApi: { listAll: vi.fn() },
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
    owner: null,
    backer: null,
    versionPin: null,
    attestation: null,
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
    owner: null,
    backer: null,
    versionPin: null,
    attestation: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

type GrantWithIdentity = EmployeeGrant & {
  username?: string | null;
  email?: string | null;
};

function grantFixture(overrides: Partial<GrantWithIdentity> & Pick<EmployeeGrant, 'id' | 'userId' | 'status'>): GrantWithIdentity {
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

/** DB 已转 expired（清扫/懒失效跑过）——后端读面直接给 expired。 */
const EXPIRED_GRANT = grantFixture({
  id: 'grant-expired',
  userId: 44,
  status: 'expired',
  expiryAt: '2026-01-01T00:00:00.000Z',
  revokedAt: '2026-01-01T00:00:00.000Z',
});

/** DB 仍 active 但 expiryAt 已过（清扫未跑到）——按有效状态必须当 expired。 */
const OVERDUE_ACTIVE_GRANT = grantFixture({
  id: 'grant-overdue',
  userId: 45,
  status: 'active',
  expiryAt: '2020-01-01T00:00:00.000Z',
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

/** 打开 active 行的「调整配额」弹窗。 */
async function openQuotaModal(): Promise<HTMLElement> {
  const buttons = await screen.findAllByRole('button', { name: /调\s*整\s*配\s*额/ });
  fireEvent.click(buttons[0]);
  const title = await screen.findByText('调整授权配额');
  const modal = title.closest('.ant-modal');
  if (!modal) throw new Error('quota modal not found');
  return modal as HTMLElement;
}

beforeEach(() => {
  vi.mocked(employeesApi.listGrants).mockReset().mockResolvedValue([]);
  vi.mocked(employeesApi.createGrant).mockReset();
  vi.mocked(employeesApi.revokeGrant).mockReset();
  vi.mocked(employeesApi.updateEmployeeGrantQuota).mockReset();
  vi.mocked(employeesApi.get).mockReset().mockResolvedValue({ name: '日报助手' } as never);
  vi.mocked(employeesApi.batchCreateGrants).mockReset();
  vi.mocked(employeesApi.batchRevokeGrants).mockReset();
  vi.mocked(usersApi.listAll).mockReset().mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  confirmModal.destroyAll();
  vi.restoreAllMocks();
});

describe('授权列表渲染', () => {
  it('渲染用户身份 / 能力子集 tags / 状态 / 过期与授权时间 / 父授权，且仅 active 行可撤销', async () => {
    vi.mocked(employeesApi.listGrants).mockResolvedValue([ACTIVE_GRANT, REVOKED_GRANT]);
    renderPanel();

    // 无 username/email 时身份回退 #userId（employee-grant-lifecycle-v1 §2.2 B-3）。
    expect(await screen.findByText('#42')).toBeTruthy();
    expect(screen.getByText('#43')).toBeTruthy();
    expect(screen.getByText('browser')).toBeTruthy();
    expect(screen.getByText('filesystem')).toBeTruthy();
    expect(screen.getByText('生效中')).toBeTruthy();
    expect(screen.getByText('已撤销')).toBeTruthy();
    expect(screen.getByText(formatDateTime(ACTIVE_GRANT.expiryAt!))).toBeTruthy();
    expect(screen.getByText(formatDateTime(ACTIVE_GRANT.grantedAt))).toBeTruthy();
    expect(screen.getByText('永不过期')).toBeTruthy();
    expect(screen.getByText('11111111-1111-4111-8111-111111111111')).toBeTruthy();

    // 只有有效 active 行渲染「撤销」；revoked 行无操作入口。用 textContent 精确匹配，
    // 避免把工具栏的「批量撤销」也算进来。
    const revokeButtons = screen
      .getAllByRole('button')
      .filter((button) => (button.textContent ?? '').replace(/\s/g, '') === '撤销');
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

  it('空列表展示统一 Empty 空态（.ant-empty）', async () => {
    renderPanel();
    expect(await screen.findByText('暂无授权')).toBeTruthy();
    const empty = document.querySelector('.ant-empty');
    expect(empty).toBeTruthy();
    expect(empty?.textContent).toContain('暂无授权');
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
      expect(await screen.findByText('用户: #42')).toBeTruthy();
      expect(screen.getByText('每日 5')).toBeTruthy();
      // 结构级降级：移动端不渲染 antd Table（卡片承载同一行数据）。
      expect(document.querySelector('.ant-table')).toBeNull();
      expect(screen.getByText('browser')).toBeTruthy();
      expect(
        screen
          .getAllByRole('button')
          .some((button) => (button.textContent ?? '').replace(/\s/g, '') === '撤销'),
      ).toBe(true);
    } finally {
      window.matchMedia = original;
    }
  });
});

describe('过期状态与身份回退（employee-grant-lifecycle-v1 §2.2 B-3）', () => {
  it('DB expired 与 DB active 但已过期都显示「已过期」，且不露出调整配额/撤销', async () => {
    vi.mocked(employeesApi.listGrants).mockResolvedValue([
      ACTIVE_GRANT,
      EXPIRED_GRANT,
      OVERDUE_ACTIVE_GRANT,
    ]);
    renderPanel();
    await screen.findByText('#42');

    // 两种「过期」都必须显示橙色「已过期」，不能把 DB active 的那行说成「生效中」。
    expect(screen.getAllByText('已过期')).toHaveLength(2);
    expect(screen.getByText('生效中')).toBeTruthy();

    const buttonTexts = () =>
      screen
        .getAllByRole('button')
        .map((button) => (button.textContent ?? '').replace(/\s/g, ''));
    // 三行里只有 ACTIVE_GRANT 一条有效 active ⇒ 两类行内入口各 1 个。
    expect(buttonTexts().filter((text) => text === '调整配额')).toHaveLength(1);
    expect(buttonTexts().filter((text) => text === '撤销')).toHaveLength(1);
  });

  it('用户列按 username → email → #userId 回退，且 username 优先于 email', async () => {
    vi.mocked(employeesApi.listGrants).mockResolvedValue([
      grantFixture({
        id: 'grant-username',
        userId: 51,
        status: 'active',
        username: 'alice',
        email: 'alice@example.com',
      }),
      grantFixture({
        id: 'grant-email',
        userId: 52,
        status: 'active',
        username: null,
        email: 'bob@example.com',
      }),
      grantFixture({
        id: 'grant-fallback',
        userId: 53,
        status: 'active',
        username: null,
        email: null,
      }),
    ]);
    renderPanel();

    expect(await screen.findByText('alice')).toBeTruthy();
    expect(screen.getByText('bob@example.com')).toBeTruthy();
    expect(screen.getByText('#53')).toBeTruthy();
    expect(screen.getAllByText('用户').length).toBeGreaterThanOrEqual(1);
    // username 优先：email 不再作为第二列重复展示（列表没有独立 email 列）。
    expect(screen.queryByText('alice@example.com')).toBeNull();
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
    expect(await screen.findByText('#42')).toBeTruthy();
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

describe('调整配额', () => {
  const QUOTA_GRANT = grantFixture({
    id: 'grant-quota-active',
    userId: 42,
    status: 'active',
    quota: { dailyRuns: 1, monthlyRuns: 30, maxActive: 3 },
  });

  it('打开后字段预填当前 quota：dailyRuns=1 落到输入框（B-2 真栈 D4 回归）', async () => {
    // 直接挂载调整弹窗，隔离面板；覆盖 destroyOnHidden + preserve={false} 下
    // afterOpenChange / initialValues / effect 三条写入路径的预填结果。
    render(
      <EmployeeGrantQuotaModal
        open
        updating={false}
        grant={grantFixture({
          id: 'grant-prefill',
          userId: 42,
          status: 'active',
          quota: { dailyRuns: 1 },
        })}
        onOk={() => {}}
        onCancel={() => {}}
      />,
    );

    const daily = (await screen.findByLabelText('每日会话上限')) as HTMLInputElement;
    expect(daily.value).toBe('1');
    expect(((await screen.findByLabelText('30 天会话上限')) as HTMLInputElement).value).toBe('');
  });

  it('仅 active 行出现「调整配额」入口，撤销行不出现', async () => {
    vi.mocked(employeesApi.listGrants).mockResolvedValue([QUOTA_GRANT, REVOKED_GRANT]);
    renderPanel();
    await screen.findByText('#42');

    const buttons = screen.getAllByRole('button').filter((b) => /调\s*整\s*配\s*额/.test(b.textContent ?? ''));
    expect(buttons).toHaveLength(1);
  });

  it('预填当前配额；提交三键（空输入 null 清规则）→ PATCH → 成功后重拉列表', async () => {
    const updated = { ...QUOTA_GRANT, quota: { dailyRuns: 2 } };
    vi.mocked(employeesApi.listGrants)
      .mockResolvedValueOnce([QUOTA_GRANT])
      .mockResolvedValueOnce([updated]);
    vi.mocked(employeesApi.updateEmployeeGrantQuota).mockResolvedValue(updated);
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    renderPanel();
    const modal = await openQuotaModal();
    expect((within(modal).getByLabelText('每日会话上限') as HTMLInputElement).value).toBe('1');
    expect((within(modal).getByLabelText('30 天会话上限') as HTMLInputElement).value).toBe('30');
    expect((within(modal).getByLabelText('并发会话上限') as HTMLInputElement).value).toBe('3');

    fireEvent.change(within(modal).getByLabelText('每日会话上限'), { target: { value: '2' } });
    // 清空另两条规则 → 提交 null（后端清规则），不是省略、也不是原值。
    fireEvent.change(within(modal).getByLabelText('30 天会话上限'), { target: { value: '' } });
    fireEvent.change(within(modal).getByLabelText('并发会话上限'), { target: { value: '' } });
    fireEvent.click(within(modal).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => expect(employeesApi.updateEmployeeGrantQuota).toHaveBeenCalledTimes(1));
    expect(employeesApi.updateEmployeeGrantQuota).toHaveBeenCalledWith('emp-1', 'grant-quota-active', {
      dailyRuns: 2,
      monthlyRuns: null,
      maxActive: null,
    });
    // 成功后必须 fetchGrants()：列表回到第二份假数据，配额摘要随之更新。
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('每日 2')).toBeTruthy();
    expect(successSpy).toHaveBeenCalledWith('配额已更新');
    // 弹窗关闭走 antd CSSMotion，jsdom 下节点可能延迟卸载；用成功提示 + 列表刷新证明流程闭环。
  });

  it('dailyRuns > monthlyRuns 时共用校验拦截，不发 PATCH', async () => {
    vi.mocked(employeesApi.listGrants).mockResolvedValue([QUOTA_GRANT]);
    renderPanel();
    const modal = await openQuotaModal();

    fireEvent.change(within(modal).getByLabelText('每日会话上限'), { target: { value: '40' } });
    fireEvent.click(within(modal).getByRole('button', { name: /保\s*存/ }));

    expect(await within(modal).findByText('每日上限不能大于 30 天上限')).toBeTruthy();
    expect(employeesApi.updateEmployeeGrantQuota).not.toHaveBeenCalled();
  });

  it('PATCH 失败不吞错：toast 提示且弹窗保持打开', async () => {
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
    vi.mocked(employeesApi.listGrants).mockResolvedValue([QUOTA_GRANT]);
    vi.mocked(employeesApi.updateEmployeeGrantQuota).mockRejectedValue(
      { errorCode: 'VALIDATION_FAILED', message: 'dailyRuns 必须 <= monthlyRuns' } as never,
    );

    renderPanel();
    const modal = await openQuotaModal();
    fireEvent.click(within(modal).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => expect(errorSpy).toHaveBeenCalledTimes(1));
    expect(employeesApi.listGrants).toHaveBeenCalledTimes(1);
    expect(screen.getByText('调整授权配额')).toBeTruthy();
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
    await screen.findByText('#42');
    // 精确匹配行内「撤销」按钮：工具栏的「批量撤销」不能被误点。
    const revokeButton = (await screen.findAllByRole('button')).find(
      (button) => (button.textContent ?? '').replace(/\s/g, '') === '撤销',
    );
    expect(revokeButton).toBeTruthy();
    fireEvent.click(revokeButton!);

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

const BATCH_USERS: User[] = [
  {
    id: 11,
    username: 'alice',
    email: 'alice@example.com',
    role: 'user',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    isActive: true,
  },
  {
    id: 22,
    username: 'bob',
    email: 'bob@example.com',
    role: 'user',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    isActive: true,
  },
  {
    id: 33,
    username: 'carol',
    email: 'carol@example.com',
    role: 'user',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    isActive: false,
  },
];

/** 打开面板里的「批量授权」弹窗（按钮在自包含组件内渲染）。 */
async function openBatchModal(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: /批\s*量\s*授\s*权/ }));
  const title = await screen.findByText('批量发放员工授权');
  const modal = title.closest('.ant-modal');
  if (!modal) throw new Error('batch modal not found');
  return modal as HTMLElement;
}

describe('批量授权（employee-grant-batch-v1 §2.2 B-2）', () => {
  it('多选 2 名用户 → 整批共同 quota payload（无能力收窄）→ 结果提示 + 重拉', async () => {
    vi.mocked(usersApi.listAll).mockResolvedValue(BATCH_USERS);
    vi.mocked(employeesApi.listGrants)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([ACTIVE_GRANT]);
    vi.mocked(employeesApi.batchCreateGrants).mockResolvedValue({
      created: 2,
      skipped: 0,
      createdGrantIds: ['g1', 'g2'],
      skippedUserIds: [],
    });
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    renderPanel();
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(1));
    const modal = await openBatchModal();
    // 表头 1 个全选框 + 3 行各 1 个；候选加载完成后才可勾选。
    await waitFor(() => expect(within(modal).getAllByRole('checkbox')).toHaveLength(4));
    const boxes = within(modal).getAllByRole('checkbox');
    fireEvent.click(boxes[1]);
    fireEvent.click(boxes[2]);

    expect(within(modal).getByText(/已选 2 \/ 200 名用户/)).toBeTruthy();
    expect(within(modal).getByText(/将向 2 名用户发放.*日报助手/)).toBeTruthy();
    fireEvent.change(within(modal).getByLabelText('每日会话上限'), {
      target: { value: '5' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: /确\s*认\s*发\s*放/ }));

    await waitFor(() => expect(employeesApi.batchCreateGrants).toHaveBeenCalledTimes(1));
    expect(employeesApi.batchCreateGrants).toHaveBeenCalledWith('emp-1', {
      userIds: [11, 22],
      quota: { dailyRuns: 5 },
    });
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(2));
    expect(successSpy).toHaveBeenCalledWith(expect.stringContaining('新建 2 条，跳过 0 条'));
  });

  it('按用户名 / 姓名过滤候选，已选数随勾选更新', async () => {
    vi.mocked(usersApi.listAll).mockResolvedValue(BATCH_USERS);
    renderPanel();
    const modal = await openBatchModal();
    await waitFor(() => expect(within(modal).getAllByRole('checkbox')).toHaveLength(4));

    fireEvent.change(
      within(modal).getByPlaceholderText('按用户名 / 姓名搜索用户'),
      { target: { value: 'bob' } },
    );
    expect(within(modal).queryByText('alice')).toBeNull();
    expect(within(modal).getByText('bob')).toBeTruthy();
    fireEvent.click(within(modal).getAllByRole('checkbox')[1]);
    expect(within(modal).getByText(/已选 1 \/ 200 名用户/)).toBeTruthy();
  });

  it('提交失败：toast 提示错误，弹窗保持打开且不重拉列表', async () => {
    vi.mocked(usersApi.listAll).mockResolvedValue(BATCH_USERS);
    vi.mocked(employeesApi.listGrants).mockResolvedValue([]);
    vi.mocked(employeesApi.batchCreateGrants).mockRejectedValue(
      new Error('批量授权服务端失败'),
    );
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);

    renderPanel();
    const modal = await openBatchModal();
    await waitFor(() => expect(within(modal).getAllByRole('checkbox')).toHaveLength(4));
    fireEvent.click(within(modal).getAllByRole('checkbox')[1]);
    fireEvent.click(within(modal).getByRole('button', { name: /确\s*认\s*发\s*放/ }));

    await waitFor(() => expect(errorSpy).toHaveBeenCalledTimes(1));
    expect(employeesApi.listGrants).toHaveBeenCalledTimes(1);
    expect(within(modal).getByText('批量发放员工授权')).toBeTruthy();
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
    expect(await screen.findByText('#42')).toBeTruthy();
  });

  it('能力列表加载失败时创建弹窗内提示，但授权列表仍可用', async () => {
    renderPanel({ capabilitiesLoadError: new Error('capability down') });
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(1));
    const modal = await openCreateModal();
    expect(within(modal).getByText('能力列表加载失败，暂无法选择能力')).toBeTruthy();
  });
});
