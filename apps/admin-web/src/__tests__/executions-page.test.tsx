/**
 * QA-03 第一阶段：ExecutionsPage 组件测试扩面（此前零覆盖的高频页面）。
 *
 * 覆盖核心交互：
 *  1) 列表渲染（状态 Badge 中文映射 / 触发方式 / 错误信息红字 / 耗时）；
 *  2) 详情导航（任务名 → /tasks/:taskId，详情按钮 → /tasks/:taskId/executions/:execId）；
 *  3) 筛选链路（状态选择 → allExecutions 收到 status 参数 + 翻页/筛选重置后清空选中）；
 *  4) 终止链路（running 行 Popconfirm 确认 → killExecution 调用 + 成功 toast + 刷新；
 *     失败 → 错误 toast 文案）；
 *  5) 多选对比（≥2 行出现对比按钮，超 COMPARE_MAX 上限告警不打开 modal，
 *     合法数量打开 modal 渲染对比列）。
 *
 * 隔离 api 层（对齐 dashboard-ui04 / application-list-error-state 先例：
 * mock api 模块而非 axios 拦截器）；antd 浏览器 API shim 对齐既有先例。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import dayjs from 'dayjs';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ExecutionsPage from '../pages/ExecutionsPage';
import ExecutionDetailPage from '../pages/ExecutionDetailPage';
import { tasksApi } from '../api/tasks';
import type { TaskExecution } from '../api/tasks';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    allExecutions: vi.fn(),
    killExecution: vi.fn(),
    execution: vi.fn(),
    executionLogs: vi.fn(),
    get: vi.fn(),
  },
}));
const mockedTasks = vi.mocked(tasksApi, true);

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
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

const mediaQueryList = (query: string, matches: boolean): MediaQueryList => ({
  matches,
  media: query,
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
}) as unknown as MediaQueryList;

let restoreViewport: (() => void) | undefined;

function mockViewport(width: number) {
  return vi.spyOn(window, 'matchMedia').mockImplementation(query => {
    const bound = /\((min|max)-width:\s*(\d+)px\)/.exec(query);
    const matches = bound != null && (bound[1] === 'min' ? width >= Number(bound[2]) : width <= Number(bound[2]));
    return mediaQueryList(query, matches);
  });
}

const exec = (over: Partial<TaskExecution>): TaskExecution => ({
  id: 'exec-1',
  taskId: 'task-1',
  taskName: '备份任务',
  status: 'success',
  triggerType: 'cron',
  executorAddress: '10.0.0.1:3002',
  startTime: '2026-09-07T10:00:00Z',
  endTime: '2026-09-07T10:01:00Z',
  duration: 60_000,
  params: null,
  createdAt: '2026-09-07T10:00:00Z',
  ...over,
});

const pageFixture = (rows: TaskExecution[], total = rows.length) => ({
  items: rows,
  total,
  page: 1,
  pageSize: 20,
});

function renderPage(initialEntry = '/executions', withRealDetail = false) {
  // ARCH-26: ExecutionsPage 改用 TanStack Query——测试包 QueryClientProvider
  // （对齐 user-management-page.test 先例，retry:false 防 15s 轮询重试噪音）
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        {withRealDetail && <LocationProbe />}
        <Routes>
          <Route path="/executions" element={<ExecutionsPage />} />
          <Route path="/tasks/:taskId" element={<div>task-detail-mock</div>} />
          <Route path="/tasks/:taskId/executions/:execId" element={withRealDetail ? <ExecutionDetailPage /> : <div>execution-detail-mock</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <output data-testid="execution-route">{pathname}{search}</output>;
}

/** antd 双汉字按钮自动插空格，textContent 归一化后再匹配（既有先例） */
const findBtn = (root: ParentNode, text: string): HTMLButtonElement | null =>
  (Array.from(root.querySelectorAll('button')) as HTMLButtonElement[]).find(
    (b) => (b.textContent ?? '').replace(/\s/g, '') === text,
  ) ?? null;

/** Popconfirm 确认键精确匹配（对齐 settings.history-rollback 先例：
 * 从弹层根节点找按钮，ok 键为弹出层最后一个按钮） */
