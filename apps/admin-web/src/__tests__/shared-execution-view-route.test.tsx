import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../api/client';
import { tasksApi, type TaskExecution } from '../api/tasks';
import type { ListSavedViewsResponse, SavedFilterViewDto } from '../components/views/savedViewsTypes';
import SharedExecutionViewRoute from '../pages/executions/SharedExecutionViewRoute';
import { parseSharedExecutionViewLink, resolveSharedExecutionViewLink } from '../pages/executions/sharedExecutionViewLink';

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, client: { ...actual.client, get: vi.fn() } };
});
vi.mock('../api/tasks', () => ({ tasksApi: { allExecutions: vi.fn(), killExecution: vi.fn() } }));
vi.mock('../hooks/useExecutionsStream', () => ({ useExecutionsStream: () => 'live' }));
vi.mock('../hooks/useExecutorNames', () => ({ useExecutorNames: () => ({ nameOf: () => null }) }));

const PROJECT = '5245708e-f2ef-4b5e-bd9f-11038fc28d93';
const OTHER_PROJECT = '76eb0bba-fa96-4e81-ae99-2b1da75e90e6';
const VIEW = '38775a74-7b61-4692-aeb4-1a78cc79978f';
const OTHER_VIEW = '62d9d789-734c-4ff1-807f-75d6ad5c193a';
const START = '2026-10-31T00:00:00.000Z';
const END = '2026-11-30T05:30:00.000Z';
const DRAFT = { q: '交班 & 结算', status: 'failed,timeout', executor: 'worker-a:9001', runtime: 'python', triggerType: 'cron',
  startTime: START, endTime: END, page: 8, pageSize: 25 };
const options = { surface: 'executions', scope: 'team', projectId: PROJECT };
const get = vi.mocked(client.get);
const all = vi.mocked(tasksApi.allExecutions);
const isResolverRequest = (url: string, config: Parameters<typeof client.get>[1]) => {
  const params: unknown = config?.params;
  return url === '/saved-views' && typeof params === 'object' && params !== null &&
    'scope' in params && params.scope === 'team';
};
const savedCalls = () => get.mock.calls.filter(([url]) => url === '/saved-views');
const resolverCalls = () => get.mock.calls.filter(([url, config]) => isResolverRequest(url, config));
const pathFor = (id = VIEW) => `/executions?project=${PROJECT}&savedView=${id}`;

function view(overrides: Partial<SavedFilterViewDto> = {}): SavedFilterViewDto {
  return {
    id: VIEW, projectId: PROJECT, scope: 'team', surface: 'executions', ownerUserId: 11,
    name: '预置交班视图', icon: null, filtersJson: DRAFT, sortJson: null,
    pinned: true, sortOrder: 0, createdAt: START, updatedAt: END, ...overrides,
  };
}

function list(...items: SavedFilterViewDto[]): ListSavedViewsResponse {
  return { items, total: items.length };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function responseError(status: number) {
  return Object.assign(new AxiosError(`fixture HTTP ${status}`, 'ERR_BAD_RESPONSE'), { response: { status } });
}

function NavigationProbe() {
  const url = useLocation();
  const action = useNavigationType();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="route-url">{url.pathname}{url.search}</output>
      <output data-testid="route-action">{action}</output>
      <button type="button" onClick={() => navigate(pathFor(OTHER_VIEW))}>open B</button>
      <button type="button" onClick={() => navigate('/outside')}>leave</button>
      <button type="button" onClick={() => navigate(-1)}>back</button>
    </>
  );
}

const clients = new Set<QueryClient>();
function renderRoute(url = pathFor()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  clients.add(client);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/outside', url]} initialIndex={1}>
        <NavigationProbe />
        <Routes>
          <Route path="/executions" element={<SharedExecutionViewRoute />} />
          <Route path="/outside" element={<p>outside</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const routeUrl = () => screen.getByTestId('route-url').textContent ?? '';
const routeQuery = () => new URL(routeUrl(), 'https://example.invalid').searchParams;

beforeEach(() => {
  get.mockReset().mockResolvedValue(list());
  all.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
});

afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.clear();
});

