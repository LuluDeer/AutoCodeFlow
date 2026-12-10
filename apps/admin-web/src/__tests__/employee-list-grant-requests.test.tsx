/**
 * R347 员工授权申请 v1 · 管理端（契约 §2.2 B-2）组件/页面用例。
 *
 * 覆盖：
 *  · 抽屉打开拉 summary + pending 队列，员工/申请人/理由/申请时间/状态列；
 *  · 三态筛选（pending/approved/rejected）切换重新拉取；
 *  · 批准/拒绝 payload：note trim 后非空才带 `{note}`，空则整键省略；
 *  · 成功 toast + 刷新列表/summary + onChanged；失败 showApiError 且弹窗/抽屉不关闭；
 *  · 空态、加载态、错误态 + 重试；
 *  · 员工列表页入口「授权申请 (N)」与 summary 失败静默 0。
 *
 * HTTP 边界全部 mock；不证明真实后端持久化与浏览器路径（分别由 C/D 切片覆盖）。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { ModalFuncProps } from 'antd/es/modal/interface';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EmployeeGrantRequestsDrawer from '../components/employee-list/EmployeeGrantRequestsDrawer';
import EmployeeListPage from '../pages/EmployeeListPage';
import {
  approveGrantRequest,
  batchApproveGrantRequests,
  batchRejectGrantRequests,
  fetchGrantRequestSummary,
  fetchGrantRequests,
  rejectGrantRequest,
  type EmployeeGrantRequestItem,
} from '../api/employeeGrantRequests';
import { employeesApi } from '../api/employees';
import { message } from '../utils/toast';
import { Modal } from '../utils/modal';
import { formatDateTime } from '../utils/timeFormat';
import { useAuthStore } from '../store/auth';

vi.mock('../api/employeeGrantRequests', () => ({
  fetchGrantRequests: vi.fn(),
  fetchGrantRequestSummary: vi.fn(),
  approveGrantRequest: vi.fn(),
  rejectGrantRequest: vi.fn(),
  batchApproveGrantRequests: vi.fn(),
  batchRejectGrantRequests: vi.fn(),
}));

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

// antd Table 的 rc-resize-observer 在 jsdom 无原生实现，需最小桩（同仓既有用例）。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const PENDING_ITEM = {
  id: 'req-1',
  employeeId: 'emp-1',
  employeeName: '日报员工',
  userId: 42,
  username: 'alice',
  email: 'alice@example.com',
  status: 'pending',
  reason: '需要生成日报',
  requestedAt: '2026-12-10T02:00:00.000Z',
  decidedAt: null,
  decidedBy: null,
  decisionNote: null,
  grantId: null,
  createdAt: '2026-12-10T02:00:00.000Z',
} as unknown as EmployeeGrantRequestItem;

const APPROVED_ITEM = {
  ...PENDING_ITEM,
  id: 'req-2',
  employeeName: '周报员工',
  username: 'bob',
  email: 'bob@example.com',
  status: 'approved',
  reason: null,
  decidedAt: '2026-12-10T03:00:00.000Z',
  decidedBy: 'admin',
  decisionNote: '已开通',
  grantId: 'grant-2',
} as unknown as EmployeeGrantRequestItem;

const PENDING_ITEM_2 = {
  ...PENDING_ITEM,
  id: 'req-3',
  employeeName: '月报员工',
  username: 'carol',
  email: 'carol@example.com',
  reason: '需要生成月报',
} as unknown as EmployeeGrantRequestItem;

function listOf(data: EmployeeGrantRequestItem[], total = data.length) {
  return { data, total, page: 1, pageSize: 20 } as never;
}

function renderDrawer(props: { onClose?: () => void; onChanged?: () => void } = {}) {
  return render(
    <EmployeeGrantRequestsDrawer
      open
      onClose={props.onClose ?? vi.fn()}
      onChanged={props.onChanged}
    />,
  );
}

/** 定位当前打开的 antd 命令式确认框（页面可能同时有 Drawer 内容）。 */
let confirmProps: ModalFuncProps | null = null;

