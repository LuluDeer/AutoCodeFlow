/**
 * QA-03 第二阶段：TaskListPage 深交互测试。
 *
 * 覆盖核心交互（列表基础渲染已有 priority/CORE-01 等专项覆盖，本批聚焦深交互）：
 *  1) 筛选组合：状态筛选 + 触发方式筛选 → list 收到组合参数；清除筛选按钮复位；
 *  2) 批量操作：多选后批量触发/暂停/恢复（payload 精确 + 成功后清空选择）；
 *  3) 暂停/恢复：行内 Switch → pause/resume(id) 精确调用 + 失败 toast；
 *  4) 克隆链路：get → create（payload 字段断言：name 副本命名/-copy-、glueSource
 *     复制、服务端字段不回传）→ 导航新任务详情；克隆失败 toast；
 *  5) 删除确认：Popconfirm → delete(id) + 失败 toast 文案。
 *
 * ahooks useRequest 用真实现仅 mock api 层（dashboard-ui04 先例）；
 * Modal 内 ParamsEditor 提交用 act 包裹（executor-detail-highrisk 同批先例）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useAuthStore } from '../store/auth';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskListPage from '../pages/TaskListPage';
import { tasksApi, type Task } from '../api/tasks';
import { TASK_LIST_NAME_MIN_WIDTH } from '../pages/task-list/scrollX';
// UX-WALK 列宽契约：列题断言走 i18n 唯一事实源（TaskListPage 已副作用初始化）
import i18n from '../i18n';
import { destroyActiveDangerPopconfirm } from '../utils/dangerPopconfirm';

vi.mock('../api/tasks', async () => {
  // summarizeBatch 必须一并暴露：它是 api/tasks 的具名导出，TaskListPage
  // 直接 import。mock 工厂若不提供，页面上会拿到 undefined 并在调用处抛错
  // （被 catch 吞成错误提示，表现为「批量操作无效」）。
  // 这里取真实实现——它正是要被断言的逻辑，不该被 stub。
  // 写法沿用 a11y-login-page.test.tsx:41 的 async 工厂 + importActual 先例。
  const actual = await vi.importActual<typeof import('../api/tasks')>('../api/tasks');
  return {
    summarizeBatch: actual.summarizeBatch,
    tasksApi: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
      trigger: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      batchTrigger: vi.fn(),
      batchPause: vi.fn(),
      batchResume: vi.fn(),
      batchDelete: vi.fn(),
    },
  };
});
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
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const makeTask = (over: Partial<Task> = {}): Task => ({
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
  createdAt: '2026-09-01T08:00:00Z',
  updatedAt: '2026-09-07T08:00:00Z',
  ...over,
});

function renderPage(initialEntry = '/tasks') {
  // FEAT-17: TaskListPage 改用 TanStack Query——测试包 QueryClientProvider
  // （executions-page.test 先例，retry:false 防轮询重试噪音）
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/tasks" element={<TaskListPage />} />
          <Route path="/tasks/new" element={<div>task-form-mock</div>} />
          <Route path="/task-templates" element={<div>templates-mock</div>} />
          <Route path="/tasks/:id" element={<div>task-detail-mock</div>} />
          <Route path="/tasks/:id/edit" element={<div>task-edit-mock</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const findBtn = (root: ParentNode, text: string): HTMLButtonElement | null =>
  (Array.from(root.querySelectorAll('button')) as HTMLButtonElement[]).find(
    (b) => (b.textContent ?? '').replace(/\s/g, '') === text,
  ) ?? null;

/** 行首 checkbox（rowSelection） */
const rowCheckbox = (index: number): HTMLInputElement =>
  document.body.querySelectorAll('.ant-table-row .ant-checkbox-input')[index] as HTMLInputElement;

/** Popconfirm 确认键（settings.history-rollback 先例：弹层最后一个按钮） */
async function confirmPopconfirm(titleText: string) {
  const anchor = await screen.findByText(titleText);
  const layer = (anchor.closest('.ant-popover') ?? document.body) as HTMLElement;
  const layerBtns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  const okBtn = layerBtns[layerBtns.length - 1];
  expect(okBtn).toBeTruthy();
  await act(async () => {
    fireEvent.click(okBtn);
  });
}

