/**
 * R32 · 项目成员抽屉治理（MembersDrawer）：
 *   · 移除成员走 Popconfirm 二次确认：取消不调用；确认才 DELETE；ok 键 danger。
 *   · 移除/改角色逐行同步锁 + busy 态防连点；失败 toast 可见且可重试。
 *   · 后端 409 PROJECT_LAST_ADMIN 经 getErrMsg → err.PROJECT_LAST_ADMIN 本地化文案。
 *   · 行内 Select 改角色走 PATCH updateMember(projectId, userId, role)，成功后失效缓存。
 *   · 当前登录用户自己的行显示「这是你自己」，移除确认文案明确自身。
 *
 * 失败语义（antd Popconfirm ActionButton）：onConfirm 返回 Promise；本实现 catch 掉
 * 已在 onError 里 toast 过的 rejection，故气泡按 antd 行为关闭、toast 可见、再点可重试。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import ProjectsPage from '../pages/ProjectsPage';
import { projectsApi, type ProjectMemberRow, type ProjectViewRow } from '../api/projects';
import { usersApi } from '../api/users';

const authState: { user: { id: number; role?: string; username?: string } | null } = { user: null };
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

const PROJECT_ID = 'aaaa0000-0000-4000-8000-000000000002';

const projectRow = (): ProjectViewRow => ({
  id: PROJECT_ID,
  name: 'Alpha',
  description: '演示项目',
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
  myRole: 'editor',
});

const member = (overrides: Partial<ProjectMemberRow> = {}): ProjectMemberRow => ({
  id: 'm1',
  projectId: PROJECT_ID,
  userId: 7,
  role: 'editor',
  createdAt: '2026-09-02T00:00:00.000Z',
  username: 'alice',
  email: 'a@x',
  userActive: true,
  ...overrides,
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const norm = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, '');

/** 移除确认气泡的确认/取消键（antd 两个汉字按钮会在文字间插空格，按 class 定位）。 */
const popButtons = (): HTMLButtonElement[] =>
  Array.from(document.querySelectorAll('[data-danger-popconfirm] .ant-popconfirm-buttons button')) as HTMLButtonElement[];
