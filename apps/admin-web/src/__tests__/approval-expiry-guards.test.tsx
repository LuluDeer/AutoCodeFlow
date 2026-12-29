import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PendingApprovalTable } from '../pages/approval-center/components/PendingApprovalTable';
import { isApprovalExpired } from '../pages/approval-center/expiry';
import * as api from '../pages/approval-center/api';
import type { ApprovalItem } from '../pages/approval-center/types';
import { message } from '../utils/toast';

vi.mock('../pages/approval-center/api', () => ({
  fetchApprovalItems: vi.fn(),
  batchDecide: vi.fn(),
}));
vi.mock('../utils/toast', () => ({
  message: { warning: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

// 相对真实时钟构造，避免写死日期随时间推移变成过去（时间炸弹）。
const NOW = Date.now();
const PAST = new Date(NOW - 3 * 3600_000).toISOString();
const FUTURE = new Date(NOW + 3 * 3600_000).toISOString();

function makeItem(overrides: Partial<ApprovalItem> = {}): ApprovalItem {
  return {
    source: 'agent_approval',
    id: 'apr-1',
    entityId: 'sess-1',
    title: '待办任务',
    summary: '摘要',
    requesterId: 'alice',
    employeeId: 'worker-1',
    createdAt: new Date(NOW - 600_000).toISOString(),
    expiresAt: null,
    escalationCount: 0,
    ageSeconds: 600,
    decisionBasis: 'admin',
    ...overrides,
  };
}

const pending = (items: ApprovalItem[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
const fetchItems = vi.mocked(api.fetchApprovalItems);
const decide = vi.mocked(api.batchDecide);

function mount(component: React.ReactNode) {
  render(
    <ConfigProvider theme={{ token: { motion: false } }} virtual={false}>
      <MemoryRouter>{component}</MemoryRouter>
    </ConfigProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('approval expiry helper', () => {
  it('只把可解析且不晚于当前时刻的 expiresAt 判为过期', () => {
    expect(isApprovalExpired(makeItem({ expiresAt: PAST }), NOW)).toBe(true);
    expect(isApprovalExpired(makeItem({ expiresAt: new Date(NOW).toISOString() }), NOW)).toBe(true);
    expect(isApprovalExpired(makeItem({ expiresAt: FUTURE }), NOW)).toBe(false);
    expect(isApprovalExpired(makeItem({ expiresAt: null }), NOW)).toBe(false);
    expect(isApprovalExpired({ expiresAt: undefined }, NOW)).toBe(false);
    expect(isApprovalExpired(makeItem({ expiresAt: '' }), NOW)).toBe(false);
    expect(isApprovalExpired(makeItem({ expiresAt: 'not-a-date' }), NOW)).toBe(false);
    expect(isApprovalExpired(null, NOW)).toBe(false);
  });
});

describe('approval expiry guards', () => {
  it('过期项行内显示已过期标签，行内批准/拒绝按钮禁用且点击不发请求', async () => {
    const expired = makeItem({ id: 'exp-1', title: '过期审批单', expiresAt: PAST });
    fetchItems.mockResolvedValue(pending([expired]));
    mount(<PendingApprovalTable />);

    const row = await screen.findByRole('row', { name: /过期审批单/ });
    const cells = within(row);
    expect(cells.getByTestId('approval-expired-tag').textContent).toContain('已过期');
    const checkbox = cells.getByRole('checkbox', { name: '过期审批单' }) as HTMLInputElement;
    expect(checkbox.disabled).toBe(true);

    fireEvent.click(row.querySelector('.ant-table-row-expand-icon')!);
    const approve = (await screen.findByTestId('approval-risk-approve-btn')) as HTMLButtonElement;
    const reject = screen.getByTestId('approval-risk-reject-btn') as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(reject.disabled).toBe(true);
    expect(screen.getByTestId('approval-expired-hint').textContent).toContain('已过期');

    fireEvent.click(approve);
    fireEvent.click(reject);
    expect(decide).not.toHaveBeenCalled();
  });

  it('抽屉中的过期项显示已过期，确认放行/拒绝按钮禁用且点击不发请求', async () => {
    const expired = makeItem({ id: 'exp-2', title: '抽屉过期单', expiresAt: PAST });
    fetchItems.mockResolvedValue(pending([expired]));
    mount(<PendingApprovalTable />);

    const row = await screen.findByRole('row', { name: /抽屉过期单/ });
    fireEvent.click(within(row).getByRole('button', { name: '抽屉过期单' }));

    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByTestId('approval-expired-tag').textContent).toContain('已过期');
    expect(dialog.getByTestId('approval-expired-hint').textContent).toContain('已过期');
    const approve = dialog.getByTestId('approval-risk-approve-btn') as HTMLButtonElement;
    const reject = dialog.getByTestId('approval-risk-reject-btn') as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(reject.disabled).toBe(true);

    fireEvent.click(approve);
    fireEvent.click(reject);
    expect(decide).not.toHaveBeenCalled();
  });

  it('未过期项无已过期标签、按钮可用，点击批准仍可正常提交', async () => {
    const valid = makeItem({ id: 'ok-1', title: '未过期审批单', expiresAt: FUTURE });
    fetchItems.mockResolvedValue(pending([valid]));
    decide.mockResolvedValue({
      total: 1,
      succeeded: 1,
      failed: 0,
      results: [{ source: valid.source, id: valid.id, ok: true }],
    });
    mount(<PendingApprovalTable />);

    const row = await screen.findByRole('row', { name: /未过期审批单/ });
    expect(within(row).queryByTestId('approval-expired-tag')).toBeNull();
    const checkbox = within(row).getByRole('checkbox', { name: '未过期审批单' }) as HTMLInputElement;
    expect(checkbox.disabled).toBe(false);

    fireEvent.click(row.querySelector('.ant-table-row-expand-icon')!);
    const approve = (await screen.findByTestId('approval-risk-approve-btn')) as HTMLButtonElement;
    const reject = screen.getByTestId('approval-risk-reject-btn') as HTMLButtonElement;
    expect(approve.disabled).toBe(false);
    expect(reject.disabled).toBe(false);

    fireEvent.click(approve);
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith({
        items: [{ source: valid.source, id: valid.id }],
        decision: 'approve',
      }),
    );
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
  ])('expiresAt 为 %s 的项视为永不过期', async (_label, expiresAt) => {
    const never = makeItem({ id: `never-${String(expiresAt)}`, title: '永久待办', expiresAt: expiresAt as null });
    fetchItems.mockResolvedValue(pending([never]));
    mount(<PendingApprovalTable />);

    const row = await screen.findByRole('row', { name: /永久待办/ });
    expect(within(row).queryByTestId('approval-expired-tag')).toBeNull();
    const checkbox = within(row).getByRole('checkbox', { name: '永久待办' }) as HTMLInputElement;
    expect(checkbox.disabled).toBe(false);

    fireEvent.click(row.querySelector('.ant-table-row-expand-icon')!);
    const approve = (await screen.findByTestId('approval-risk-approve-btn')) as HTMLButtonElement;
    const reject = screen.getByTestId('approval-risk-reject-btn') as HTMLButtonElement;
    expect(approve.disabled).toBe(false);
    expect(reject.disabled).toBe(false);
  });

  it('批量提交前过滤已过期项，只提交未过期项', async () => {
    const valid = makeItem({ id: 'batch-ok', title: '正常批量单', expiresAt: FUTURE });
    const soon = makeItem({
      id: 'batch-exp',
      title: '稍后过期单',
      expiresAt: new Date(NOW + 120_000).toISOString(),
    });
    fetchItems.mockResolvedValue(pending([valid, soon]));
    decide.mockResolvedValue({
      total: 1,
      succeeded: 1,
      failed: 0,
      results: [{ source: valid.source, id: valid.id, ok: true }],
    });
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    mount(<PendingApprovalTable />);

    const validRow = await screen.findByRole('row', { name: /正常批量单/ });
    const soonRow = screen.getByRole('row', { name: /稍后过期单/ });
    fireEvent.click(within(validRow).getByRole('checkbox'));
    fireEvent.click(within(soonRow).getByRole('checkbox'));
    expect(screen.getByText('已选 2 条')).toBeTruthy();

    nowSpy.mockReturnValue(NOW + 180_000);
    fireEvent.click(screen.getByRole('button', { name: '批量批准' }));
    await screen.findByText(/确认批准选中的 2 条待办/);
    fireEvent.click(screen.getByText('OK'));

    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    expect(decide).toHaveBeenCalledWith({
      items: [{ source: valid.source, id: valid.id }],
      decision: 'approve',
    });
    expect(message.warning).toHaveBeenCalledWith('已跳过 1 条已过期待办');
  });

  it('选中项在提交前全部过期时不发 batch-decision 请求并提示', async () => {
    const soon = makeItem({
      id: 'all-exp',
      title: '全部过期单',
      expiresAt: new Date(NOW + 60_000).toISOString(),
    });
    fetchItems.mockResolvedValue(pending([soon]));
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    mount(<PendingApprovalTable />);

    const row = await screen.findByRole('row', { name: /全部过期单/ });
    fireEvent.click(within(row).getByRole('checkbox'));
    expect(screen.getByText('已选 1 条')).toBeTruthy();

    nowSpy.mockReturnValue(NOW + 120_000);
    fireEvent.click(screen.getByRole('button', { name: '批量批准' }));
    await screen.findByText(/确认批准选中的 1 条待办/);
    fireEvent.click(screen.getByText('OK'));

    await waitFor(() =>
      expect(message.warning).toHaveBeenCalledWith('选中的待办均已过期，未提交任何决策'),
    );
    expect(decide).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText('已选 0 条')).toBeTruthy());
  });
});