/** 批量操作 Popconfirm 确认键：标题取 i18n 当前文案（缺词条时即 key，测试同样成立）。 */
async function confirmBatchAction(i18nKey: string, count: number) {
  const title = i18n.t(i18nKey, { count });
  const anchor = await screen.findByText(title);
  const layer = (anchor.closest('.ant-popover') ?? document.body) as HTMLElement;
  const btns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  expect(btns.length).toBeGreaterThan(0);
  await act(async () => { fireEvent.click(btns[btns.length - 1]); });
}

beforeEach(() => {
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  cleanup();
  vi.clearAllMocks();
  mockedTasks.list.mockResolvedValue({
    items: [makeTask(), makeTask({ id: 'task-2', name: '巡检任务', status: 'paused' })],
    total: 2,
    page: 1,
    pageSize: 20,
  });
});

afterEach(() => {
  destroyActiveDangerPopconfirm();
  cleanup();
});

describe('TaskListPage 筛选组合（QA-03 第二阶段）', () => {
  it('筛选视图按需展开；临时收起并重新打开时保留未提交的名称', async () => {
    renderPage();
    const trigger = await screen.findByRole('button', { name: '筛选视图' });
    const panel = document.getElementById(trigger.getAttribute('aria-controls')!);
    expect(panel?.hidden).toBe(true);
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /保存视图/ }));
    const input = screen.getByPlaceholderText('视图名称') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '发布前巡检' } });
    fireEvent.click(trigger);
    expect(panel?.hidden).toBe(true);
    fireEvent.click(trigger);
    expect(panel?.hidden).toBe(false);
    expect(screen.getByDisplayValue('发布前巡检')).toBe(input);
  });

  it('状态 + 触发方式组合筛选 → list 收到 {status, triggerType} 组合参数', async () => {
    renderPage();
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    const callsBefore = mockedTasks.list.mock.calls.length;

    fireEvent.mouseDown(screen.getByText('全部状态'));
    fireEvent.click(await screen.findByText('已暂停', { selector: '.ant-select-item-option-content' }));
    await waitFor(() => expect(mockedTasks.list.mock.calls.length).toBeGreaterThan(callsBefore));
    const midCall = mockedTasks.list.mock.calls[mockedTasks.list.mock.calls.length - 1]?.[0];
    expect(midCall?.status).toBe('paused');

    fireEvent.mouseDown(screen.getByText('触发方式', { selector: '.ant-select-placeholder' }));
    fireEvent.click(await screen.findByText('Cron', { selector: '.ant-select-item-option-content' }));
    await waitFor(() => expect(mockedTasks.list.mock.calls.length).toBeGreaterThan(callsBefore + 1));
    const lastCall = mockedTasks.list.mock.calls[mockedTasks.list.mock.calls.length - 1]?.[0];
    expect(lastCall?.status).toBe('paused');
    expect(lastCall?.triggerType).toBe('cron');
  });

  it('有筛选时出现「清除筛选」按钮 → 点击后 list 参数复位（name/status/triggerType 均空）', async () => {
    renderPage();
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    fireEvent.mouseDown(screen.getByText('全部状态'));
    // SEMANTIC-01：active 状态中文标签为「已启用」
    fireEvent.click(await screen.findByText('已启用', { selector: '.ant-select-item-option-content' }));
    await waitFor(() => expect(findBtn(document.body, '清除筛选')).toBeTruthy());

    fireEvent.click(findBtn(document.body, '清除筛选')!);
    await waitFor(() => {
      const lastCall = mockedTasks.list.mock.calls[mockedTasks.list.mock.calls.length - 1]?.[0];
      expect(lastCall?.status).toBeUndefined();
      expect(lastCall?.triggerType).toBeUndefined();
    });
    expect(screen.queryByText('清除筛选')).toBeNull();
  });

  // P2-18（生产审查）：任务实体 status 只有 active/paused，失败在执行维度——
  // 值班最常筛「最近一次执行失败」。后端 GET /tasks 以 lastStatus 查询参数支持。
  it('P2-18：最近执行筛选 → list 透传 lastStatus（failed）并随清除筛选复位', async () => {
    renderPage();
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    const callsBefore = mockedTasks.list.mock.calls.length;

    fireEvent.mouseDown(screen.getByText('最近执行', { selector: '.ant-select-placeholder' }));
    fireEvent.click(await screen.findByText('失败', { selector: '.ant-select-item-option-content' }));
    await waitFor(() => expect(mockedTasks.list.mock.calls.length).toBeGreaterThan(callsBefore));
    const lastCall = mockedTasks.list.mock.calls[mockedTasks.list.mock.calls.length - 1]?.[0];
    expect(lastCall?.lastStatus).toBe('failed');

    fireEvent.click(findBtn(document.body, '清除筛选')!);
    await waitFor(() => {
      const cleared = mockedTasks.list.mock.calls[mockedTasks.list.mock.calls.length - 1]?.[0];
      expect(cleared?.lastStatus).toBeUndefined();
    });
  });
});

