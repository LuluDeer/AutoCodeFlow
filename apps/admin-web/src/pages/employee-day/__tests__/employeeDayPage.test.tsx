import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import i18n from '../../../i18n';
import employeeDayEn from '../../../locales/groups/employeeDay.en';
import employeeDayZh from '../../../locales/groups/employeeDay.zh';
import EmployeeDayPage from '../EmployeeDayPage';
import { normalizeEmployeeDay, type EmployeeDay } from '../types';

const mocks = vi.hoisted(() => ({
  fetchEmployeeDay: vi.fn(),
  listDeliveryNoticeStates: vi.fn(),
  replayDeliveryNotice: vi.fn(),
}));

vi.mock('../../../api/employeeDay', () => mocks);

i18n.addResourceBundle('zh', 'translation', employeeDayZh, true, true);
i18n.addResourceBundle('en', 'translation', employeeDayEn, true, true);

const DAY: EmployeeDay = {
  employee: {
    id: 'emp-1',
    name: 'SRE 值班员',
    title: '站点可靠性工程师',
    status: 'published',
    grade: 'L1',
    projectId: 'proj-1',
  },
  presence: {
    onDuty: true,
    shifts: [
      {
        id: 'shift-1',
        title: '早班',
        startsAt: '2026-12-29T01:00:00.000Z',
        endsAt: '2026-12-29T09:00:00.000Z',
        status: 'active',
      },
    ],
    nextShiftAt: '2026-12-30T01:00:00.000Z',
  },
  workItems: {
    open: 3,
    dueSoon: 1,
    overdue: 2,
    recent: [
      {
        id: 'wi-1',
        title: '排查告警',
        status: 'running',
        dueAt: '2026-12-29T12:00:00.000Z',
        priority: 1,
      },
    ],
  },
  approvals: {
    pending: 2,
    recent: [
      {
        id: 'ap-1',
        source: 'agent_approval',
        title: '部署审批',
        status: 'pending',
        createdAt: '2026-12-29T02:00:00.000Z',
      },
    ],
  },
  deliveries: [
    {
      id: 'del-1',
      title: '巡检报告',
      deliveryStatus: 'delivered',
      summary: '/reports/day.md',
      createdAt: '2026-12-29T03:00:00.000Z',
    },
  ],
  capabilityHealth: {
    total: 4,
    ready: 3,
    missingGrants: ['deploy.prod'],
    missingCredentials: ['SLACK_TOKEN'],
  },
  cost: { todayUsd: 1.5, monthUsd: 30.25 },
  quickActions: { startSession: true, proposeDelegation: true },
  degraded: [],
};

function LocationProbe({ testId }: { testId: string }) {
  const location = useLocation();
  return (
    <div data-testid={testId}>
      {location.pathname}
      {location.search}
      {location.hash}
    </div>
  );
}