describe('项目团队执行视图入口（真实路由与执行页，API 替身）', () => {
  it('挂起时不查询执行列表；授权后 replace 且首次请求即使用保存视图的筛选', async () => {
    const pending = deferred<ListSavedViewsResponse>();
    get.mockImplementation((url, config) => isResolverRequest(url, config) ? pending.promise : Promise.resolve(list()));
    const execution: TaskExecution = { id: 'exec-1', taskId: 'task-1', taskName: '唯一交班命中', status: 'failed', triggerType: 'cron', createdAt: START };
    all.mockResolvedValue({ items: [execution], total: 1, page: 1, pageSize: 25 });
    renderRoute(`${pathFor()}&q=old&executor=old&status=success&cursor=opaque&page=99&from=old&x=untrusted`);

    await screen.findByTestId('shared-execution-view-loading');
    expect(resolverCalls()).toHaveLength(1);
    expect(resolverCalls()[0]).toEqual(['/saved-views', { params: options, signal: expect.any(AbortSignal), skipGlobalToast: true }]);
    expect(all).not.toHaveBeenCalled();
    expect(screen.queryByTestId('executions-panel')).toBeNull();

    await act(async () => pending.resolve(list(view({ id: OTHER_VIEW }), view())));
    await screen.findByText(execution.taskName);
    const expected = { page: 1, pageSize: 25, projectId: PROJECT, taskName: DRAFT.q, status: DRAFT.status,
      executorAddress: DRAFT.executor, runtime: DRAFT.runtime, triggerType: DRAFT.triggerType, startTime: START, endTime: END };
    expect(all.mock.calls[0]?.[0]).toEqual(expected);
    expect(all.mock.calls.every(([params]) => params?.projectId === PROJECT && params.taskName === DRAFT.q && !('cursor' in params))).toBe(true);
    expect(screen.getByTestId('route-action').textContent).toBe('REPLACE');
    expect(Object.fromEntries(routeQuery())).toEqual({ project: PROJECT, q: DRAFT.q, status: DRAFT.status, executor: DRAFT.executor,
      runtime: DRAFT.runtime, triggerType: DRAFT.triggerType, startTime: START, endTime: END, pageSize: '25' });

    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    await screen.findByText('outside');
    expect(resolverCalls()).toHaveLength(1);
  });

  it.each([
    ['空响应', list()],
    ['错误 ID', list(view({ id: OTHER_VIEW }))],
    ['私有视图', list(view({ scope: 'private' }))],
    ['错误项目', list(view({ projectId: OTHER_PROJECT }))],
    ['错误列表面', list(view({ surface: 'tasks' }))],
    ['坏筛选', list(view({ filtersJson: { ...DRAFT, status: 'failed,unknown' } }))],
  ])('%s 不应用，且不请求执行列表', async (_label, response) => {
    get.mockResolvedValueOnce(response);
    renderRoute();
    await screen.findByTestId('shared-execution-view-unavailable');
    expect(savedCalls()).toHaveLength(1);
    expect(all).not.toHaveBeenCalled();
    expect(screen.queryByText('预置交班视图')).toBeNull();
    expect(routeQuery().get('savedView')).toBe(VIEW);
  });

  it.each([403, 404])('HTTP %s 使用不可用反馈，不扩宽为执行列表', async (status) => {
    get.mockRejectedValueOnce(responseError(status));
    renderRoute();
    await screen.findByTestId('shared-execution-view-unavailable');
    expect(screen.queryByTestId('shared-execution-view-retry')).toBeNull();
    expect(all).not.toHaveBeenCalled();
  });

  it('5xx 可重试；仍失败时显式退出才打开普通列表', async () => {
    get.mockRejectedValue(responseError(503));
    renderRoute();
    await screen.findByTestId('shared-execution-view-retryable');
    expect(all).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('shared-execution-view-retry'));
    await waitFor(() => expect(resolverCalls()).toHaveLength(2));
    await screen.findByTestId('shared-execution-view-retryable');
    expect(all).not.toHaveBeenCalled();

    get.mockResolvedValue(list());
    fireEvent.click(screen.getByTestId('shared-execution-view-exit'));
    await waitFor(() => expect(all).toHaveBeenCalledTimes(1));
    expect(routeUrl()).toBe('/executions');
    expect(screen.getByTestId('route-action').textContent).toBe('REPLACE');
  });

  it('普通执行入口保留深链，不发专门的共享视图查询', async () => {
    renderRoute('/executions?status=failed');
    await waitFor(() => expect(all).toHaveBeenCalledTimes(1));
    expect(all.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ status: 'failed' }));
    expect(resolverCalls()).toHaveLength(0);
  });

  it('坏入口不发任何保存视图或执行列表查询', async () => {
    renderRoute(`${pathFor()}&project=${OTHER_PROJECT}`);
    await screen.findByTestId('shared-execution-view-unavailable');
    expect(savedCalls()).toHaveLength(0);
    expect(all).not.toHaveBeenCalled();
  });

  it.each(['B', '离开'])('A 解析中切换到 %s 会中止 A；迟到的 A 不替换路由', async (destination) => {
    const lateA = deferred<ListSavedViewsResponse>();
    const pendingB = deferred<ListSavedViewsResponse>();
    let requests = 0;
    get.mockImplementation((url, config) => {
      if (!isResolverRequest(url, config)) return Promise.resolve(list());
      return (++requests === 1 ? lateA : pendingB).promise;
    });
    renderRoute();
    await screen.findByTestId('shared-execution-view-loading');
    const firstSignal = resolverCalls()[0]?.[1]?.signal;
    expect(firstSignal?.aborted).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: destination === 'B' ? 'open B' : 'leave' }));
    await waitFor(() => expect(firstSignal?.aborted).toBe(true));

    if (destination === 'B') {
      await waitFor(() => expect(resolverCalls()).toHaveLength(2));
      expect(resolverCalls()[1]?.[1]?.signal?.aborted).toBe(false);
      await act(async () => pendingB.resolve(list(view({ id: OTHER_VIEW, filtersJson: { ...DRAFT, q: '筛选 B' } }))));
      await waitFor(() => expect(all.mock.calls[0]?.[0]?.taskName).toBe('筛选 B'));
    } else {
      await screen.findByText('outside');
    }

    const before = routeUrl();
    await act(async () => lateA.resolve(list(view())));
    expect(routeUrl()).toBe(before);
    expect(all.mock.calls.map(([params]) => params?.taskName)).toEqual(destination === 'B' ? ['筛选 B'] : []);
  });
});

