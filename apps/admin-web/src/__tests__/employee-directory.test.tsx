/**
 * 员工授权申请 v1 · 用户端「发现员工」切片 B 组件/页面用例（单测 / 内存替身级）。
 *
 * 覆盖契约 §2.2 B-1 的用户可见路径：
 *  · 抽屉打开加载第 1 页（pageSize 20），行内头像/姓名/岗位/能力数 + 三种 grantState；
 *  · 可申请行「申请开通」→ 理由 TextArea（≤500，trim 空不传）→ 确认提交；
 *  · 成功后 toast + 重拉目录（行变待审批）；失败 showApiError 且保留弹窗；
 *  · 加载 / 空 / 错误重试三态；底部「我的申请」状态与拒绝原因；
 *  · 工作台「发现员工」入口出现/点击（含「我的员工」为空时仍可见）与页面接线。
 *
 * HTTP 边界全部 mock；不证明真实后端持久化与浏览器路径（分别由 C/D 切片覆盖）。
 */
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EmployeeDirectoryDrawer from '../components/workbench/EmployeeDirectoryDrawer';
import WorkbenchEmployeeSection from '../components/workbench/WorkbenchEmployeeSection';
import WorkbenchPage from '../pages/WorkbenchPage';
import { renderWorkbench } from './workbench-legacy-helper';
import {
  cancelMyGrantRequest,
  favoriteEmployee,
  fetchEmployeeDesk,
  fetchEmployeeDirectory,
  fetchEmployeeSessions,
  fetchMyGrantRequests,
  requestEmployeeGrant,
  unfavoriteEmployee,
  type EmployeeDirectoryItemDto,
  type EmployeeDeskItem,
  type EmployeeGrantRequestMineItemDto,
} from '../api/employee-desk';
import {
  getWorkbenchSession,
  listWorkbenchSessions,
} from '../api/workbench';
import { setLanguage } from '../i18n';
import { message } from '../utils/toast';
import { useAuthStore } from '../store/auth';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const { createSseClientMock } = vi.hoisted(() => ({
  createSseClientMock: vi.fn(),
}));

vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

vi.mock('../api/workbench', () => ({
  previewPlan: vi.fn(),
  commitPlan: vi.fn(),
  createWorkbenchSession: vi.fn(),
  getWorkbenchSession: vi.fn(),
  listWorkbenchSessions: vi.fn(),
  convertSessionToSop: vi.fn(),
  createWorkbenchChatSession: vi.fn(),
  postWorkbenchMessage: vi.fn(),
  cancelWorkbenchSession: vi.fn(),
  decideWorkbenchApproval: vi.fn(),
}));

vi.mock('../api/employee-desk', () => ({
  fetchEmployeeDesk: vi.fn(),
  startEmployeeSession: vi.fn(),
  fetchEmployeeSessions: vi.fn(),
  fetchEmployeeDirectory: vi.fn(),
  requestEmployeeGrant: vi.fn(),
  cancelMyGrantRequest: vi.fn(),
  fetchMyGrantRequests: vi.fn(),
  favoriteEmployee: vi.fn(),
  unfavoriteEmployee: vi.fn(),
}));

const EMPLOYEE_GRANTED: EmployeeDirectoryItemDto = {
  employeeId: '11111111-1111-4111-8111-111111111111',
  name: '财务小美',
  title: '财务',
  avatar: null,
  currentVersion: { id: 'ver-1', version: 3, publishedAt: '2026-12-01T00:00:00.000Z' },
  capabilities: [
    { key: 'report.daily', label: '日报生成' },
    { key: 'report.weekly', label: '周报生成' },
  ],
  grantState: 'granted',
  favorite: false,
  pendingRequestId: null,
};

const EMPLOYEE_PENDING: EmployeeDirectoryItemDto = {
  employeeId: '22222222-2222-4222-8222-222222222222',
  name: '销售小强',
  title: '销售',
  avatar: null,
  currentVersion: { id: 'ver-2', version: 1, publishedAt: '2026-12-02T00:00:00.000Z' },
  capabilities: [{ key: 'crm.lookup', label: '客户查询' }],
  grantState: 'pending',
  favorite: false,
  pendingRequestId: 'req-pending-1',
};