const popOk = (): HTMLButtonElement => {
  const btns = popButtons();
  expect(btns.length).toBe(2);
  return btns[1];
};
const popCancel = (): HTMLButtonElement => {
  const btns = popButtons();
  expect(btns.length).toBe(2);
  return btns[0];
};
/** 关闭后的气泡会留 DOM（jsdom 动画不结束）→ 用 class 过滤出仍活跃的那只。 */
const activePopconfirm = (): Element | null =>
  Array.from(document.querySelectorAll('[data-danger-popconfirm] .ant-popconfirm')).find(
    (el) => !/leave|hidden/.test(el.className),
  ) ?? null;

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderPage() {
  const qc = newClient();
  render(
    <MemoryRouter initialEntries={['/projects']}>
      <QueryClientProvider client={qc}>
        <ProjectsPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return qc;
}

async function openDrawer() {
  const memberButtons = await screen.findAllByRole('button', { name: /成员/ });
  fireEvent.click(memberButtons[0]);
  await screen.findByText('alice');
}

/** 点击行内「移除」按钮（开确认气泡），返回气泡内确认键。 */
async function openRemoveConfirm(): Promise<HTMLButtonElement> {
  const removeBtn = await waitFor(() => {
    const btns = Array.from(document.querySelectorAll('.ant-table button')).filter(
      (b) => norm(b.textContent) === '移除',
    );
    expect(btns.length).toBe(1);
    return btns[0] as HTMLButtonElement;
  });
  await act(async () => { fireEvent.click(removeBtn); });
  await waitFor(() => expect(activePopconfirm()).not.toBeNull());
  return popOk();
}

/** 打开角色 Select（aria-label 定位 combobox）并选一个角色。 */
async function selectRole(name: string, optionText: string) {
  const combo = screen.getByRole('combobox', { name });
  fireEvent.mouseDown(combo);
  const option = await screen.findByText(optionText, { selector: '.ant-select-item-option-content' });
  fireEvent.click(option);
}

beforeEach(() => {
  authState.user = { id: 1, role: 'admin' };
  vi.mocked(projectsApi.listPaged).mockReset().mockResolvedValue({
    list: [projectRow()],
    items: [projectRow()],
    total: 1,
    page: 1,
    pageSize: 20,
    totalPages: 1,
  });
  vi.mocked(projectsApi.getMembers).mockReset().mockResolvedValue([member()]);
  vi.mocked(usersApi.listAll).mockReset().mockResolvedValue([
    { id: 7, username: 'alice', email: 'a@x', role: 'user', createdAt: '', updatedAt: '' },
    { id: 8, username: 'bob', email: 'b@x', role: 'user', createdAt: '', updatedAt: '' },
  ]);
  vi.mocked(projectsApi.removeMember).mockReset().mockResolvedValue({ deleted: true });
  vi.mocked(projectsApi.updateMember).mockReset().mockResolvedValue(member({ role: 'admin' }));
  vi.mocked(projectsApi.addMember).mockReset();
  vi.mocked(projectsApi.listMyRoles).mockReset().mockResolvedValue({ userId: 1, isAdmin: true, memberships: [] });
});

afterEach(() => {
  cleanup();
  document.querySelectorAll('[data-danger-popconfirm], .ant-popconfirm, .ant-popover, .ant-select-dropdown, .ant-message').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('R32 MembersDrawer 移除二次确认', () => {
  it('点行内「移除」只弹确认（含成员名），取消不调用 removeMember', async () => {
    renderPage();
    await openDrawer();
    const ok = await openRemoveConfirm();

    // 确认文案包含成员名；确认键 danger。
    const pop = document.querySelector('.ant-popconfirm') as HTMLElement;
    expect(pop.textContent).toContain('alice');
    expect(ok.className).toContain('ant-btn-dangerous');
    expect(projectsApi.removeMember).not.toHaveBeenCalled();

    fireEvent.click(popCancel());
    await waitFor(() => expect(activePopconfirm()).toBeNull());
    expect(projectsApi.removeMember).not.toHaveBeenCalled();
  });

  it('确认后才调用 removeMember(projectId, userId)，成功后失效成员缓存并 toast', async () => {
    const qc = renderPage();
    await openDrawer();
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    const ok = await openRemoveConfirm();
    fireEvent.click(ok);

    await waitFor(() =>
      expect(projectsApi.removeMember).toHaveBeenCalledWith(PROJECT_ID, 7),
    );
    expect(projectsApi.removeMember).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ['projects', 'members', PROJECT_ID] }),
      ),
    );
    expect((await screen.findAllByText('成员已移除')).length).toBeGreaterThan(0);
  });

  it('busy 防重：挂起期间确认键 loading 且同一行按钮 disabled，重复确认只调用一次', async () => {
    const pending = deferred<{ deleted: boolean }>();
    vi.mocked(projectsApi.removeMember).mockReset().mockReturnValue(pending.promise);
    renderPage();
    await openDrawer();
    const ok = await openRemoveConfirm();

    fireEvent.click(ok);
    await waitFor(() => expect(projectsApi.removeMember).toHaveBeenCalledTimes(1));

    // 统一 dangerPopconfirm：确认即单次 settle 并关闭弹窗；在途防重由行内按钮 loading/disabled 承担。
    await waitFor(() => expect(activePopconfirm()).toBeNull());
    const rowBtn = Array.from(document.querySelectorAll('.ant-table button')).find(
      (b) => norm(b.textContent) === '移除',
    ) as HTMLButtonElement;
    expect(rowBtn.className).toContain('ant-btn-loading');
    expect(rowBtn.disabled).toBe(true);

    // 同帧再点行内移除按钮也不得再发请求（busy 锁 + disabled）。
    fireEvent.click(rowBtn);
    fireEvent.click(rowBtn);
    expect(projectsApi.removeMember).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ deleted: true });
    });
    await waitFor(() => expect(rowBtn.className).not.toContain('ant-btn-loading'));
    expect(projectsApi.removeMember).toHaveBeenCalledTimes(1);
  });
});

describe('R32 MembersDrawer 失败可见 / 409 最后管理员', () => {
  it('移除失败：409 PROJECT_LAST_ADMIN 显示本地化错误文案；气泡关闭后重试可再次调用', async () => {
    vi.mocked(projectsApi.removeMember)
      .mockReset()
      .mockRejectedValueOnce({ errorCode: 'PROJECT_LAST_ADMIN', message: 'last admin' })
      .mockResolvedValueOnce({ deleted: true });
    renderPage();
    await openDrawer();
    const ok = await openRemoveConfirm();
    fireEvent.click(ok);

    expect(
      (await screen.findAllByText('不能移除或降级项目最后一个管理员')).length,
    ).toBeGreaterThan(0);
    expect(projectsApi.removeMember).toHaveBeenCalledTimes(1);
    // 失败后气泡已关闭（单次 settle），等待行内 busy 解除后按钮可用 → 可重试。
    await waitFor(() => expect(activePopconfirm()).toBeNull());
    await waitFor(() => {
      const retryBtn = Array.from(document.querySelectorAll('.ant-table button')).find(
        (b) => norm(b.textContent) === '移除',
      ) as HTMLButtonElement;
      expect(retryBtn.disabled).toBe(false);
    });
    const ok2 = await openRemoveConfirm();
    fireEvent.click(ok2);
    await waitFor(() => expect(projectsApi.removeMember).toHaveBeenCalledTimes(2));
  });

  it('改角色失败：错误 toast 可见，Select 解除 busy 且旧值不变', async () => {
    vi.mocked(projectsApi.updateMember).mockReset().mockRejectedValueOnce(
      { errorCode: 'PROJECT_LAST_ADMIN', message: 'last admin' },
    );
    renderPage();
    await openDrawer();
    await selectRole('修改 alice 的角色', '只读');

    await waitFor(() =>
      expect(projectsApi.updateMember).toHaveBeenCalledWith(PROJECT_ID, 7, 'viewer'),
    );
    expect(
      (await screen.findAllByText('不能移除或降级项目最后一个管理员')).length,
    ).toBeGreaterThan(0);
    const combo = screen.getByRole('combobox', { name: '修改 alice 的角色' }) as HTMLInputElement;
    await waitFor(() => expect(combo.disabled).toBe(false));
    // 服务端数据未变（getMembers 仍返回 editor）→ 控件回显旧值。
    expect(combo.closest('.ant-select')?.textContent).toContain('编辑者');
  });
});