async function confirmPopconfirm(titleText: RegExp | string) {
  const anchor =
    typeof titleText === 'string'
      ? await screen.findByText(titleText)
      : await screen.findByText(titleText);
  const layer = (anchor.closest('.ant-popover') ??
    anchor.closest('[class*="popconfirm"]') ??
    document.body) as HTMLElement;
  const layerBtns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  const okBtn = layerBtns[layerBtns.length - 1];
  expect(okBtn).toBeTruthy();
  fireEvent.click(okBtn);
}

beforeEach(() => {
  mockedTasks.allExecutions.mockReset();
  mockedTasks.killExecution.mockReset();
});

afterEach(() => {
  cleanup();
  restoreViewport?.();
  restoreViewport = undefined;
  // antd 静态 message holder 为 body 单例，不做 DOM 清理（既有先例注记），
  // 跨用例残留 toast 用 queryByText 单一命中断言处需注意。
});

describe('执行详情回到同项目的执行记录', () => {
  it.each([
    { label: '桌面具体项目：正常详情面包屑', projectId: '11111111-1111-1111-1111-111111111111', mobile: false },
    { label: '移动端默认项目：404 返回按钮', projectId: 'default', mobile: true },
  ])('$label 保留 project 和回程首发列表请求', async ({ projectId, mobile }) => {
    const row = exec({ id: 'fixture-e1', taskId: 'fixture-t1' });
    const viewport = mockViewport(mobile ? 390 : 1440);
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([row]));
    mockedTasks.get.mockResolvedValue({ id: row.taskId, params: {} } as never);
    mockedTasks.executionLogs.mockResolvedValue({ lines: [], lineNumbers: [], nextCursor: null } as never);
    mockedTasks.execution.mockReset();
    if (mobile) mockedTasks.execution.mockRejectedValue({ __status: 404 });
    else mockedTasks.execution.mockResolvedValue(row);

    try {
      renderPage(`/executions?project=${projectId}&status=success`, true);
      const detail = await screen.findByRole('button', { name: /详情/ });
      expect(Boolean(screen.queryByTestId('executions-mobile-card'))).toBe(mobile);
      expect(mockedTasks.allExecutions.mock.calls[0]?.[0]).toMatchObject({ projectId, status: 'success' });
      fireEvent.click(detail);

      const back = mobile
        ? await screen.findByRole('button', { name: /返回执行记录列表/ })
        : await screen.findByRole('link', { name: '执行记录' });
      expect(mockedTasks.execution).toHaveBeenCalledExactlyOnceWith(row.taskId, row.id, expect.any(AbortSignal));
      const landed = screen.getByTestId('execution-route').textContent;
      mockedTasks.allExecutions.mockClear();
      fireEvent.click(back);
      await waitFor(() => expect(mockedTasks.allExecutions).toHaveBeenCalled());

      expect(landed).toBe(`/tasks/${row.taskId}/executions/${row.id}?project=${projectId}`);
      expect(screen.getByTestId('execution-route').textContent).toBe(`/executions?project=${projectId}`);
      expect(mockedTasks.allExecutions.mock.calls[0]?.[0]?.projectId).toBe(projectId);
      expect(mockedTasks.allExecutions.mock.calls[0]?.[0]?.status).toBeUndefined();
    } finally {
      cleanup();
      viewport.mockRestore();
    }
  });
});