describe('TaskListPage 批量操作（QA-03 第二阶段）', () => {
  // 真实契约：后端 batch 端点回 HTTP 200 + 逐项 {id, error?}
  // （task.controller.ts Promise.all(...catch(err => ({id, error}))）。
  // 此前这里 mock 成 {ok:true} —— 一个后端从不返回的形状，因此用例
  // 反向固化了「无条件弹成功」的缺陷，无法发现部分失败被吞。
  it('勾选两行 → 操作条显示已选数，批量触发 → batchTrigger 收到精确 id 数组并清空选择', async () => {
    mockedTasks.batchTrigger.mockResolvedValue([{ id: 'task-1' }, { id: 'task-2' }]);
    renderPage();
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    fireEvent.click(rowCheckbox(0));
    fireEvent.click(rowCheckbox(1));

    expect(screen.getByText(/已选/)).toBeTruthy();
    fireEvent.click(findBtn(document.body, '批量触发')!);
    // 二次确认：点按钮本身不发请求（防误点整页触发）。
    expect(mockedTasks.batchTrigger).not.toHaveBeenCalled();
    await confirmBatchAction('taskList.batchTrigger.ask', 2);
    await waitFor(() => {
      expect(mockedTasks.batchTrigger).toHaveBeenCalledWith(['task-1', 'task-2']);
    });
    // 全成功后选择清空（操作条消失）。
    // 注意：antd 静态 message 的 holder 是 body 级单例，cleanup() 后其内部引用
    // 沦为游离节点，跨用例残留的 toast 文案仍留在 document 中（同款说明见
    // notification-silences.test.tsx:107-109）。故断言操作条自身的「取消选择」
    // 按钮消失，而不复用可能被残留 toast 命中的 /已选/。
    await waitFor(() => expect(screen.queryByText('取消选择')).toBeNull());
  });

  it('批量暂停成功 → batchPause 收到精确 id 数组并提示成功', async () => {
    mockedTasks.batchPause.mockResolvedValue([{ id: 'task-1' }, { id: 'task-2' }]);
    renderPage();
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    fireEvent.click(rowCheckbox(0));
    fireEvent.click(rowCheckbox(1));
    fireEvent.click(findBtn(document.body, '批量暂停')!);
    await confirmBatchAction('taskList.batchPause.ask', 2);
    await waitFor(() => {
      expect(mockedTasks.batchPause).toHaveBeenCalledWith(['task-1', 'task-2']);
    });
  });

  it('部分失败必须如实暴露，且选中集收敛为失败 id（回归：重试不得重跑成功项）', async () => {
    // 2 项里 1 项被后端拒绝——HTTP 200，失败藏在 payload 里
    mockedTasks.batchPause.mockResolvedValue([
      { id: 'task-1' },
      { id: 'task-2', error: 'Task is not active' },
    ]);
    renderPage();
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    fireEvent.click(rowCheckbox(0));
    fireEvent.click(rowCheckbox(1));
    fireEvent.click(findBtn(document.body, '批量暂停')!);
    await confirmBatchAction('taskList.batchPause.ask', 2);

    // 关键断言：仍有失败项 → 选中集必须只剩失败 id（旧实现保留全部，重试会
    // 把已成功的 task-1 再次暂停）。
    await waitFor(() => {
      expect(mockedTasks.batchPause).toHaveBeenCalledWith(['task-1', 'task-2']);
    });
    await waitFor(() => {
      const span = screen.getByText('取消选择');
      const bar = (span.parentElement?.parentElement ?? span) as HTMLElement;
      expect(bar.textContent).toContain('已选 1 项');
    });
    fireEvent.click(findBtn(document.body, '批量暂停')!);
    await confirmBatchAction('taskList.batchPause.ask', 1);
    await waitFor(() => {
      expect(mockedTasks.batchPause).toHaveBeenLastCalledWith(['task-2']);
    });
  });

  it('批量触发失败 → 错误 toast（getErrMsg 提取响应 message）', async () => {
    mockedTasks.batchTrigger.mockRejectedValue(
      Object.assign(new Error('bad'), { response: { data: { message: '批量触发被拒：并发上限' } } }),
    );
    renderPage();
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    fireEvent.click(rowCheckbox(0));
    fireEvent.click(findBtn(document.body, '批量触发')!);
    await confirmBatchAction('taskList.batchTrigger.ask', 1);
    await waitFor(() => {
      expect(screen.getByText('批量触发被拒：并发上限')).toBeTruthy();
    });
  });
});

