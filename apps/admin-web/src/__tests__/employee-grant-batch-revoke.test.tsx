/**
 * 批量撤销员工授权（employee-grant-lifecycle-v1 §2.2 B-2）组件用例。
 *
 * 覆盖验收口径：
 *  · 只列有效 active（排除 revoked / expired / DB active 但已过期 / 无 userId 的
 *    system 行），表头全选 = 勾选全部可撤销行；
 *  · 勾选 → payload（userIds 映射 + reason trim 后为空不传）→ 成功 toast 含
 *    revoked/skipped → onRevoked() 触发面板重拉；
 *  · 成功后弹窗保持打开且保留勾选：同批重提拿到 revoked=0 / skipped=N（幂等，
 *    D4 浏览器验收路径）；
 *  · 失败 showApiError、不关闭、不重拉；
 *  · 无 active 行时 trigger 禁用并提示「没有可撤销的授权」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import EmployeeGrantsPanel from '../pages/employee-detail/EmployeeGrantsPanel';
import { employeesApi, type EmployeeGrant } from '../api/employees';
import { usersApi } from '../api/users';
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

// antd Table 的 rc-resize-observer 在 jsdom 无原生实现，需最小桩。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

type GrantWithIdentity = EmployeeGrant & {
  username?: string | null;
  email?: string | null;
};

function grantFixture(
  overrides: Partial<GrantWithIdentity> & Pick<EmployeeGrant, 'id' | 'userId' | 'status'>,
): GrantWithIdentity {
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

const ALICE = grantFixture({
  id: 'grant-alice',
  userId: 42,
  status: 'active',
  username: 'alice',
  email: 'alice@example.com',
  expiryAt: '2027-01-01T00:00:00.000Z',
  quota: { dailyRuns: 5 },
});

const BOB = grantFixture({
  id: 'grant-bob',
  userId: 43,
  status: 'active',
  username: 'bob',
  email: 'bob@example.com',
});

const CAROL_EXPIRED = grantFixture({
  id: 'grant-carol',
  userId: 44,
  status: 'expired',
  username: 'carol',
  email: 'carol@example.com',
  expiryAt: '2026-01-01T00:00:00.000Z',
  revokedAt: '2026-01-01T00:00:00.000Z',
});

const DAVE_REVOKED = grantFixture({
  id: 'grant-dave',
  userId: 45,
  status: 'revoked',
  username: 'dave',
  email: 'dave@example.com',
  revokedAt: '2026-12-09T03:00:00.000Z',
});

/** system 主体：DB 仍 active，但没有 userId，批量端点无法按 userId 撤销。 */
const SYSTEM_ACTIVE = grantFixture({
  id: 'grant-system',
  userId: null,
  status: 'active',
  username: null,
  email: null,
  principalKind: 'system',
  principalRef: 'scheduler',
});

function renderPanel() {
  return render(
    <EmployeeGrantsPanel employeeId="emp-1" capabilities={[]} capabilitiesLoadError={null} />,
  );
}

/** 按 textContent（去空白）精确定位按钮，避免「批量撤销」被「撤销」误命中。 */
async function findButton(text: string): Promise<HTMLButtonElement> {
  const button = (await screen.findAllByRole('button')).find(
    (candidate) => (candidate.textContent ?? '').replace(/\s/g, '') === text,
  );
  if (!button) throw new Error(`button not found: ${text}`);
  return button as HTMLButtonElement;
}

/** 打开自包含的批量撤销弹窗（按钮在组件内部渲染）。 */
async function openBatchRevokeModal(): Promise<HTMLElement> {
  const trigger = await findButton('批量撤销');
  // 列表加载前 trigger 是 disabled（无 active 行）；等它启用后再点，
  // 否则 fireEvent.click 打在 disabled 按钮上不会打开弹窗。
  await waitFor(() => expect(trigger.disabled).toBe(false));
  fireEvent.click(trigger);
  const title = await screen.findByText('批量撤销员工授权');
  const modal = title.closest('.ant-modal');
  if (!modal) throw new Error('batch revoke modal not found');
  return modal as HTMLElement;
}

