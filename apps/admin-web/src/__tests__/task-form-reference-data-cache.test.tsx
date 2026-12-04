/**
 * R2（docs/archive/audits/2026-12-01-optimization/web-runtime-round2.md）回归：
 * 任务表单参照数据必须走 Query 缓存，而不是每次挂载/切语言都裸拉。
 *
 * ## 计数口径
 *
 * 本仓 HTTP 出口是 axios 实例（api/client.ts），不是浏览器 `fetch`；因此把
 * **`client.get` 这一层**换成计数替身——每次调用 = 一次真实网络请求（与
 * fetch mock 等价，比 mock 各 api 模块更贴近真实链路）。api 模块
 * （tasks/executors/applications/projects）全部保持**真实实现**：
 *   · `tasksApi.listAll` 的分页聚合、响应校验、tooManyPages 护栏都被真正执行；
 *   · URL / query 参数（`fields=id,name`、`page`、`pageSize`）由真实 api 层构造，
 *     测试只按 URL 路由应答——不存在「mock 掉了待测逻辑」的自证陷阱。
 *
 * 断言覆盖任务书 a–d + 降级语义：
 *  a) 首次挂载请求数 ≤6（50 任务时；逐路各 1 发）。注：本文件实测「改前」
 *     首次挂载 = 6/8/15/25（0/300/1000/2000 任务，见交付表）；审计文档的
 *     7–13 把「并发批次」当一发计，按 HTTP 请求应为 1 页 1 发。
 *  b) 二次挂载 0 发（同一 QueryClient = 同一 cache）；
 *  c) 仅切语言 0 发，且数据仍在（文案重译不需要重拉数据）；
 *  d) 1000 任务：真实 listAll 拉满 10 页（1+3+3+3），候选内容 1..1000 完整；
 *     >2000 任务：tooManyPages 抛错 → 任务候选空 + 单条 warn，其余 5 路不受影响。
 *
 * 反证（任务书 e，实测记录）：
 *   · 把 groups 一路改回裸 fetch（`useEffect` + `executorsApi.getGroups` + `t`
 *     依赖，即改前写法）→ b/c 立即红（各 1 发，断言 0 失败），a/d1/d2 仍绿；
 *   · 把整个 hook 回退到 HEAD 版（6 路裸 fetch）→ b/c 各 6 发红、a 恰好 6 发绿；
 *   恢复新实现后 5/5 全绿。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, act, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FormInstance } from 'antd';
import { useTaskFormReferenceData } from '../hooks/useTaskFormReferenceData';
import i18n from '../i18n';

const net = vi.hoisted(() => ({
  /** 每次 HTTP GET 记一条（api 名 + 页号），= 一次真实网络请求 */
  calls: [] as Array<{ api: string; page?: number }>,
  warnings: [] as string[],
}));

const fixtures = vi.hoisted(() => ({
  groups: ['g-alpha'] as string[],
  tags: ['gpu', 'edge'] as string[],
  /** 任务总数：决定真实 listAll 要拉几页（每页 100） */
  taskTotal: 50,
}));

vi.mock('../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    open: vi.fn(),
    destroy: vi.fn(),
    warning: (msg: string) => {
      net.warnings.push(msg);
    },
  },
}));