describe('TaskListPage 行内暂停/恢复与删除（QA-03 第二阶段）', () => {
  it('active 行 Switch 关闭 → pause(id)；paused 行 Switch 开启 → resume(id)', async () => {
    mockedTasks.pause.mockResolvedValue(makeTask({ status: 'paused' }));
    mockedTasks.resume.mockResolvedValue(makeTask({ status: 'active' }));
    renderPage();
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    const switches = document.body.querySelectorAll('.ant-table-row .ant-switch') as NodeListOf<HTMLButtonElement>;
    expect(switches.length).toBe(2);
    // 第 1 行 active → 点击为 pause
    fireEvent.click(switches[0]);
    await waitFor(() => expect(mockedTasks.pause).toHaveBeenCalledWith('task-1'));
    // React 19：pause 成功后 refresh() 的列表重渲染会重建 Table 行节点，
    // 第一次点击前缓存的 switches[1] 已脱离 DOM（事件不再冒泡到 React 根）。
    // 第二次点击前必须重查当前渲染出的开关。
    // React 19：waitFor(pause 被调用) 在 mock 调用即刻满足，此时 handlePause
    // 的 async 链（finally setTogglingId(null)）尚未落定，第二行开关仍处于
    // togglingId 互斥的 disabled 态。等互斥解除（disabled 翻转）再点击。
    await waitFor(() => {
      const sw = document.body.querySelectorAll('.ant-table-row .ant-switch')[1] as HTMLButtonElement;
      expect(sw.disabled).toBe(false);
    });
    const switchesAfter = document.body.querySelectorAll('.ant-table-row .ant-switch') as NodeListOf<HTMLButtonElement>;
    // 第 2 行 paused → 点击为 resume
    fireEvent.click(switchesAfter[1]);
    await waitFor(() => expect(mockedTasks.resume).toHaveBeenCalledWith('task-2'));
  });

  it('暂停失败 → 错误 toast 呈现响应 message', async () => {
    mockedTasks.pause.mockRejectedValue(
      Object.assign(new Error('bad'), { response: { data: { message: '任务已被删除' } } }),
    );
    renderPage();
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    const switches = document.body.querySelectorAll('.ant-table-row .ant-switch') as NodeListOf<HTMLButtonElement>;
    fireEvent.click(switches[0]);
    await waitFor(() => {
      expect(screen.getByText('任务已被删除')).toBeTruthy();
    });
  });

  it('删除 Popconfirm 确认 → delete(id)；删除失败 toast 文案', async () => {
    mockedTasks.delete.mockResolvedValue(undefined);
    renderPage();
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    const findDeleteBtn = () =>
      Array.from(document.body.querySelectorAll('.ant-table-row button')).find(
        (b) => b.querySelector('.anticon-delete'),
      ) as HTMLButtonElement | undefined;
    expect(findDeleteBtn()).toBeTruthy();
    fireEvent.click(findDeleteBtn()!);
    await confirmPopconfirm('确认删除此任务？');
    await waitFor(() => expect(mockedTasks.delete).toHaveBeenCalledWith('task-1'));

    // 失败路径：dangerPopconfirm 每次确认后即销毁弹层，需重新点行内删除按钮打开。
    mockedTasks.delete.mockRejectedValue(
      Object.assign(new Error('bad'), { response: { data: { message: '存在运行中执行' } } }),
    );
    await waitFor(() => expect(findDeleteBtn()).toBeTruthy());
    fireEvent.click(findDeleteBtn()!);
    await confirmPopconfirm('确认删除此任务？');
    await waitFor(() => {
      expect(screen.getByText('存在运行中执行')).toBeTruthy();
    });
  });
});