describe('ExecutionsPage 列表渲染（QA-03）', () => {
  it('筛选视图收起保留草稿，保存后清除筛选可再次选择同一视图', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([exec({})]));
    const key = 'autoflow-executions-views:v1';
    try {
      renderPage('/executions?runtime=node&status=success');
      await screen.findByText('备份任务');
      const toggle = screen.getByTestId('executions-views-toggle');
      const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!;
      expect(panel.hidden).toBe(true);
      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(panel.hidden).toBe(false);
      const local = panel.querySelector('.lpx-views')!;
      fireEvent.click(findBtn(local, '保存视图')!);
      const input = screen.getByPlaceholderText('视图名称') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '常用值班' } });
      fireEvent.click(toggle);
      fireEvent.click(toggle);
      expect(input.value).toBe('常用值班');
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
      await waitFor(() => expect(local.textContent).toContain('常用值班'));
      fireEvent.click(findBtn(document.body, '清除筛选')!);
      await waitFor(() => expect(local.textContent).toContain('当前（未保存）'));
      fireEvent.mouseDown(screen.getByText('当前（未保存）'));
      fireEvent.click(await screen.findByText('常用值班', { selector: '.ant-select-item-option-content' }));
      await waitFor(() => expect(mockedTasks.allExecutions.mock.calls.slice(-1)[0]?.[0]).toMatchObject({
        runtime: 'node', status: 'success',
      }));
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('渲染状态中文 Badge、触发方式、执行器、错误信息红字与耗时', async () => {
    const viewport = mockViewport(1440);
    restoreViewport = () => viewport.mockRestore();
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([
      exec({ id: 'e1', status: 'success', triggerType: 'cron' }),
      exec({ id: 'e2', status: 'failed', triggerType: 'manual', errorMessage: 'exit code 1' }),
      exec({ id: 'e3', status: 'running', triggerType: 'timeout_retry' }),
    ]));
    renderPage();

    // 任务名出现在任务名链接 + 详情 aria 上下文（antd 汉字插空格），
    // 用 getAllByText 容忍多命中
    expect((await screen.findAllByText(/备份\s*任务/)).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('成功').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('失败').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('运行中').length).toBeGreaterThanOrEqual(1);
    // P1-17（UX 审计）：触发方式列走 triggerLabel 唯一事实源——已知值本地化，
    // 不再直接渲染后端裸 token。旧断言把 `getByText('cron')`/`getByText('manual')`
    // 钉死在裸枚举渲染上（旧实现之所以"对"是因为它根本没翻译），现改为断言
    // 本地化标签出现、且小写裸 token 不再出现。
    expect(screen.getByText('Cron')).toBeTruthy();
    expect(screen.getByText('手动')).toBeTruthy();
    expect(screen.queryByText('cron')).toBeNull();
    expect(screen.queryByText('manual')).toBeNull();
    // 未知 triggerType 回退原始 token（triggerLabel 契约：保留可诊断信息）
    expect(screen.getByText('timeout_retry')).toBeTruthy();
    // 执行器地址在 Tooltip + 文本双层渲染（列内 Tooltip 包 Text），多命中容忍
    expect(screen.getAllByText('10.0.0.1:3002').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('exit code 1')).toBeTruthy();
    // 分页 total
    expect(screen.getByText('共 3 条')).toBeTruthy();
  });

  it('空数据渲染空态文案「暂无执行记录」', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([]));
    renderPage();
    expect(await screen.findByText('暂无执行记录')).toBeTruthy();
  });

  it('未知状态回退原样显示（STATUS_MAP 缺省分支）', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([
      exec({ id: 'e1', status: 'stale_recovered' as never }),
    ]));
    renderPage();
    expect(await screen.findByText('stale_recovered')).toBeTruthy();
  });
});

describe('ExecutionsPage 导航（QA-03）', () => {
  it('点任务名跳任务详情页', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([exec({})]));
    renderPage();
    // 表格任务名单元格是链接（tooltip 中也会出现同文案，取首个=单元格）
    fireEvent.click((await screen.findAllByText(/备份\s*任务/))[0]);
    await waitFor(() => {
      expect(screen.getByText('task-detail-mock')).toBeTruthy();
    });
  });

  it('点详情按钮跳执行详情页（taskId + execId 双参）', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([exec({})]));
    renderPage();
    expect((await screen.findAllByText(/备份\s*任务/)).length).toBeGreaterThan(0);
    const detail = findBtn(document.body, '详情');
    expect(detail).toBeTruthy();
    fireEvent.click(detail!);
    await waitFor(() => {
      expect(screen.getByText('execution-detail-mock')).toBeTruthy();
    });
  });
});

