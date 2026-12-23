/**
 * `EmployeeTriggerPanel` 组件回归：R351 只读视图 + R352 定时运行控制（契约 §2.2）。
 *
 * R351 覆盖：
 * ① 加载态：请求在途渲染骨架，不渲染表格；
 * ② 两表渲染：定时计划（cron / 时区 / 启用状态 / 下次运行 / 上次运行）与
 *    最近运行（状态 / 标题 / 触发来源 / 创建时间）；
 * ③ 空态：无触发器「该员工没有定时计划」+ 无运行「暂无运行记录」；
 * ④ 错误重试：reject ⇒ StateError + 重试；第二次成功后两表出现；
 * ⑤ 分页参数：第 2 页以 {page:2,pageSize:20} 重新请求；
 * ⑥ 非 ADMIN 403：由 error state 表现，不抛整页。
 *
 * R352 覆盖：
 * ⑦ 停用：只弹确认不发请求；取消不发；确认后 payload 为 (employeeId,triggerId)，
 *    成功刷新 triggers+runs + toast，行状态切到「已停用」并出现「启用」入口；
 * ⑧ 启用：payload 正确、成功刷新 + toast；
 * ⑨ 立即运行 ran / skipped：payload 正确，ran toast 并在最近运行出现新行；
 *    skipped toast 明确且不伪造运行行；
 * ⑩ 失败：showApiError、不刷新、原行状态保留（onOk 拒绝 ⇒ 确认框保留）；
 * ⑪ 读取必须带 { includeDisabled: true }（R352 裁决，R351 默认行为不变）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  act,
} from '@testing-library/react';
import '../i18n';
import EmployeeTriggerPanel from '../pages/employee-detail/EmployeeTriggerPanel';
import {
  employeesApi,
  type EmployeeRunListResponse,
  type EmployeeTrigger,
} from '../api/employees';
import { showApiError } from '../utils/error';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';

vi.mock('../api/employees', () => ({
  employeesApi: {
    getEmployeeTriggers: vi.fn(),
    getEmployeeRuns: vi.fn(),
    disableEmployeeTrigger: vi.fn(),
    enableEmployeeTrigger: vi.fn(),
    runEmployeeTriggerNow: vi.fn(),
  },
}));

vi.mock('../utils/error', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/error')>();
  return { ...actual, showApiError: vi.fn() };
});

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
const mockedDisable = vi.mocked(employeesApi.disableEmployeeTrigger);
const mockedEnable = vi.mocked(employeesApi.enableEmployeeTrigger);
const mockedRunNow = vi.mocked(employeesApi.runEmployeeTriggerNow);
const mockedShowApiError = vi.mocked(showApiError);

const TRIGGERS: EmployeeTrigger[] = [
  {
    id: 'trg-1',
    kind: 'cron',
    cronExpression: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    consecutiveFailures: 0,
    enabled: true,
    nextRunAt: '2026-12-11T01:00:00.000Z',
    lastRunAt: null,
  },
  {
    id: 'trg-2',
    kind: 'cron',
    cronExpression: '30 18 * * 1-5',
    timezone: 'Asia/Shanghai',
    consecutiveFailures: 0,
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
  mockedDisable.mockReset().mockResolvedValue(TRIGGERS[0]);
  mockedEnable.mockReset().mockResolvedValue(TRIGGERS[1]);
  mockedRunNow
    .mockReset()
    .mockResolvedValue({ status: 'ran', sessionId: 'run-x' });
  mockedShowApiError.mockClear();
});

afterEach(() => {
  cleanup();
  confirmModal.destroyAll();
  vi.restoreAllMocks();
});

describe('EmployeeTriggerPanel（R351 · 定时运行）', () => {
  it('① 加载态：请求在途渲染骨架，不渲染表格', async () => {
    mockedGetTriggers.mockReturnValue(
      new Promise<EmployeeTrigger[]>(() => undefined),
    );
    mockedGetRuns.mockReturnValue(
      new Promise<EmployeeRunListResponse>(() => undefined),
    );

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
    expect(screen.getAllByText('Asia/Shanghai').length).toBeGreaterThanOrEqual(
      1,
    );
    expect(screen.getByText('已启用')).toBeTruthy();
    expect(screen.getByText('已停用')).toBeTruthy();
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

    expect(mockedGetTriggers).toHaveBeenCalledWith('emp-1', {
      includeDisabled: true,
    });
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

    await waitFor(() => expect(mockedGetRuns).toHaveBeenCalledTimes(2));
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

    const page2 = document.querySelector(
      '.ant-pagination-item-2',
    ) as HTMLElement | null;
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

describe('EmployeeTriggerPanel（R352 · 定时运行控制）', () => {
  it('⑦ 停用：只弹确认不发请求；取消不发；确认后 payload 正确并刷新 + toast', async () => {
    const confirmSpy = vi.spyOn(confirmModal, 'confirm');
    const successSpy = vi.spyOn(message, 'success');
    mockedGetTriggers
      .mockReset()
      .mockResolvedValueOnce(TRIGGERS)
      .mockResolvedValueOnce([{ ...TRIGGERS[0], enabled: false }, TRIGGERS[1]]);
    mockedDisable.mockResolvedValue({ ...TRIGGERS[0], enabled: false });

    render(<EmployeeTriggerPanel employeeId="emp-1" />);
    expect(await screen.findByText('0 9 * * *')).toBeTruthy();
    expect(
      screen
        .getByTestId('employee-trigger-enabled-trg-1')
        .getAttribute('data-enabled'),
    ).toBe('true');

    fireEvent.click(screen.getByTestId('employee-trigger-disable-trg-1'));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    const props = confirmSpy.mock.calls[0][0];
    expect(String(props.title)).toContain('确认停用');
    expect(props.okText).toBe('停用');
    expect(props.okButtonProps?.danger).toBe(true);
    expect(mockedDisable).not.toHaveBeenCalled();

    // 取消：不发请求、不刷新。
    props.onCancel?.();
    expect(mockedDisable).not.toHaveBeenCalled();
    expect(mockedGetTriggers).toHaveBeenCalledTimes(1);

    // 确认：payload = (employeeId, triggerId)，成功后重拉两表并切状态。
    await act(async () => {
      await props.onOk?.();
    });
    expect(mockedDisable).toHaveBeenCalledWith('emp-1', 'trg-1');
    await waitFor(() => expect(mockedGetTriggers).toHaveBeenCalledTimes(2));
    expect(mockedGetRuns).toHaveBeenCalledTimes(2);
    expect(successSpy).toHaveBeenCalledWith('定时计划已停用');
    expect(
      screen
        .getByTestId('employee-trigger-enabled-trg-1')
        .getAttribute('data-enabled'),
    ).toBe('false');
    expect(screen.getByTestId('employee-trigger-enable-trg-1')).toBeTruthy();
    expect(screen.queryByTestId('employee-trigger-disable-trg-1')).toBeNull();
  });

  it('⑧ 启用：确认后 payload 正确、刷新并 toast', async () => {
    const confirmSpy = vi.spyOn(confirmModal, 'confirm');
    const successSpy = vi.spyOn(message, 'success');
    mockedGetTriggers
      .mockReset()
      .mockResolvedValueOnce(TRIGGERS)
      .mockResolvedValueOnce([
        TRIGGERS[0],
        {
          ...TRIGGERS[1],
          enabled: true,
          nextRunAt: '2026-12-12T10:30:00.000Z',
        },
      ]);
    mockedEnable.mockResolvedValue({ ...TRIGGERS[1], enabled: true });

    render(<EmployeeTriggerPanel employeeId="emp-1" />);
    await screen.findByText('30 18 * * 1-5');
    expect(
      screen
        .getByTestId('employee-trigger-enabled-trg-2')
        .getAttribute('data-enabled'),
    ).toBe('false');

    fireEvent.click(screen.getByTestId('employee-trigger-enable-trg-2'));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    const props = confirmSpy.mock.calls[0][0];
    expect(String(props.title)).toContain('确认启用');
    expect(props.okText).toBe('启用');

    await act(async () => {
      await props.onOk?.();
    });
    expect(mockedEnable).toHaveBeenCalledWith('emp-1', 'trg-2');
    await waitFor(() => expect(mockedGetTriggers).toHaveBeenCalledTimes(2));
    expect(successSpy).toHaveBeenCalledWith('定时计划已启用');
    expect(
      screen
        .getByTestId('employee-trigger-enabled-trg-2')
        .getAttribute('data-enabled'),
    ).toBe('true');
    expect(screen.getByTestId('employee-trigger-disable-trg-2')).toBeTruthy();
  });

  it('⑨ 立即运行 ran：payload 正确、刷新两表并出现新运行行', async () => {
    const confirmSpy = vi.spyOn(confirmModal, 'confirm');
    const successSpy = vi.spyOn(message, 'success');
    const newRun = {
      sessionId: 'run-new',
      threadId: 'thread-new',
      status: 'pending',
      title: '小美 · 定时执行',
      triggerSource: 'cron:employee_trigger',
      createdAt: '2026-12-10T12:00:00.000Z',
      lastActiveAt: null,
    };
    mockedGetRuns
      .mockReset()
      .mockResolvedValueOnce(runPage())
      .mockResolvedValueOnce(
        runPage({ data: [newRun, ...runPage().data], total: 3 }),
      );
    mockedRunNow.mockResolvedValue({ status: 'ran', sessionId: 'run-new' });

    render(<EmployeeTriggerPanel employeeId="emp-1" />);
    await screen.findByText('日报生成');

    fireEvent.click(screen.getByTestId('employee-trigger-run-now-trg-1'));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    const props = confirmSpy.mock.calls[0][0];
    expect(String(props.title)).toContain('确认立即运行');
    expect(props.okText).toBe('立即运行');

    await act(async () => {
      await props.onOk?.();
    });
    expect(mockedRunNow).toHaveBeenCalledWith('emp-1', 'trg-1');
    await waitFor(() => expect(mockedGetRuns).toHaveBeenCalledTimes(2));
    expect(mockedGetTriggers).toHaveBeenCalledTimes(2);
    expect(successSpy).toHaveBeenCalledWith('已触发立即运行');
    expect(await screen.findByText('小美 · 定时执行')).toBeTruthy();
    expect(screen.getByText('待启动')).toBeTruthy();
  });

  it('⑩ 立即运行 skipped：toast 明确且不伪造运行行，仍刷新两表', async () => {
    const confirmSpy = vi.spyOn(confirmModal, 'confirm');
    const warningSpy = vi.spyOn(message, 'warning');
    mockedRunNow.mockResolvedValue({ status: 'skipped' });

    render(<EmployeeTriggerPanel employeeId="emp-1" />);
    await screen.findByText('日报生成');

    fireEvent.click(screen.getByTestId('employee-trigger-run-now-trg-2'));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));

    await act(async () => {
      await confirmSpy.mock.calls[0][0].onOk?.();
    });
    expect(mockedRunNow).toHaveBeenCalledWith('emp-1', 'trg-2');
    expect(warningSpy).toHaveBeenCalledWith('已跳过：员工或版本未发布');
    await waitFor(() => expect(mockedGetRuns).toHaveBeenCalledTimes(2));
    expect(mockedGetTriggers).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('小美 · 定时执行')).toBeNull();
  });

  it('⑪ 动作失败：showApiError、不刷新、原行状态保留且 onOk 拒绝（确认框保留）', async () => {
    const confirmSpy = vi.spyOn(confirmModal, 'confirm');
    const boom = new Error('boom');
    mockedDisable.mockRejectedValue(boom);

    render(<EmployeeTriggerPanel employeeId="emp-1" />);
    await screen.findByText('0 9 * * *');

    fireEvent.click(screen.getByTestId('employee-trigger-disable-trg-1'));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    const props = confirmSpy.mock.calls[0][0];
    const onOk = props.onOk as () => Promise<void>;

    await act(async () => {
      await expect(onOk()).rejects.toBe(boom);
    });

    expect(mockedShowApiError).toHaveBeenCalledWith(boom, '停用定时计划失败');
    // 失败路径零刷新：仍停在首屏那一次读取。
    expect(mockedGetTriggers).toHaveBeenCalledTimes(1);
    expect(mockedGetRuns).toHaveBeenCalledTimes(1);
    expect(
      screen
        .getByTestId('employee-trigger-enabled-trg-1')
        .getAttribute('data-enabled'),
    ).toBe('true');
    expect(screen.getByTestId('employee-trigger-disable-trg-1')).toBeTruthy();
  });
});
