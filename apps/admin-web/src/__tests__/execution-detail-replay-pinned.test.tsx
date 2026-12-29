/**
 * 技术债 A 组（2026-10-01）·按原版本重放：执行详情页「重新触发」确认 Modal
 * 内的「按原版本重放」复选框。
 *
 * ## 背景
 *  - 重新触发（重跑）此前永远以任务**当前配置**派发——原执行所用的代码版本
 *    已被升级/回滚时，重跑跑的不是当时那份代码（RETRIGGER-TERMINAL 提示只
 *    说出问题，没给解法）；
 *  - 后端新增 TriggerTaskDto.version（钉定版本快照派发，任务当前配置零影响）。
 *
 * ## 本测试钉住的契约
 *  1. 原执行 taskVersion 可解析（如 "v3"）时，Modal 内渲染复选框；勾选后
 *     确认 → `tasksApi.trigger(taskId, params, 3)` 三参调用（version=3）；
 *  2. 不勾选 → 保持旧两参调用形态 `trigger(taskId, params)`（无尾部
 *     undefined 第三参——「不传 version 行为完全不变」落到调用契约本身）；
 *  3. 老数据无 taskVersion（解析不出版本号）→ 复选框不渲染，行为与旧版一致。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ConfigProvider } from 'antd';
import { act, render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import ExecutionDetailPage from '../pages/ExecutionDetailPage';
import { tasksApi } from '../api/tasks';
import { queryKeys } from '../api/queries';
import { message } from '../utils/toast';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    execution: vi.fn(),
    executionLogs: vi.fn(),
    killExecution: vi.fn(),
    trigger: vi.fn(),
    analyzeExecution: vi.fn(),
    get: vi.fn(),
    executions: vi.fn(),
  },
}));
vi.mock('../api/artifacts', () => ({
  artifactsApi: { listArtifacts: vi.fn().mockResolvedValue([]), downloadArtifact: vi.fn() },
}));
vi.mock('../api/execution-reports', () => ({
  executionReportsApi: { report: vi.fn().mockResolvedValue({ execution: {}, timeline: [], report: null }) },
}));
vi.mock('../utils/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/toast')>();
  return { ...actual, message: { ...actual.message, success: vi.fn(), error: vi.fn() } };
});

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

function renderPage(execVersion: string | undefined) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(tasksApi.execution).mockResolvedValue({
    id: 'e1', taskId: 't1', taskName: 'nightly', status: 'failed', triggerType: 'manual',
    failureReason: 'script_error', params: { region: 'cn-north' },
    // 派发时刻任务 currentVersion 快照（钉定重放的取值来源）。
    taskVersion: execVersion,
    createdAt: new Date().toISOString(),
  } as never);
  vi.mocked(tasksApi.get).mockResolvedValue({
    id: 't1', maxRetry: 3, retryDelay: 5, params: {}, currentVersion: 'v5',
  } as never);
  vi.mocked(tasksApi.executions).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 } as never);
  vi.mocked(tasksApi.executionLogs).mockResolvedValue({ lines: [], hasMore: false } as never);
  vi.mocked(tasksApi.trigger).mockResolvedValue({} as never);
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/tasks/t1/executions/e1']}>
        <Routes>
          <Route path="/tasks/:taskId/executions/:execId" element={<ExecutionDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openConfirmModal() {
  const [btn] = await screen.findAllByRole('button', { name: /重新触发/ });
  fireEvent.click(btn!);
  await screen.findByText('重新触发确认');
}

beforeEach(() => { cleanup(); vi.clearAllMocks(); });
afterEach(cleanup);

describe('技术债 A 组: 重新触发「按原版本重放」复选框（REPLAY-PINNED）', () => {
  it('勾选后确认 → trigger 携带钉定版本号（taskVersion "v3" → version=3），且 Modal 文案切换为钉定态', async () => {
    renderPage('v3');
    await openConfirmModal();

    // 复选框可解析 taskVersion 时渲染，默认不勾选
    const checkbox = screen.getByTestId('retrigger-replay-pinned') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);

    fireEvent.click(checkbox);
    // 勾选后 Modal 提示切换为「将按 v3 快照派发」（versionDiffers 提示随之隐藏）
    expect(await screen.findByText(/将执行原版本 v3 的快照/)).toBeTruthy();

    const okBtn = await screen.findByRole('button', { name: /用本次参数重跑/ });
    fireEvent.click(okBtn);

    await waitFor(() => expect(vi.mocked(tasksApi.trigger)).toHaveBeenCalled());
    // 三参调用：version=3（"v3" 去前缀解析），params 沿用本次执行的参数
    expect(vi.mocked(tasksApi.trigger)).toHaveBeenCalledWith('t1', { region: 'cn-north' }, 3);
  });

  it('不勾选 → 保持旧两参调用（无第三参）；老数据无 taskVersion 时复选框不渲染', async () => {
    renderPage('v3');
    await openConfirmModal();

    const okBtn = await screen.findByRole('button', { name: /用本次参数重跑/ });
    fireEvent.click(okBtn);

    await waitFor(() => expect(vi.mocked(tasksApi.trigger)).toHaveBeenCalled());
    // 严格两参断言：默认（不钉定）调用形态与旧版逐参一致
    expect(vi.mocked(tasksApi.trigger)).toHaveBeenCalledWith('t1', { region: 'cn-north' });
    expect(vi.mocked(tasksApi.trigger).mock.calls[0]).toHaveLength(2);

    // 老数据（无 taskVersion）：复选框不渲染，确认框仍可用
    cleanup();
    vi.clearAllMocks();
    vi.mocked(tasksApi.trigger).mockResolvedValue({} as never);
    renderPage(undefined);
    await openConfirmModal();
    expect(screen.queryByTestId('retrigger-replay-pinned')).toBeNull();
    const okBtn2 = await screen.findByRole('button', { name: /用本次参数重跑/ });
    fireEvent.click(okBtn2);
    await waitFor(() => expect(vi.mocked(tasksApi.trigger)).toHaveBeenCalled());
    expect(vi.mocked(tasksApi.trigger)).toHaveBeenCalledWith('t1', { region: 'cn-north' });
  });
});

const a = { taskId: 'f7cbfe59-f58a-4d90-9002-00c826c504cb', id: '86dbb027-1a2d-44de-893b-c5cd42181c24', taskName: '暖缓存执行甲', taskVersion: 'v3', params: { region: 'cn-north', shards: 4 } };
const b = { taskId: '50ff98e8-fa43-4087-a5b3-6b6aff6ca4e9', id: '93cc132b-7b72-42e4-9c72-544f6c92de6e', taskName: '暖缓存执行乙', taskVersion: 'v7', params: { region: 'eu-west', shards: 8 } };
const url = ({ taskId, id }: { taskId: string; id: string }) => `/tasks/${taskId}/executions/${id}`;
const trigger = vi.mocked(tasksApi.trigger);
const pinnedBox = () => screen.getByTestId('retrigger-replay-pinned') as HTMLInputElement;
const confirmButton = () => screen.getByRole('button', { name: /用本次参数重跑/ });
// Ant keeps the hidden modal mounted; detect its actual visible/a11y subtree.
const retriggerDialog = () => screen.queryAllByRole('dialog')
  .find(dialog => within(dialog).queryByText('重新触发确认')) ?? null;
const visitLocation = () => screen.getByTestId('retrigger-fixture-location').textContent;

function VisitNavigation() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  return (
    <>
      <output data-testid="retrigger-fixture-location">{pathname}{search}</output>
      <button type="button" onClick={() => navigate(-1)}>fixture back</button>
      <Link to={url(a)}>fixture execution A</Link>
      <Link to={url(b)}>fixture execution B</Link>
      <Link to={`${url(a)}?tab=context`}>fixture same execution query</Link>
    </>
  );
}

function renderWarmVisits(params: Record<string, unknown> | null = a.params) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const response = (row: typeof a, input: Record<string, unknown> | null) => ({
    ...row, params: input, status: 'failed', triggerType: 'manual', failureReason: 'script_error',
    createdAt: '2026-12-27T00:00:00.000Z',
  });
  let currentA = response(a, params);
  const currentB = response(b, b.params);
  vi.mocked(tasksApi.execution).mockImplementation(async (_taskId, execId) => (execId === a.id ? currentA : currentB) as never);
  vi.mocked(tasksApi.get).mockImplementation(async id => ({ id, currentVersion: 'v9', params: { region: 'task-default' } }) as never);
  vi.mocked(tasksApi.executions).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 } as never);
  vi.mocked(tasksApi.executionLogs).mockResolvedValue({ lines: [], hasMore: false } as never);
  trigger.mockResolvedValue({});
  for (const row of [currentA, currentB]) queryClient.setQueryData(queryKeys.executions.detail(row.taskId, row.id), row);
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[url(b), url(a)]} initialIndex={1}>
          <VisitNavigation />
          <Routes>
            <Route path="/tasks/:taskId/executions/:execId" element={<ExecutionDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </ConfigProvider>,
  );
  return async () => {
    currentA = response({ ...a, taskName: '暖缓存执行甲（已刷新）', taskVersion: 'v6' }, { region: 'updated-by-refetch' });
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: queryKeys.executions.detail(a.taskId, a.id) });
    });
    expect(queryClient.getQueryData(queryKeys.executions.detail(a.taskId, a.id))).toMatchObject(currentA);
    await waitFor(() => expect(screen.getAllByText(currentA.taskName).length).toBeGreaterThan(0));
  };
}

describe('暖路由重跑确认只作用于本次访问', () => {
  it('A 勾选原版本后 Back 到 B 关闭旧确认，B 必须重新打开且默认不勾选', async () => {
    renderWarmVisits();
    await openConfirmModal();
    fireEvent.click(pinnedBox());
    expect(pinnedBox().checked).toBe(true);
    expect(screen.getByText(/region = cn-north/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'fixture back' }));
    expect(visitLocation()).toBe(url(b));
    expect(retriggerDialog()).toBeNull();
    expect(trigger).not.toHaveBeenCalled();

    await openConfirmModal();
    expect(pinnedBox().checked).toBe(false);
    expect(screen.getByText(/region = eu-west/)).toBeTruthy();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(trigger).toHaveBeenCalledExactlyOnceWith(b.taskId, b.params));
    expect(visitLocation()).toBe(url(b));
  });

  it('同执行切 query 并后台刷新仍展示和提交打开时的参数及原版本', async () => {
    const refetch = renderWarmVisits();
    await openConfirmModal();
    fireEvent.click(pinnedBox());
    fireEvent.click(screen.getByRole('link', { name: 'fixture same execution query' }));
    expect(visitLocation()).toBe(`${url(a)}?tab=context`);
    await refetch();

    expect(pinnedBox().checked).toBe(true);
    const dialog = retriggerDialog()!;
    expect(within(dialog).getByText(/将执行原版本 v3 的快照/)).toBeTruthy();
    expect(within(dialog).getByText(/region = cn-north/)).toBeTruthy();
    expect(within(dialog).queryByText(/region = updated-by-refetch/)).toBeNull();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(trigger).toHaveBeenCalledExactlyOnceWith(a.taskId, a.params, 3));
    expect(visitLocation()).toBe(`${url(a)}?tab=context`);
  });

  it.each(['成功', '失败'])('在途 A→B→A：旧请求结算%s之前不得再开，且旧结果不反馈到当前访问', async (outcome) => {
    renderWarmVisits();
    let resolve!: (value: unknown) => void;
    let reject!: (reason: Error) => void;
    trigger.mockReturnValueOnce(new Promise((done, fail) => { resolve = done; reject = fail; }));
    await openConfirmModal();
    fireEvent.click(pinnedBox());
    fireEvent.click(confirmButton());
    expect(trigger).toHaveBeenCalledExactlyOnceWith(a.taskId, a.params, 3);

    fireEvent.click(screen.getByRole('link', { name: 'fixture execution B' }));
    expect(visitLocation()).toBe(url(b));
    const closedOnB = retriggerDialog() === null;
    fireEvent.click(screen.getByRole('link', { name: 'fixture execution A' }));
    const [open] = await screen.findAllByRole('button', { name: /重新触发/ });
    fireEvent.click(open);
    const blocked = retriggerDialog() === null;

    await act(async () => {
      if (outcome === '成功') resolve({});
      else reject(new Error('old request failed'));
    });
    expect(message.success).not.toHaveBeenCalled();
    expect(message.error).not.toHaveBeenCalled();
    expect(closedOnB).toBe(true);
    expect(blocked).toBe(true);
    expect(retriggerDialog()).toBeNull();
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(visitLocation()).toBe(url(a));

    await openConfirmModal();
    expect(pinnedBox().checked).toBe(false);
    fireEvent.click(confirmButton());
    await waitFor(() => expect(trigger).toHaveBeenNthCalledWith(2, a.taskId, a.params));
    expect(trigger).toHaveBeenCalledTimes(2);
  });

  it('同一批两次确认只提交一次，当前失败保留原版本和参数供重试', async () => {
    renderWarmVisits();
    let fail!: (reason: Error) => void;
    trigger.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    await openConfirmModal();
    fireEvent.click(pinnedBox());
    const ok = confirmButton();
    act(() => {
      ok.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      ok.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(trigger).toHaveBeenCalledExactlyOnceWith(a.taskId, a.params, 3);
    await act(async () => fail(new Error('current failure')));

    expect(message.error).toHaveBeenCalledWith('current failure');
    expect(retriggerDialog()).toBeTruthy();
    expect(pinnedBox().checked).toBe(true);
    expect(screen.getByText(/region = cn-north/)).toBeTruthy();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(trigger).toHaveBeenNthCalledWith(2, a.taskId, a.params, 3));
    expect(trigger).toHaveBeenCalledTimes(2);
    expect(visitLocation()).toBe(url(a));
  });

  it.each([
    ['null', null, undefined],
    ['明确的空对象', {}, {}],
  ] as const)('未钉定时 %s 参数逐参透传，不把空对象误作默认参数', async (_label, params, expected) => {
    renderWarmVisits(params);
    await openConfirmModal();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(trigger).toHaveBeenCalledExactlyOnceWith(a.taskId, expected));
    expect(visitLocation()).toBe(url(a));
  });
});