function renderPage(initial = '/employee-desk/emp-1/day') {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <Routes>
        <Route path="/employee-desk/:employeeId/day" element={<EmployeeDayPage />} />
        <Route path="/workbench" element={<LocationProbe testId="workbench-probe" />} />
        <Route
          path="/employee-delegations"
          element={<LocationProbe testId="delegations-probe" />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe('EmployeeDayPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('zh');
    mocks.fetchEmployeeDay.mockResolvedValue(DAY);
    mocks.listDeliveryNoticeStates.mockResolvedValue({ items: [] });
    mocks.replayDeliveryNotice.mockResolvedValue({ reply: {}, messageId: 'm-1', duplicated: false });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders every section from GET /employee-desk/:employeeId/day', async () => {
    renderPage();

    expect(await screen.findByTestId('employee-day-section-employee')).toBeTruthy();
    expect(mocks.fetchEmployeeDay.mock.calls[0]?.[0]).toBe('emp-1');
    expect(screen.getByTestId('employee-day-employee-name').textContent).toBe('SRE 值班员');
    expect(screen.getByTestId('employee-day-presence-state').textContent).toBe('在岗');
    expect(screen.getByTestId('employee-day-next-shift').textContent).toContain('下一班');
    expect(screen.getByTestId('employee-day-shifts').textContent).toContain('早班');

    expect(screen.getByTestId('employee-day-work-open').textContent).toBe('3');
    expect(screen.getByTestId('employee-day-work-due-soon').textContent).toBe('1');
    expect(screen.getByTestId('employee-day-work-overdue').textContent).toBe('2');
    expect(screen.getByTestId('employee-day-work-item-wi-1').textContent).toContain('排查告警');

    expect(screen.getByTestId('employee-day-approvals-pending').textContent).toContain('2');
    expect(screen.getByTestId('employee-day-approval-ap-1').textContent).toContain('部署审批');

    expect(screen.getByTestId('employee-day-delivery-del-1').textContent).toContain('巡检报告');
    expect(screen.getByTestId('employee-day-delivery-del-1').textContent).toContain('已交付');

    expect(screen.getByTestId('employee-day-capability-ready').textContent).toContain('3');
    expect(screen.getByTestId('employee-day-missing-grants').textContent).toContain('deploy.prod');
    expect(screen.getByTestId('employee-day-missing-credentials').textContent).toContain(
      'SLACK_TOKEN',
    );

    expect(screen.getByTestId('employee-day-cost-today').textContent).toBe('$1.50');
    expect(screen.getByTestId('employee-day-cost-month').textContent).toBe('$30.25');

    expect(screen.queryByTestId('employee-day-degraded')).toBeNull();
    expect(
      (screen.getByTestId('employee-day-quick-start-session') as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(
      (screen.getByTestId('employee-day-quick-propose-delegation') as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('marks degraded blocks with a badge and a banner and shows fallback values', async () => {
    mocks.fetchEmployeeDay.mockResolvedValue({
      ...DAY,
      cost: { todayUsd: null, monthUsd: null },
      degraded: ['cost', 'presence'],
    });
    renderPage();

    const banner = await screen.findByTestId('employee-day-degraded');
    expect(banner.textContent).toContain('部分区块已降级');
    expect(banner.textContent).toContain('在岗与值守');
    expect(banner.textContent).toContain('今日成本');
    expect(screen.getByTestId('employee-day-degraded-cost')).toBeTruthy();
    expect(screen.getByTestId('employee-day-degraded-presence')).toBeTruthy();
    expect(screen.queryByTestId('employee-day-degraded-workItems')).toBeNull();
    expect(screen.getByTestId('employee-day-cost-today').textContent).toBe('暂无数据');
    expect(screen.getByTestId('employee-day-presence-state').textContent).toBe('在岗');
  });

  it('shows the error state and retries the request', async () => {
    mocks.fetchEmployeeDay.mockRejectedValueOnce(new Error('boom'));
    renderPage();

    expect(await screen.findByTestId('employee-day-error')).toBeTruthy();
    mocks.fetchEmployeeDay.mockResolvedValueOnce(DAY);
    fireEvent.click(screen.getByRole('button', { name: /重试/ }));

    expect(await screen.findByTestId('employee-day-section-employee')).toBeTruthy();
    expect(mocks.fetchEmployeeDay).toHaveBeenCalledTimes(2);
  });

  it('navigates quick actions to existing routes', async () => {
    renderPage();
    await screen.findByTestId('employee-day-section-employee');

    fireEvent.click(screen.getByTestId('employee-day-quick-start-session'));
    expect((await screen.findByTestId('workbench-probe')).textContent).toBe(
      '/workbench#workbench?employeeId=emp-1',
    );

    cleanup();
    renderPage();
    await screen.findByTestId('employee-day-section-employee');
    fireEvent.click(screen.getByTestId('employee-day-quick-propose-delegation'));
    expect((await screen.findByTestId('delegations-probe')).textContent).toBe(
      '/employee-delegations?box=sent',
    );
  });

  it('disables quick actions when quickActions flags are false', async () => {
    mocks.fetchEmployeeDay.mockResolvedValue({
      ...DAY,
      quickActions: { startSession: false, proposeDelegation: false },
    });
    renderPage();
    await screen.findByTestId('employee-day-section-employee');

    const start = screen.getByTestId('employee-day-quick-start-session') as HTMLButtonElement;
    const propose = screen.getByTestId('employee-day-quick-propose-delegation') as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(propose.disabled).toBe(true);
    expect(start.getAttribute('title')).toBe('当前不可用');

    fireEvent.click(start);
    expect(screen.getByTestId('employee-day-page')).toBeTruthy();
    expect(screen.queryByTestId('workbench-probe')).toBeNull();
  });

  it('normalizes partial or malformed payloads without crashing', () => {
    const empty = normalizeEmployeeDay(null);
    expect(empty.employee.name).toBe('');
    expect(empty.presence.onDuty).toBe(false);
    expect(empty.presence.shifts).toEqual([]);
    expect(empty.workItems.open).toBe(0);
    expect(empty.deliveries).toEqual([]);
    expect(empty.capabilityHealth.missingGrants).toEqual([]);
    expect(empty.cost.todayUsd).toBeNull();
    expect(empty.quickActions.startSession).toBe(false);
    expect(empty.degraded).toEqual([]);

    const partial = normalizeEmployeeDay({
      employee: { name: 'QA Bot' },
      workItems: { open: 'bad', recent: [{ id: 'w1', title: '回归', status: 'done', priority: 2 }] },
      degraded: ['cost', 42, null],
      approvals: { pending: 1, recent: [{ id: 'a1', source: 'agent_approval', title: '审批' }] },
    });
    expect(partial.employee.name).toBe('QA Bot');
    expect(partial.employee.status).toBe('');
    expect(partial.workItems.open).toBe(0);
    expect(partial.workItems.recent[0]?.priority).toBe(2);
    expect(partial.approvals.recent[0]?.source).toBe('agent_approval');
    expect(partial.degraded).toEqual(['cost']);
  });

  it('shows the group notice failure reason and replays it on demand', async () => {
    mocks.listDeliveryNoticeStates
      .mockResolvedValueOnce({
        items: [
          {
            id: 'del-1',
            noticeStatus: 'failed',
            noticeError: 'group chat down',
            noticeAttemptedAt: '2026-12-29T03:00:01.000Z',
          },
        ],
      })
      .mockResolvedValueOnce({
        items: [
          {
            id: 'del-1',
            noticeStatus: 'sent',
            noticeError: null,
            noticeAttemptedAt: '2026-12-29T03:05:00.000Z',
          },
        ],
      });
    renderPage();

    const badge = await screen.findByTestId('employee-day-delivery-notice-del-1');
    expect(badge.textContent).toBe('群回执失败');
    expect(screen.getByTestId('employee-day-delivery-notice-error-del-1').textContent).toContain(
      'group chat down',
    );

    fireEvent.click(screen.getByTestId('employee-day-delivery-replay-del-1'));
    await waitFor(() => expect(mocks.replayDeliveryNotice).toHaveBeenCalledWith('del-1'));
    await waitFor(() =>
      expect(screen.getByTestId('employee-day-delivery-notice-del-1').textContent).toBe(
        '群回执已送达',
      ),
    );
    expect(screen.queryByTestId('employee-day-delivery-replay-del-1')).toBeNull();
  });

  it('keeps the page usable when the notice lookup fails (soft failure)', async () => {
    mocks.listDeliveryNoticeStates.mockRejectedValueOnce(new Error('notice read failed'));
    renderPage();

    expect(await screen.findByTestId('employee-day-section-deliveries')).toBeTruthy();
    expect(screen.getByTestId('employee-day-delivery-del-1').textContent).toContain('巡检报告');
    expect(screen.queryByTestId('employee-day-delivery-notice-del-1')).toBeNull();
    expect(screen.queryByTestId('employee-day-delivery-replay-del-1')).toBeNull();
  });

  it('surfaces a replay failure with a retry action', async () => {
    mocks.listDeliveryNoticeStates.mockResolvedValue({
      items: [{ id: 'del-1', noticeStatus: 'failed', noticeError: 'group chat down' }],
    });
    mocks.replayDeliveryNotice.mockRejectedValueOnce(new Error('replay failed'));
    renderPage();

    fireEvent.click(await screen.findByTestId('employee-day-delivery-replay-del-1'));
    expect(await screen.findByTestId('employee-day-delivery-replay-error')).toBeTruthy();

    mocks.replayDeliveryNotice.mockResolvedValueOnce({ duplicated: false });
    fireEvent.click(screen.getByTestId('employee-day-delivery-replay-retry'));
    await waitFor(() => expect(mocks.replayDeliveryNotice).toHaveBeenCalledTimes(2));
  });
});