const EMPLOYEE_NONE: EmployeeDirectoryItemDto = {
  employeeId: '33333333-3333-4333-8333-333333333333',
  name: '运营小蓝',
  title: '运营',
  avatar: null,
  currentVersion: { id: 'ver-3', version: 2, publishedAt: '2026-12-03T00:00:00.000Z' },
  capabilities: [{ key: 'content.plan', label: '内容策划' }],
  grantState: 'none',
  favorite: false,
  pendingRequestId: null,
};

const MY_REQUEST_REJECTED: EmployeeGrantRequestMineItemDto = {
  id: '44444444-4444-4444-8444-444444444444',
  employeeId: EMPLOYEE_NONE.employeeId,
  employeeName: EMPLOYEE_NONE.name,
  status: 'rejected',
  reason: '需要做运营方案',
  requestedAt: '2026-12-09T08:00:00.000Z',
  decidedAt: '2026-12-10T08:00:00.000Z',
  decisionNote: '当前名额已满，下月再申请',
};

const MY_REQUEST_PENDING: EmployeeGrantRequestMineItemDto = {
  id: '55555555-5555-4555-8555-555555555555',
  employeeId: EMPLOYEE_NONE.employeeId,
  employeeName: EMPLOYEE_NONE.name,
  status: 'pending',
  reason: '需要做运营方案',
  requestedAt: '2026-12-10T07:00:00.000Z',
  decidedAt: null,
  decisionNote: null,
};

const MY_REQUEST_CANCELLED: EmployeeGrantRequestMineItemDto = {
  ...MY_REQUEST_PENDING,
  id: '66666666-6666-4666-8666-666666666666',
  status: 'cancelled',
  decidedAt: '2026-12-10T09:00:00.000Z',
  decisionNote: '申请人主动撤回',
};

function pageOf(
  data: EmployeeDirectoryItemDto[],
  total = data.length,
  page = 1,
  pageSize = 20,
) {
  return { data, total, page, pageSize };
}

function myPageOf(data: EmployeeGrantRequestMineItemDto[], total = data.length) {
  return { data, total, page: 1, pageSize: 5 };
}

function renderDrawer(props: Partial<ComponentProps<typeof EmployeeDirectoryDrawer>> = {}) {
  return render(
    <EmployeeDirectoryDrawer open onClose={vi.fn()} {...props} />,
  );
}

/** antd Input.Search 的 data-* 落在包裹层，真实输入框在其内部。 */
function searchInput(): HTMLInputElement {
  const root = screen.getByTestId('employee-directory-search');
  const input = root.matches('input') ? root : root.querySelector('input');
  if (!input) throw new Error('employee-directory-search 内缺少 input');
  return input as HTMLInputElement;
}