/** 取最近一次 Modal.confirm 的参数；没弹过直接失败，避免断言悬空。 */
function getConfirmProps(): ModalFuncProps {
  if (!confirmProps) throw new Error('decision confirm was not opened');
  return confirmProps;
}

/** 把确认框 content（备注输入）单独渲染出来，模拟用户输入。 */
function renderConfirmContent(): { note: HTMLTextAreaElement; unmount: () => void } {
  const content = getConfirmProps().content as ReactElement;
  const view = render(content);
  const note = screen.getByTestId('grant-request-note') as HTMLTextAreaElement;
  return { note, unmount: view.unmount };
}

beforeEach(() => {
  confirmProps = null;
  vi.mocked(fetchGrantRequests).mockReset();
  vi.mocked(fetchGrantRequestSummary).mockReset();
  vi.mocked(approveGrantRequest).mockReset();
  vi.mocked(rejectGrantRequest).mockReset();
  vi.mocked(batchApproveGrantRequests).mockReset();
  vi.mocked(batchRejectGrantRequests).mockReset();
  vi.mocked(fetchGrantRequestSummary).mockResolvedValue({ pending: 0 } as never);
  vi.mocked(employeesApi.list).mockReset().mockResolvedValue({ items: [], total: 0 } as never);
  vi.spyOn(Modal, 'confirm').mockImplementation((props) => {
    confirmProps = props;
    return { destroy: vi.fn(), update: vi.fn() } as never;
  });
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } } as never);
});

afterEach(() => {
  cleanup();
  Modal.destroyAll();
  vi.restoreAllMocks();
});

describe('EmployeeGrantRequestsDrawer 队列与筛选', () => {
  it('打开拉 summary + pending 列表，渲染员工/申请人/理由/申请时间/状态', async () => {
    vi.mocked(fetchGrantRequestSummary).mockResolvedValue({ pending: 1 } as never);
    vi.mocked(fetchGrantRequests).mockResolvedValue(listOf([PENDING_ITEM]));

    renderDrawer();

    const row = await screen.findByTestId('grant-request-row');
    expect(fetchGrantRequestSummary).toHaveBeenCalledTimes(1);
    expect(fetchGrantRequests).toHaveBeenCalledWith({
      status: 'pending',
      page: 1,
      pageSize: 20,
    });
    expect(screen.getByTestId('grant-requests-summary').textContent).toContain('待审批 1 条');
    expect(within(row).getByTestId('grant-request-employee').textContent).toBe('日报员工');
    expect(within(row).getByTestId('grant-request-applicant').textContent).toContain('alice');
    expect(within(row).getByTestId('grant-request-applicant').textContent).toContain(
      'alice@example.com',
    );
    expect(within(row).getByTestId('grant-request-reason').textContent).toBe('需要生成日报');
    expect(within(row).getByTestId('grant-request-requested-at').textContent).toBe(
      formatDateTime(PENDING_ITEM.requestedAt),
    );
    expect(within(row).getByTestId('grant-request-status').textContent).toBe('待审批');
    expect(within(row).getByTestId('grant-request-approve-req-1')).toBeTruthy();
    expect(within(row).getByTestId('grant-request-reject-req-1')).toBeTruthy();
  });

  it('切换到已通过/已拒绝 tab 时按 status 重新拉取，非 pending 行不显示审批按钮', async () => {
    vi.mocked(fetchGrantRequests)
      .mockResolvedValueOnce(listOf([]))
      .mockResolvedValueOnce(listOf([APPROVED_ITEM]))
      .mockResolvedValueOnce(listOf([]));

    renderDrawer();
    await screen.findByTestId('grant-requests-empty');

    fireEvent.click(screen.getByTestId('grant-requests-tab-approved'));
    const approvedRow = await screen.findByTestId('grant-request-row');
    expect(fetchGrantRequests).toHaveBeenNthCalledWith(2, {
      status: 'approved',
      page: 1,
      pageSize: 20,
    });
    expect(within(approvedRow).getByTestId('grant-request-status').textContent).toBe('已通过');
    expect(within(approvedRow).queryByTestId('grant-request-approve-req-2')).toBeNull();

    fireEvent.click(screen.getByTestId('grant-requests-tab-rejected'));
    await waitFor(() =>
      expect(fetchGrantRequests).toHaveBeenNthCalledWith(3, {
        status: 'rejected',
        page: 1,
        pageSize: 20,
      }),
    );
    expect(await screen.findByTestId('grant-requests-empty')).toBeTruthy();
  });

  it('空列表显示空态文案', async () => {
    vi.mocked(fetchGrantRequests).mockResolvedValue(listOf([]));
    renderDrawer();
    const empty = await screen.findByTestId('grant-requests-empty');
    expect(empty.textContent).toContain('暂无授权申请');
  });

  it('首屏加载失败显示错误态，重试后恢复列表', async () => {
    vi.mocked(fetchGrantRequests)
      .mockRejectedValueOnce(new Error('网关超时'))
      .mockResolvedValueOnce(listOf([PENDING_ITEM]));

    renderDrawer();
    const errorBox = await screen.findByTestId('grant-requests-error');
    expect(errorBox.textContent).toContain('授权申请加载失败');
    expect(errorBox.textContent).toContain('网关超时');

    fireEvent.click(screen.getByTestId('grant-requests-retry'));
    expect(await screen.findByTestId('grant-request-row')).toBeTruthy();
    expect(fetchGrantRequests).toHaveBeenCalledTimes(2);
  });
});

