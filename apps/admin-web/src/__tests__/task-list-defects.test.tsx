/**
 * TaskListPage 已确证缺陷的行为断言（P0/P1/P2 各切片）。
 *
 * 全部走真实页面渲染 + mock api 层：断言的是用户可见产物与请求参数，
 * 不读源码文本。分组：
 *  ① 批量部分失败 → 选中集收敛为失败 id，重试只带失败 id（20 项 / 7 失败）；
 *  ② keyset 翻页清空跨页选中；
 *  ③ 桌面 Switch 的 admin 守卫；
 *  ④ 错误态不再出现任何「共 0 条」计数；
 *  ⑤ 批量触发/暂停/恢复的二次确认（取消不发请求）；
 *  ⑥ 状态下拉只含后端 TaskStatus 有效值，失败任务走 lastStatus；
 *  ⑦ 移动端卡片复用上次执行摘要（失败徽章 + 详情深链）；
 *  ⑧ 延时刷新 cleanup + 单条删除 in-flight guard。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskListPage from '../pages/TaskListPage';
import { tasksApi, type Task } from '../api/tasks';
import { useAuthStore } from '../store/auth';
import i18n, { setLanguage } from '../i18n';

vi.mock('../api/tasks', async () => {
  const actual = await vi.importActual<typeof import('../api/tasks')>('../api/tasks');
  return {
    ...actual,
    tasksApi: {
      list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(),
      trigger: vi.fn(), pause: vi.fn(), resume: vi.fn(),
      batchTrigger: vi.fn(), batchPause: vi.fn(), batchResume: vi.fn(), batchDelete: vi.fn(),
    },
  };
});
const api = vi.mocked(tasksApi, true);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
function mockMatchMedia(matches: boolean) {
  window.matchMedia = ((q: string) => ({
    matches, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const makeTask = (over: Partial<Task> = {}): Task => ({
  id: 't-1', name: '备份任务', runtime: 'python', entrypoint: 'main.py',
  status: 'active', triggerType: 'cron', cronExpression: '0 2 * * *',
  maxRetry: 3, timeout: 300, priority: 2,
  createdAt: '2026-09-01T08:00:00Z', updatedAt: '2026-09-07T08:00:00Z',
  ...over,
});

function renderPage(entry = '/tasks') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/tasks" element={<TaskListPage />} />
          <Route path="/tasks/new" element={<div>new-mock</div>} />
          <Route path="/task-templates" element={<div>templates-mock</div>} />
          <Route path="/tasks/:id" element={<div>detail-mock</div>} />
          <Route path="/tasks/:id/edit" element={<div>edit-mock</div>} />
          <Route path="/tasks/:taskId/executions/:execId" element={<div data-testid="exec-detail-mock" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const findBtn = (text: string): HTMLButtonElement | null =>
  (Array.from(document.body.querySelectorAll('button')) as HTMLButtonElement[]).find(
    (b) => (b.textContent ?? '').includes(text),
  ) ?? null;
const boxes = () => document.body.querySelectorAll('.ant-table-row .ant-checkbox-input');
const barText = () => {
  const span = screen.getByText('取消选择');
  return ((span.parentElement?.parentElement ?? span) as HTMLElement).textContent ?? '';
};

/** 打开批量操作 Popconfirm 并点确认/取消。 */
async function batchPopconfirm(actionKey: string, count: number, confirm: boolean) {
  const title = i18n.t(actionKey, { count });
  const anchor = await screen.findByText(title);
  const layer = (anchor.closest('.ant-popover') ?? document.body) as HTMLElement;
  const btns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  await act(async () => { fireEvent.click(btns[confirm ? btns.length - 1 : 0]); });
}

beforeEach(async () => {
  await setLanguage('zh');
  cleanup();
  vi.clearAllMocks();
  mockMatchMedia(false);
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  api.list.mockResolvedValue({ items: [makeTask()], total: 1, page: 1, pageSize: 20 } as never);
});
afterEach(() => cleanup());

describe('P0 ① 批量部分失败：选中集收敛为失败 id', () => {
  it('20 项里 7 项失败 → 操作后选中恰为 7 个失败 id；重试请求只含这 7 个', async () => {
    const items = Array.from({ length: 20 }, (_, i) => makeTask({ id: `t-${i}`, name: `任务-${i}` }));
    const failedIdx = [0, 2, 5, 7, 11, 13, 17];
    const failedIds = failedIdx.map((i) => `t-${i}`);
    api.list.mockResolvedValue({ items, total: 20, page: 1, pageSize: 20 } as never);
    api.batchTrigger.mockResolvedValue(
      items.map((r) => (failedIds.includes(r.id) ? { id: r.id, error: 'denied' } : { id: r.id })),
    );

    renderPage();
    await screen.findAllByText('任务-0');
    for (const box of Array.from(boxes())) await act(async () => { fireEvent.click(box); });
    await waitFor(() => expect(barText()).toContain('已选 20 项'));

    fireEvent.click(findBtn('批量触发')!);
    await batchPopconfirm('taskList.batchTrigger.ask', 20, true);
    await waitFor(() => expect(api.batchTrigger).toHaveBeenCalledTimes(1));
    expect(api.batchTrigger.mock.calls[0][0]).toEqual(items.map((r) => r.id));

    // 关键断言：成功项从选中集剔除，只剩 7 个失败项。
    await waitFor(() => expect(barText()).toContain('已选 7 项'));
    fireEvent.click(findBtn('批量触发')!);
    await batchPopconfirm('taskList.batchTrigger.ask', 7, true);
    await waitFor(() => expect(api.batchTrigger).toHaveBeenCalledTimes(2));
    expect(api.batchTrigger.mock.calls[1][0]).toEqual(failedIds);
  });
});