describe('TaskListPage 克隆链路（QA-03 第二阶段）', () => {
  it('克隆：get 源任务 → create 携带 -copy- 副本名与 glueSource 等可编辑字段 → 导航新详情', async () => {
    const src = makeTask({
      id: 'task-9',
      name: '数据同步',
      glueSource: 'return 42;',
      glueLanguage: 'js',
      description: '源任务描述',
      // F-03：此前克隆丢字段的 6 类可编辑字段——断言副本与源任务一致
      timeoutAction: 'kill_retry',
      timeoutWarnRatio: 75,
      maintenanceWindows: [{ start: '0 22 * * 5', end: '0 6 * * 6', description: '发布冻结' }],
      runbook: '失败先看 executor 日志',
      executorAffinityTags: ['gpu'],
      executorAntiAffinityTags: ['windows'],
    });
    mockedTasks.list.mockResolvedValue({ items: [src], total: 1, page: 1, pageSize: 20 });
    mockedTasks.get.mockResolvedValue(src);
    mockedTasks.create.mockResolvedValue(makeTask({ id: 'task-new', name: '数据同步-copy-1234' }));
    renderPage();
    await screen.findAllByText(/数据同步/);
    const cloneBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.querySelector('.anticon-copy'),
    ) as HTMLButtonElement | undefined;
    expect(cloneBtn).toBeTruthy();
    fireEvent.click(cloneBtn!);

    await waitFor(() => expect(mockedTasks.create).toHaveBeenCalled());
    const payload = mockedTasks.create.mock.calls[0][0] as Record<string, unknown>;
    expect(String(payload.name)).toMatch(/^数据同步-copy-\d{4}$/);
    expect(payload.glueSource).toBe('return 42;');
    expect(payload.description).toBe('源任务描述');
    expect(payload.triggerType).toBe('cron');
    // F-03 回归点：6 类字段随克隆进入 payload 且与源任务一致
    expect(payload.timeoutAction).toBe('kill_retry');
    expect(payload.timeoutWarnRatio).toBe(75);
    expect(payload.maintenanceWindows).toEqual([
      { start: '0 22 * * 5', end: '0 6 * * 6', description: '发布冻结' },
    ]);
    expect(payload.runbook).toBe('失败先看 executor 日志');
    expect(payload.executorAffinityTags).toEqual(['gpu']);
    expect(payload.executorAntiAffinityTags).toEqual(['windows']);
    // 服务端字段不回传（clone 载荷只含可编辑字段）
    expect(payload.id).toBeUndefined();
    expect(payload.status).toBeUndefined();
    // 成功后导航新任务详情
    await waitFor(() => expect(screen.getByText('task-detail-mock')).toBeTruthy());
  });

  it('克隆（F-03）：源任务 6 类字段缺省时 payload 不含 undefined 残留（剔除后不回传服务端字段）', async () => {
    const src = makeTask({
      id: 'task-8',
      name: '最小任务',
      // 不设置 timeoutAction/timeoutWarnRatio/maintenanceWindows/runbook/
      // executorAffinityTags/executorAntiAffinityTags → undefined 被统一剔除
    });
    mockedTasks.list.mockResolvedValue({ items: [src], total: 1, page: 1, pageSize: 20 });
    mockedTasks.get.mockResolvedValue(src);
    mockedTasks.create.mockResolvedValue(makeTask({ id: 'task-new-2', name: '最小任务-copy-1234' }));
    renderPage();
    await screen.findAllByText(/最小任务/);
    const cloneBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.querySelector('.anticon-copy'),
    ) as HTMLButtonElement | undefined;
    expect(cloneBtn).toBeTruthy();
    fireEvent.click(cloneBtn!);

    await waitFor(() => expect(mockedTasks.create).toHaveBeenCalled());
    const payload = mockedTasks.create.mock.calls[0][0] as Record<string, unknown>;
    // undefined 字段被既有清理逻辑剔除（不发给后端），而不是以 undefined 形态残留
    expect('timeoutAction' in payload).toBe(false);
    expect('timeoutWarnRatio' in payload).toBe(false);
    expect('maintenanceWindows' in payload).toBe(false);
    expect('runbook' in payload).toBe(false);
    expect('executorAffinityTags' in payload).toBe(false);
    expect('executorAntiAffinityTags' in payload).toBe(false);
    expect(payload.name).toMatch(/^最小任务-copy-\d{4}$/);
  });

  it('克隆失败（get 拒绝）→ 错误 toast 且不调 create 不导航', async () => {
    mockedTasks.get.mockRejectedValue(
      Object.assign(new Error('bad'), { response: { data: { message: '源任务不存在' } } }),
    );
    renderPage();
    await screen.findAllByText(/备份\s*任务/);
    const cloneBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.querySelector('.anticon-copy'),
    ) as HTMLButtonElement | undefined;
    expect(cloneBtn).toBeTruthy();
    fireEvent.click(cloneBtn!);
    await waitFor(() => {
      expect(screen.getByText('源任务不存在')).toBeTruthy();
    }, { timeout: 10_000 });
    expect(mockedTasks.create).not.toHaveBeenCalled();
    expect(screen.queryByText('task-detail-mock')).toBeNull();
  });
});