vi.mock('../api/client', () => {
  /** GET 路由：URL → 响应体；每次调用记一条 = 一次真实网络请求。 */
  const get = vi.fn(async (url: string, config?: { params?: { page?: number; pageSize?: number } }) => {
    if (url === '/executors/groups') {
      net.calls.push({ api: 'groups' });
      return fixtures.groups;
    }
    if (url === '/executors/tags') {
      net.calls.push({ api: 'tags' });
      return fixtures.tags;
    }
    if (url === '/executors') {
      net.calls.push({ api: 'executors' });
      return [{ id: 'e-1', appName: 'node-a', address: '10.0.0.1:3001', status: 'online' }];
    }
    if (url === '/applications') {
      net.calls.push({ api: 'applications' });
      return [
        {
          id: 'a-1',
          name: 'App One',
          runtime: 'python',
          version: '1.0.0',
          description: '',
          status: 'active',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ];
    }
    if (url === '/projects') {
      net.calls.push({ api: 'projects' });
      return [{ id: 'p-1', name: 'Alpha' }];
    }
    if (url === '/tasks') {
      const page = config?.params?.page ?? 1;
      const pageSize =
        (config?.params as { pageSize?: number } | undefined)?.pageSize ?? 100;
      net.calls.push({ api: 'tasks', page });
      const total = fixtures.taskTotal;
      const start = (page - 1) * pageSize;
      const count = Math.max(0, Math.min(pageSize, total - start));
      return {
        items: Array.from({ length: count }, (_, i) => ({
          id: `t-${start + i + 1}`,
          name: `任务 ${start + i + 1}`,
        })),
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      };
    }
    throw new Error(`unexpected GET ${url}`);
  });
  return {
    client: {
      get,
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

/** 与生产 createQueryClient() 同口径：staleTime 30s / retry false / 不聚焦重取。 */
function makeClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, retry: false, refetchOnWindowFocus: false },
    },
  });
}

/** 稳定引用：TaskFormPage 的 form 来自 antd Form.useForm()，跨渲染恒等——
 *  这里若用内联 `{}`，会把「依赖 form 的旧实现」逼成每渲染重跑，基线不可比。 */
const TEST_FORM = {} as FormInstance;

function Harness() {
  const data = useTaskFormReferenceData({ form: TEST_FORM });
  return (
    <div>
      <span data-testid="groups">{data.groups.join(',')}</span>
      <span data-testid="tags">{data.allTags.join(',')}</span>
      <span data-testid="executors">{data.executors.map((e) => e.appName).join(',')}</span>
      <span data-testid="apps">{data.apps.map((a) => a.name).join(',')}</span>
      <span data-testid="apps-loading">{String(data.appsLoading)}</span>
      <span data-testid="projects">{data.projectOptions.map((p) => p.label).join(',')}</span>
      <span data-testid="task-count">{String(data.taskOptions.length)}</span>
      <span data-testid="task-first">{data.taskOptions[0]?.name ?? ''}</span>
      <span data-testid="task-last">{data.taskOptions[data.taskOptions.length - 1]?.name ?? ''}</span>
    </div>
  );
}

function renderHookHarness(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
}

function callsOf(api: string) {
  return net.calls.filter((c) => c.api === api);
}