beforeEach(() => {
  vi.mocked(employeesApi.listGrants).mockReset().mockResolvedValue([]);
  vi.mocked(employeesApi.batchRevokeGrants).mockReset();
  vi.mocked(employeesApi.get).mockReset().mockResolvedValue({ name: '日报助手' } as never);
  vi.mocked(employeesApi.batchCreateGrants).mockReset();
  vi.mocked(usersApi.listAll).mockReset().mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('批量撤销弹窗（employee-grant-lifecycle-v1 §2.2 B-2）', () => {
  it('只列有效 active → 全选 2 条 → payload 含 reason → toast + 重拉；同批重提得到幂等结果', async () => {
    vi.mocked(employeesApi.listGrants)
      .mockResolvedValueOnce([ALICE, BOB, CAROL_EXPIRED, DAVE_REVOKED, SYSTEM_ACTIVE])
      .mockResolvedValueOnce([]);
    vi.mocked(employeesApi.batchRevokeGrants)
      .mockResolvedValueOnce({
        revoked: 2,
        skipped: 0,
        revokedGrantIds: ['grant-alice', 'grant-bob'],
        skippedUserIds: [],
      })
      .mockResolvedValueOnce({
        revoked: 0,
        skipped: 2,
        revokedGrantIds: [],
        skippedUserIds: [42, 43],
      });
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    renderPanel();
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(1));
    const modal = await openBatchRevokeModal();

    // 表头全选 + 2 行；expired / revoked / system 行不出现。
    await waitFor(() => expect(within(modal).getAllByRole('checkbox')).toHaveLength(3));
    expect(within(modal).queryByText('carol')).toBeNull();
    expect(within(modal).queryByText('dave')).toBeNull();
    expect(within(modal).queryByText('scheduler')).toBeNull();
    expect(within(modal).getByText(formatDateTime(ALICE.expiryAt!))).toBeTruthy();
    expect(within(modal).getByText('每日 5')).toBeTruthy();

    fireEvent.click(within(modal).getAllByRole('checkbox')[0]);
    expect(within(modal).getByText('已选 2 条')).toBeTruthy();
    expect(
      within(modal).getByText('将撤销 2 条授权，相关用户将立即失去该员工的访问权限'),
    ).toBeTruthy();

    fireEvent.change(within(modal).getByLabelText('撤销原因（可选）'), {
      target: { value: '  离职交接  ' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: /确认撤销/ }));

    await waitFor(() => expect(employeesApi.batchRevokeGrants).toHaveBeenCalledTimes(1));
    expect(employeesApi.batchRevokeGrants).toHaveBeenCalledWith('emp-1', {
      userIds: [42, 43],
      reason: '离职交接',
    });
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(2));
    expect(successSpy).toHaveBeenNthCalledWith(
      1,
      '批量撤销完成：撤销 2 条，跳过 0 条',
    );

    // 成功后保持打开且保留勾选：同批重提 → revoked=0 / skipped=2（幂等）。
    expect(screen.getByText('批量撤销员工授权')).toBeTruthy();
    expect(within(modal).getByText('已选 2 条')).toBeTruthy();
    const okAgain = within(modal).getByRole('button', {
      name: /确认撤销/,
    }) as HTMLButtonElement;
    // 第一次提交的 confirmLoading 尚未落定时按钮是 disabled 的，直接点会被吞。
    await waitFor(() => expect(okAgain.disabled).toBe(false));
    fireEvent.click(okAgain);

    await waitFor(() => expect(employeesApi.batchRevokeGrants).toHaveBeenCalledTimes(2));
    expect(employeesApi.batchRevokeGrants).toHaveBeenNthCalledWith(2, 'emp-1', {
      userIds: [42, 43],
      reason: '离职交接',
    });
    await waitFor(() =>
      expect(successSpy).toHaveBeenNthCalledWith(
        2,
        '批量撤销完成：撤销 0 条，跳过 2 条',
      ),
    );
  });

  it('单条勾选且 reason 留空：payload 不含 reason 键', async () => {
    vi.mocked(employeesApi.listGrants).mockResolvedValue([ALICE, BOB]);
    vi.mocked(employeesApi.batchRevokeGrants).mockResolvedValue({
      revoked: 1,
      skipped: 0,
      revokedGrantIds: ['grant-alice'],
      skippedUserIds: [],
    });
    vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    renderPanel();
    const modal = await openBatchRevokeModal();
    await waitFor(() => expect(within(modal).getAllByRole('checkbox')).toHaveLength(3));

    fireEvent.click(within(modal).getAllByRole('checkbox')[1]);
    expect(within(modal).getByText('已选 1 条')).toBeTruthy();
    // 只输入空白 = 未填，提交时不得带 reason。
    fireEvent.change(within(modal).getByLabelText('撤销原因（可选）'), {
      target: { value: '   ' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: /确认撤销/ }));

    await waitFor(() => expect(employeesApi.batchRevokeGrants).toHaveBeenCalledTimes(1));
    expect(employeesApi.batchRevokeGrants).toHaveBeenCalledWith('emp-1', {
      userIds: [42],
    });
  });

  it('提交失败：showApiError、弹窗保持打开且不重拉列表', async () => {
    vi.mocked(employeesApi.listGrants).mockResolvedValue([ALICE]);
    vi.mocked(employeesApi.batchRevokeGrants).mockRejectedValue(
      { errorCode: 'VALIDATION_FAILED', message: 'userId 不存在' } as never,
    );
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);

    renderPanel();
    const modal = await openBatchRevokeModal();
    await waitFor(() => expect(within(modal).getAllByRole('checkbox')).toHaveLength(2));
    fireEvent.click(within(modal).getAllByRole('checkbox')[1]);
    fireEvent.click(within(modal).getByRole('button', { name: /确认撤销/ }));

    await waitFor(() => expect(errorSpy).toHaveBeenCalledTimes(1));
    expect(employeesApi.listGrants).toHaveBeenCalledTimes(1);
    expect(screen.getByText('批量撤销员工授权')).toBeTruthy();
  });

  it('无 active 行时 trigger 禁用并提示「没有可撤销的授权」', async () => {
    vi.mocked(employeesApi.listGrants).mockResolvedValue([CAROL_EXPIRED, DAVE_REVOKED]);
    renderPanel();
    await screen.findByText('已过期');

    const trigger = await findButton('批量撤销');
    expect(trigger.disabled).toBe(true);
    expect(screen.getByTitle('没有可撤销的授权')).toBeTruthy();
    expect(screen.queryByText('批量撤销员工授权')).toBeNull();
  });
});
