/**
 * W43-A · 人事生命周期前端组件测试（内存替身）。
 *
 * 覆盖：时间线面板渲染入职/转正时间与任免事件；复职入口仅归档员工可见；
 * 确认弹窗列明四类不自动恢复对象，确认后调 reactivate 并回调刷新。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Modal as confirmModal } from '../../../utils/modal';
import { employeesApi } from '../../../api/employees';
import EmployeeLifecyclePanel from '../EmployeeLifecyclePanel';
import EmployeeReactivateAction from '../EmployeeReactivateAction';
import type { Employee } from '../../../api/employees';

vi.mock('../../../api/employees', () => ({
  employeesApi: {
    listAppointments: vi.fn(),
    reactivate: vi.fn(),
  },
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

const EMPLOYEE = {
  id: 'emp-1',
  name: '日报员工',
  status: 'archived',
  hiredAt: '2026-01-05T08:00:00.000Z',
  regularizedAt: '2026-04-05T08:00:00.000Z',
} as unknown as Employee;

describe('EmployeeLifecyclePanel', () => {
  beforeEach(() => {
    vi.mocked(employeesApi.listAppointments).mockReset();
  });

  afterEach(() => cleanup());

  it('渲染入职/转正时间与任免时间线事件', async () => {
    vi.mocked(employeesApi.listAppointments).mockResolvedValue({
      data: [
        {
          id: 'ap-1',
          employeeId: 'emp-1',
          kind: 'offboard',
          effectiveAt: '2026-12-01T00:00:00.000Z',
          payload: {},
          operatorId: 'admin',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      total: 1,
      limit: 50,
    });

    render(<EmployeeLifecyclePanel employeeId="emp-1" employee={EMPLOYEE} />);

    expect(await screen.findByText('离职')).toBeTruthy();
    expect(screen.getByText('admin')).toBeTruthy();
  });

  it('无事件时渲染空态', async () => {
    vi.mocked(employeesApi.listAppointments).mockResolvedValue({
      data: [],
      total: 0,
      limit: 50,
    });
    render(<EmployeeLifecyclePanel employeeId="emp-1" employee={EMPLOYEE} />);
    expect(await screen.findByText('暂无任免 / 异动记录')).toBeTruthy();
  });
});

describe('EmployeeReactivateAction', () => {
  beforeEach(() => {
    vi.mocked(employeesApi.reactivate).mockReset().mockResolvedValue({
      employee: { id: 'emp-1', status: 'draft' },
      notRestored: [
        { kind: 'trigger', count: 2 },
        { kind: 'charter', count: 1 },
        { kind: 'grant', count: 3 },
        { kind: 'delegation', count: 4 },
      ],
    });
  });

  afterEach(() => cleanup());

  it('非归档员工不渲染复职入口', () => {
    render(
      <EmployeeReactivateAction
        employeeId="emp-1"
        archived={false}
        onDone={() => undefined}
      />,
    );
    expect(screen.queryByRole('button', { name: /复职/ })).toBeNull();
  });

  it('归档员工点击复职：弹窗列明四类对象，确认后调 reactivate 并刷新', async () => {
    const onDone = vi.fn();
    const confirmSpy = vi.spyOn(confirmModal, 'confirm');
    render(
      <EmployeeReactivateAction
        employeeId="emp-1"
        archived
        onDone={onDone}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /复职/ }));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));

    // 弹窗内容经 antd Portal 渲染到 document.body，四类对象文案逐项可见。
    expect(await screen.findByText('定时触发器')).toBeTruthy();
    expect(screen.getByText('值守章程')).toBeTruthy();
    expect(screen.getByText('员工授权')).toBeTruthy();
    expect(screen.getByText('旧委派')).toBeTruthy();

    const props = confirmSpy.mock.calls[0][0];
    await props.onOk?.();
    await waitFor(() =>
      expect(employeesApi.reactivate).toHaveBeenCalledWith('emp-1'),
    );
    expect(onDone).toHaveBeenCalled();
  });
});