function detail(): WorkbenchSessionDetail {
  return {
    sessionId: '33333333-3333-4333-8333-333333333333',
    kind: 'chat',
    status: 'running',
    stepCount: 0,
    steps: [],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
  };
}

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
    removeEventListener: () => {},
    addEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.mocked(fetchEmployeeDesk).mockReset();
  vi.mocked(fetchEmployeeSessions).mockReset();
  vi.mocked(fetchEmployeeDirectory).mockReset();
  vi.mocked(requestEmployeeGrant).mockReset();
  vi.mocked(cancelMyGrantRequest).mockReset();
  vi.mocked(fetchMyGrantRequests).mockReset();
  vi.mocked(favoriteEmployee).mockReset();
  vi.mocked(unfavoriteEmployee).mockReset();
  vi.mocked(getWorkbenchSession).mockReset();
  vi.mocked(listWorkbenchSessions).mockReset();
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.stubGlobal('EventSource', class FakeEventSource {});
  createSseClientMock.mockReset().mockImplementation((options: { onStatus?: (s: string) => void }) => {
    options.onStatus?.('live');
    return { close: vi.fn() };
  });
  vi.mocked(fetchEmployeeDesk).mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 20 } as never);
  vi.mocked(fetchEmployeeSessions).mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 20 } as never);
  vi.mocked(fetchMyGrantRequests).mockResolvedValue(myPageOf([]) as never);
  vi.mocked(getWorkbenchSession).mockResolvedValue(detail() as never);
  vi.mocked(listWorkbenchSessions).mockResolvedValue({ items: [], total: 0 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('EmployeeDirectoryDrawer', () => {
  it('打开加载第 1 页 pageSize 20：三种授权状态 / 能力数，不显示 UUID', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(
      pageOf([EMPLOYEE_GRANTED, EMPLOYEE_PENDING, EMPLOYEE_NONE], 3) as never,
    );

    renderDrawer();

    const rows = await screen.findAllByTestId('employee-directory-row');
    expect(rows).toHaveLength(3);
    expect(fetchEmployeeDirectory).toHaveBeenCalledWith({ page: 1, pageSize: 20 });
    expect(fetchMyGrantRequests).toHaveBeenCalledWith({ page: 1, pageSize: 5 });

    const statuses = screen.getAllByTestId('employee-directory-status');
    expect(statuses[0].getAttribute('data-grant-state')).toBe('granted');
    expect(statuses[0].textContent).toContain('已开通');
    expect(statuses[1].getAttribute('data-grant-state')).toBe('pending');
    expect(statuses[1].textContent).toContain('待审批');
    expect(statuses[2].getAttribute('data-grant-state')).toBe('none');
    expect(statuses[2].textContent).toContain('可申请');

    expect(within(rows[0]).getByText('财务小美')).toBeTruthy();
    expect(rows[0].textContent).toContain('财务');
    expect(within(rows[0]).getByText('2 项能力')).toBeTruthy();
    // 可申请行才有「申请开通」。
    expect(within(rows[0]).queryByTestId('employee-directory-apply')).toBeNull();
    expect(within(rows[1]).queryByTestId('employee-directory-apply')).toBeNull();
    expect(within(rows[2]).getByTestId('employee-directory-apply')).toBeTruthy();

    // 不把员工 UUID 暴露到用户面。
    expect(screen.queryByText(EMPLOYEE_GRANTED.employeeId)).toBeNull();
    expect(screen.queryByText(EMPLOYEE_NONE.employeeId)).toBeNull();
  });

  it('搜索：placeholder 正确，回车透传 q，列表只剩匹配项', async () => {
    vi.mocked(fetchEmployeeDirectory)
      .mockResolvedValueOnce(pageOf([EMPLOYEE_GRANTED, EMPLOYEE_PENDING, EMPLOYEE_NONE], 3) as never)
      .mockResolvedValueOnce(pageOf([EMPLOYEE_GRANTED], 1) as never);

    renderDrawer();
    await screen.findAllByTestId('employee-directory-row');
    expect(searchInput().placeholder).toBe('搜索员工姓名/岗位');

    fireEvent.change(searchInput(), { target: { value: '财务' } });
    fireEvent.keyDown(searchInput(), { key: 'Enter', code: 'Enter', keyCode: 13 });

    await waitFor(() =>
      expect(fetchEmployeeDirectory).toHaveBeenLastCalledWith({
        page: 1,
        pageSize: 20,
        q: '财务',
      }),
    );
    await waitFor(() => expect(screen.getAllByTestId('employee-directory-row')).toHaveLength(1));
    expect(screen.getByText('财务小美')).toBeTruthy();
    expect(screen.queryByText('销售小强')).toBeNull();
  });

  it('搜索后清空：不带 q 重新请求并恢复全量列表', async () => {
    vi.mocked(fetchEmployeeDirectory)
      .mockResolvedValueOnce(pageOf([EMPLOYEE_GRANTED, EMPLOYEE_PENDING, EMPLOYEE_NONE], 3) as never)
      .mockResolvedValueOnce(pageOf([EMPLOYEE_GRANTED], 1) as never)
      .mockResolvedValueOnce(pageOf([EMPLOYEE_GRANTED, EMPLOYEE_PENDING, EMPLOYEE_NONE], 3) as never);

    renderDrawer();
    await screen.findAllByTestId('employee-directory-row');

    fireEvent.change(searchInput(), { target: { value: '财务' } });
    fireEvent.keyDown(searchInput(), { key: 'Enter', code: 'Enter', keyCode: 13 });
    await waitFor(() => expect(screen.getAllByTestId('employee-directory-row')).toHaveLength(1));

    fireEvent.change(searchInput(), { target: { value: '' } });

    await waitFor(() =>
      expect(fetchEmployeeDirectory).toHaveBeenLastCalledWith({ page: 1, pageSize: 20 }),
    );
    await waitFor(() => expect(screen.getAllByTestId('employee-directory-row')).toHaveLength(3));
  });

  it('搜索无匹配：空态显示「无匹配员工」，清空后恢复「暂无已发布员工」', async () => {
    vi.mocked(fetchEmployeeDirectory)
      .mockResolvedValueOnce(pageOf([EMPLOYEE_NONE], 1) as never)
      .mockResolvedValueOnce(pageOf([], 0) as never)
      .mockResolvedValueOnce(pageOf([], 0) as never);

    renderDrawer();
    await screen.findByTestId('employee-directory-row');

    fireEvent.change(searchInput(), { target: { value: '不存在' } });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));

    const empty = await screen.findByTestId('employee-directory-empty');
    expect(empty.textContent).toContain('无匹配员工');
    expect(empty.textContent).not.toContain('暂无已发布员工');

    fireEvent.change(searchInput(), { target: { value: '' } });
    await waitFor(() =>
      expect(screen.getByTestId('employee-directory-empty').textContent).toContain('暂无已发布员工'),
    );
  });

  it('搜索结果中申请仍正常：提交后按当前搜索词重拉目录', async () => {
    vi.mocked(fetchEmployeeDirectory)
      .mockResolvedValueOnce(pageOf([EMPLOYEE_NONE], 1) as never)
      .mockResolvedValueOnce(pageOf([EMPLOYEE_NONE], 1) as never)
      .mockResolvedValueOnce(
        pageOf([{ ...EMPLOYEE_NONE, grantState: 'pending', pendingRequestId: 'req-new' }], 1) as never,
      );
    vi.mocked(requestEmployeeGrant).mockResolvedValue({
      id: 'req-new',
      status: 'pending',
      requestedAt: '2026-12-10T09:00:00.000Z',
    } as never);
    vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    renderDrawer();
    await screen.findByTestId('employee-directory-row');

    fireEvent.change(searchInput(), { target: { value: '运营' } });
    fireEvent.keyDown(searchInput(), { key: 'Enter', code: 'Enter', keyCode: 13 });
    await waitFor(() =>
      expect(fetchEmployeeDirectory).toHaveBeenLastCalledWith({
        page: 1,
        pageSize: 20,
        q: '运营',
      }),
    );

    fireEvent.click(screen.getByTestId('employee-directory-apply'));
    const textarea = await screen.findByTestId('employee-directory-reason');
    fireEvent.change(textarea, { target: { value: '需要做运营方案' } });
    fireEvent.click(screen.getByTestId('employee-directory-apply-confirm'));

    await waitFor(() =>
      expect(requestEmployeeGrant).toHaveBeenCalledWith(EMPLOYEE_NONE.employeeId, {
        reason: '需要做运营方案',
      }),
    );
    await waitFor(() =>
      expect(fetchEmployeeDirectory).toHaveBeenLastCalledWith({
        page: 1,
        pageSize: 20,
        q: '运营',
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('employee-directory-status').getAttribute('data-grant-state')).toBe(
        'pending',
      ),
    );
  });

  it('申请：理由 trim 后提交，成功后 toast + 重拉目录（行变待审批）', async () => {
    vi.mocked(fetchEmployeeDirectory)
      .mockResolvedValueOnce(pageOf([EMPLOYEE_NONE], 1) as never)
      .mockResolvedValueOnce(
        pageOf([{ ...EMPLOYEE_NONE, grantState: 'pending', pendingRequestId: 'req-new' }], 1) as never,
      );
    vi.mocked(requestEmployeeGrant).mockResolvedValue({
      id: 'req-new',
      status: 'pending',
      requestedAt: '2026-12-10T09:00:00.000Z',
    } as never);
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    renderDrawer();
    await screen.findByTestId('employee-directory-row');

    fireEvent.click(screen.getByTestId('employee-directory-apply'));
    const textarea = (await screen.findByTestId('employee-directory-reason')) as HTMLTextAreaElement;
    expect(textarea.maxLength).toBe(500);
    fireEvent.change(textarea, { target: { value: '  需要做月度经营报表  ' } });
    fireEvent.click(screen.getByTestId('employee-directory-apply-confirm'));

    await waitFor(() =>
      expect(requestEmployeeGrant).toHaveBeenCalledWith(EMPLOYEE_NONE.employeeId, {
        reason: '需要做月度经营报表',
      }),
    );
    expect(successSpy).toHaveBeenCalledWith('申请已提交，等待管理员审批');
    await waitFor(() => expect(fetchEmployeeDirectory).toHaveBeenCalledTimes(2));
    expect(fetchEmployeeDirectory).toHaveBeenNthCalledWith(2, { page: 1, pageSize: 20 });
    await waitFor(() =>
      expect(screen.getByTestId('employee-directory-status').getAttribute('data-grant-state')).toBe('pending'),
    );
  });

  it('理由 trim 后为空时请求体不传 reason 字段', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(pageOf([EMPLOYEE_NONE], 1) as never);
    vi.mocked(requestEmployeeGrant).mockResolvedValue({
      id: 'req-new',
      status: 'pending',
      requestedAt: '2026-12-10T09:00:00.000Z',
    } as never);
    vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    renderDrawer();
    await screen.findByTestId('employee-directory-row');
    fireEvent.click(screen.getByTestId('employee-directory-apply'));
    const textarea = await screen.findByTestId('employee-directory-reason');
    fireEvent.change(textarea, { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('employee-directory-apply-confirm'));

    await waitFor(() => expect(requestEmployeeGrant).toHaveBeenCalledWith(EMPLOYEE_NONE.employeeId, {}));
  });

  it('申请失败：showApiError 提示、保留弹窗与已填理由、不关闭抽屉、不刷新', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(pageOf([EMPLOYEE_NONE], 1) as never);
    vi.mocked(requestEmployeeGrant).mockRejectedValue(new Error('injected 409'));
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);

    renderDrawer();
    await screen.findByTestId('employee-directory-row');
    fireEvent.click(screen.getByTestId('employee-directory-apply'));
    const textarea = await screen.findByTestId('employee-directory-reason');
    fireEvent.change(textarea, { target: { value: '不能丢的理由' } });
    fireEvent.click(screen.getByTestId('employee-directory-apply-confirm'));

    await waitFor(() => expect(requestEmployeeGrant).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    expect(screen.getByTestId('employee-directory-drawer')).toBeTruthy();
    expect((screen.getByTestId('employee-directory-reason') as HTMLTextAreaElement).value).toBe(
      '不能丢的理由',
    );
    expect(fetchEmployeeDirectory).toHaveBeenCalledTimes(1);
  });

  it('空态显示「暂无已发布员工」，且「我的申请」空态可见', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(pageOf([], 0) as never);

    renderDrawer();

    const empty = await screen.findByTestId('employee-directory-empty');
    expect(empty.textContent).toContain('暂无已发布员工');
    expect(await screen.findByTestId('employee-directory-my-requests-empty')).toBeTruthy();
  });

  it('首屏失败显示错误态，点击重试重新加载并展示列表', async () => {
    vi.mocked(fetchEmployeeDirectory)
      .mockRejectedValueOnce(new Error('injected 500'))
      .mockResolvedValueOnce(pageOf([EMPLOYEE_NONE], 1) as never);

    renderDrawer();
    const errorBox = await screen.findByTestId('employee-directory-error');
    expect(errorBox.textContent).toContain('员工目录加载失败');

    fireEvent.click(within(errorBox).getByTestId('employee-directory-retry'));

    expect(await screen.findByTestId('employee-directory-row')).toBeTruthy();
    expect(fetchEmployeeDirectory).toHaveBeenCalledTimes(2);
  });

  it('「我的申请」显示本人状态与审批备注（rejected 含拒绝原因）', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(pageOf([EMPLOYEE_NONE], 1) as never);
    vi.mocked(fetchMyGrantRequests).mockResolvedValue(myPageOf([MY_REQUEST_REJECTED]) as never);

    renderDrawer();

    const row = await screen.findByTestId('employee-directory-my-request');
    expect(within(row).getByText('运营小蓝')).toBeTruthy();
    expect(row.querySelector('[data-testid="employee-directory-my-request-status"]')?.textContent).toContain('已拒绝');
    expect(within(row).getByTestId('employee-directory-my-request-note').textContent).toContain(
      '当前名额已满，下月再申请',
    );
  });
});

