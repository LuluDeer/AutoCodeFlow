/**
 * ④ 终态行复活回归：刷新请求在途时完成撤销，慢速旧读不得覆盖新读。
 *
 * 时序：首屏 active → 手动刷新（读 #1 挂起）→ 撤销后重拉（读 #2 返回 revoked）
 * → 读 #1 才带 active 快照返回。最终 UI 必须停在 revoked，且不再出现行内撤销入口。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import EmployeeGrantsPanel from '../pages/employee-detail/EmployeeGrantsPanel';
import { employeesApi, type EmployeeGrant } from '../api/employees';
import { usersApi } from '../api/users';
import { Modal as confirmModal } from '../utils/modal';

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

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const ACTIVE: EmployeeGrant = {
  id: 'grant-active',
  employeeId: 'emp-1',
  userId: 42,
  parentGrantId: null,
  principalKind: 'user',
  principalRef: null,
  capabilitySubset: ['browser'],
  scopeJson: {},
  quota: {},
  deviceBinding: [],
  expiryAt: '2027-01-01T00:00:00.000Z',
  grantedBy: 'admin',
  grantedAt: '2026-12-09T02:00:00.000Z',
  revokedAt: null,
  status: 'active',
  createdAt: '2026-12-09T02:00:00.000Z',
  updatedAt: '2026-12-09T02:00:00.000Z',
};

const REVOKED: EmployeeGrant = {
  ...ACTIVE,
  status: 'revoked',
  capabilitySubset: [],
  revokedAt: '2026-12-09T04:00:00.000Z',
};

function rowRevokeButtons(): HTMLElement[] {
  return Array.from(document.querySelectorAll('.ant-table-tbody tr')).flatMap((row) =>
    within(row as HTMLElement)
      .queryAllByRole('button')
      .filter((button) => (button.textContent ?? '').replace(/\s/g, '') === '撤销'),
  );
}

beforeEach(() => {
  vi.mocked(employeesApi.listGrants).mockReset().mockResolvedValue([]);
  vi.mocked(employeesApi.revokeGrant).mockReset();
  vi.mocked(employeesApi.createGrant).mockReset();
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

describe('授权面板并发读竞态', () => {
  it('撤销后的重拉先返回时，晚到的刷新旧读不得把 revoked 行复活为 active', async () => {
    const staleRead = deferred<EmployeeGrant[]>();
    const postRevokeRead = deferred<EmployeeGrant[]>();
    vi.mocked(employeesApi.listGrants)
      .mockResolvedValueOnce([ACTIVE]) // #0 首屏
      .mockImplementationOnce(() => staleRead.promise) // #1 手动刷新，故意挂起
      .mockImplementationOnce(() => postRevokeRead.promise); // #2 撤销后重拉
    vi.mocked(employeesApi.revokeGrant).mockResolvedValue(REVOKED);

    render(<EmployeeGrantsPanel employeeId="emp-1" capabilities={[]} capabilitiesLoadError={null} />);
    await screen.findByText('#42');
    expect(rowRevokeButtons()).toHaveLength(1);

    // 用户点刷新后立刻撤销：读 #1 在途，revoke 成功后才发出读 #2。
    fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ }));
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(2));

    const confirmSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(rowRevokeButtons()[0]);
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    const confirmProps = confirmSpy.mock.calls[0][0];
    void confirmProps.onOk?.();
    await waitFor(() => expect(employeesApi.listGrants).toHaveBeenCalledTimes(3));

    // 读 #2（撤销后快照）先落定。
    await act(async () => {
      postRevokeRead.resolve([REVOKED]);
      await postRevokeRead.promise;
    });
    expect(await screen.findByText('已撤销')).toBeTruthy();
    expect(rowRevokeButtons()).toHaveLength(0);

    // 读 #1（撤销前快照）晚到：必须整体丢弃，不能恢复 active 状态或操作按钮。
    await act(async () => {
      staleRead.resolve([ACTIVE]);
      await staleRead.promise;
    });
    expect(screen.getByText('已撤销')).toBeTruthy();
    expect(screen.queryByText('生效中')).toBeNull();
    expect(rowRevokeButtons()).toHaveLength(0);
    expect(employeesApi.listGrants).toHaveBeenCalledTimes(3);
  });
});