describe('ExecutionsPage 筛选与请求参数（QA-03）', () => {
  it('状态筛选变化后 allExecutions 收到对应 status 参数并回到第 1 页', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([]));
    renderPage();
    await screen.findByText('暂无执行记录');
    const callsBefore = mockedTasks.allExecutions.mock.calls.length;

    // antd Select：点击占位符展开下拉，再点选项
    fireEvent.mouseDown(screen.getByText('全部状态'));
    const option = await screen.findByText('失败', { selector: '.ant-select-item-option-content' });
    fireEvent.click(option);

    await waitFor(() => {
      expect(mockedTasks.allExecutions.mock.calls.length).toBeGreaterThan(callsBefore);
    });
    const lastCall = mockedTasks.allExecutions.mock.calls[mockedTasks.allExecutions.mock.calls.length - 1]?.[0];
    expect(lastCall?.status).toBe('failed');
  });

  it('运行时筛选 → allExecutions 收到 runtime 参数（P2-2）', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([]));
    renderPage();
    await screen.findByText('暂无执行记录');
    const callsBefore = mockedTasks.allExecutions.mock.calls.length;

    fireEvent.mouseDown(screen.getByText('全部运行时'));
    fireEvent.click(await screen.findByText('Python', { selector: '.ant-select-item-option-content' }));

    await waitFor(() => {
      expect(mockedTasks.allExecutions.mock.calls.length).toBeGreaterThan(callsBefore);
    });
    const lastCall = mockedTasks.allExecutions.mock.calls[mockedTasks.allExecutions.mock.calls.length - 1]?.[0];
    expect(lastCall?.runtime).toBe('python');
  });

  it('触发方式筛选 → allExecutions 收到 triggerType 参数（P2-2）', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([]));
    renderPage();
    await screen.findByText('暂无执行记录');
    const callsBefore = mockedTasks.allExecutions.mock.calls.length;

    fireEvent.mouseDown(screen.getByText('全部触发方式'));
    fireEvent.click(await screen.findByText('Webhook', { selector: '.ant-select-item-option-content' }));

    await waitFor(() => {
      expect(mockedTasks.allExecutions.mock.calls.length).toBeGreaterThan(callsBefore);
    });
    const lastCall = mockedTasks.allExecutions.mock.calls[mockedTasks.allExecutions.mock.calls.length - 1]?.[0];
    expect(lastCall?.triggerType).toBe('webhook');
  });

  it('深链 ?runtime&triggerType&startTime&endTime → 首屏即按这些筛选请求（P2-2 URL 同步）', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([]));
    renderPage('/executions?runtime=node&triggerType=cron&startTime=2026-09-01T00:00:00.000Z&endTime=2026-09-30T00:00:00.000Z');

    await waitFor(() => {
      const lastCall = mockedTasks.allExecutions.mock.calls[mockedTasks.allExecutions.mock.calls.length - 1]?.[0];
      expect(lastCall?.runtime).toBe('node');
      expect(lastCall?.triggerType).toBe('cron');
      expect(lastCall?.startTime).toBe('2026-09-01T00:00:00.000Z');
      expect(lastCall?.endTime).toBe('2026-09-30T00:00:00.000Z');
    });
  });

  it('搜索任务名：防抖窗口内不发请求，300ms 停顿后恰好一次并以 taskName 下发（NETOPT-G P3）', async () => {
    // 旧用例用真实 waitFor（timeout 2000）只锁"最终发了请求"——删掉 useDebounce
    // 全绿。对照 command-palette.test.tsx 的 fake-timer 范本：真断言防抖行为。
    // 注意：useFakeTimers 必须在初始加载（findByText 轮询）**之后**启用——fake
    // timers 下 Testing Library 的 waitFor 轮询不推进，renderPage 的初始加载会
    // 挂到 30s 超时（STACK_TRACE_ERROR / timed out）。
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([]));
    renderPage();
    await screen.findByText('暂无执行记录');

    // 初始渲染已请求一次列表（findByText 等待的正是这次）——清计数后防抖断言
    // 从 0 基线出发。
    mockedTasks.allExecutions.mockClear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      fireEvent.change(screen.getByPlaceholderText('搜索任务名'), { target: { value: '备' } });
      // 防抖窗口内不发请求（useDebounce 默认 300ms）
      act(() => {
        vi.advanceTimersByTime(299);
      });
      expect(mockedTasks.allExecutions).not.toHaveBeenCalled();

      // 停顿满 300ms：恰好一次，携带完整 taskName
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(mockedTasks.allExecutions).toHaveBeenCalledTimes(1);
      // 参数直接取属性断言（与旧用例同形态，避免 ObjectContaining 对含
      // undefined 键对象的匹配怪癖）。
      expect((mockedTasks.allExecutions.mock.calls[0]?.[0] as { taskName?: string } | undefined)?.taskName).toBe('备');

      // 继续输入（未停顿 300ms）：不叠加请求，只合并最终值
      fireEvent.change(screen.getByPlaceholderText('搜索任务名'), { target: { value: '备份' } });
      act(() => {
        vi.advanceTimersByTime(299);
      });
      expect(mockedTasks.allExecutions).toHaveBeenCalledTimes(1);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(mockedTasks.allExecutions).toHaveBeenCalledTimes(2);
      expect((mockedTasks.allExecutions.mock.calls[1]?.[0] as { taskName?: string } | undefined)?.taskName).toBe('备份');
    } finally {
      vi.useRealTimers();
    }
  });

  it('刷新按钮触发重新请求', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([]));
    renderPage();
    await screen.findByText('暂无执行记录');
    const callsBefore = mockedTasks.allExecutions.mock.calls.length;
    fireEvent.click(findBtn(document.body, '刷新')!);
    await waitFor(() => {
      expect(mockedTasks.allExecutions.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });
});