describe('EmployeeDirectoryDrawer 撤回申请（R354 §2.2）', () => {
  it('pending 行撤回：理由 trim 后提交 id + reason，成功 toast 并刷新我的申请与目录', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(pageOf([EMPLOYEE_NONE], 1) as never);
    vi.mocked(fetchMyGrantRequests)
      .mockResolvedValueOnce(myPageOf([MY_REQUEST_PENDING]) as never)
      .mockResolvedValueOnce(myPageOf([MY_REQUEST_CANCELLED]) as never);
    vi.mocked(cancelMyGrantRequest).mockResolvedValue(undefined as never);
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    renderDrawer();

    const row = await screen.findByTestId('employee-directory-my-request');
    fireEvent.click(within(row).getByTestId('employee-directory-my-request-cancel'));

    const textarea = (await screen.findByTestId(
      'employee-directory-cancel-reason',
    )) as HTMLTextAreaElement;
    expect(textarea.maxLength).toBe(200);
    fireEvent.change(textarea, { target: { value: '  不再需要这位员工  ' } });
    fireEvent.click(screen.getByTestId('employee-directory-cancel-confirm'));

    await waitFor(() =>
      expect(cancelMyGrantRequest).toHaveBeenCalledWith(MY_REQUEST_PENDING.id, {
        reason: '不再需要这位员工',
      }),
    );
    expect(successSpy).toHaveBeenCalledWith('已撤回');
    // 成功后重拉「我的申请」+ 目录（目录行由 pending 变 none，可立即重新申请）。
    await waitFor(() => expect(fetchMyGrantRequests).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(fetchEmployeeDirectory).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.getByTestId('employee-directory-my-request-status').getAttribute('data-status'),
      ).toBe('cancelled'),
    );
  });

  it('撤回理由 trim 后为空时请求体不传 reason 字段', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(pageOf([EMPLOYEE_NONE], 1) as never);
    vi.mocked(fetchMyGrantRequests).mockResolvedValue(myPageOf([MY_REQUEST_PENDING]) as never);
    vi.mocked(cancelMyGrantRequest).mockResolvedValue(undefined as never);
    vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    renderDrawer();
    const row = await screen.findByTestId('employee-directory-my-request');
    fireEvent.click(within(row).getByTestId('employee-directory-my-request-cancel'));

    const textarea = await screen.findByTestId('employee-directory-cancel-reason');
    fireEvent.change(textarea, { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('employee-directory-cancel-confirm'));

    await waitFor(() =>
      expect(cancelMyGrantRequest).toHaveBeenCalledWith(MY_REQUEST_PENDING.id, {}),
    );
  });

  it('撤回失败：showApiError、保留弹窗与理由、行状态不误改、不刷新列表', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(pageOf([EMPLOYEE_NONE], 1) as never);
    vi.mocked(fetchMyGrantRequests).mockResolvedValue(myPageOf([MY_REQUEST_PENDING]) as never);
    vi.mocked(cancelMyGrantRequest).mockRejectedValue(new Error('injected 409'));
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);

    renderDrawer();
    const row = await screen.findByTestId('employee-directory-my-request');
    fireEvent.click(within(row).getByTestId('employee-directory-my-request-cancel'));
    const textarea = await screen.findByTestId('employee-directory-cancel-reason');
    fireEvent.change(textarea, { target: { value: '不能丢的撤回理由' } });
    fireEvent.click(screen.getByTestId('employee-directory-cancel-confirm'));

    await waitFor(() => expect(cancelMyGrantRequest).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    expect(screen.getByTestId('employee-directory-cancel-modal')).toBeTruthy();
    expect(
      (screen.getByTestId('employee-directory-cancel-reason') as HTMLTextAreaElement).value,
    ).toBe('不能丢的撤回理由');
    expect(screen.getByTestId('employee-directory-drawer')).toBeTruthy();
    expect(fetchMyGrantRequests).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId('employee-directory-my-request-status').getAttribute('data-status'),
    ).toBe('pending');
  });

  it('非 pending 行不渲染撤回按钮；cancelled 行显示「已撤回」', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(pageOf([EMPLOYEE_NONE], 1) as never);
    vi.mocked(fetchMyGrantRequests).mockResolvedValue(
      myPageOf([MY_REQUEST_REJECTED, MY_REQUEST_CANCELLED]) as never,
    );

    renderDrawer();

    const rows = await screen.findAllByTestId('employee-directory-my-request');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).queryByTestId('employee-directory-my-request-cancel')).toBeNull();
    expect(within(rows[1]).queryByTestId('employee-directory-my-request-cancel')).toBeNull();
    const cancelledRow = rows[1];
    expect(
      cancelledRow.querySelector('[data-testid="employee-directory-my-request-status"]')?.textContent,
    ).toContain('已撤回');
    expect(
      cancelledRow
        .querySelector('[data-testid="employee-directory-my-request-status"]')
        ?.getAttribute('data-status'),
    ).toBe('cancelled');
  });
});