describe('R32 MembersDrawer 行内改角色', () => {
  it('Select 改角色调用 updateMember(projectId, userId, newRole)，成功 toast + 失效成员缓存', async () => {
    const qc = renderPage();
    await openDrawer();
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

    await selectRole('修改 alice 的角色', '项目管理员');
    await waitFor(() =>
      expect(projectsApi.updateMember).toHaveBeenCalledWith(PROJECT_ID, 7, 'admin'),
    );
    expect(projectsApi.addMember).not.toHaveBeenCalled();
    expect((await screen.findAllByText('成员角色已更新')).length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ['projects', 'members', PROJECT_ID] }),
      ),
    );
  });

  it('改角色 busy 防重：挂起期间 Select disabled，重复触发只调用一次', async () => {
    const pending = deferred<ProjectMemberRow>();
    vi.mocked(projectsApi.updateMember).mockReset().mockReturnValue(pending.promise);
    renderPage();
    await openDrawer();
    await selectRole('修改 alice 的角色', '项目管理员');
    await waitFor(() => expect(projectsApi.updateMember).toHaveBeenCalledTimes(1));

    const combo = screen.getByRole('combobox', { name: '修改 alice 的角色' }) as HTMLInputElement;
    await waitFor(() => expect(combo.disabled).toBe(true));

    await act(async () => {
      pending.resolve(member({ role: 'admin' }));
    });
    await waitFor(() => expect(combo.disabled).toBe(false));
    expect(projectsApi.updateMember).toHaveBeenCalledTimes(1);
  });

  it('普通用户只读：看不到行内角色 Select 与移除按钮', async () => {
    authState.user = { id: 7, role: 'user' };
    renderPage();
    await openDrawer();
    expect(screen.queryByRole('combobox', { name: /修改 alice 的角色/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /移除/ })).toBeNull();
  });
});

describe('R32 MembersDrawer 自身移除提示', () => {
  it('当前登录用户自己的行显示「这是你自己」tag；移除确认用自身文案；他人行不显示', async () => {
    authState.user = { id: 7, role: 'admin' };
    vi.mocked(projectsApi.getMembers).mockReset().mockResolvedValue([
      member(),
      member({ id: 'm2', userId: 8, username: 'bob', email: 'b@x', role: 'viewer' }),
    ]);
    renderPage();
    await openDrawer();

    const selfTags = await screen.findAllByText('这是你自己');
    expect(selfTags).toHaveLength(1);
    // 自身行（alice）的移除确认文案明确「这是你自己」；他人行（bob）用普通文案。
    const rows = Array.from(document.querySelectorAll('.ant-drawer .ant-table-tbody tr.ant-table-row'));
    expect(rows).toHaveLength(2);
    const selfRow = rows.find((r) => r.textContent?.includes('alice')) as HTMLElement;
    const otherRow = rows.find((r) => r.textContent?.includes('bob')) as HTMLElement;

    fireEvent.click(selfRow.querySelector('button') as HTMLButtonElement);
    await waitFor(() => expect(activePopconfirm()).not.toBeNull());
    expect(activePopconfirm()?.textContent).toContain('这是你自己');
    fireEvent.click(popCancel());
    await waitFor(() => expect(activePopconfirm()).toBeNull());

    fireEvent.click(otherRow.querySelector('button') as HTMLButtonElement);
    await waitFor(() => expect(activePopconfirm()).not.toBeNull());
    const otherPop = activePopconfirm()?.textContent ?? '';
    expect(otherPop).not.toContain('这是你自己');
    expect(otherPop).toContain('bob');
  });

  it('非管理员用户没有移除入口（自身 tag 也不渲染）', async () => {
    authState.user = { id: 7, role: 'user' };
    renderPage();
    await openDrawer();
    expect(screen.queryByText('这是你自己')).toBeNull();
    expect(screen.queryByRole('button', { name: /移除/ })).toBeNull();
  });
});