describe('EmployeeGrantRequestsDrawer 审批动作', () => {
  it('批准：备注 trim 后作为 note 发送；成功 toast + 刷新列表/summary + onChanged', async () => {
    const onChanged = vi.fn();
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    vi.mocked(fetchGrantRequestSummary)
      .mockResolvedValueOnce({ pending: 1 } as never)
      .mockResolvedValueOnce({ pending: 0 } as never);
    vi.mocked(fetchGrantRequests)
      .mockResolvedValueOnce(listOf([PENDING_ITEM]))
      .mockResolvedValueOnce(listOf([]));
    vi.mocked(approveGrantRequest).mockResolvedValue({} as never);

    renderDrawer({ onChanged });
    await screen.findByTestId('grant-request-row');
    fireEvent.click(screen.getByTestId('grant-request-approve-req-1'));

    const props = getConfirmProps();
    expect(String(props.title)).toContain('确认批准该申请？');
    const { note, unmount } = renderConfirmContent();
    expect(note.maxLength).toBe(500);
    fireEvent.change(note, { target: { value: '  同意开通  ' } });
    await act(async () => {
      await props.onOk?.();
    });
    unmount();

    await waitFor(() =>
      expect(approveGrantRequest).toHaveBeenCalledWith('req-1', { note: '同意开通' }),
    );
    expect(successSpy).toHaveBeenCalledWith('授权申请已批准');
    await waitFor(() => expect(fetchGrantRequests).toHaveBeenCalledTimes(2));
    expect(fetchGrantRequests).toHaveBeenNthCalledWith(2, {
      status: 'pending',
      page: 1,
      pageSize: 20,
    });
    expect(fetchGrantRequestSummary).toHaveBeenCalledTimes(2);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('employee-grant-requests-drawer')).toBeTruthy();
  });

  it('拒绝：备注留空时不发送 note 键；成功 toast 为已拒绝', async () => {
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    vi.mocked(fetchGrantRequests)
      .mockResolvedValueOnce(listOf([PENDING_ITEM]))
      .mockResolvedValueOnce(listOf([]));
    vi.mocked(rejectGrantRequest).mockResolvedValue({} as never);

    renderDrawer();
    await screen.findByTestId('grant-request-row');
    fireEvent.click(screen.getByTestId('grant-request-reject-req-1'));

    const props = getConfirmProps();
    expect(String(props.title)).toContain('确认拒绝该申请？');
    const { note, unmount } = renderConfirmContent();
    fireEvent.change(note, { target: { value: '   ' } });
    await act(async () => {
      await props.onOk?.();
    });
    unmount();

    await waitFor(() => expect(rejectGrantRequest).toHaveBeenCalledWith('req-1', undefined));
    expect(successSpy).toHaveBeenCalledWith('授权申请已拒绝');
    expect(approveGrantRequest).not.toHaveBeenCalled();
  });

  it('批准失败：showApiError、确认框与抽屉保持打开、不刷新列表', async () => {
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
    const onChanged = vi.fn();
    vi.mocked(fetchGrantRequests).mockResolvedValueOnce(listOf([PENDING_ITEM]));
    vi.mocked(approveGrantRequest).mockRejectedValue(new Error('409 不是待审批状态'));

    renderDrawer({ onChanged });
    await screen.findByTestId('grant-request-row');
    fireEvent.click(screen.getByTestId('grant-request-approve-req-1'));

    const props = getConfirmProps();
    const { note, unmount } = renderConfirmContent();
    expect(note.maxLength).toBe(500);
    await act(async () => {
      await expect(props.onOk?.()).rejects.toThrow('409 不是待审批状态');
    });
    unmount();

    expect(errorSpy).toHaveBeenCalled();
    expect(String(props.title)).toContain('确认批准该申请？');
    expect(screen.getByTestId('employee-grant-requests-drawer')).toBeTruthy();
    expect(fetchGrantRequests).toHaveBeenCalledTimes(1);
    expect(fetchGrantRequestSummary).toHaveBeenCalledTimes(1);
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe('EmployeeGrantRequestsDrawer 批量审批', () => {
  it('多选仅允许 pending：非 pending 行 checkbox 禁用，勾选后显示已选 N 条', async () => {
    vi.mocked(fetchGrantRequests).mockResolvedValueOnce(
      listOf([PENDING_ITEM, PENDING_ITEM_2, APPROVED_ITEM]),
    );

    renderDrawer();
    const rows = await screen.findAllByTestId('grant-request-row');
    expect(rows).toHaveLength(3);

    const firstCheckbox = within(rows[0]).getByRole('checkbox') as HTMLInputElement;
    const secondCheckbox = within(rows[1]).getByRole('checkbox') as HTMLInputElement;
    const approvedCheckbox = within(rows[2]).getByRole('checkbox') as HTMLInputElement;
    expect(firstCheckbox.disabled).toBe(false);
    expect(secondCheckbox.disabled).toBe(false);
    expect(approvedCheckbox.disabled).toBe(true);

    fireEvent.click(firstCheckbox);
    fireEvent.click(secondCheckbox);

    expect(screen.getByTestId('grant-requests-batch-selected-count').textContent).toBe(
      '已选 2 条',
    );
    expect(
      (screen.getByTestId('grant-requests-batch-approve') as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(
      (screen.getByTestId('grant-requests-batch-reject') as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('批量批准：payload 带 ids 与 trim 后的 note，成功 toast「成功 2 / 失败 0」并刷新、清空选择', async () => {
    const onChanged = vi.fn();
    const successSpy = vi
      .spyOn(message, 'success')
      .mockImplementation(() => undefined as never);
    vi.mocked(fetchGrantRequestSummary).mockResolvedValue({ pending: 2 } as never);
    vi.mocked(fetchGrantRequests)
      .mockResolvedValueOnce(listOf([PENDING_ITEM, PENDING_ITEM_2]))
      .mockResolvedValueOnce(listOf([]));
    vi.mocked(batchApproveGrantRequests).mockResolvedValue({
      requested: 2,
      succeeded: [
        { id: 'req-1', status: 'approved', grantId: 'grant-1' },
        { id: 'req-3', status: 'approved', grantId: 'grant-3' },
      ],
      failed: [],
    } as never);

    renderDrawer({ onChanged });
    const rows = await screen.findAllByTestId('grant-request-row');
    fireEvent.click(within(rows[0]).getByRole('checkbox'));
    fireEvent.click(within(rows[1]).getByRole('checkbox'));
    fireEvent.click(screen.getByTestId('grant-requests-batch-approve'));

    const props = getConfirmProps();
    expect(String(props.title)).toContain('确认批量批准 2 条申请？');
    const { note, unmount } = renderConfirmContent();
    expect(note.maxLength).toBe(500);
    fireEvent.change(note, { target: { value: '  批量同意  ' } });
    await act(async () => {
      await props.onOk?.();
    });
    unmount();

    expect(batchApproveGrantRequests).toHaveBeenCalledWith(
      ['req-1', 'req-3'],
      '批量同意',
    );
    expect(successSpy).toHaveBeenCalledWith('成功 2 / 失败 0');
    await waitFor(() => expect(fetchGrantRequests).toHaveBeenCalledTimes(2));
    expect(fetchGrantRequests).toHaveBeenNthCalledWith(2, {
      status: 'pending',
      page: 1,
      pageSize: 20,
    });
    expect(fetchGrantRequestSummary).toHaveBeenCalledTimes(2);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('grant-requests-batch-selected-count').textContent).toBe(
      '已选 0 条',
    );
  });

  it('部分成功：toast 含成功/失败计数与失败码，仍刷新列表并清空选择', async () => {
    const warningSpy = vi
      .spyOn(message, 'warning')
      .mockImplementation(() => undefined as never);
    vi.mocked(fetchGrantRequestSummary).mockResolvedValue({ pending: 2 } as never);
    vi.mocked(fetchGrantRequests)
      .mockResolvedValueOnce(listOf([PENDING_ITEM, PENDING_ITEM_2]))
      .mockResolvedValueOnce(listOf([PENDING_ITEM_2]));
    vi.mocked(batchApproveGrantRequests).mockResolvedValue({
      requested: 2,
      succeeded: [{ id: 'req-1', status: 'approved', grantId: 'grant-1' }],
      failed: [
        { id: 'req-3', errorCode: 'EMPLOYEE_GRANT_REQUEST_NOT_PENDING' },
      ],
    } as never);

    renderDrawer();
    const rows = await screen.findAllByTestId('grant-request-row');
    fireEvent.click(within(rows[0]).getByRole('checkbox'));
    fireEvent.click(within(rows[1]).getByRole('checkbox'));
    fireEvent.click(screen.getByTestId('grant-requests-batch-approve'));

    await act(async () => {
      await getConfirmProps().onOk?.();
    });

    expect(warningSpy).toHaveBeenCalledWith(
      '成功 1 / 失败 1 · 失败码：EMPLOYEE_GRANT_REQUEST_NOT_PENDING',
    );
    await waitFor(() => expect(fetchGrantRequests).toHaveBeenCalledTimes(2));
    expect(fetchGrantRequestSummary).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('grant-requests-batch-selected-count').textContent).toBe(
      '已选 0 条',
    );
  });

  it('批量拒绝：空白备注不发送 note 键，成功 toast「成功 1 / 失败 0」', async () => {
    const successSpy = vi
      .spyOn(message, 'success')
      .mockImplementation(() => undefined as never);
    vi.mocked(fetchGrantRequests)
      .mockResolvedValueOnce(listOf([PENDING_ITEM]))
      .mockResolvedValueOnce(listOf([]));
    vi.mocked(batchRejectGrantRequests).mockResolvedValue({
      requested: 1,
      succeeded: [{ id: 'req-1', status: 'rejected' }],
      failed: [],
    } as never);

    renderDrawer();
    const rows = await screen.findAllByTestId('grant-request-row');
    fireEvent.click(within(rows[0]).getByRole('checkbox'));
    fireEvent.click(screen.getByTestId('grant-requests-batch-reject'));

    const props = getConfirmProps();
    expect(String(props.title)).toContain('确认批量拒绝 1 条申请？');
    const { note, unmount } = renderConfirmContent();
    fireEvent.change(note, { target: { value: '   ' } });
    await act(async () => {
      await props.onOk?.();
    });
    unmount();

    expect(batchRejectGrantRequests).toHaveBeenCalledWith(['req-1'], undefined);
    expect(successSpy).toHaveBeenCalledWith('成功 1 / 失败 0');
  });

  it('批量请求失败：showApiError，确认框与抽屉不关、选中集保留且不刷新', async () => {
    const errorSpy = vi
      .spyOn(message, 'error')
      .mockImplementation(() => undefined as never);
    const onChanged = vi.fn();
    vi.mocked(fetchGrantRequests).mockResolvedValueOnce(
      listOf([PENDING_ITEM, PENDING_ITEM_2]),
    );
    vi.mocked(batchApproveGrantRequests).mockRejectedValue(new Error('400 参数非法'));

    renderDrawer({ onChanged });
    const rows = await screen.findAllByTestId('grant-request-row');
    fireEvent.click(within(rows[0]).getByRole('checkbox'));
    fireEvent.click(within(rows[1]).getByRole('checkbox'));
    fireEvent.click(screen.getByTestId('grant-requests-batch-approve'));

    const props = getConfirmProps();
    await act(async () => {
      await expect(props.onOk?.()).rejects.toThrow('400 参数非法');
    });

    expect(errorSpy).toHaveBeenCalled();
    expect(String(props.title)).toContain('确认批量批准 2 条申请？');
    expect(screen.getByTestId('employee-grant-requests-drawer')).toBeTruthy();
    expect(screen.getByTestId('grant-requests-batch-selected-count').textContent).toBe(
      '已选 2 条',
    );
    expect(fetchGrantRequests).toHaveBeenCalledTimes(1);
    expect(fetchGrantRequestSummary).toHaveBeenCalledTimes(1);
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe('EmployeeListPage 授权申请入口', () => {
  it('summary 返回 pending 时页头按钮显示「授权申请 (N)」，点击打开抽屉并拉 pending 队列', async () => {
    vi.mocked(fetchGrantRequestSummary).mockResolvedValue({ pending: 3 } as never);
    vi.mocked(fetchGrantRequests).mockResolvedValue(listOf([PENDING_ITEM]));

    render(
      <MemoryRouter>
        <EmployeeListPage />
      </MemoryRouter>,
    );

    const trigger = await screen.findByTestId('employee-grant-requests-trigger');
    await waitFor(() => expect(trigger.textContent).toContain('授权申请 (3)'));
    fireEvent.click(trigger);

    expect(await screen.findByTestId('employee-grant-requests-drawer')).toBeTruthy();
    await waitFor(() =>
      expect(fetchGrantRequests).toHaveBeenCalledWith({
        status: 'pending',
        page: 1,
        pageSize: 20,
      }),
    );
    expect(await screen.findByTestId('grant-request-row')).toBeTruthy();
  });

  it('summary 失败时角标静默回落 0，不影响员工列表渲染', async () => {
    vi.mocked(fetchGrantRequestSummary).mockRejectedValue(new Error('summary 503'));

    render(
      <MemoryRouter>
        <EmployeeListPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('暂无数字员工，点击右上角「新建员工」开始')).toBeTruthy();
    const trigger = await screen.findByTestId('employee-grant-requests-trigger');
    await waitFor(() => expect(trigger.textContent).toContain('授权申请 (0)'));
    expect(screen.queryByText('summary 503')).toBeNull();
  });
});