describe('ExecutionsPage 终止执行（QA-03）', () => {
  it('running 行确认终止 → killExecution 调用且刷新列表', async () => {
    const row = exec({ id: 'exec-9', taskId: 'task-9', status: 'running' });
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([row]));
    mockedTasks.killExecution.mockResolvedValue({ success: true, message: 'ok' });
    renderPage();

    fireEvent.click(await screen.findByText('终止'));
    await confirmPopconfirm('确认终止此执行？');
    await waitFor(() => {
      expect(mockedTasks.killExecution).toHaveBeenCalledWith('task-9', 'exec-9');
    });
    // 成功 toast
    expect(await screen.findByText('已发送终止信号')).toBeTruthy();
    // 终止后刷新（allExecutions 再次被调用）
    await waitFor(() => {
      expect(mockedTasks.allExecutions.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it('非 running 行不渲染终止入口', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([
      exec({ status: 'success' }),
      exec({ id: 'e2', status: 'failed' }),
    ]));
    renderPage();
    await screen.findByText('成功');
    expect(screen.queryByText('终止')).toBeNull();
  });

  it('killExecution 失败 → 渲染错误 toast（文案回退 defaultMsg）', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([
      exec({ status: 'running' }),
    ]));
    // 普通对象 reject（非 Axios Error 实例）→ getErrMsg 走 defaultMsg「终止失败」
    mockedTasks.killExecution.mockRejectedValue({
      response: { data: { message: '执行器离线' } },
    });
    renderPage();

    fireEvent.click(await screen.findByText('终止'));
    await confirmPopconfirm('确认终止此执行？');
    await waitFor(() => {
      expect(mockedTasks.killExecution).toHaveBeenCalled();
    });
    // 错误 toast 与前一用例残留的成功 toast 同挂 body 级单例 holder，
    // 用 getAllByText 容忍多命中
    await waitFor(() => {
      expect(screen.getAllByText('终止失败').length).toBeGreaterThanOrEqual(1);
    });
  });
});

describe('ExecutionsPage 多选对比（QA-03 / FEAT-03 回归）', () => {
  it('勾选表头全选后出现「对比 (2)」按钮，点击打开对比 modal 渲染指标行并高亮关键差异', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([
      exec({ id: 'e1', status: 'success', duration: 1000, params: { env: 'prod' }, exitCode: 0, failureReason: null }),
      exec({ id: 'e2', status: 'failed', duration: 2000, params: { env: 'staging' }, exitCode: 1, failureReason: 'script_error', errorMessage: 'boom' }),
    ]));
    renderPage();
    await (await screen.findAllByText(/备份\s*任务/))[0];

    // checkboxes[0] 为表头全选框（diag 验证：点击后全选 2 行）
    const checkboxes = document.querySelectorAll('input.ant-checkbox-input');
    expect(checkboxes.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(checkboxes[0]);

    // 「对比 (2)」按 antd 汉字插空格规律归一化后查找
    await waitFor(() => {
      const btn = findBtn(document.body, '对比(2)');
      expect(btn).toBeTruthy();
    });
    fireEvent.click(findBtn(document.body, '对比(2)')!);
    // 对比 modal 渲染：指标表头 + 耗时格式化（duration 1000 → "1.0s"，
    // ExecutionCompare 的 duration 渲染：≥1000 显示秒）+ params/exitCode/failureReason 差异高亮
    // UI 打磨：指标列设了 width + 表格有 scroll.x 后，rc-table 在表头单元格里
    // 额外渲染隐藏测宽 div，getByText('指标') 会命中 2 个节点——改按列头 role 查询
    expect(await screen.findByRole('columnheader', { name: '指标' })).toBeTruthy();
    expect(screen.getAllByText('1.0s').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('参数')).toBeTruthy();
    expect(screen.getByText(/"env": "prod"/)).toBeTruthy();
    // P2-3：failureReason 行显示本地化标签（脚本错误），不再露裸枚举 script_error；
    // 另一列为 null → '-'，差异高亮仍按原始值集合计算（下方 mark 断言）。
    expect(screen.getByText('脚本错误')).toBeTruthy();
    expect(screen.queryByText('script_error')).toBeNull();
    expect(document.querySelectorAll('mark').length).toBeGreaterThanOrEqual(4);
  });

  it('逐行勾选：两行都选中时对比按钮可用，仅一行时禁用（selectedIds < 2）', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([
      exec({ id: 'e1' }),
      exec({ id: 'e2' }),
    ]));
    renderPage();
    await (await screen.findAllByText(/备份\s*任务/))[0];

    // UI-09 起 ExecutionsPage 表格加 scroll.x → rc-table 渲染 measure row，
    // 其内含一个隐藏 checkbox，索引不再稳定——按 data-row-key 精确取行选择框
    const rowCheckbox = (rowKey: string): HTMLInputElement =>
      document.querySelector(
        `.ant-table-tbody tr[data-row-key="${rowKey}"] input.ant-checkbox-input`,
      ) as HTMLInputElement;
    // 逐行勾选第一行（跳过表头全选框）→ 仅 1 个选中 → 禁用
    fireEvent.click(rowCheckbox('e1'));
    await waitFor(() => {
      const btn = findBtn(document.body, '对比(1)');
      expect(btn).toBeTruthy();
      expect(btn!.disabled).toBe(true);
    });
    // 再勾选第二行 → 2 个选中 → 可用
    fireEvent.click(rowCheckbox('e2'));
    await waitFor(() => {
      const btn = findBtn(document.body, '对比(2)');
      expect(btn).toBeTruthy();
      expect(btn!.disabled).toBe(false);
    });
  });
});

