/**
 * R138 / A6b：控制台「提前触发并消耗下一个 cron 计划点」入口（两处触发弹窗）。
 *
 * ## 背景（`artifacts/autonomy/R138/assess-feature.md` F-1）
 * 后端 `consumeNextFirePoint` 全链路齐备（DTO/Controller/Service + 12 例专项
 * spec），产品文档 `docs/OPEN-DECISIONS.md:18` 与真机验收表 `docs/VERIFY-MATRIX.md:56`
 * 都按「**勾选**」描述，但 `admin-web/src` 此前 **0 命中** —— 只能 curl。
 *
 * ## 本文件钉的三条（任务书用例 ① ② ③，两处弹窗各有判据）
 *   ① cron 任务**勾选**后提交 ⇒ `tasksApi.trigger` 第 4 参含 `{ consumeNextFirePoint: true }`；
 *   ② cron 任务**不勾选** ⇒ 不传 true（载荷级「键不出现」的判据在
 *      `tasks.trigger-fire-point.r138.test.ts`——页面层只能看到透传值，
 *      真实 body 由 api 层逐字节把关）；
 *   ③ **非 cron** 任务弹窗**不渲染**该复选框（与后端 400 `TASK_FIRE_POINT_NOT_CRON` 对齐）。
 *
 * ## 反证（已实跑，见 artifacts/autonomy/R138/impl-firepoint.md）
 * 把两处「仅 cron 渲染」的条件临时改成恒真 ⇒ ③ 变红；
 * 把 `useTaskTrigger` / `TaskListPage` 提交时的 `{ consumeNextFirePoint }` 换成
 * `undefined` ⇒ ① 变红。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ConfigProvider } from 'antd';
import { render, screen, cleanup, fireEvent, waitFor, act, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Routes, Route, useLocation, useParams } from 'react-router-dom';
import TaskListPage from '../pages/TaskListPage';
import TaskDetailPage from '../pages/TaskDetailPage';
import { tasksApi, type Task, type TaskExecution } from '../api/tasks';
import { useAuthStore } from '../store/auth';
import { message } from '../utils/toast';

// 两页各自消费同一组 api 面：`list`/`get` 供查询，`trigger` 是被断言的写口。
vi.mock('../api/tasks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/tasks')>();
  return {
    ...actual,
    tasksApi: {
      ...actual.tasksApi,
      list: vi.fn(),
      get: vi.fn(),
      delete: vi.fn(),
      trigger: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      killExecution: vi.fn(),
      executions: vi.fn(),
      stats: vi.fn(),
      webhookStatus: vi.fn(),
      webhookEnable: vi.fn(),
      webhookRotate: vi.fn(),
      webhookDisable: vi.fn(),
      versions: vi.fn(),
      compareVersions: vi.fn(),
      rollbackToVersion: vi.fn(),
      batchTrigger: vi.fn(),
      batchPause: vi.fn(),
      batchResume: vi.fn(),
      batchDelete: vi.fn(),
    },
  };
});
vi.mock('../api/ai', () => ({ aiApi: { suggestSchedule: vi.fn() } }));
// 重子组件裁剪（对齐 task-detail-maintenance.test.tsx 先例）：本用例只关心弹窗里的
// A6b 复选框与提交参数，编辑器/依赖图/参数编辑器换成桩。
vi.mock('../components/GlueEditor', () => ({ default: () => <div data-testid="glue-editor" /> }));
vi.mock('../components/TaskDependencyGraph', () => ({ default: () => <div data-testid="dep-graph" /> }));
vi.mock('../components/ParamsEditor', () => ({
  default: ({ value, onChange }: { value: Record<string, unknown>; onChange: (next: Record<string, unknown>) => void }) => (
    <div data-testid="params-editor">
      <input aria-label="fixture runtime parameter" value={String(value?.target ?? '')}
        onChange={(event) => onChange({ ...value, target: event.target.value })} />
    </div>
  ),
}));
vi.mock('../utils/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/toast')>();
  return { ...actual, message: { ...actual.message, success: vi.fn(), error: vi.fn() } };
});

// jsdom 缺失 antd 依赖的浏览器 API（对齐既有测试先例）。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const makeTask = (over: Partial<Task> = {}): Task =>
  ({
    id: 'task-1',
    name: '备份任务',
    runtime: 'python',
    entrypoint: 'src/main.py',
    status: 'active',
    triggerType: 'cron',
    cronExpression: '0 2 * * *',
    maxRetry: 3,
    timeout: 300,
    priority: 2,
    params: {},
    createdAt: '2026-09-01T08:00:00Z',
    updatedAt: '2026-09-07T08:00:00Z',
    ...over,
  }) as Task;

function renderList(task: Task) {
  vi.mocked(tasksApi.list).mockResolvedValue({ items: [task], total: 1, page: 1, pageSize: 20 } as never);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/tasks']}>
        <Routes>
          <Route path="/tasks" element={<TaskListPage />} />
          <Route path="/tasks/new" element={<div />} />
          <Route path="/tasks/:id" element={<div />} />
          <Route path="/tasks/:id/edit" element={<div />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderDetail(task: Task) {
  vi.mocked(tasksApi.get).mockResolvedValue(task as never);
  vi.mocked(tasksApi.executions).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 } as never);
  vi.mocked(tasksApi.stats).mockResolvedValue({ recentExecutions: [], successRate: 0, avgDuration: 0, totalRuns: 0 } as never);
  vi.mocked(tasksApi.webhookStatus).mockResolvedValue({ enabled: false, url: '' } as never);
  vi.mocked(tasksApi.versions).mockResolvedValue([] as never);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/tasks/task-1']}>
        <Routes>
          <Route path="/tasks/:id" element={<TaskDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** A6b 复选框（可见名 = 标签 + 说明两段文本）。 */