describe('共享执行视图链接 codec', () => {
  const link = parseSharedExecutionViewLink(new URL(pathFor(), 'https://example.invalid').searchParams);
  const resolve = (filtersJson: Record<string, unknown>) => {
    if (link.kind !== 'shared') throw new Error('fixture link unexpectedly invalid');
    return resolveSharedExecutionViewLink(link, list(view({ filtersJson })));
  };

  it('仅输出保存视图的允许字段、有效日期范围和分页大小', () => {
    const target = resolve({ ...DRAFT, cursor: 'foreign-token', unrelated: 'do not forward' });
    expect(target).toBeTruthy();
    const query = new URL(target!, 'https://example.invalid').searchParams;
    expect(Object.fromEntries(query)).toEqual({ project: PROJECT, q: DRAFT.q, status: DRAFT.status, executor: DRAFT.executor,
      runtime: DRAFT.runtime, triggerType: DRAFT.triggerType, startTime: START, endTime: END, page: '1', pageSize: '25' });
  });

  it.each([
    { status: 'failed,invalid' }, { runtime: 'ruby' }, { triggerType: 'invalid' },
    { page: 0 }, { pageSize: 101 }, { pageSize: '25' },
    { startTime: 'bad date' }, { startTime: undefined }, { startTime: END, endTime: START },
    { startTime: '2026-02-30T00:00:00.000Z' },
  ])('不把坏筛选 %j 静默省略', (invalid) => {
    expect(resolve({ ...DRAFT, ...invalid })).toBeNull();
  });
});