describe('遗留 P1-3：下次执行列在 tz 为空时附服务端时区注记', () => {
  it('空时区 cron 任务悬停下次执行，tooltip 含服务端时区警示文案', async () => {
    mockedTasks.list.mockResolvedValue({
      items: [makeTask({ id: 'tz-1', name: '时区缺失任务', timezone: '' })],
      total: 1, page: 1, pageSize: 20,
    });
    renderPage();
    await screen.findByText('时区缺失任务');

    // 下次执行列单元格：在活动行里找形如日期时间的文本
    const row = document.body.querySelector('.ant-table-row') as HTMLElement;
    expect(row).toBeTruthy();
    const cell = Array.from(row.querySelectorAll('span')).find((s) =>
      /\d{2}\/\d{2} \d{2}:\d{2}:\d{2}/.test(s.textContent ?? ''),
    ) as HTMLElement | undefined;
    expect(cell).toBeTruthy();

    await act(async () => { fireEvent.mouseEnter(cell!); });
    await waitFor(() =>
      expect(document.body.textContent).toContain('未指定时区'),
    );
  });
});

// ─── UX 边界回归（本轮全站打磨）：删除后空页钳制 ──────────────────────────
// 服务端分页下删除当前页最后一条后，page 状态不变 → 请求仍打在第 N 页返回空
// 列表，用户停在空表空页。删除成功且整页行清空时应回退一页。
describe('TaskListPage 删除后空页钳制（UX 边界）', () => {
  // total=21、pageSize=20 → 第 2 页只有 1 条（参数签名兼容 tasksApi.list 可选 params）
  const listPageOf = (params?: { page?: number }) =>
    Promise.resolve(
      params?.page === 2
        ? { items: [makeTask({ id: 'task-last', name: '末页任务' })], total: 21, page: 2, pageSize: 20 }
        : { items: [makeTask(), makeTask({ id: 'task-2', name: '巡检任务' })], total: 21, page: 1, pageSize: 20 },
    );

  it('单删第 2 页最后一条 → page 回退 1（list 以 page=1 重新拉取）', async () => {
    mockedTasks.list.mockImplementation(listPageOf);
    mockedTasks.delete.mockResolvedValue(undefined);
    renderPage('/tasks?page=2');
    await screen.findByText('末页任务');

    const deleteBtn = Array.from(document.body.querySelectorAll('.ant-table-row button')).find(
      (b) => b.querySelector('.anticon-delete'),
    ) as HTMLButtonElement | undefined;
    expect(deleteBtn).toBeTruthy();
    fireEvent.click(deleteBtn!);
    await confirmPopconfirm('确认删除此任务？');
    await waitFor(() => expect(mockedTasks.delete).toHaveBeenCalledWith('task-last'));

    await waitFor(() => {
      const lastCall = mockedTasks.list.mock.calls[mockedTasks.list.mock.calls.length - 1]?.[0];
      expect(lastCall?.page).toBe(1);
    });
  });

  it('批量删除整页行（部分失败场景外）→ page 回退上一页', async () => {
    mockedTasks.list.mockImplementation(listPageOf);
    // 全成功：无 error 字段（真实契约 HTTP 200 + 逐项 {id, error?}）
    mockedTasks.batchDelete.mockResolvedValue([{ id: 'task-last' }]);
    renderPage('/tasks?page=2');
    await screen.findByText('末页任务');

    fireEvent.click(rowCheckbox(0));
    fireEvent.click(findBtn(document.body, '批量删除')!);
    await confirmPopconfirm('确认删除 1 个任务？正在执行中的运行将被强制终止。');
    await waitFor(() => expect(mockedTasks.batchDelete).toHaveBeenCalledWith(['task-last']));

    await waitFor(() => {
      const lastCall = mockedTasks.list.mock.calls[mockedTasks.list.mock.calls.length - 1]?.[0];
      expect(lastCall?.page).toBe(1);
    });
  });
});

