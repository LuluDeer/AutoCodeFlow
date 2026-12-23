/**
 * Round 13 · task-52（方向 1：跨页 stale cache）确定性回归。
 *
 * ## 缺陷（修复前）
 *
 * 项目**写面**在 `ProjectsPage`（改名/改描述/删项目/增删成员），而**读面**有两个：
 *   · 列表：`queryKeys.projects.list`（写后失效 ✅）
 *   · 详情：`ProjectDetailPage` 的 `queryKeys.projects.detail(id)` +
 *     `queryKeys.projects.summary(id)`（写后**从不失效** ❌）
 *
 * TanStack 的失效是**纯前缀匹配**：`['projects','list']` 与 `['projects','detail',id]`
 * 第二段就不同 ⇒ 兄弟，不是父子。于是「列表里改名 → 进详情页」这条最普通的路径上，
 * 详情页读到的是**写前快照**：全局 `staleTime: 30_000` + `refetchOnWindowFocus: false`
 * （api/queryClient.ts），且 `ProjectDetailPage` 自己没有轮询 ⇒ 30s 内重新挂载**不重取**，
 * 标题/描述/成员数停在旧值，**没有任何报错**。同型缺陷本仓已踩过两次（D-24 的
 * `projects.myRoles`、NETOPT-F 的 `projects.all`），但当时的修法只补了 myRoles，
 * detail/summary 这对键漏掉了。
 *
 * ## 判据（运行时，不是源码文本）
 *
 * 用**真实 QueryClient**：先 `prefetchQuery` 把 detail/summary 注册进缓存（模拟
 * 「用户刚看过详情页」），再在列表页执行一次改名保存，然后断言这两个缓存条目
 * 真的被标记 stale（`isInvalidated === true`）。修复前为 false ⇒ 红。
 *
 * 第二条用例钉住「消费者确实是这两个键」——否则即使失效对了，也可能是失效了
 * 一个没人读的键（R138-A1 的静默空操作）。
 *
 * 反证（见汇报）：把 `invalidateList` 里新增的两行删掉 ⇒ 第一条立刻红。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Modal } from 'antd';
import ProjectsPage from '../pages/ProjectsPage';
import ProjectDetailPage from '../pages/ProjectDetailPage';
import { projectsApi, type ProjectViewRow } from '../api/projects';
import { queryKeys } from '../api/queries';

const authState: { user: { id: number; role?: string } | null } = { user: null };
vi.mock('../store/auth', () => ({
  isAdminUser: (u: { role?: string } | null | undefined) => u?.role === 'admin',
  useAuthStore: (sel: (s: unknown) => unknown) => sel(authState),
}));

vi.mock('../api/projects', () => ({
  projectsApi: {
    list: vi.fn(),
    listPaged: vi.fn(),
    getMembers: vi.fn(),
    addMember: vi.fn(),
    updateMember: vi.fn(),
    removeMember: vi.fn(),
    listMyRoles: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    removalImpact: vi.fn(),
    getOne: vi.fn(),
    summary: vi.fn(),
  },
}));
vi.mock('../api/users', () => ({ usersApi: { list: vi.fn(), listAll: vi.fn() } }));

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

const PROJECT_ID = 'aaaa0000-0000-4000-8000-000000000002';

const row = (overrides: Partial<ProjectViewRow> = {}): ProjectViewRow => ({
  id: PROJECT_ID,
  name: 'Alpha',
  description: '演示项目',
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
  myRole: 'editor',
  ...overrides,
});

const page = (rows: ProjectViewRow[]) => ({
  list: rows,
  items: rows,
  total: rows.length,
  page: 1,
  pageSize: 20,
  totalPages: 1,
});

function newClient(): QueryClient {
  // 与生产同口径：staleTime 30s、关闭窗口聚焦重取（这正是"不重取"的成因）。
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false },
    },
  });
}

/** 模拟「用户已经打开过详情页」：把两个详情键真实注册进缓存。 */
async function seedDetailCaches(qc: QueryClient) {
  await qc.prefetchQuery({
    queryKey: queryKeys.projects.detail(PROJECT_ID),
    queryFn: () => ({ id: PROJECT_ID, name: 'Alpha', description: '演示项目' }),
  });
  await qc.prefetchQuery({
    queryKey: queryKeys.projects.summary(PROJECT_ID),
    queryFn: () => ({ projectId: PROJECT_ID, projectName: 'Alpha', memberCount: 3 }),
  });
}

const modalOkBtn = (): HTMLButtonElement =>
  Array.from(document.body.querySelectorAll('.ant-modal-footer button')).pop() as HTMLButtonElement;

beforeEach(() => {
  authState.user = { id: 1, role: 'admin' };
  vi.mocked(projectsApi.listPaged).mockReset().mockResolvedValue(page([row()]));
  vi.mocked(projectsApi.update).mockReset().mockResolvedValue({} as never);
  vi.mocked(projectsApi.removeMember).mockReset().mockResolvedValue(undefined as never);
  vi.mocked(projectsApi.getMembers).mockReset().mockResolvedValue([]);
  vi.mocked(projectsApi.listMyRoles).mockReset().mockResolvedValue({
    userId: 1,
    isAdmin: true,
    memberships: [],
  });
});

