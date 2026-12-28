/**
 * W3-4 前端收口回归：
 *  · 委派派发状态 Tag / 失败摘要 / 重试按钮（dispatch_failed → 调 POST .../dispatch 并刷新）；
 *  · 目标编辑 / 流转提交携带当前行 version 作为 expectedVersion（CAS）。
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { dispatchDelegation } from '../pages/employee-delegations/api';
import DelegationDispatchAction from '../pages/employee-delegations/DelegationDispatchAction';
import type { DelegationDetail } from '../pages/employee-delegations/types';
import { employeeGoalsApi } from '../pages/employee-goals/api';
import { EmployeeGoalsPage, GoalModal } from '../pages/employee-goals/EmployeeGoalsPage';
import type { Goal } from '../pages/employee-goals/types';

// antd 响应式组件在 jsdom 下的必需 polyfill（与 executor-list-badges 同款）。
if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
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

vi.mock('../pages/employee-delegations/api', () => ({
  dispatchDelegation: vi.fn(),
}));
vi.mock('../pages/employee-goals/api', () => ({
  employeeGoalsApi: {
    listAccessibleEmployees: vi.fn().mockResolvedValue([]),
    list: vi.fn().mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 20 }),
    get: vi.fn().mockResolvedValue(null),
    update: vi.fn().mockResolvedValue({}),
    transition: vi.fn().mockResolvedValue({}),
  },
}));

const mockedDispatch = vi.mocked(dispatchDelegation);
const mockedGoalsApi = vi.mocked(employeeGoalsApi);

const NOW = new Date().toISOString();

const makeDelegation = (
  over: Partial<DelegationDetail>,
): DelegationDetail => ({
  id: 'd-1',
  fromEmployeeId: 'e-1',
  fromEmployeeName: 'Alice',
  toEmployeeId: 'e-2',
  toEmployeeName: 'Bob',
  fromUserId: 1,
  fromUsername: 'alice',
  title: '整理交接材料',
  handoffNote: '请跟进',
  expectedOutcome: null,
  status: 'accepted',
  workItemId: null,
  decidedByUserId: null,
  decidedAt: null,
  rejectReason: null,
  returnReason: null,
  dueAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  events: [],
  dispatchStatus: 'pending_dispatch',
  orchestrationRunId: null,
  nodeRunId: null,
  dispatchedAt: null,
  dispatchLastError: null,
  ...over,
});

const makeGoal = (over: Partial<Goal>): Goal => ({
  id: 'g-1',
  employeeId: 'e-1',
  title: '目标一',
  objective: '验收标准',
  status: 'active',
  priority: 'normal',
  progress: 10,
  dueAt: null,
  latestSummary: null,
  creatorName: null,
  completedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

describe('委派派发动作', () => {
  it('dispatch_failed 展示失败摘要与重试派发按钮，点击调 POST .../dispatch 并触发刷新', async () => {
    mockedDispatch.mockResolvedValue(
      makeDelegation({ dispatchStatus: 'dispatched' }) as DelegationDetail,
    );
    const onChanged = vi.fn();
    render(
      <DelegationDispatchAction
        delegation={makeDelegation({
          dispatchStatus: 'dispatch_failed',
          dispatchLastError: '编排节点拉起超时',
        })}
        onChanged={onChanged}
      />,
    );

    expect(screen.getByText('重试派发')).toBeTruthy();
    expect(screen.getByText('编排节点拉起超时')).toBeTruthy();

    fireEvent.click(screen.getByText('重试派发'));
    await waitFor(() => {
      expect(mockedDispatch).toHaveBeenCalledWith('d-1');
    });
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledTimes(1);
    });
  });

  it('pending_dispatch 显示派发执行按钮，dispatched 不显示按钮', () => {
    const pending = makeDelegation({ dispatchStatus: 'pending_dispatch' });
    const { rerender } = render(
      <DelegationDispatchAction delegation={pending} onChanged={vi.fn()} />,
    );
    expect(screen.getByText('派发执行')).toBeTruthy();

    rerender(
      <DelegationDispatchAction
        delegation={makeDelegation({ dispatchStatus: 'dispatched' })}
        onChanged={vi.fn()}
      />,
    );
    expect(screen.queryByText('派发执行')).toBeNull();
    expect(screen.queryByText('重试派发')).toBeNull();
  });
});

describe('目标编辑携带 expectedVersion', () => {
  it('更新提交时把当前行 version 作为 expectedVersion 带入请求体', async () => {
    const goal = makeGoal({ version: 2 });
    const onSaved = vi.fn();
    render(
      <GoalModal
        open
        editing={goal}
        employees={[]}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    );

    const okBtn = document.querySelector(
      '.ant-modal-footer .ant-btn-primary',
    ) as HTMLButtonElement;
    fireEvent.click(okBtn);

    await waitFor(() => {
      expect(mockedGoalsApi.update).toHaveBeenCalledWith(
        'g-1',
        expect.objectContaining({ expectedVersion: 2 }),
      );
    });
  });

  it('流转提交携带当前行 version 作为 expectedVersion', async () => {
    mockedGoalsApi.list.mockResolvedValue({
      data: [makeGoal({ version: 2 })],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    render(<EmployeeGoalsPage />);

    await waitFor(() => expect(mockedGoalsApi.list).toHaveBeenCalled());
    await screen.findByText('目标一');
    const pauseBtn = screen.getByText(/暂\s*停/);
    fireEvent.click(pauseBtn);

    await waitFor(() => {
      expect(mockedGoalsApi.transition).toHaveBeenCalledWith('g-1', 'pause', 2);
    });
  });
});