const firePointCheckbox = () => screen.queryByRole('checkbox', { name: /消耗下一个 cron 计划点/ });

/**
 * 弹窗 footer 按钮：按 **DOM 位置**取，不按可访问名。
 *
 * 两个坑都踩过（写死名字即假红，与功能无关）：
 *   · antd `autoInsertSpace` 会在**两个汉字**之间插空格 ⇒ 实际是「触 发」/「取 消」；
 *   · 按钮带图标（`okButtonProps.icon`）时图标 `aria-label="thunderbolt"` 也进可访问名
 *     ⇒ 「thunderbolt 触 发」。
 * 而页面里另有「批量触发」「立即触发（行内图标按钮）」等含「触发」字样的按钮，
 * 用正则放宽会撞车 ⇒ 直接锚 `.ant-modal-footer` 的主/次按钮。
 */
const modalFooterButton = (kind: 'ok' | 'cancel'): HTMLElement | null => {
  const footer = document.querySelector('.ant-modal-footer');
  const sel = kind === 'ok' ? '.ant-btn-primary' : 'button:not(.ant-btn-primary)';
  return (footer?.querySelector(sel) as HTMLElement | null) ?? null;
};
const clickTriggerOk = () => fireEvent.click(modalFooterButton('ok')!);

beforeEach(() => {
  localStorage.clear();
  cleanup();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  vi.mocked(tasksApi.trigger).mockResolvedValue({} as never);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('任务列表页：A6b 复选框', () => {
  it('① cron 任务勾选后提交 ⇒ trigger 收到 { consumeNextFirePoint: true }', async () => {
    renderList(makeTask());
    fireEvent.click((await screen.findAllByLabelText('立即执行'))[0]!);

    const box = await waitFor(() => {
      const el = firePointCheckbox();
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(box);
    clickTriggerOk();

    await waitFor(() => expect(vi.mocked(tasksApi.trigger)).toHaveBeenCalled());
    const [id, params, version, options] = vi.mocked(tasksApi.trigger).mock.calls[0]!;
    expect(id).toBe('task-1');
    expect(params).toBeUndefined();
    expect(version).toBeUndefined();
    expect(options).toEqual({ consumeNextFirePoint: true });
  });

  it('② cron 任务不勾选 ⇒ 不透传 true（body 级「无该键」见 api 用例）', async () => {
    renderList(makeTask());
    fireEvent.click((await screen.findAllByLabelText('立即执行'))[0]!);
    await waitFor(() => expect(firePointCheckbox()).toBeTruthy());
    clickTriggerOk();

    await waitFor(() => expect(vi.mocked(tasksApi.trigger)).toHaveBeenCalled());
    const [, , , options] = vi.mocked(tasksApi.trigger).mock.calls[0]!;
    expect(options).toEqual({ consumeNextFirePoint: false });
  });

  it('③ 非 cron 任务 ⇒ 弹窗不渲染该复选框（隐藏而非禁用）', async () => {
    renderList(makeTask({ triggerType: 'fixed_rate', cronExpression: undefined }));
    fireEvent.click((await screen.findAllByLabelText('立即执行'))[0]!);
    // 弹窗确实开了（运行时参数说明是弹窗内的既有内容），只是没有 A6b 复选框。
    expect(await screen.findByText('运行时参数（可选）')).toBeTruthy();
    expect(firePointCheckbox()).toBeNull();
  });

  it('勾选状态不跨弹窗残留：关掉再开 ⇒ 回到未勾选', async () => {
    renderList(makeTask());
    fireEvent.click((await screen.findAllByLabelText('立即执行'))[0]!);
    await waitFor(() => expect(firePointCheckbox()).toBeTruthy());
    fireEvent.click(firePointCheckbox()!);
    expect((firePointCheckbox() as HTMLInputElement).checked).toBe(true);

    fireEvent.click(modalFooterButton('cancel')!);
    fireEvent.click(screen.getAllByLabelText('立即执行')[0]!);
    await waitFor(() => expect(firePointCheckbox()).toBeTruthy());
    expect((firePointCheckbox() as HTMLInputElement).checked).toBe(false);
  });
});

describe('任务详情页：A6b 复选框', () => {
  it('① cron 任务勾选后提交 ⇒ trigger 收到 { consumeNextFirePoint: true }', async () => {
    renderDetail(makeTask());
    fireEvent.click(await screen.findByRole('button', { name: /立即触发/ }));

    const box = await waitFor(() => {
      const el = firePointCheckbox();
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(box);
    clickTriggerOk();

    await waitFor(() => expect(vi.mocked(tasksApi.trigger)).toHaveBeenCalled());
    const [id, , version, options] = vi.mocked(tasksApi.trigger).mock.calls[0]!;
    expect(id).toBe('task-1');
    expect(version).toBeUndefined();
    expect(options).toEqual({ consumeNextFirePoint: true });
  });

  it('② cron 任务不勾选 ⇒ 不透传 true', async () => {
    renderDetail(makeTask());
    fireEvent.click(await screen.findByRole('button', { name: /立即触发/ }));
    await waitFor(() => expect(firePointCheckbox()).toBeTruthy());
    clickTriggerOk();

    await waitFor(() => expect(vi.mocked(tasksApi.trigger)).toHaveBeenCalled());
    const [, , , options] = vi.mocked(tasksApi.trigger).mock.calls[0]!;
    expect(options).toEqual({ consumeNextFirePoint: false });
  });

  it('③ 非 cron 任务 ⇒ 弹窗不渲染该复选框（隐藏而非禁用）', async () => {
    renderDetail(makeTask({ triggerType: 'manual', cronExpression: undefined }));
    fireEvent.click(await screen.findByRole('button', { name: /立即触发/ }));
    expect(await screen.findByText('运行时参数（可选）')).toBeTruthy();
    expect(firePointCheckbox()).toBeNull();
  });

  // A11Y 反证：antd v6 okButton loading 只转圈+吞点击，不下发 aria-busy；
  // pending promise 固定窗口钉住触发按钮 false→true→false。
  it('A11Y：触发确认按钮在途时暴露 aria-busy，请求结束后复位', async () => {
    type TriggerResult = Awaited<ReturnType<typeof tasksApi.trigger>>;
    let failTrigger!: (reason?: unknown) => void;
    vi.mocked(tasksApi.trigger).mockImplementation(
      () => new Promise<TriggerResult>((_resolve, reject) => { failTrigger = reject; }),
    );
    renderDetail(makeTask());
    fireEvent.click(await screen.findByRole('button', { name: /立即触发/ }));
    const okBtn = modalFooterButton('ok')!;
    expect(okBtn.getAttribute('aria-busy')).toBe('false');
    clickTriggerOk();
    await waitFor(() => expect(okBtn.getAttribute('aria-busy')).toBe('true'));
    // 失败路径不关弹窗：确认按钮保持挂载，可直接断言 aria-busy 复位。
    await act(async () => {
      failTrigger(Object.assign(new Error('trigger failed'), { __toastedByClient: true }));
    });
    await waitFor(() => expect(okBtn.getAttribute('aria-busy')).toBe('false'));
  });
});

const TASK_A = '113a5a74-7b61-4692-aeb4-1a78cc79978f';
const TASK_B = '62d9d789-734c-4ff1-807f-75d6ad5c193a';
const RETURNED_EXEC = 'c50f1a2e-ff2c-48c3-9836-1fe9b4c13cec';
const LATEST_EXEC = 'd1701f62-5f76-46ad-8084-7e54892129b2';
const taskPath = (taskId: string) => `/tasks/${taskId}`;
const executionPath = (taskId: string, executionId: string) => `${taskPath(taskId)}/executions/${executionId}`;

function ReceiptRoutes() {
  const location = useLocation();
  return (
    <>
      <output data-testid="receipt-location">{location.pathname}{location.search}</output>
      <Link to={taskPath(TASK_A)}>fixture task A</Link>
      <Link to={taskPath(TASK_B)}>fixture task B</Link>
      <Link to="/away">fixture leave</Link>
    </>
  );
}

function ExecutionDestination() {
  const { execId } = useParams();
  return <output data-testid="receipt-execution-destination">{execId}</output>;
}

function renderReceiptFlow() {
  vi.mocked(tasksApi.get).mockImplementation(async (id) => makeTask({
    id, name: id === TASK_A ? '回执任务甲' : '回执任务乙',
    params: { target: id === TASK_A ? 'default-a' : 'default-b' },
  }));
  const latest: TaskExecution = {
    id: LATEST_EXEC, taskId: TASK_A, taskName: '来自列表的其他执行', status: 'success', triggerType: 'manual',
    createdAt: '2026-09-07T10:00:00.000Z',
  };
  vi.mocked(tasksApi.executions).mockResolvedValue({ items: [latest], total: 1, page: 1, pageSize: 20 });
  vi.mocked(tasksApi.stats).mockResolvedValue({ recentExecutions: [latest], successRate: 100, avgDuration: 0, totalRuns: 1 } as never);
  vi.mocked(tasksApi.webhookStatus).mockResolvedValue({ enabled: false, url: '' } as never);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
  const screenContext = render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[taskPath(TASK_A)]}>
          <ReceiptRoutes />
          <Routes>
            <Route path="/tasks/:id" element={<TaskDetailPage />} />
            <Route path="/tasks/:taskId/executions/:execId" element={<ExecutionDestination />} />
            <Route path="/away" element={<p>fixture away</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </ConfigProvider>,
  );
  return { invalidateQueries, ...screenContext };
}

const receiptLocation = () => screen.getByTestId('receipt-location').textContent;
const receipt = () => screen.queryByTestId('task-trigger-receipt');
const triggerApi = vi.mocked(tasksApi.trigger);
async function openReceiptModal() {
  fireEvent.click(await screen.findByRole('button', { name: /立即触发/ }));
  return screen.findByRole('textbox', { name: 'fixture runtime parameter' }) as Promise<HTMLInputElement>;
}

function pendingTrigger() {
  let resolve!: (value: Awaited<ReturnType<typeof tasksApi.trigger>>) => void;
  const promise = new Promise<Awaited<ReturnType<typeof tasksApi.trigger>>>((done) => { resolve = done; });
  triggerApi.mockReturnValueOnce(promise);
  return resolve;
}

describe('任务详情页：手动触发的本次执行回执', () => {
  it('同期两次确认只触发一次；留在详情，主动点击本次执行链接才导航', async () => {
    const finish = pendingTrigger();
    renderReceiptFlow();
    await openReceiptModal();
    await waitFor(() => expect(tasksApi.executions).toHaveBeenCalledWith(TASK_A, expect.anything(), expect.anything()));
    const ok = modalFooterButton('ok')!;
    act(() => {
      // 同一批 React 更新前发两次原生事件，不依赖按钮事后进入 loading。
      ok.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      ok.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(triggerApi).toHaveBeenCalledExactlyOnceWith(TASK_A, { target: 'default-a' }, undefined, { consumeNextFirePoint: false });
    expect(receipt()).toBeNull();

    await act(async () => finish({ id: RETURNED_EXEC, taskId: TASK_A }));
    const current = await screen.findByTestId('task-trigger-receipt');
    expect(current.getAttribute('role')).toBe('status');
    expect(within(current).getByText('已提交执行')).toBeTruthy();
    const link = within(current).getByRole('link', { name: '查看本次执行' });
    expect(link.getAttribute('href')).toBe(executionPath(TASK_A, RETURNED_EXEC));
    expect(link.getAttribute('href')).not.toContain(LATEST_EXEC);
    expect(message.success).not.toHaveBeenCalled();
    expect(receiptLocation()).toBe(taskPath(TASK_A));

    fireEvent.click(link);
    expect((await screen.findByTestId('receipt-execution-destination')).textContent).toBe(RETURNED_EXEC);
    expect(receiptLocation()).toBe(executionPath(TASK_A, RETURNED_EXEC));
    expect(triggerApi).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['其他任务', { id: RETURNED_EXEC, taskId: TASK_B }],
    ['非法执行 ID', { id: '../not-an-id', taskId: TASK_A }],
    ['非 v4 的执行 ID', { id: RETURNED_EXEC.replace('-48c3-', '-78c3-'), taskId: TASK_A }],
    ['缺执行 ID', { taskId: TASK_A }],
    ['缺所属任务', { id: RETURNED_EXEC }],
  ] as const)('%s 的成功响应保留原反馈，但不造回执链接', async (_label, payload) => {
    triggerApi.mockResolvedValueOnce(payload);
    renderReceiptFlow();
    await openReceiptModal();
    clickTriggerOk();
    await waitFor(() => expect(message.success).toHaveBeenCalledExactlyOnceWith('已触发，稍后可在执行记录中查看'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(receipt()).toBeNull();
    expect(screen.queryByTestId('task-trigger-receipt-link')).toBeNull();
    expect(receiptLocation()).toBe(taskPath(TASK_A));
    expect(triggerApi).toHaveBeenCalledTimes(1);
  });

  it('第二次触发失败保留弹窗和已编辑参数，且不展示上次回执', async () => {
    triggerApi.mockResolvedValueOnce({ id: RETURNED_EXEC, taskId: TASK_A })
      .mockRejectedValueOnce(new Error('fixture trigger failed'));
    renderReceiptFlow();
    await openReceiptModal();
    clickTriggerOk();
    await screen.findByTestId('task-trigger-receipt-link');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const input = await openReceiptModal();
    expect(receipt()).toBeNull();
    fireEvent.change(input, { target: { value: 'edited-target' } });
    clickTriggerOk();
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('fixture trigger failed'));
    expect((screen.getByRole('textbox', { name: 'fixture runtime parameter' }) as HTMLInputElement).value).toBe('edited-target');
    expect(modalFooterButton('ok')?.getAttribute('aria-busy')).toBe('false');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(receipt()).toBeNull();
    expect(triggerApi).toHaveBeenNthCalledWith(2, TASK_A, { target: 'edited-target' }, undefined, { consumeNextFirePoint: false });
    expect(receiptLocation()).toBe(taskPath(TASK_A));
  });

  it.each(['B 后返回 A', '离开详情'])('旧请求迟到（%s）不会改新访问状态或延迟刷新', async (destination) => {
    const finishOld = pendingTrigger();
    const { invalidateQueries } = renderReceiptFlow();
    await openReceiptModal();
    clickTriggerOk();
    expect(triggerApi).toHaveBeenCalledTimes(1);
    expect(modalFooterButton('ok')?.getAttribute('aria-busy')).toBe('true');

    let newInput: HTMLInputElement | undefined;
    if (destination === 'B 后返回 A') {
      fireEvent.click(screen.getByRole('link', { name: 'fixture task B' }));
      await screen.findByRole('heading', { name: '回执任务乙' });
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(screen.getByRole('link', { name: 'fixture task A' }));
      await screen.findByRole('heading', { name: '回执任务甲' });
      newInput = await openReceiptModal();
      fireEvent.change(newInput, { target: { value: 'new-visit-target' } });
    } else {
      fireEvent.click(screen.getByRole('link', { name: 'fixture leave' }));
      await screen.findByText('fixture away');
    }

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => {
        finishOld({ id: RETURNED_EXEC, taskId: TASK_A });
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(1600);
      });
      expect(message.success).not.toHaveBeenCalled();
      expect(invalidateQueries).not.toHaveBeenCalled();
      expect(receipt()).toBeNull();
      if (newInput) {
        const current = screen.getByRole('textbox', { name: 'fixture runtime parameter' }) as HTMLInputElement;
        expect(current.value).toBe('new-visit-target');
        expect(modalFooterButton('ok')?.getAttribute('aria-busy')).toBe('false');
        expect(receiptLocation()).toBe(taskPath(TASK_A));
      } else {
        expect(receiptLocation()).toBe('/away');
      }
      expect(triggerApi).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

const PROJECT_A = '8c3a10cc-73d7-4bcc-97a7-18274678c236';
const PROJECT_B = 'd15f4f02-7b15-4d90-aa7d-1c7247970051';
const LIST_TASK = makeTask({
  id: TASK_A, name: '确认提交的值班任务', projectId: PROJECT_A, params: { target: 'list-default' },
  lastExecution: { id: LATEST_EXEC, status: 'success', createdAt: '2026-09-07T10:00:00.000Z', startTime: null, endTime: null, duration: null },
});
const listPath = (projectId = PROJECT_A) => `/tasks?project=${projectId}`;

function ListReceiptNavigation() {
  const location = useLocation();
  return (
    <>
      <output data-testid="receipt-location">{location.pathname}{location.search}</output>
      <Link to={listPath()}>fixture list project A</Link>
      <Link to={listPath(PROJECT_B)}>fixture list project B</Link>
      <Link to={`${listPath()}&q=match&page=2`}>fixture list change view</Link>
      <button type="button" onClick={() => useAuthStore.setState({ user: { id: 2, username: 'other', role: 'admin' } })}>
        fixture list identity B
      </button>
      <button type="button" onClick={() => useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } })}>
        fixture list identity A
      </button>
    </>
  );
}

function renderListReceiptFlow() {
  vi.mocked(tasksApi.list).mockImplementation(async (params) => {
    const task = params?.projectId === PROJECT_B ? makeTask({ id: TASK_B, name: '另一项目的任务', projectId: PROJECT_B }) : LIST_TASK;
    return { items: [task], total: 40, page: params?.page ?? 1, pageSize: params?.pageSize ?? 20 };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateQueries = vi.spyOn(client, 'invalidateQueries');
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[listPath()]}>
          <ListReceiptNavigation />
          <Routes>
            <Route path="/tasks" element={<TaskListPage />} />
            <Route path="/tasks/:taskId/executions/:execId" element={<ExecutionDestination />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </ConfigProvider>,
  );
  return { invalidateQueries };
}

const listTriggerButton = async () => (await screen.findAllByLabelText('立即执行'))[0]!;
async function openListReceiptModal() {
  fireEvent.click(await listTriggerButton());
  return screen.findByRole('textbox', { name: 'fixture runtime parameter' }) as Promise<HTMLInputElement>;
}

describe('任务列表页：单条触发的本次执行回执', () => {
  it('可信响应在原列表给出本次执行直接链接，不猜上次执行；主动点链接才导航', async () => {
    const finish = pendingTrigger();
    renderListReceiptFlow();
    await openListReceiptModal();
    const oldLink = document.querySelector(`a[href="${executionPath(TASK_A, LATEST_EXEC)}"]`);
    expect(oldLink).toBeTruthy();
    const ok = modalFooterButton('ok')!;
    act(() => {
      ok.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      ok.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(triggerApi).toHaveBeenCalledExactlyOnceWith(TASK_A, { target: 'list-default' }, undefined, { consumeNextFirePoint: false });
    expect(receipt()).toBeNull();

    await act(async () => finish({ id: RETURNED_EXEC, taskId: TASK_A }));
    const shown = await screen.findByTestId('task-trigger-receipt', {}, { timeout: 1200 });
    expect(shown.getAttribute('role')).toBe('status');
    expect(shown.textContent).toContain(LIST_TASK.name);
    const link = within(shown).getByRole('link', { name: '查看本次执行' });
    expect(link.getAttribute('href')).toBe(executionPath(TASK_A, RETURNED_EXEC));
    expect(receiptLocation()).toBe(listPath());
    expect(message.success).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect((await screen.findByTestId('receipt-execution-destination')).textContent).toBe(RETURNED_EXEC);
    expect(triggerApi).toHaveBeenCalledTimes(1);
  });

  it.each(['项目', '身份'])('%s A→B→A：旧写请求继续单飞，迟到回包不能反馈、刷新或补回执', async (scope) => {
    const finish = pendingTrigger();
    const { invalidateQueries } = renderListReceiptFlow();
    await openListReceiptModal();
    clickTriggerOk();
    expect(triggerApi).toHaveBeenCalledTimes(1);
    if (scope === '项目') {
      fireEvent.click(screen.getByRole('link', { name: 'fixture list project B' }));
      await screen.findByText('另一项目的任务');
      fireEvent.click(screen.getByRole('link', { name: 'fixture list project A' }));
      await screen.findByText(LIST_TASK.name);
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'fixture list identity B' }));
      fireEvent.click(screen.getByRole('button', { name: 'fixture list identity A' }));
    }
    const closedAndBlocked = screen.queryByRole('dialog') === null;
    fireEvent.click(await listTriggerButton());
    const reopenedDespitePending = screen.queryByRole('dialog') !== null;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => {
        finish({ id: RETURNED_EXEC, taskId: TASK_A });
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(1100);
      });
      expect(message.success).not.toHaveBeenCalled();
      expect(message.error).not.toHaveBeenCalled();
      expect(invalidateQueries).not.toHaveBeenCalled();
      expect(receipt()).toBeNull();
      expect(closedAndBlocked).toBe(true);
      expect(reopenedDespitePending).toBe(false);
      expect(receiptLocation()).toBe(listPath());
      expect(triggerApi).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
    const input = await openListReceiptModal();
    expect(input.value).toBe('list-default');
  });

  it('同范围翻页和搜索不关闭在途弹窗，取消只隐藏弹窗，原提交仍可给回执', async () => {
    const finish = pendingTrigger();
    renderListReceiptFlow();
    const input = await openListReceiptModal();
    fireEvent.change(input, { target: { value: 'keep-submitted' } });
    clickTriggerOk();
    fireEvent.click(screen.getByRole('link', { name: 'fixture list change view' }));
    await waitFor(() => expect(tasksApi.list).toHaveBeenCalledWith(expect.objectContaining({ page: 2, q: 'match', projectId: PROJECT_A }), expect.anything()));
    const current = screen.getByRole('textbox', { name: 'fixture runtime parameter' }) as HTMLInputElement;
    expect(current.value).toBe('keep-submitted');
    fireEvent.click(modalFooterButton('cancel')!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(await listTriggerButton());
    expect(screen.queryByRole('dialog')).toBeNull();

    await act(async () => finish({ id: RETURNED_EXEC, taskId: TASK_A }));
    const link = await screen.findByTestId('task-trigger-receipt-link');
    expect(link.getAttribute('href')).toBe(executionPath(TASK_A, RETURNED_EXEC));
    expect(receiptLocation()).toContain('page=2');
    expect(receiptLocation()).toContain('q=match');
    expect(triggerApi).toHaveBeenCalledExactlyOnceWith(TASK_A, { target: 'keep-submitted' }, undefined, { consumeNextFirePoint: false });
    expect(message.success).not.toHaveBeenCalled();
  });

  it.each([
    ['历史 executionId', { executionId: RETURNED_EXEC, taskId: TASK_A }],
    ['任务不匹配', { id: RETURNED_EXEC, taskId: TASK_B }],
    ['非法执行 ID', { id: 'bad-execution', taskId: TASK_A }],
    ['没返回可用字段', {}],
  ] as const)('%s 仍给原成功反馈但不造链接', async (_label, payload) => {
    triggerApi.mockResolvedValueOnce(payload);
    renderListReceiptFlow();
    await openListReceiptModal();
    clickTriggerOk();

    await waitFor(() => expect(message.success).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(LIST_TASK.name)));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(receipt()).toBeNull();
    expect(receiptLocation()).toBe(listPath());
  });

  it('拦截器已提示的失败不重复报错，保留输入且不展示上一次回执', async () => {
    triggerApi.mockResolvedValueOnce({ id: RETURNED_EXEC, taskId: TASK_A })
      .mockRejectedValueOnce({ __status: 409, __toastedByClient: true, errorCode: 'TASK_BLOCK_STRATEGY_REJECTED' });
    renderListReceiptFlow();
    await openListReceiptModal();
    clickTriggerOk();
    await screen.findByTestId('task-trigger-receipt-link');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const input = await openListReceiptModal();
    expect(receipt()).toBeNull();
    fireEvent.change(input, { target: { value: 'retained-after-error' } });
    await act(async () => { clickTriggerOk(); });
    expect(triggerApi).toHaveBeenNthCalledWith(2, TASK_A, { target: 'retained-after-error' }, undefined, { consumeNextFirePoint: false });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(input.value).toBe('retained-after-error');
    expect(message.error).not.toHaveBeenCalled();
    expect(message.success).not.toHaveBeenCalled();
    expect(receipt()).toBeNull();
    expect(receiptLocation()).toBe(listPath());
  });
});
