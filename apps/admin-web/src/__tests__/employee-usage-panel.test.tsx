/**
 * 切片 E · `EmployeeUsagePanel` 回归（契约 §2.6）。
 *
 * 覆盖：
 * ① 加载态：请求在途渲染骨架（page-skeleton），不谎报数据；
 * ② 成功态：KPI 三块（会话数 / 使用人数 / 最近使用时间）+ 决策分布三段标签计数；
 * ③ 会话表行：用户名 / 状态 / 标题；system 主体回落「系统」标签；
 * ④ 空态：sessionCount=0 ⇒ Empty「该员工还没有人用过」，不渲染表格；
 * ⑤ 错误态：reject ⇒ StateError + 重试；第二次成功后表格出现。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, act, within } from '@testing-library/react';
import '../i18n';
import EmployeeUsagePanel from '../pages/employee-detail/EmployeeUsagePanel';
import {
  downloadEmployeeUsageCsv,
  fetchEmployeeUsage,
  type EmployeeUsage,
} from '../api/employees';

vi.mock('../api/employees', () => ({
  fetchEmployeeUsage: vi.fn(),
  downloadEmployeeUsageCsv: vi.fn(),
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（既有页面测试先例）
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

const originalMatchMedia = window.matchMedia;

/** useIsMobile 只认 '(max-width: 768px)'；true 模拟 375 视口。 */
function setMobile(mobile: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: mobile && query === '(max-width: 768px)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const usageOf = (over: Partial<EmployeeUsage> = {}): EmployeeUsage => ({
  employeeId: 'emp-1',
  from: '2026-11-10T00:00:00.000Z',
  to: '2026-12-10T23:59:59.999Z',
  sessionCount: 3,
  userCount: 2,
  lastActiveAt: '2026-12-10T08:30:00.000Z',
  decisionCounts: { allow: 3, ask: 1, deny: 2 },
  limit: 20,
  sessions: [
    {
      sessionId: 's1',
      threadId: 't1',
      userId: 101,
      username: 'alice',
      title: '会话 A2',
      status: 'waiting_input',
      createdAt: '2026-12-10T08:00:00.000Z',
      lastActiveAt: '2026-12-10T08:30:00.000Z',
    },
    {
      sessionId: 's2',
      threadId: 't2',
      userId: null,
      username: null,
      title: '系统会话 A4',
      status: 'succeeded',
      createdAt: '2026-12-10T05:00:00.000Z',
      lastActiveAt: '2026-12-10T05:30:00.000Z',
    },
  ],
  ...over,
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.matchMedia = originalMatchMedia;
});