// ─── P1-1（UX 评审 2026-11-15）/ R16（1024 真机横滚）列契约防回归 ─────────
// jsdom 无布局引擎，钉「列配置声明」而非像素布局：
//  · 缺省只渲染核心六列（名称/状态/上次执行/下次执行/启用/操作）+ 勾选列；
//    触发方式/优先级/调度/运行时由列设置收起（DEFAULT_HIDDEN_COLUMNS）；
//  · 除「任务名称」外每列必须声明 width——antd v6 对无 width 列在 fixed 布局下平分
//    剩余空间，声明缺失会挤扁名称列；
//  · R16：必须保留 scroll.x 让 antd 自己接管 1024 及以下的内部横滚与
//    fixed-right 操作列（此前无 scroll.x 时操作列 sticky 会盖住「启用」列）。
//    R17 task-68：scroll.x 改为从列定义推导——Σ(colgroup 固定宽) + 名称列最小
//    196；不再钉字面 956（列宽变化时断言自动跟随，写死快照才会红）。
// 布局级验证（1280 无横滚 / 1024 内部横滚 / 结果+耗时可见）由
// e2e/ux-r16-browser-findings.spec.ts 真 Chromium 复测。
describe('TaskListPage 列契约（P1-1 首屏治理防回归）', () => {
  const parsePx = (v: string): number | null => {
    const m = /^(\d+(?:\.\d+)?)px$/.exec(v.trim());
    return m ? parseFloat(m[1]) : null;
  };
  const CORE_KEYS = ['name', 'status', 'lastRun', 'nextRun', 'toggle', 'actions'];
  const COLLAPSED_KEYS = ['trigger', 'priority', 'schedule', 'runtime'];
  const SEG: Record<string, string> = {
    name: 'name', status: 'status', lastRun: 'lastRun', nextRun: 'nextRun',
    toggle: 'enabled', actions: 'actions', trigger: 'trigger', priority: 'priority',
    schedule: 'schedule', runtime: 'runtime',
  };
  const label = (k: string) => i18n.t(`taskList.col.${SEG[k]}`) as string;

  it('缺省渲染勾选列 + 核心六列；四个辅助列收起不进 DOM', async () => {
    renderPage();
    await screen.findByText('备份任务');
    const table = document.querySelector('.ant-table table') as HTMLTableElement;
    expect(table).toBeTruthy();
    const ths = Array.from(table.querySelectorAll('thead th')) as HTMLElement[];
    const cols = Array.from(table.querySelectorAll('colgroup col')) as HTMLElement[];
    expect(ths.length).toBe(cols.length);
    expect(ths.length).toBe(7); // 勾选 1 + 核心数据 6

    const texts = ths.map((th) => th.textContent ?? '');
    for (const k of CORE_KEYS) expect(texts).toContain(label(k));
    for (const k of COLLAPSED_KEYS) expect(texts).not.toContain(label(k));

    const widthless = cols.filter((c) => parsePx(c.style.width) === null);
    // 唯一无宽度列 = 名称列（吃剩余空间）；勾选列由 rowSelection.columnWidth 声明
    expect(widthless.length).toBe(1);
    const nameThIndex = ths.findIndex((th) => th.textContent === label('name'));
    expect(cols.indexOf(widthless[0])).toBe(nameThIndex);
  });

  it('操作列 fixed right 常驻；表格 scroll.x 等于列宽合计 + 名称列下限', async () => {
    renderPage();
    await screen.findByText('备份任务');
    const table = document.querySelector('.ant-table table') as HTMLTableElement;
    const actionTh = Array.from(table.querySelectorAll('thead th')).find(
      (th) => th.textContent === label('actions'),
    ) as HTMLElement;
    expect(actionTh).toBeTruthy();
    // antd v6 右固定列类名为 ant-table-cell-fix-end（旧版 -right 已更名）
    expect(actionTh.className).toContain('ant-table-cell-fix-end');
    // R16：fixed-right 只有配置 scroll.x 才由 antd 接管。R17 task-68：x 必须等于
    // 当前渲染列的固定宽合计（含勾选列）+ 唯一无宽度的名称列下限——列宽一改，
    // 这里的期望值跟着 colgroup 走，不会留下 956 的旧快照。
    const cols = Array.from(table.querySelectorAll('colgroup col')) as HTMLElement[];
    const fixedWidthSum = cols.reduce((sum, col) => sum + (parsePx(col.style.width) ?? 0), 0);
    expect(parsePx(table.style.width)).toBe(fixedWidthSum + TASK_LIST_NAME_MIN_WIDTH);
    const content = table.closest('.ant-table-content') as HTMLElement | null;
    expect(content).toBeTruthy();
    expect(content!.style.overflowX).toBe('auto');
  });
});