afterEach(() => {
  // 顺序与 projects-page.test.tsx 同款：先让 React 卸载，再清命令式 holder。
  // 反过来会撞 `NotFoundError: The node to be removed is not a child of this node`
  // （React 卸载时去摘一个已被手工摘掉的节点）。
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('Round13-A：项目写后必须失效详情/统计键（跨页 stale cache）', () => {
  it('列表里改名保存后，projects.detail(id) 与 projects.summary(id) 都被标记 stale', async () => {
    const qc = newClient();
    await seedDetailCaches(qc);
    // 前置：写入缓存但尚未失效
    expect(qc.getQueryState(queryKeys.projects.detail(PROJECT_ID))?.isInvalidated).toBe(false);
    expect(qc.getQueryState(queryKeys.projects.summary(PROJECT_ID))?.isInvalidated).toBe(false);

    render(
      <MemoryRouter initialEntries={['/projects']}>
        <QueryClientProvider client={qc}>
          <ProjectsPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    fireEvent.click((await screen.findAllByRole('button', { name: /编辑/ }))[0]);
    const nameInput = (await screen.findByPlaceholderText('例如：数据平台组')) as HTMLInputElement;
    await waitFor(() => expect(nameInput.value).toBe('Alpha'));
    fireEvent.change(nameInput, { target: { value: 'Alpha 改名' } });
    fireEvent.click(modalOkBtn());

    await waitFor(() => expect(projectsApi.update).toHaveBeenCalledTimes(1));

    // 修复前：列表键被失效，详情/统计键仍是 fresh ⇒ 详情页 30s 内显示旧名字/旧成员数。
    await waitFor(() =>
      expect(
        qc.getQueryState(queryKeys.projects.detail(PROJECT_ID))?.isInvalidated,
        'projects.detail(id) 未失效：从列表改名后进详情页仍显示旧标题（30s staleTime 内不重取）',
      ).toBe(true),
    );
    expect(
      qc.getQueryState(queryKeys.projects.summary(PROJECT_ID))?.isInvalidated,
      'projects.summary(id) 未失效：成员/任务计数停在写前快照',
    ).toBe(true);
  });

  it('成员变更后 summary(id) 也必须失效（memberCount 是 summary 的字段）', async () => {
    const qc = newClient();
    await seedDetailCaches(qc);
    vi.mocked(projectsApi.getMembers).mockResolvedValue([
      {
        id: 'm1',
        projectId: PROJECT_ID,
        userId: 7,
        role: 'editor',
        createdAt: '2026-09-02T00:00:00.000Z',
      },
    ] as never);

    render(
      <MemoryRouter initialEntries={['/projects']}>
        <QueryClientProvider client={qc}>
          <ProjectsPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    fireEvent.click((await screen.findAllByRole('button', { name: /成员/ }))[0]);
    await screen.findByText('#7');
    fireEvent.click(await screen.findByRole('button', { name: /移除/ }));
    // R32：移除先弹 Popconfirm；确认键是气泡按钮容器里最后一个（文案「移除」）。
    const ok = await waitFor(() => {
      const btns = document.querySelectorAll('.ant-popconfirm-buttons button');
      expect(btns.length).toBeGreaterThan(0);
      return btns[btns.length - 1] as HTMLButtonElement;
    });
    fireEvent.click(ok);
    await waitFor(() => expect(projectsApi.removeMember).toHaveBeenCalledTimes(1));

    await waitFor(() =>
      expect(
        qc.getQueryState(queryKeys.projects.summary(PROJECT_ID))?.isInvalidated,
        'projects.summary(id) 未失效：详情页「成员数」停在移除前',
      ).toBe(true),
    );
  });

  it('详情页消费者确实读的是被失效的这两个键（防"失效了没人读的键"）', async () => {
    const qc = newClient();
    vi.mocked(projectsApi.getOne).mockResolvedValue({
      id: PROJECT_ID,
      name: 'Alpha',
      description: '演示项目',
      createdAt: '',
      updatedAt: '',
    } as never);
    vi.mocked(projectsApi.summary).mockResolvedValue({
      projectId: PROJECT_ID,
      projectName: 'Alpha',
      taskCount: 0,
      applicationCount: 0,
      memberCount: 0,
      executionsLast7d: 0,
      failedExecutionsLast7d: 0,
      timeoutExecutionsLast7d: 0,
      failureRate: null,
      recentFailures: [],
      recentExecutions: [],
    } as never);

    render(
      <MemoryRouter initialEntries={[`/projects/${PROJECT_ID}`]}>
        <QueryClientProvider client={qc}>
          <Routes>
            <Route path="/projects/:id" element={<ProjectDetailPage />} />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await screen.findByText('Alpha');

    const keys = qc.getQueryCache().getAll().map((q) => q.queryKey);
    expect(keys).toContainEqual(queryKeys.projects.detail(PROJECT_ID));
    expect(keys).toContainEqual(queryKeys.projects.summary(PROJECT_ID));
  });
});