// ─── UX 边界回归（本轮全站打磨）：筛选空态区分 ────────────────────────────
describe('ExecutionsPage 筛选空态区分（UX 边界）', () => {
  it('筛选无匹配 → noMatch 文案 + 清除筛选出口；点击后复位为真空态文案', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([]));
    renderPage();
    await screen.findByText('暂无执行记录');

    // 筛选「失败」且结果为空 → 「没有匹配的执行记录」（区别于从未有过执行）
    fireEvent.mouseDown(screen.getByText('全部状态'));
    fireEvent.click(await screen.findByText('失败', { selector: '.ant-select-item-option-content' }));
    expect(await screen.findByText('没有匹配的执行记录')).toBeTruthy();
    expect(findBtn(document.body, '清除筛选')).toBeTruthy();

    // 清除筛选 → status 复位 + 真空态文案回归
    fireEvent.click(findBtn(document.body, '清除筛选')!);
    await waitFor(() => {
      const lastCall = mockedTasks.allExecutions.mock.calls[mockedTasks.allExecutions.mock.calls.length - 1]?.[0];
      expect(lastCall?.status).toBeUndefined();
    });
    await screen.findByText('暂无执行记录');
  });

  // §8.3 工单 10（ADR-017 决策 §7）：执行器列在名字旁标注**行 id 前 8 位**。
  // 同址多行（pull 各自成行 / DHCP 复用同一 IP）时名字与地址会一模一样，
  // 只有行 id 能区分两台——它也正是运维在告警/审计里看到的那个标识。
  it('执行器列显示行 id 前 8 位（同址两行可区分）', async () => {
    const viewport = mockViewport(1440);
    restoreViewport = () => viewport.mockRestore();
    mockedTasks.allExecutions.mockResolvedValue(
      pageFixture([
        exec({ id: 'x-1', executorId: 'aaaa1111-2222-3333-4444-555566667777' }),
        exec({ id: 'x-2', executorId: 'bbbb8888-9999-0000-1111-222233334444' }),
      ]),
    );
    renderPage();

    // 两行同址（fixture 的 10.0.0.1:3002），靠短行 id 区分。
    expect(await screen.findAllByText(/#aaaa1111/)).toBeTruthy();
    expect(await screen.findAllByText(/#bbbb8888/)).toBeTruthy();
  });
});

describe('ExecutionsPage 时间快捷区间（2026-10-25 时刻粒度 presets）', () => {
  /**
   * 交互边界（先例：application-deployment-events.test.tsx 已记录）：antd 6.6.x
   * RangePicker 的**日期格子/时刻面板**在 jsdom 下无法被驱动到 onChange，但
   * **presets 预设区间**可以——rc-picker 把它渲染成真实可点击的 li，点击走
   * triggerSubmitChange 直接提交（不经 showTime 的确认按钮，源码验证：
   * PresetPanel li onClick → onPresetSubmit → triggerSubmitChange）。故本页
   * showTime 形态下的时间筛选链路用预设驱动；「选任意时刻的换算」由既有
   * toISOString 直传语义保证（无中间换算函数，无漂移空间）。
   */
  /** 打开时间 RangePicker 面板（click 外层 .ant-picker）。 */
  async function openTimePanel() {
    const picker = document.querySelector('.ant-picker') as HTMLElement;
    expect(picker).toBeTruthy();
    fireEvent.click(picker);
    await waitFor(() => {
      expect(document.querySelector('.ant-picker-dropdown')).toBeTruthy();
    });
  }

  it('点「最近 24 小时」：请求带 startTime/endTime（时刻粒度 toISOString）并回到第 1 页', async () => {
    // R445：全量并发下断言侧再取一次 dayjs() 会与组件 onOpenChange 里的锚点
    // 采样构成两次独立 now；两次采样间被 OS 抢占就假红（实测 2215ms 越过旧
    // 2s 漂移窗）。这里只在用例入口采样一次固定时刻作为时间窗下界参考，
    // 后续断言不再读取「断言执行时刻的 now」。
    const testStartedAt = Date.now();
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([]));
    renderPage();
    await screen.findByText('暂无执行记录');
    mockedTasks.allExecutions.mockClear();

    await openTimePanel();
    const items = [...document.querySelectorAll<HTMLElement>('.ant-picker-presets li')];
    const target = items.find((li) => (li.textContent ?? '') === '最近 24 小时');
    if (!target) throw new Error(`未找到预设区间（现有：${items.map((i) => i.textContent).join(',')}）`);
    fireEvent.click(target);

    await waitFor(() => {
      expect(mockedTasks.allExecutions.mock.calls.length).toBeGreaterThan(0);
    });
    const lastCall = mockedTasks.allExecutions.mock.calls[mockedTasks.allExecutions.mock.calls.length - 1]?.[0] as {
      startTime?: string;
      endTime?: string;
      page?: number;
    };
    // R445：判据只依赖请求参数自身 + 入口固定的 testStartedAt，不依赖断言
    // 执行时刻的独立 now（旧写法的 startDrift 在 forks 池 350 文件全并发下
    // 两次 now 采样间被抢占 215ms→2215ms 假红；旧 2s 漂移判据整条删除，
    // 不放宽、不复用，用例不 skip）。
    // 预设两端同源同一次求值（presetAnchor.subtract(24,'hour') / presetAnchor），
    // 分三段验证，任一段失守都转红：
    //   ① 两端是毫秒精度 ISO 8601（页面出口就是 toISOString，无中间换算）；
    //   ② endTime - startTime 精确 24h（毫秒级），且 startTime 早于 endTime；
    //   ③ endTime 落在「用例入口时刻」附近的宽窗：锚点在展开面板时采样，
    //      必然不早于入口；±60s 只容忍组件渲染/面板展开与时钟抖动，窗口
    //      起点固定，故不再随断言何时执行而漂移。
    const isoMs = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
    expect(typeof lastCall?.startTime).toBe('string');
    expect(isoMs.test(lastCall?.startTime ?? '')).toBe(true);
    expect(dayjs(lastCall?.startTime).isValid()).toBe(true);
    expect(lastCall?.endTime).toBeTruthy();
    expect(isoMs.test(lastCall?.endTime ?? '')).toBe(true);
    expect(dayjs(lastCall?.endTime).isValid()).toBe(true);
    const startMs = dayjs(lastCall?.startTime).valueOf();
    const endMs = dayjs(lastCall?.endTime).valueOf();
    expect(endMs - startMs).toBe(24 * 60 * 60 * 1000);
    expect(startMs).toBeLessThan(endMs);
    expect(endMs).toBeGreaterThanOrEqual(testStartedAt - 60_000);
    expect(endMs).toBeLessThanOrEqual(testStartedAt + 60_000);
    expect(dayjs(lastCall?.endTime).diff(dayjs(lastCall?.startTime), 'hour')).toBe(24);
    expect(lastCall?.page).toBe(1); // 预设 onChange 走 setPage(1)，回到第 1 页
  });
});

// ── F-48（UIAUDIT P3）：越界页矛盾文案 ──────────────────────────────────────
// ?page=999：items 空 + total>0 时，旧文案「暂无执行记录 共 N 条」自相矛盾。
// 现在如实显示「当前页无数据（共 N 条执行记录）」并提供「回到第一页」出口。
describe('F-48 越界页文案', () => {
  it('page=999 显示越界文案（含总数）+ 回到第一页，点击后以 page=1 重取', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([], 17452) as never);
    renderPage('/executions?page=999');

    expect(await screen.findByText('当前页无数据（共 17452 条执行记录）')).toBeTruthy();
    expect(screen.queryByText('暂无执行记录')).toBeNull(); // 矛盾文案不再出现
    expect(mockedTasks.allExecutions).toHaveBeenCalledWith(
      expect.objectContaining({ page: 999 }),
      expect.anything(),
    );

    fireEvent.click(screen.getByRole('button', { name: '回到第一页' }));
    await waitFor(() =>
      expect(mockedTasks.allExecutions).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1 }),
        expect.anything(),
      ),
    );
  });

  it('非越界空页（page=1 无数据）保持「暂无执行记录」口径（回归）', async () => {
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([], 0) as never);
    renderPage('/executions');
    expect(await screen.findByText('暂无执行记录')).toBeTruthy();
    expect(screen.queryByText(/当前页无数据/)).toBeNull();
  });
});