describe('WorkbenchEmployeeSection 发现员工入口', () => {
  const baseProps = {
    employees: [],
    activeEmployeeId: null,
    onSelect: vi.fn(),
    historySessions: [],
    historyState: 'empty' as const,
    onRetryHistory: vi.fn(),
    onRestoreSession: vi.fn(),
  };

  it('「我的员工」为空时仍渲染入口，点击触发回调', async () => {
    const onOpenDiscover = vi.fn();
    render(<WorkbenchEmployeeSection {...baseProps} onOpenDiscover={onOpenDiscover} />);

    const trigger = await screen.findByTestId('workbench-employee-discover');
    expect(trigger.textContent).toContain('发现员工');
    fireEvent.click(trigger);
    expect(onOpenDiscover).toHaveBeenCalledTimes(1);
  });

  it('没有发现入口且我的员工为空时保持原有「整块不渲染」行为', () => {
    render(<WorkbenchEmployeeSection {...baseProps} />);
    expect(screen.queryByTestId('workbench-employees')).toBeNull();
  });
});

describe('WorkbenchPage 发现员工接线', () => {
  it('点击工作台「发现员工」→ 页面根部抽屉打开并加载目录', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(pageOf([EMPLOYEE_NONE], 1) as never);
    window.history.replaceState({}, '', '/workbench');

    await act(async () => {
      renderWorkbench(<WorkbenchPage />);
    });

    // V2 decluttered rail: when 0 employees, "Discover employees" lives cleanly inside the rail filter popover.
    fireEvent.click(await screen.findByTestId('workbench-rail-filter-toggle'));
    const trigger = await screen.findByTestId('workbench-employee-discover');
    fireEvent.click(trigger);

    expect(await screen.findByTestId('employee-directory-drawer')).toBeTruthy();
    await waitFor(() =>
      expect(fetchEmployeeDirectory).toHaveBeenCalledWith({ page: 1, pageSize: 20 }),
    );
  });
});