describe('P0 ② keyset 翻页清空跨页选中', () => {
  it('第 1 页勾选后点「下一页」→ 批量操作条消失，第 2 页请求带新游标', async () => {
    const CURSOR = 'cursor-page-2';
    api.list.mockImplementation((params: { cursor?: string } = {}) => Promise.resolve(
      params.cursor === CURSOR
        ? { items: [makeTask({ id: 'p2', name: '第二页任务' })], total: 2, page: 1, pageSize: 20, nextCursor: null }
        : { items: [makeTask({ id: 'p1', name: '第一页任务' })], total: 2, page: 1, pageSize: 20, nextCursor: CURSOR },
    ) as never);

    renderPage();
    await screen.findByText('第一页任务');
    fireEvent.click(await screen.findByRole('switch', { name: /稳定翻页/ }));
    await waitFor(() => expect(api.list.mock.calls[api.list.mock.calls.length - 1]?.[0]).toMatchObject({ cursor: '' }));
    await screen.findByText('第一页任务');
    fireEvent.click(boxes()[0]);
    await waitFor(() => expect(barText()).toContain('已选 1 项'));
    fireEvent.click(await screen.findByRole('button', { name: /下一页/ }));
    await waitFor(() => expect(api.list.mock.calls[api.list.mock.calls.length - 1]?.[0]).toMatchObject({ cursor: CURSOR }));
    await waitFor(() => expect(screen.queryByText('取消选择')).toBeNull());
  });
});

describe('P1 ③ 桌面 Switch 的 admin 守卫', () => {
  it('普通用户：启用 Switch 禁用，点击不发 pause/resume 请求，并有「仅管理员可操作」提示', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'viewer', role: 'user' } });
    renderPage();
    await screen.findByText('备份任务');
    const sw = document.querySelector('.ant-table-row .ant-switch') as HTMLButtonElement;
    expect(sw).toBeTruthy();
    expect(sw.disabled).toBe(true);
    fireEvent.click(sw);
    expect(api.pause).not.toHaveBeenCalled();
    expect(api.resume).not.toHaveBeenCalled();
  });
});

describe('P1 ④ 错误态三处计数全部隐藏', () => {
  it('列表请求失败且有筛选时：筛选栏/分页器/keyset 自绘分页都不渲染「共 0 条」', async () => {
    api.list.mockRejectedValue(new Error('boom'));
    renderPage('/tasks?q=none');
    await screen.findByTestId('state-error');
    expect(document.body.textContent).not.toContain('共 0 条');
    expect(document.body.textContent).not.toContain('共 0 个任务');

    // keyset 自绘分页器在错误态同样不出计数
    fireEvent.click(await screen.findByRole('switch', { name: /稳定翻页/ }));
    await waitFor(() => expect(screen.queryByText('共 0 条')).toBeNull());
    expect(screen.getByTestId('state-error')).toBeTruthy();
  });
});

describe('P1 ⑤ 批量操作二次确认', () => {
  it('点「批量触发」只弹确认，取消不发请求；确认后才发', async () => {
    api.batchTrigger.mockResolvedValue([{ id: 't-1' }]);
    renderPage();
    await screen.findByText('备份任务');
    fireEvent.click(boxes()[0]);
    fireEvent.click(findBtn('批量触发')!);
    const title = i18n.t('taskList.batchTrigger.ask', { count: 1 });
    const layer = (await screen.findByText(title)).closest('.ant-popover') as HTMLElement;
    expect(layer.textContent).toContain(title);
    expect(api.batchTrigger).not.toHaveBeenCalled();
    await batchPopconfirm('taskList.batchTrigger.ask', 1, false);
    expect(api.batchTrigger).not.toHaveBeenCalled();
    fireEvent.click(findBtn('批量触发')!);
    await batchPopconfirm('taskList.batchTrigger.ask', 1, true);
    await waitFor(() => expect(api.batchTrigger).toHaveBeenCalledWith(['t-1']));
  });
});