beforeEach(async () => {
  net.calls.length = 0;
  net.warnings.length = 0;
  fixtures.groups = ['g-alpha'];
  fixtures.tags = ['gpu', 'edge'];
  fixtures.taskTotal = 50;
  await i18n.changeLanguage('zh');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('R2 任务表单参照数据：Query 缓存命中', () => {
  it('a) 首次挂载总请求 ≤6（改前 7–13），且 5 路参照 + 1 路任务各 1 发', async () => {
    const client = makeClient();
    renderHookHarness(client);

    // 50 任务 = 1 页；等参照数据全部落地
    await waitFor(() => expect(screen.getByTestId('task-count').textContent).toBe('50'));
    expect(screen.getByTestId('groups').textContent).toBe('g-alpha');
    expect(screen.getByTestId('tags').textContent).toBe('gpu,edge');
    expect(screen.getByTestId('executors').textContent).toBe('node-a');
    expect(screen.getByTestId('apps').textContent).toBe('App One');
    expect(screen.getByTestId('projects').textContent).toBe('Alpha');
    expect(screen.getByTestId('apps-loading').textContent).toBe('false');

    expect(net.calls.length).toBeLessThanOrEqual(6);
    expect(net.calls.length).toBe(6);
    expect(callsOf('groups')).toHaveLength(1);
    expect(callsOf('tags')).toHaveLength(1);
    expect(callsOf('executors')).toHaveLength(1);
    expect(callsOf('applications')).toHaveLength(1);
    expect(callsOf('projects')).toHaveLength(1);
    expect(callsOf('tasks')).toHaveLength(1);
    expect(callsOf('tasks')[0].page).toBe(1);
  });

  it('b) 二次挂载 0 发（同一 cache，含 groups/tags/tasks 的 staleTime 命中）', async () => {
    const client = makeClient();
    const first = renderHookHarness(client);
    await waitFor(() => expect(screen.getByTestId('task-count').textContent).toBe('50'));
    expect(net.calls.length).toBe(6);

    first.unmount();
    net.calls.length = 0;

    renderHookHarness(client);
    // 数据立即来自缓存（同步渲染即 50），并保持 0 新增
    await waitFor(() => expect(screen.getByTestId('task-count').textContent).toBe('50'));
    expect(screen.getByTestId('groups').textContent).toBe('g-alpha');
    expect(net.calls.length).toBe(0);
  });

  it('c) 仅切语言 0 发（t 不在任何 effect 依赖里），数据保持不变', async () => {
    const client = makeClient();
    renderHookHarness(client);
    await waitFor(() => expect(screen.getByTestId('task-count').textContent).toBe('50'));

    net.calls.length = 0;
    await act(async () => {
      await i18n.changeLanguage('en');
    });

    // 文案可随语言重译（组件层 t()），但参照数据不重拉
    await waitFor(() => expect(screen.getByTestId('task-count').textContent).toBe('50'));
    expect(screen.getByTestId('groups').textContent).toBe('g-alpha');
    expect(screen.getByTestId('projects').textContent).toBe('Alpha');
    expect(net.calls.length).toBe(0);

    await act(async () => {
      await i18n.changeLanguage('zh');
    });
  });

  it('d1) 1000 任务：真实 listAll 拉满 10 页（1+3+3+3），候选内容 1..1000 完整', async () => {
    fixtures.taskTotal = 1000;
    const client = makeClient();
    renderHookHarness(client);

    await waitFor(() => expect(screen.getByTestId('task-count').textContent).toBe('1000'), {
      timeout: 10_000,
    });
    const taskCalls = callsOf('tasks');
    expect(taskCalls.map((c) => c.page)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // 5 路参照 + 10 页任务 = 15 发（次次进表单改前同为 15，但二次进入本文件 b 已覆盖 0 发）
    expect(net.calls.length).toBe(15);
    expect(screen.getByTestId('task-first').textContent).toBe('任务 1');
    expect(screen.getByTestId('task-last').textContent).toBe('任务 1000');
  });

  it('d2) >2000 任务：tooManyPages 降级不变（任务候选空 + 单条 warn，其余 5 路正常）', async () => {
    fixtures.taskTotal = 2100;
    const client = makeClient();
    renderHookHarness(client);

    await waitFor(() => expect(net.warnings.length).toBeGreaterThan(0));
    // 只有 tasks 一路 warn；文案仍是既有的「上游依赖暂不可选」
    expect(net.warnings).toEqual(['获取任务列表失败，上游依赖暂不可选']);
    expect(screen.getByTestId('task-count').textContent).toBe('0');
    // 只发第 1 页就触发上限（21 页 > 20），不会继续放大请求
    expect(callsOf('tasks').length).toBe(1);
    // 其余 5 路照常可用（失败互不阻塞）
    expect(screen.getByTestId('groups').textContent).toBe('g-alpha');
    expect(screen.getByTestId('tags').textContent).toBe('gpu,edge');
    expect(screen.getByTestId('apps').textContent).toBe('App One');
    expect(screen.getByTestId('projects').textContent).toBe('Alpha');
    expect(screen.getByTestId('executors').textContent).toBe('node-a');
  });
});