// ── P2-1 / P2-3（report-c 真栈审计）：错误态与空态互斥 + pageSize 深链钳制 ──
describe('ExecutionsPage 加载失败与 pageSize 边界（P2-1 / P2-3）', () => {
  it('P2-1 桌面：加载失败只显示统一错误块，不渲染空态/引导/底栏分页', async () => {
    // 反证：旧实现没有 error 门控——同一屏会同时出现「执行记录加载失败」
    // 与「暂无执行记录 / 前往任务列表」，底栏还渲染 .ant-pagination；本用例必红。
    mockedTasks.allExecutions.mockRejectedValue(new Error('服务器内部错误'));
    renderPage();

    expect(await screen.findByText('执行记录加载失败')).toBeTruthy();
    expect(screen.queryByText('暂无执行记录')).toBeNull();
    expect(screen.queryByText('前往任务列表')).toBeNull();
    expect(screen.queryByText('暂无数据')).toBeNull();
    expect(document.querySelector('.ant-pagination')).toBeNull();
    expect(document.querySelector('.lpx-pager')).toBeNull();
    // F-44 既有语义保留：错误态左侧不显示「共 0 条」
    expect(screen.getByTestId('executions-total').textContent).toBe('');
  });

  it('P2-1 移动端：加载失败不渲染卡片空态与上一页/下一页（旧代码必红）', async () => {
    // 反证：旧实现 ≤768px 分支在 error 时仍走 executions.length === 0 →
    // 渲染「暂无执行记录」+「前往任务列表」，底栏 .lpx-pager 也在；本用例必红。
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q === '(max-width: 768px)',
      media: q,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      mockedTasks.allExecutions.mockRejectedValue(new Error('服务器内部错误'));
      renderPage();

      expect(await screen.findByText('执行记录加载失败')).toBeTruthy();
      expect(screen.queryByText('暂无执行记录')).toBeNull();
      expect(screen.queryByText('前往任务列表')).toBeNull();
      expect(document.querySelector('.lpx-pager')).toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('P2-3 ?pageSize=999：首帧即钳制为 20，不把 999 发给后端（旧代码必红）', async () => {
    // 反证：旧实现只校验 Number.isInteger(ps) && ps > 0，999 会原样进入首个
    // 列表请求（真实后端 400「参数校验失败：pageSize must not be greater than
    // 100」）；本用例断言所有请求的 pageSize 均为 20，旧代码必红。
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([exec({})]));
    renderPage('/executions?pageSize=999');

    expect((await screen.findAllByText(/备份\s*任务/)).length).toBeGreaterThanOrEqual(1);
    await waitFor(() => {
      expect(mockedTasks.allExecutions).toHaveBeenCalled();
      const sizes = mockedTasks.allExecutions.mock.calls.map(
        ([params]) => (params as { pageSize?: number } | undefined)?.pageSize,
      );
      expect(sizes.every((size) => size === 20)).toBe(true);
    });
    expect(screen.queryByText(/参数校验失败/)).toBeNull();
    expect(screen.queryByText('执行记录加载失败')).toBeNull();
  });
});