describe('EmployeeUsagePanel（切片 E · 使用情况）', () => {
  it('① 加载态：请求在途渲染骨架，不渲染表格', async () => {
    let resolveUsage: (v: EmployeeUsage) => void = () => undefined;
    vi.mocked(fetchEmployeeUsage).mockReturnValue(
      new Promise((resolve) => {
        resolveUsage = resolve;
      }),
    );

    render(<EmployeeUsagePanel employeeId="emp-1" />);

    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();

    await act(async () => {
      resolveUsage(usageOf());
    });
    await screen.findByText('会话 A2');
  });

  it('② 成功态：KPI 三块 + 决策分布三段标签计数可见', async () => {
    vi.mocked(fetchEmployeeUsage).mockResolvedValue(usageOf());
    render(<EmployeeUsagePanel employeeId="emp-1" />);

    // KPI 三块
    await screen.findByText('会话数');
    const sessionStat = screen.getByText('会话数').closest('.ant-statistic')!;
    expect(sessionStat.textContent).toContain('3');
    const userStat = screen.getByText('使用人数').closest('.ant-statistic')!;
    expect(userStat.textContent).toContain('2');
    const activeStat = screen.getByText('最近使用时间').closest('.ant-statistic')!;
    expect(activeStat.textContent).toContain('2026');

    // 决策分布：allow 3 / ask 1 / deny 2
    expect(screen.getByText(/允许：3/)).toBeTruthy();
    expect(screen.getByText(/待审批：1/)).toBeTruthy();
    expect(screen.getByText(/拒绝：2/)).toBeTruthy();
  });

  it('③ 会话表行：用户名 / 状态 / 标题；system 主体回落「系统」', async () => {
    vi.mocked(fetchEmployeeUsage).mockResolvedValue(usageOf());
    render(<EmployeeUsagePanel employeeId="emp-1" />);

    await screen.findByText('会话 A2');
    const rows = screen.getAllByRole('row');
    const aliceRow = rows.find((r) => r.textContent?.includes('alice'))!;
    expect(aliceRow.textContent).toContain('waiting_input');
    expect(aliceRow.textContent).toContain('会话 A2');

    const systemRow = rows.find((r) => r.textContent?.includes('系统会话 A4'))!;
    expect(systemRow.textContent).toContain('系统');
  });

  it('④ 空态：sessionCount=0 ⇒ Empty「该员工还没有人用过」，不渲染表格', async () => {
    vi.mocked(fetchEmployeeUsage).mockResolvedValue(
      usageOf({
        sessionCount: 0,
        userCount: 0,
        lastActiveAt: null,
        decisionCounts: { allow: 0, ask: 0, deny: 0 },
        sessions: [],
      }),
    );
    render(<EmployeeUsagePanel employeeId="emp-1" />);

    expect(await screen.findByText('该员工还没有人用过')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('⑤ 错误态：reject ⇒ StateError + 重试；第二次成功后表格出现', async () => {
    vi.mocked(fetchEmployeeUsage)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(usageOf());
    render(<EmployeeUsagePanel employeeId="emp-1" />);

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    await waitFor(() => expect(fetchEmployeeUsage).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /重\s*试|Retry/ }));
    await waitFor(() => expect(fetchEmployeeUsage).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('会话 A2')).toBeTruthy();
  });

  it('⑥ 「近 30 天」预设：二次请求带上 from/to 时间窗参数', async () => {
    vi.mocked(fetchEmployeeUsage).mockResolvedValue(usageOf());
    render(<EmployeeUsagePanel employeeId="emp-1" />);
    await screen.findByText('会话 A2');

    fireEvent.click(screen.getByRole('button', { name: /近 30 天|Last 30/ }));
    await waitFor(() => expect(fetchEmployeeUsage).toHaveBeenCalledTimes(2));

    const lastCall = vi.mocked(fetchEmployeeUsage).mock.calls[1];
    expect(lastCall[1]).toMatchObject({
      from: expect.any(String),
      to: expect.any(String),
    });
  });

  it('⑦ 导出 CSV：点击按钮调用下载接口，透传当前员工与筛选', async () => {
    vi.mocked(fetchEmployeeUsage).mockResolvedValue(usageOf());
    vi.mocked(downloadEmployeeUsageCsv).mockResolvedValue({
      truncated: false,
      limit: 10000,
    });
    render(<EmployeeUsagePanel employeeId="emp-1" />);
    await screen.findByText('会话 A2');

    fireEvent.click(screen.getByRole('button', { name: /导出 CSV|Export CSV/ }));
    await waitFor(() =>
      expect(downloadEmployeeUsageCsv).toHaveBeenCalledWith('emp-1', {
        from: undefined,
        to: undefined,
      }),
    );
  });

  it('⑧ 导出截断：download 返回 truncated ⇒ 面板显示截断 warning', async () => {
    vi.mocked(fetchEmployeeUsage).mockResolvedValue(usageOf());
    vi.mocked(downloadEmployeeUsageCsv).mockResolvedValue({
      truncated: true,
      limit: 10000,
    });
    render(<EmployeeUsagePanel employeeId="emp-1" />);
    await screen.findByText('会话 A2');

    fireEvent.click(screen.getByRole('button', { name: /导出 CSV|Export CSV/ }));
    expect(
      await screen.findByText(/导出已截断|truncated/i),
    ).toBeTruthy();
  });
});

/** R10-06：375 视口会话表卡片化。 */
describe('R10-06 使用情况移动卡片', () => {
  it('≤768px 渲染会话卡片、无表格，用户/状态/标题/时间可达', async () => {
    setMobile(true);
    vi.mocked(fetchEmployeeUsage).mockResolvedValue(usageOf());

    render(<EmployeeUsagePanel employeeId="emp-1" />);

    const cards = await screen.findAllByTestId('usage-mobile-card');
    expect(cards).toHaveLength(2);
    expect(document.querySelector('.ant-table')).toBeNull();

    expect(within(cards[0]).getByText('alice')).toBeTruthy();
    expect(within(cards[0]).getByText('waiting_input')).toBeTruthy();
    expect(within(cards[0]).getByText('会话 A2')).toBeTruthy();
    expect(within(cards[1]).getByText('系统')).toBeTruthy();
  });
});