/** 工位（desk）行 fixture：收藏行为断言用最小合法 EmployeeDeskItem。 */
const DESK_PLAIN: EmployeeDeskItem = {
  employeeId: 'emp-1',
  name: '财务小美',
  title: '财务',
  avatar: null,
  currentVersion: { id: 'ver-1', version: 1, publishedAt: '2026-12-01T00:00:00.000Z' },
  grant: { id: 'grant-1', expiresAt: null },
  capabilities: [{ key: 'report.daily', label: '日报生成' }],
  threadCount: 0,
  favorite: false,
  remainingDailyRuns: 5,
  lastActiveAt: null,
};

describe('EmployeeDirectoryDrawer 收藏', () => {
  it('点击星标 → PUT 收藏、仅该行变已收藏，且不重拉目录', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(pageOf([EMPLOYEE_NONE], 1) as never);
    vi.mocked(favoriteEmployee).mockResolvedValue({
      employeeId: EMPLOYEE_NONE.employeeId,
      favorite: true,
    } as never);

    renderDrawer();
    const row = await screen.findByTestId('employee-directory-row');
    const star = within(row).getByTestId('employee-directory-favorite');
    expect(star.getAttribute('data-favorite')).toBe('false');
    expect(star.getAttribute('aria-pressed')).toBe('false');
    expect(star.getAttribute('aria-label')).toBe('收藏');

    fireEvent.click(star);

    await waitFor(() =>
      expect(favoriteEmployee).toHaveBeenCalledWith(EMPLOYEE_NONE.employeeId),
    );
    await waitFor(() =>
      expect(
        within(row).getByTestId('employee-directory-favorite').getAttribute('data-favorite'),
      ).toBe('true'),
    );
    expect(
      within(row).getByTestId('employee-directory-favorite').getAttribute('aria-label'),
    ).toBe('取消收藏');
    // 成功只更新该行：不重拉整页、不误调取消收藏。
    expect(fetchEmployeeDirectory).toHaveBeenCalledTimes(1);
    expect(unfavoriteEmployee).not.toHaveBeenCalled();
  });

  it('已收藏行再点 → DELETE 取消收藏，行恢复未收藏', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(
      pageOf([{ ...EMPLOYEE_NONE, favorite: true }], 1) as never,
    );
    vi.mocked(unfavoriteEmployee).mockResolvedValue({
      employeeId: EMPLOYEE_NONE.employeeId,
      favorite: false,
    } as never);

    renderDrawer();
    const row = await screen.findByTestId('employee-directory-row');
    const star = within(row).getByTestId('employee-directory-favorite');
    expect(star.getAttribute('data-favorite')).toBe('true');

    fireEvent.click(star);

    await waitFor(() =>
      expect(unfavoriteEmployee).toHaveBeenCalledWith(EMPLOYEE_NONE.employeeId),
    );
    await waitFor(() =>
      expect(
        within(row).getByTestId('employee-directory-favorite').getAttribute('data-favorite'),
      ).toBe('false'),
    );
    expect(favoriteEmployee).not.toHaveBeenCalled();
    expect(fetchEmployeeDirectory).toHaveBeenCalledTimes(1);
  });

  it('收藏失败：showApiError 提示、保留原星标态、不重拉', async () => {
    vi.mocked(fetchEmployeeDirectory).mockResolvedValue(pageOf([EMPLOYEE_NONE], 1) as never);
    vi.mocked(favoriteEmployee).mockRejectedValue(new Error('injected 409'));
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);

    renderDrawer();
    const row = await screen.findByTestId('employee-directory-row');
    fireEvent.click(within(row).getByTestId('employee-directory-favorite'));

    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    expect(
      within(row).getByTestId('employee-directory-favorite').getAttribute('data-favorite'),
    ).toBe('false');
    expect(screen.getByTestId('employee-directory-drawer')).toBeTruthy();
    expect(fetchEmployeeDirectory).toHaveBeenCalledTimes(1);
  });
});

