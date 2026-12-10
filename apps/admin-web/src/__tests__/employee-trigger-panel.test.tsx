/**
 * R351 切片 B · `EmployeeTriggerPanel` 组件回归（契约 §2.2）。
 *
 * 覆盖：
 * ① 加载态：请求在途渲染骨架，不渲染表格；
 * ② 两表渲染：定时计划（cron / 时区 / 启用状态 / 下次运行 / 上次运行）与
 *    最近运行（状态 / 标题 / 触发来源 / 创建时间）；
 * ③ 空态：无触发器「该员工没有定时计划」+ 无运行「暂无运行记录」；
 * ④ 错误重试：reject ⇒ StateError + 重试；第二次成功后两表出现；
 * ⑤ 分页参数：第 2 页以 {page:2,pageSize:20} 重新请求；
 * ⑥ 非 ADMIN 403：由 error state 表现，不抛整页。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import '../i18n';
import EmployeeTriggerPanel from '../pages/employee-detail/EmployeeTriggerPanel';
import {
  employeesApi,
  type EmployeeRunListResponse,
  type EmployeeTrigger,
} from '../api/employees';

vi.mock('../api/employees', () => ({
  employeesApi: {
    getEmployeeTriggers: vi.fn(),
    getEmployeeRuns: vi.fn(),
  },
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

const mockedGetTriggers = vi.mocked(employeesApi.getEmployeeTriggers);
const mockedGetRuns = vi.mocked(employeesApi.getEmployeeRuns);

const TRIGGERS: EmployeeTrigger[] = [
  {
    id: 'trg-1',
    kind: 'cron',
    cronExpression: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    enabled: true,
    nextRunAt: '2026-12-11T01:00:00.000Z',
    lastRunAt: null,
  },
  {
    id: 'trg-2',
    kind: 'cron',
    cronExpression: '30 18 * * 1-5',
    timezone: 'Asia/Shanghai',
    enabled: false,
    nextRunAt: null,
    lastRunAt: '2026-12-09T10:30:00.000Z',
  },
];

function runPage(
  over: Partial<EmployeeRunListResponse> = {},
): EmployeeRunListResponse {
  return {
    data: [
      {
        sessionId: 'run-1',
        threadId: 'thread-1',
        status: 'succeeded',
        title: '日报生成',
        triggerSource: 'cron:employee_trigger',
        createdAt: '2026-12-10T08:00:00.000Z',
        lastActiveAt: '2026-12-10T08:10:00.000Z',
      },
      {
        sessionId: 'run-2',
        threadId: 'thread-2',
        status: 'failed',
        title: null,
        triggerSource: 'cron:employee_trigger',
        createdAt: '2026-12-09T08:00:00.000Z',
        lastActiveAt: null,
      },
    ],
    total: 2,
    page: 1,
    pageSize: 20,
    ...over,
  };
}

beforeEach(() => {
  mockedGetTriggers.mockReset().mockResolvedValue(TRIGGERS);
  mockedGetRuns.mockReset().mockResolvedValue(runPage());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('EmployeeTriggerPanel（R351 · 定时运行）', () => {
  it('① 加载态：请求在途渲染骨架，不渲染表格', async () => {
    mockedGetTriggers.mockReturnValue(new Promise<EmployeeTrigger[]>(() => undefined));
    mockedGetRuns.mockReturnValue(new Promise<EmployeeRunListResponse>(() => undefined));

    render(<EmployeeTriggerPanel employeeId="emp-1" />);

    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('② 两表渲染：定时计划 + 最近运行的行与列', async () => {
    render(<EmployeeTriggerPanel employeeId="emp-1" />);

    expect(await screen.findByText('0 9 * * *')).toBeTruthy();
    expect(screen.getByTestId('employee-trigger-panel')).toBeTruthy();
    expect(screen.getByTestId('employee-trigger-schedule-table')).toBeTruthy();
    expect(screen.getByTestId('employee-trigger-runs-table')).toBeTruthy();
    expect(screen.getByText('定时计划')).toBeTruthy();
    expect(screen.getByText('最近运行')).toBeTruthy();
    expect(screen.getByText('定时运行')).toBeTruthy();

    // 定时计划列：时区 / 启用状态 / 下次运行 / 上次运行（null ⇒ 从未）
    expect(screen.getAllByText('Asia/Shanghai').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('是')).toBeTruthy();
    expect(screen.getByText('否')).toBeTruthy();
    expect(screen.getByText('从未')).toBeTruthy();

    // 最近运行列：状态 / 标题 / 触发来源 / 创建时间
    expect(screen.getByText('成功')).toBeTruthy();
    expect(screen.getByText('失败')).toBeTruthy();
    expect(screen.getByText('日报生成')).toBeTruthy();
    expect(screen.getAllByText('cron:employee_trigger').length).toBe(2);
    expect(
      screen.getByText('成功').closest('.ant-tag')?.getAttribute('data-status'),
    ).toBe('succeeded');
    expect(
      document.querySelector('[data-testid="employee-run-row-run-1"]'),
    ).toBeTruthy();
    expect(
      document.querySelector('[data-testid="employee-trigger-row-trg-1"]'),
    ).toBeTruthy();

    expect(mockedGetTriggers).toHaveBeenCalledWith('emp-1');
    expect(mockedGetRuns).toHaveBeenCalledWith('emp-1', {
      page: 1,
      pageSize: 20,
    });
  });

  it('③ 空态：无触发器「该员工没有定时计划」+ 无运行「暂无运行记录」', async () => {
    mockedGetTriggers.mockResolvedValue([]);
    mockedGetRuns.mockResolvedValue(runPage({ data: [], total: 0, page: 1 }));

    render(<EmployeeTriggerPanel employeeId="emp-1" />);

    expect(await screen.findByText('该员工没有定时计划')).toBeTruthy();
    expect(screen.getByText('暂无运行记录')).toBeTruthy();
  });

  it('④ 错误态：StateError + 重试；第二次成功后两表出现', async () => {
    mockedGetTriggers
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(TRIGGERS);
    mockedGetRuns
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(runPage());

    render(<EmployeeTriggerPanel employeeId="emp-1" />);

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(screen.getByText('定时运行加载失败')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /重\s*试|Retry/ }));

    await waitFor(() =>
      expect(mockedGetRuns).toHaveBeenCalledTimes(2),
    );
    expect(await screen.findByText('0 9 * * *')).toBeTruthy();
    expect(screen.getByText('日报生成')).toBeTruthy();
  });

  it('⑤ 分页：第 2 页以 page=2&pageSize=20 请求并渲染新页', async () => {
    mockedGetRuns.mockImplementation(async (_id, params) =>
      params?.page === 2
        ? runPage({
            data: [
              {
                sessionId: 'run-21',
                threadId: 'thread-21',
                status: 'running',
                title: '第二页运行',
                triggerSource: 'cron:employee_trigger',
                createdAt: '2026-12-08T08:00:00.000Z',
                lastActiveAt: null,
              },
            ],
            total: 45,
            page: 2,
          })
        : runPage({ total: 45, page: 1 }),
    );

    render(<EmployeeTriggerPanel employeeId="emp-1" />);
    await screen.findByText('日报生成');

    const page2 = document.querySelector('.ant-pagination-item-2') as HTMLElement | null;
    expect(page2).toBeTruthy();
    fireEvent.click(page2!.querySelector('a') ?? page2!);

    expect(await screen.findByText('第二页运行')).toBeTruthy();
    expect(mockedGetRuns).toHaveBeenLastCalledWith('emp-1', {
      page: 2,
      pageSize: 20,
    });
  });

  it('⑥ 非 ADMIN 403：面板渲染 error state，不抛整页', async () => {
    const forbidden = Object.assign(new Error('Forbidden'), {
      status: 403,
      errorCode: 'FORBIDDEN',
    });
    mockedGetTriggers.mockRejectedValue(forbidden);
    mockedGetRuns.mockRejectedValue(forbidden);

    render(<EmployeeTriggerPanel employeeId="emp-1" />);

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