// ─── P2-3（C 组真栈审计）：pageSize 深链钳制 1..100 ───────────────────────
// 反证（旧代码必红）：旧实现只校验 `ps > 0`，`/tasks?pageSize=999` 的初始 state
// 与 useUrlStateSync 的 URL→state 回写都会保留 999，tasksApi.list 因此收到 999；
// 真栈后端随即 400「参数校验失败：pageSize must not be greater than 100」并把
// 英文校验文案铺到页面错误态。下面的「所有请求 pageSize 必须是 20」断言在修复
// 前必然失败，不是照着新实现写的同义反复。
describe('TaskListPage pageSize 深链钳制（P2-3 真栈审计）', () => {
  const pageSizeOfCalls = () =>
    mockedTasks.list.mock.calls.map(
      (call) => (call[0] as { pageSize?: number } | undefined)?.pageSize,
    );

  it('/tasks?pageSize=999 → 所有 GET /tasks 请求均为 pageSize=20，列表正常且无校验错误', async () => {
    renderPage('/tasks?pageSize=999');
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    // 等 URL→state effect 与潜在的第二条查询落定：旧代码会追加一条 pageSize=999。
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });

    expect(mockedTasks.list.mock.calls.length).toBeGreaterThan(0);
    expect(pageSizeOfCalls()).toEqual(pageSizeOfCalls().map(() => 20));
    expect(screen.queryByText(/参数校验失败/)).toBeNull();
    expect(screen.queryByText(/pageSize must not be greater than 100/)).toBeNull();
  });

  it('/tasks?pageSize=20 正常路径不回归 → pageSize 保持 20 且两条任务都渲染', async () => {
    renderPage('/tasks?pageSize=20');
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    expect(pageSizeOfCalls()).toEqual(pageSizeOfCalls().map(() => 20));
    expect(screen.getByText('备份任务')).toBeTruthy();
    expect(screen.getByText('巡检任务')).toBeTruthy();
  });
});

describe('TaskListPage page 深链上限（后端 @Max(10000)）', () => {
  const pageOfCalls = () =>
    mockedTasks.list.mock.calls.map(
      (call) => (call[0] as { page?: number } | undefined)?.page,
    );

  it('?page=99999 → 所有 GET /tasks 请求的 page 都 ≤10000，首帧即 10000', async () => {
    renderPage('/tasks?page=99999');
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    // 等 URL→state effect 与可能的二次请求落定：旧代码会原样发 99999。
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });

    expect(pageOfCalls().length).toBeGreaterThan(0);
    expect(pageOfCalls()[0]).toBe(10000);
    expect(pageOfCalls().every((p) => (p ?? 1) <= 10000)).toBe(true);
  });

  it('?page=abc → 回落 1，不回归合法深链', async () => {
    renderPage('/tasks?page=abc');
    await screen.findAllByText(/备份\s*任务|巡检任务/);
    expect(pageOfCalls().every((p) => (p ?? 1) === 1)).toBe(true);
  });
});