describe('WorkbenchEmployeeSection 收藏', () => {
  const sectionProps = {
    activeEmployeeId: null,
    onSelect: vi.fn(),
    historySessions: [],
    historyState: 'empty' as const,
    onRetryHistory: vi.fn(),
    onRestoreSession: vi.fn(),
  };

  it('按服务端「收藏优先」顺序渲染，星标态与 favorite 一致', () => {
    const favorite = {
      ...DESK_PLAIN,
      employeeId: 'emp-fav',
      name: '收藏员工',
      favorite: true,
    };
    const plain = { ...DESK_PLAIN, employeeId: 'emp-plain', name: '普通员工' };

    render(<WorkbenchEmployeeSection {...sectionProps} employees={[favorite, plain]} />);

    const rows = screen.getAllByTestId('workbench-rail-employee');
    expect(rows).toHaveLength(2);
    // 前端不重排：第一行就是服务端返回的收藏员工。
    expect(rows[0].textContent).toContain('收藏员工');
    expect(rows[1].textContent).toContain('普通员工');
    const stars = screen.getAllByTestId('workbench-employee-favorite');
    expect(stars.map((star) => star.getAttribute('data-favorite'))).toEqual(['true', 'false']);
  });

  it('点击工位星标调 API 并通知刷新，不触发选择/会话', async () => {
    const onSelect = vi.fn();
    const onToggleFavorite = vi.fn();
    vi.mocked(favoriteEmployee).mockResolvedValue({ employeeId: 'emp-1', favorite: true } as never);

    render(
      <WorkbenchEmployeeSection
        {...sectionProps}
        employees={[DESK_PLAIN]}
        onSelect={onSelect}
        onToggleFavorite={onToggleFavorite}
      />,
    );

    fireEvent.click(screen.getByTestId('workbench-employee-favorite'));

    await waitFor(() => expect(favoriteEmployee).toHaveBeenCalledWith('emp-1'));
    await waitFor(() => expect(onToggleFavorite).toHaveBeenCalledWith('emp-1', true));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByTestId('workbench-employee-favorite').getAttribute('data-favorite')).toBe(
      'true',
    );
  });
});
