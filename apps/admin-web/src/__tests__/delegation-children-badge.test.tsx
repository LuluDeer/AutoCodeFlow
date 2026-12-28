/**
 * W43-B 子单计数入口（DelegationChildrenBadge）回归：
 *  · 有直接子单（childSummary.total > 0）⇒ 渲染计数按钮，点击把该行回传 onOpenChildren；
 *  · 无子单 / childSummary 缺失 ⇒ 渲染占位符「—」，不出按钮。
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import DelegationChildrenBadge from '../pages/employee-delegations/DelegationChildrenBadge';
import type { Delegation } from '../pages/employee-delegations/types';

// antd 响应式组件在 jsdom 下的必需 polyfill（与 delegation-dispatch-ui 同款）。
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

const makeRow = (over: Partial<Delegation>): Delegation =>
  ({
    id: 'd-1',
    fromEmployeeId: 'e-1',
    fromEmployeeName: 'Alice',
    toEmployeeId: 'e-2',
    toEmployeeName: 'Bob',
    fromUserId: 1,
    fromUsername: 'alice',
    title: '交接材料',
    handoffNote: '',
    expectedOutcome: null,
    status: 'accepted',
    workItemId: null,
    decidedByUserId: null,
    decidedAt: null,
    rejectReason: null,
    returnReason: null,
    dueAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    dispatchStatus: null,
    orchestrationRunId: null,
    nodeRunId: null,
    dispatchedAt: null,
    dispatchLastError: null,
    ...over,
  }) as Delegation;

describe('委派子单计数徽标', () => {
  it('有子单时显示计数，点击回调传回该行', () => {
    const row = makeRow({
      childSummary: {
        total: 3,
        statusCounts: { pending: 1, accepted: 1, completed: 1, rejected: 0, cancelled: 0 },
        lastCompletedAt: null,
      },
    });
    const onOpenChildren = vi.fn();

    render(<DelegationChildrenBadge row={row} onOpenChildren={onOpenChildren} />);

    expect(screen.getByText('3 条子单')).toBeTruthy();
    fireEvent.click(screen.getByText('3 条子单'));
    expect(onOpenChildren).toHaveBeenCalledTimes(1);
    expect(onOpenChildren).toHaveBeenCalledWith(row);
  });

  it('无子单（total=0 或 childSummary 缺失）时只显示占位符', () => {
    const zero = makeRow({
      childSummary: {
        total: 0,
        statusCounts: { pending: 0, accepted: 0, completed: 0, rejected: 0, cancelled: 0 },
        lastCompletedAt: null,
      },
    });
    const { rerender } = render(
      <DelegationChildrenBadge row={zero} onOpenChildren={vi.fn()} />,
    );
    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.queryByText(/条子单/)).toBeNull();

    const missing = makeRow({ childSummary: null });
    rerender(<DelegationChildrenBadge row={missing} onOpenChildren={vi.fn()} />);
    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.queryByText(/条子单/)).toBeNull();
  });
});