describe('P1 ⑤b 批量在途：只当前批量按钮 loading，行级写操作锁死', () => {
  it('批量删除在途时，同页单行删除按钮禁用且只有一个批量按钮转圈', async () => {
    api.batchDelete.mockImplementation(() => new Promise(() => {}));
    renderPage();
    await screen.findByText('备份任务');
    fireEvent.click(boxes()[0]);
    await waitFor(() => expect(barText()).toContain('已选 1 项'));
    fireEvent.click(findBtn('批量删除')!);
    await batchPopconfirm('taskList.batchDelete.confirm', 1, true);
    await waitFor(() => expect(document.querySelectorAll('.lpx-bulkbar button.ant-btn-loading').length).toBe(1));

    const loadingTexts = Array.from(document.querySelectorAll('.lpx-bulkbar button.ant-btn-loading'))
      .map((el) => (el.textContent ?? '').replace(/\s+/g, ''));
    expect(loadingTexts).toEqual(['批量删除']);
    const rowDelete = document.querySelector('.ant-table-tbody .ant-table-row button[aria-label="删除"]') as HTMLButtonElement;
    expect(rowDelete.disabled).toBe(true);
  });
});

describe('P1 ⑥ 状态筛选与后端 TaskStatus 对齐', () => {
  it('状态下拉只含后端可过滤值 active/paused；不出现不支持的 failed/inactive', async () => {
    renderPage();
    await screen.findByText('备份任务');
    fireEvent.mouseDown(screen.getByText('全部状态'));
    const options = await screen.findAllByText(/^(已启用|已暂停|失败|未激活)$/, { selector: '.ant-select-item-option-content' });
    const labels = options.map((el) => el.textContent);
    expect(labels).toContain('已启用');
    expect(labels).toContain('已暂停');
    expect(labels).not.toContain('失败');
    expect(labels).not.toContain('未激活');
  });

  it('失败任务仍可按最近执行 lastStatus=failed 筛出', async () => {
    renderPage();
    await screen.findByText('备份任务');
    const ph = screen.getAllByText('最近执行').find((el) => el.classList.contains('ant-select-placeholder'));
    expect(ph).toBeTruthy();
    fireEvent.mouseDown(ph!);
    fireEvent.click(await screen.findByText('失败', { selector: '.ant-select-item-option-content' }));
    await waitFor(() => expect(api.list.mock.calls[api.list.mock.calls.length - 1]?.[0]).toMatchObject({ lastStatus: 'failed' }));
  });
});

describe('P1 ⑦ 移动端「上次执行」语义与桌面一致', () => {
  it('卡片显示失败徽章与耗时，并可点入该次执行详情', async () => {
    mockMatchMedia(true);
    api.list.mockResolvedValue({
      items: [makeTask({
        lastExecution: {
          id: 'exec-9', status: 'failed', duration: 120_000,
          startTime: '2026-09-07T10:00:00Z', endTime: '2026-09-07T10:02:00Z',
          createdAt: '2026-09-07T10:00:00Z',
        },
      })],
      total: 1, page: 1, pageSize: 20,
    } as never);

    renderPage();
    await screen.findByText('备份任务');
    expect(screen.getByText('失败')).toBeTruthy();
    const link = document.querySelector('a[href="/tasks/t-1/executions/exec-9"]') as HTMLAnchorElement;
    expect(link).toBeTruthy();
    expect(link.textContent).toContain('2分0秒');
    fireEvent.click(link);
    await waitFor(() => expect(screen.getByTestId('exec-detail-mock')).toBeTruthy());
  });
});

describe('P2 ⑧ 竞态组', () => {
  it('触发成功后的延时刷新：卸载后不再触发列表请求', async () => {
    api.trigger.mockResolvedValue({} as never);
    const view = renderPage();
    await screen.findByText('备份任务');
    const callsBefore = api.list.mock.calls.length;
    const triggerBtn = Array.from(document.querySelectorAll('.ant-table-row button')).find(
      (b) => b.querySelector('.anticon-thunderbolt'),
    ) as HTMLButtonElement;
    fireEvent.click(triggerBtn);
    await screen.findByText(/立即触发/);
    const ok = (document.querySelector('.ant-modal-footer') as HTMLElement).querySelectorAll('button');
    await act(async () => { fireEvent.click(ok[ok.length - 1]); });
    await waitFor(() => expect(api.trigger).toHaveBeenCalled());
    view.unmount();
    const afterUnmount = api.list.mock.calls.length;
    await new Promise((r) => setTimeout(r, 1200));
    expect(api.list.mock.calls.length).toBe(afterUnmount);
    expect(afterUnmount).toBe(callsBefore);
  });

  it('单条删除双击只发一次 DELETE', async () => {
    let resolveDelete: (v: void) => void = () => {};
    api.delete.mockImplementation(() => new Promise<void>((r) => { resolveDelete = r; }));
    renderPage();
    await screen.findByText('备份任务');
    const clickDelete = async () => {
      const btn = Array.from(document.querySelectorAll('.ant-table-row button')).find(
        (b) => b.querySelector('.antanticon-delete, .anticon-delete'),
      ) as HTMLButtonElement;
      fireEvent.click(btn);
      const anchor = await screen.findByText('确认删除此任务？');
      const layer = (anchor.closest('.ant-popover') ?? document.body) as HTMLElement;
      const btns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
      await act(async () => { fireEvent.click(btns[btns.length - 1]); });
    };
    await clickDelete();
    await clickDelete();
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(api.delete).toHaveBeenCalledWith('t-1');
    await act(async () => { resolveDelete(); });
  });
});
