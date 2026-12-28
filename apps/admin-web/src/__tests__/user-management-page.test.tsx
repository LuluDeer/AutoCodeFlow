/**
 * QA-03 第一阶段：UserManagementPage 组件测试扩面（此前零覆盖）。
 *
 * 覆盖核心交互：
 *  1) 列表渲染（角色 Tag 中文映射 / 禁用状态 Tag / 邮箱缺省占位）；
 *  2) 搜索走后端 search 参数（关键词透传 + 命中过滤 + 无匹配文案）；
 *  3) 新建用户（表单校验失败路径：弱密码被拦 + 成功路径：payload 精确）；
 *  4) 编辑用户（预填 + update 调用）；
 *  5) 删除（Popconfirm 确认 → remove(id)，对齐 settings.history-rollback 先例）；
 *  6) 重置密码（确认不一致 →「两次密码不一致」校验；成功 → update password）；
 *  7) mutation 失败 → 错误 toast。
 *
 * useQuery/useMutation 页面：QueryClientProvider 包裹（对齐 settings.ai 先例），
 * api 层 mock（usersApi）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, createMemoryRouter, RouterProvider } from 'react-router-dom';
// 仅用于 afterEach 的 destroyAll（清掉命令式 Modal.confirm 的 body 级 holder，
// 对齐 projects-page.test.tsx 的双重保险口径）
import { Modal, Form } from 'antd';
import UserManagementPage from '../pages/UserManagementPage';
import { usersApi } from '../api/users';
import type { User } from '../api/users';
import { useAuthStore } from '../store/auth';

vi.mock('../api/users', () => ({
  usersApi: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  },
}));
const mockedUsers = vi.mocked(usersApi, true);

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

const makeUser = (over: Partial<User> & { isActive?: boolean }): User & { isActive?: boolean } => ({
  id: 1,
  username: 'alice',
  email: 'alice@example.com',
  role: 'admin',
  createdAt: '2026-09-01T08:00:00Z',
  updatedAt: '2026-09-01T08:00:00Z',
  ...over,
});

const usersFixture = [
  makeUser({ id: 1, username: 'alice', role: 'admin', isActive: true }),
  makeUser({ id: 2, username: 'bob', email: 'bob@corp.io', role: 'user', isActive: true }),
  makeUser({ id: 3, username: 'carol', email: '', role: 'user', isActive: false }),
];

function renderPage(initialEntry = '/users') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    // URL-SYNC-01：页面读/写 useSearchParams——包 MemoryRouter 提供路由上下文
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <UserManagementPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/**
 * useIsMobile 的 matchMedia 桩：仅 `(max-width: 768px)` 命中移动端分支，
 * 其余 antd 内部查询不命中（对齐 ui09-mobile-round3-content.test.tsx 先例）。
 */
function stubMatchMedia(isMobile: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: isMobile && q.includes('max-width: 768px'),
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const findBtn = (root: ParentNode, text: string): HTMLButtonElement | null =>
  (Array.from(root.querySelectorAll('button')) as HTMLButtonElement[]).find(
    (b) => (b.textContent ?? '').replace(/\s/g, '') === text,
  ) ?? null;

/** Popconfirm 确认键精确匹配（对齐 settings.history-rollback 先例） */
async function confirmPopconfirm(titleText: string) {
  const anchor = await screen.findByText(titleText);
  const layer = (anchor.closest('.ant-popover') ??
    anchor.closest('[class*="popconfirm"]') ??
    document.body) as HTMLElement;
  const layerBtns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  const okBtn = layerBtns[layerBtns.length - 1];
  expect(okBtn).toBeTruthy();
  fireEvent.click(okBtn);
}

/**
 * Modal.confirm 确认键。antd v6 确认框标题**双渲染**（.ant-modal-title 无障碍
 * 头 + .ant-modal-confirm-title）——按文本查找必撞 multiple，故用 findAllByText
 * 拿锚点、在 .ant-modal-confirm 层内取按钮（footer 顺序 [取消, OK]，末位即 OK）。
 */
async function confirmModalByTitle(titleText: string) {
  const anchors = await screen.findAllByText(titleText);
  const layer = (anchors[0].closest('.ant-modal-confirm') ?? document.body) as HTMLElement;
  const layerBtns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  const okBtn = layerBtns[layerBtns.length - 1];
  expect(okBtn).toBeTruthy();
  fireEvent.click(okBtn);
}

/** Modal.confirm 取消键（footer 倒数第二个） */
async function cancelModalByTitle(titleText: string) {
  const anchors = await screen.findAllByText(titleText);
  const layer = (anchors[0].closest('.ant-modal-confirm') ?? document.body) as HTMLElement;
  const layerBtns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  const cancelBtn = layerBtns[layerBtns.length - 2];
  expect(cancelBtn).toBeTruthy();
  fireEvent.click(cancelBtn);
}

beforeEach(() => {
  // 移动端用例会改写 matchMedia：每个用例先恢复桌面默认，避免顺序串味
  stubMatchMedia(false);
  mockedUsers.list.mockReset().mockResolvedValue({ items: usersFixture, list: usersFixture, total: 3, page: 1, pageSize: 20 });
  mockedUsers.create.mockReset();
  mockedUsers.update.mockReset();
  mockedUsers.remove.mockReset();
  // P1-1：清掉上一用例可能写入的登录态（自禁置灰用例会 set 当前用户）
  useAuthStore.setState({ user: null });
});

afterEach(() => {
  cleanup();
  // P1-1 禁用确认走命令式 Modal.confirm：它挂到 body 上的独立 holder，不在
  // React 根里，cleanup() 清不掉；关闭还带 zoom 动画，jsdom 里动画不会自然
  // 结束、节点残留——下一个用例的查询会读到上一个用例的弹框。既 destroyAll
  // 又强制摘掉残留节点（双重保险，projects-page.test.tsx 同款）。
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
});

describe('UserManagementPage 列表渲染（QA-03）', () => {
  it('渲染中文角色和状态、邮箱缺省占位与分页总数，不重复页面标题', async () => {
    renderPage();
    expect(await screen.findByText('alice')).toBeTruthy();
    expect(screen.getByText('管理员')).toBeTruthy();
    expect(screen.getAllByText('普通用户').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('已禁用')).toBeTruthy();
    expect(screen.getAllByText('正常').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('bob@corp.io')).toBeTruthy();
    expect(screen.getByText('共 3 条')).toBeTruthy();
    expect(screen.getAllByRole('heading', { name: '用户管理' })).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: '搜索用户名或邮箱' })).toBeTruthy();
  });

  it('搜索走后端 search 参数：关键词透传、命中过滤、无匹配文案', async () => {
    // USER-SEARCH-01：搜索改为后端过滤（username/email ILIKE）——原先在前端
    // filter 当页数据，用户数超过一页时结果不完整。mock 按第 4 个参数
    // （search）模拟服务端行为，断言页面透传关键词且不再本地过滤。
    mockedUsers.list.mockImplementation((_page, _pageSize, _signal, search) => {
      const filtered = search
        ? usersFixture.filter((u) =>
            u.username.toLowerCase().includes(search.toLowerCase()) ||
            (u.email ?? '').toLowerCase().includes(search.toLowerCase()))
        : usersFixture;
      return Promise.resolve({ items: filtered, list: filtered, total: filtered.length, page: 1, pageSize: 20 });
    });
    renderPage();
    await screen.findByText('alice');
    fireEvent.change(screen.getByPlaceholderText('搜索用户名或邮箱'), {
      target: { value: 'bob' },
    });
    // 关键词经防抖透传给后端 list，且页码重置为 1
    await waitFor(() => {
      expect(mockedUsers.list).toHaveBeenCalledWith(1, 20, expect.anything(), 'bob');
    });
    await waitFor(() => {
      expect(screen.queryByText('alice')).toBeNull();
      expect(screen.getByText('bob')).toBeTruthy();
    });
    fireEvent.change(screen.getByPlaceholderText('搜索用户名或邮箱'), {
      target: { value: 'zzz' },
    });
    await waitFor(() => {
      expect(screen.getByText('没有匹配的用户')).toBeTruthy();
    });
  });
});

describe('UserManagementPage 新建用户（QA-03）', () => {
  it('弱密码被表单校验拦截：不调用 usersApi.create，显示规则提示', async () => {
    renderPage();
    await screen.findByText('alice');
    fireEvent.click(screen.getByText('新建用户'));

    fireEvent.change(screen.getByPlaceholderText('请输入用户名'), { target: { value: 'dave' } });
    fireEvent.change(screen.getByPlaceholderText('请输入密码'), { target: { value: 'weak' } });
    // UI-15：handleCreateSubmit 已补 .catch（isFormValidationError 分支静默，
    // 由 Form 红字呈现）——不再产生 unhandled rejection，无需 process 级监听兜底。
    fireEvent.click(findBtn(document.body, '创建')!);

    await screen.findByText('密码至少8个字符');
    expect(mockedUsers.create).not.toHaveBeenCalled();
  });

  it('F-18：超长用户名（129 字符）被表单校验拦截：不调用 create，显示上限提示', async () => {
    renderPage();
    await screen.findByText('alice');
    fireEvent.click(screen.getByText('新建用户'));

    fireEvent.change(screen.getByPlaceholderText('请输入用户名'), {
      target: { value: 'u'.repeat(129) },
    });
    fireEvent.change(screen.getByPlaceholderText('请输入密码'), { target: { value: 'Str0ng!Pass' } });
    fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'dave@corp.io' } });
    fireEvent.click(findBtn(document.body, '创建')!);

    await screen.findByText('用户名不能超过128个字符');
    expect(mockedUsers.create).not.toHaveBeenCalled();
  });

  it('合法提交：create 收到 username/password/email/role payload 并提示成功', async () => {
    mockedUsers.create.mockResolvedValue(makeUser({}) as never);
    renderPage();
    await screen.findByText('alice');
    fireEvent.click(screen.getByText('新建用户'));

    fireEvent.change(screen.getByPlaceholderText('请输入用户名'), { target: { value: 'dave' } });
    fireEvent.change(screen.getByPlaceholderText('请输入密码'), { target: { value: 'Str0ng!Pass' } });
    // P1-4：新建态后端 @IsEmail() 必填——表单同步补必填规则，合法邮箱随 payload 上送
    fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'dave@corp.io' } });
    fireEvent.click(findBtn(document.body, '创建')!);

    await waitFor(() => {
      expect(mockedUsers.create).toHaveBeenCalledTimes(1);
    });
    const dto = mockedUsers.create.mock.calls[0][0];
    expect(dto.username).toBe('dave');
    expect(dto.password).toBe('Str0ng!Pass');
    expect(dto.email).toBe('dave@corp.io');
    expect(dto.role).toBe('user'); // Select 初始值
    expect(await screen.findByText('用户创建成功')).toBeTruthy();
  });

  it('create 失败 → 错误 toast（defaultMsg「创建失败」）', async () => {
    mockedUsers.create.mockRejectedValue(new Error('用户名已存在'));
    renderPage();
    await screen.findByText('alice');
    fireEvent.click(screen.getByText('新建用户'));

    fireEvent.change(screen.getByPlaceholderText('请输入用户名'), { target: { value: 'dave' } });
    fireEvent.change(screen.getByPlaceholderText('请输入密码'), { target: { value: 'Str0ng!Pass' } });
    // P1-4：新建态邮箱必填，先填合法邮箱才能到达后端失败路径
    fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'dave@corp.io' } });
    fireEvent.click(findBtn(document.body, '创建')!);

    await waitFor(() => {
      expect(mockedUsers.create).toHaveBeenCalled();
    });
    // getErrMsg 提取 Error.message
    await screen.findByText('用户名已存在');
  });

  it('P1-4：新建态邮箱必填+格式校验（对应后端 @IsEmail()）：空/非法都被拦截，不调用 create', async () => {
    renderPage();
    await screen.findByText('alice');
    fireEvent.click(screen.getByText('新建用户'));

    fireEvent.change(screen.getByPlaceholderText('请输入用户名'), { target: { value: 'dave' } });
    fireEvent.change(screen.getByPlaceholderText('请输入密码'), { target: { value: 'Str0ng!Pass' } });
    // 邮箱留空 → required 规则拦截（此前新建态零校验，400 只弹原始后端 toast）
    fireEvent.click(findBtn(document.body, '创建')!);
    await screen.findByText('请输入邮箱');
    expect(mockedUsers.create).not.toHaveBeenCalled();

    // 邮箱非法 → type: 'email' 规则拦截
    fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'not-an-email' } });
    fireEvent.click(findBtn(document.body, '创建')!);
    await screen.findByText('请输入有效邮箱');
    expect(mockedUsers.create).not.toHaveBeenCalled();
  });
});

describe('UserManagementPage 编辑用户（QA-03）', () => {
  it('编辑预填表单且不显示密码字段，保存调用 update(id, dto)', async () => {
    mockedUsers.update.mockResolvedValue(makeUser({}) as never);
    renderPage();
    await screen.findByText('alice');

    const row = screen.getByText('alice').closest('tr') as HTMLElement;
    fireEvent.click(findBtn(row, '编辑')!);

    // 预填
    expect((screen.getByPlaceholderText('请输入用户名') as HTMLInputElement).value).toBe('alice');
    // 编辑态无密码输入
    expect(screen.queryByPlaceholderText('请输入密码')).toBeNull();

    fireEvent.click(findBtn(document.body, '保存')!);
    await waitFor(() => {
      expect(mockedUsers.update).toHaveBeenCalledWith(1, expect.objectContaining({ username: 'alice' }));
    });
    expect(await screen.findByText('更新成功')).toBeTruthy();
  });
});

describe('UserManagementPage 删除用户（QA-03）', () => {
  it('Popconfirm 确认后调用 remove(id) 并提示成功', async () => {
    mockedUsers.remove.mockResolvedValue({ deleted: true } as never);
    renderPage();
    await screen.findByText('alice');

    const row = screen.getByText('bob').closest('tr') as HTMLElement;
    fireEvent.click(findBtn(row, '删除')!);
    await confirmPopconfirm('确认删除');
    await waitFor(() => {
      expect(mockedUsers.remove).toHaveBeenCalledWith(2);
    });
    expect(await screen.findByText('用户已删除')).toBeTruthy();
  });
});

describe('UserManagementPage 重置密码（QA-03）', () => {
  it('两次密码不一致 → 校验拦截，不调用 update', async () => {
    renderPage();
    await screen.findByText('alice');

    const row = screen.getByText('alice').closest('tr') as HTMLElement;
    fireEvent.click(findBtn(row, '重置密码')!);
    // Modal 标题为「重置密码 — alice」；输入框出现即视为 modal 已开
    // （标题文案与行内按钮同名，findByText 会多命中）
    await screen.findByPlaceholderText('请输入新密码');

    fireEvent.change(screen.getByPlaceholderText('请输入新密码'), { target: { value: 'NewPass1!' } });
    fireEvent.change(screen.getByPlaceholderText('再次输入新密码'), { target: { value: 'NewPass2!' } });
    // UI-15：handleResetPwdSubmit 已补 .catch（isFormValidationError 静默）
    fireEvent.click(findBtn(document.body, '确认重置')!);

    await screen.findByText('两次密码不一致');
    expect(mockedUsers.update).not.toHaveBeenCalled();
  });

  it('一致 → update(id, { password }) 成功提示「密码已重置」', async () => {
    mockedUsers.update.mockResolvedValue(makeUser({}) as never);
    renderPage();
    await screen.findByText('alice');

    const row = screen.getByText('alice').closest('tr') as HTMLElement;
    fireEvent.click(findBtn(row, '重置密码')!);
    await screen.findByPlaceholderText('请输入新密码');

    fireEvent.change(screen.getByPlaceholderText('请输入新密码'), { target: { value: 'NewPass1!' } });
    fireEvent.change(screen.getByPlaceholderText('再次输入新密码'), { target: { value: 'NewPass1!' } });
    fireEvent.click(findBtn(document.body, '确认重置')!);

    await waitFor(() => {
      expect(mockedUsers.update).toHaveBeenCalledWith(1, { password: 'NewPass1!' });
    });
    expect(await screen.findByText('密码已重置')).toBeTruthy();
  });
});

// ─── UX 边界回归（本轮全站打磨）───────────────────────────────────────────
describe('UserManagementPage 空页钳制与 URL 同步（UX 边界）', () => {
  it('删除某页最后一条 → page 状态回退上一页，list 以 page-1 重新拉取', async () => {
    // 41 个用户、pageSize 20 → 第 3 页只有 1 条；删除后第 3 页消失，
    // 若不回退页码，受控分页仍按 page=3 拉取 → 空表空页。
    const pool = Array.from({ length: 20 }, (_, i) => makeUser({ id: i + 10, username: `user${i}` }));
    mockedUsers.list.mockImplementation((page) =>
      Promise.resolve(
        page === 3
          ? { items: [makeUser({ id: 99, username: 'zoe' })], list: [makeUser({ id: 99, username: 'zoe' })], total: 41, page: 3, pageSize: 20 }
          : { items: pool, list: pool, total: 41, page: page ?? 1, pageSize: 20 },
      ),
    );
    mockedUsers.remove.mockResolvedValue({ deleted: true } as never);
    renderPage('/users?page=3');
    await screen.findByText('zoe');

    const row = screen.getByText('zoe').closest('tr') as HTMLElement;
    fireEvent.click(findBtn(row, '删除')!);
    await confirmPopconfirm('确认删除');
    await waitFor(() => expect(mockedUsers.remove).toHaveBeenCalledWith(99));

    await waitFor(() => {
      expect(mockedUsers.list).toHaveBeenCalledWith(2, 20, expect.anything(), undefined);
    });
  });

  it('URL-SYNC-01：page/q 深链初始化 list 参数（刷新/分享不丢状态）', async () => {
    renderPage('/users?page=2&q=bob');
    await waitFor(() => {
      expect(mockedUsers.list).toHaveBeenCalledWith(2, 20, expect.anything(), 'bob');
    });
  });
});

// ─── P1-1（对齐后端 ad5bdef4 isActive 写面）：行内启用/禁用开关 ───────────
describe('UserManagementPage 启用/禁用开关（P1-1）', () => {
  /** antd Switch 渲染成 button[role="switch"]（audit-keyset-paging 同款口径） */
  const rowSwitch = (row: HTMLElement): HTMLButtonElement =>
    row.querySelector('button[role="switch"]') as HTMLButtonElement;

  it('每行渲染开关，checked 与状态列 Tag 同源（isActive 字段）', async () => {
    renderPage();
    await screen.findByText('alice');

    const aliceRow = screen.getByText('alice').closest('tr') as HTMLElement;
    const carolRow = screen.getByText('carol').closest('tr') as HTMLElement;
    expect(rowSwitch(aliceRow).getAttribute('aria-checked')).toBe('true');
    expect(rowSwitch(carolRow).getAttribute('aria-checked')).toBe('false');
  });

  it('禁用：先弹二次确认（明示会话/API-Key 即时失效），确认后 update(id, { isActive: false }) + toast + 列表刷新', async () => {
    mockedUsers.update.mockResolvedValue(makeUser({}) as never);
    renderPage();
    await screen.findByText('alice');

    const row = screen.getByText('bob').closest('tr') as HTMLElement;
    fireEvent.click(rowSwitch(row));

    // 影响性动作必须二次确认，文案明示两个即时失效面与可逆性
    // （antd v6 确认框标题双渲染，断言用 findAllByText）
    expect((await screen.findAllByText('确认禁用')).length).toBeGreaterThan(0);
    expect(
      (await screen.findAllByText(/所有登录会话与 API-Key 将立即失效/)).length,
    ).toBeGreaterThan(0);

    await confirmModalByTitle('确认禁用');
    await waitFor(() => {
      expect(mockedUsers.update).toHaveBeenCalledWith(2, { isActive: false });
    });
    expect(await screen.findByText('用户已禁用')).toBeTruthy();
    // 成功后失效 ['users']：状态列即时回正的数据面（list 重取一次）
    await waitFor(() => {
      expect(mockedUsers.list).toHaveBeenCalledTimes(2);
    });
  });

  it('禁用确认弹窗点取消：不发请求', async () => {
    renderPage();
    await screen.findByText('alice');

    const row = screen.getByText('bob').closest('tr') as HTMLElement;
    fireEvent.click(rowSwitch(row));
    await screen.findAllByText('确认禁用');

    await cancelModalByTitle('确认禁用');

    // 不断言弹层卸载：jsdom 不派发 transitionend，zoom 动画不结束、确认框
    // 节点会留到 afterEach 强摘（见 afterEach 双重保险）。行为口径只看请求：
    fireEvent.click(rowSwitch(row));
    await waitFor(() => {
      expect(mockedUsers.update).not.toHaveBeenCalled();
    });
  });

  it('启用（可逆）：不弹确认直接生效，update(id, { isActive: true }) + toast', async () => {
    mockedUsers.update.mockResolvedValue(makeUser({}) as never);
    renderPage();
    await screen.findByText('alice');

    const row = screen.getByText('carol').closest('tr') as HTMLElement;
    fireEvent.click(rowSwitch(row));

    await waitFor(() => {
      expect(mockedUsers.update).toHaveBeenCalledWith(3, { isActive: true });
    });
    expect(await screen.findByText('用户已启用')).toBeTruthy();
    expect(screen.queryAllByText('确认禁用')).toHaveLength(0);
  });

  it('ADMIN 自己那行开关置灰 + Tooltip，点击不发请求（后端 400 USER_SELF_DISABLE_FORBIDDEN 前置拦截）', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'alice', role: 'admin' } });
    renderPage();
    await screen.findByText('alice');

    const aliceRow = screen.getByText('alice').closest('tr') as HTMLElement;
    const bobRow = screen.getByText('bob').closest('tr') as HTMLElement;
    expect(rowSwitch(aliceRow).disabled).toBe(true);
    expect(rowSwitch(bobRow).disabled).toBe(false);

    // disabled 按钮不派发点击——确认弹窗不出、请求不发
    fireEvent.click(rowSwitch(aliceRow));
    await waitFor(() => {
      expect(screen.queryAllByText('确认禁用')).toHaveLength(0);
    });
    expect(mockedUsers.update).not.toHaveBeenCalled();
  });

  it('禁用失败：后端 403（USER_ACTIVE_ADMIN_ONLY）按生成词条渲染错误 toast，列表不失效', async () => {
    // reject 形态对齐 axios 错误（Error 实例 + response.data.errorCode），
    // 走 showApiError → getErrMsg → translateByErrorCode 生成链
    mockedUsers.update.mockRejectedValue(
      Object.assign(new Error('Request failed with status code 403'), {
        response: { status: 403, data: { errorCode: 'USER_ACTIVE_ADMIN_ONLY' } },
      }),
    );
    renderPage();
    await screen.findByText('alice');

    const row = screen.getByText('bob').closest('tr') as HTMLElement;
    fireEvent.click(rowSwitch(row));
    await confirmModalByTitle('确认禁用');

    // 文案来自 scripts/gen-error-i18n.mjs 生成的 err.USER_ACTIVE_ADMIN_ONLY 词条
    await screen.findByText('只有管理员可以变更账号启用状态');
    // 失败不失效 ['users']：list 仍只有首屏那一次
    await waitFor(() => {
      expect(mockedUsers.update).toHaveBeenCalled();
    });
    expect(mockedUsers.list).toHaveBeenCalledTimes(1);
  });
});

// ─── 页码越界 / pageSize 钳制（R5 真栈缺陷回归）──────────────────────────
//
// 反证口径（修复前的旧代码上本组必红）：
//   · 旧代码 page/pageSize 只校验「正整数」，`?page=999` 原样进 state 并请求
//     999；后端如实返回 items=[] / total=1。移动端空态只看 debouncedSearch，
//     于是渲染「暂无用户」且没有任何分页入口；桌面分页 current 直接传 page，
//     antd 只做视觉夹取、不触发 onChange ⇒「暂无用户 + 共 1 条」同屏矛盾。
//   · 旧代码 `?pageSize=999` 原样进 state：UI 分页器显示「999 条/页」，请求虽被
//     API 层夹到 100，但页面口径与真实请求不一致。
// 故以下用例在旧代码上分别红在「越界文案/回到第一页/自动钳制/请求 pageSize=20」。
describe('UserManagementPage 页码越界 / pageSize 钳制（R5 真栈缺陷）', () => {
  /** 独立 router：可断言「回到第一页」/自动钳制后的最终 URL。 */
  function renderUserRouter(initialEntry: string) {
    const router = createMemoryRouter(
      [{ path: '/users', element: <UserManagementPage /> }],
      { initialEntries: [initialEntry] },
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    return router;
  }

  it('390：?page=999 有数据但当前页无行 → 越界文案 + 回到第一页，不谎报空库', async () => {
    stubMatchMedia(true);
    const admin = makeUser({ id: 1, username: 'admin', role: 'admin' });
    mockedUsers.list.mockReset().mockImplementation((p) =>
      Promise.resolve(
        p === 999
          ? { items: [], list: [], total: 1, page: 999, pageSize: 20, totalPages: 1 }
          : { items: [admin], list: [admin], total: 1, page: 1, pageSize: 20, totalPages: 1 },
      ),
    );
    const router = renderUserRouter('/users?page=999');

    expect(await screen.findByText('当前页无数据（共 1 名用户）')).toBeTruthy();
    expect(screen.queryByText('暂无用户')).toBeNull();
    // 确实是移动端卡片分支（不是桌面表格在兜底）
    expect(document.querySelector('.ant-table')).toBeNull();
    expect(mockedUsers.list).toHaveBeenLastCalledWith(999, 20, expect.anything(), undefined);

    fireEvent.click(screen.getByRole('button', { name: '回到第一页' }));
    await waitFor(() =>
      expect(mockedUsers.list).toHaveBeenLastCalledWith(1, 20, expect.anything(), undefined),
    );
    expect(await screen.findByText('admin')).toBeTruthy();
    // URL-SYNC 既有语义：回到默认值即从 URL 删除 page，而不是写 page=1
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('真·空库（total=0）仍显示「暂无用户」，不误判为越界', async () => {
    stubMatchMedia(true);
    mockedUsers.list.mockReset().mockResolvedValue({
      items: [], list: [], total: 0, page: 1, pageSize: 20, totalPages: 0,
    });
    renderUserRouter('/users');

    expect(await screen.findByText('暂无用户')).toBeTruthy();
    expect(screen.queryByText(/当前页无数据/)).toBeNull();
    expect(screen.queryByRole('button', { name: '回到第一页' })).toBeNull();
  });

  it('搜索无匹配优先「没有匹配的用户」，不误判为越界', async () => {
    stubMatchMedia(true);
    mockedUsers.list.mockReset().mockResolvedValue({
      items: [], list: [], total: 0, page: 1, pageSize: 20, totalPages: 0,
    });
    renderUserRouter('/users?q=zzz');

    expect(await screen.findByText('没有匹配的用户')).toBeTruthy();
    expect(screen.queryByText(/当前页无数据/)).toBeNull();
    expect(screen.queryByRole('button', { name: '回到第一页' })).toBeNull();
  });

  it('1440：?page=999 数据到达后按 totalPages 钳制到末页，最终显示用户行', async () => {
    stubMatchMedia(false);
    const admin = makeUser({ id: 1, username: 'admin', role: 'admin' });
    mockedUsers.list.mockReset().mockImplementation((p) =>
      Promise.resolve(
        p === 999
          ? { items: [], list: [], total: 1, page: 999, pageSize: 20, totalPages: 1 }
          : { items: [admin], list: [admin], total: 1, page: 1, pageSize: 20, totalPages: 1 },
      ),
    );
    const router = renderUserRouter('/users?page=999');

    expect(await screen.findByText('admin')).toBeTruthy();
    await waitFor(() =>
      expect(mockedUsers.list).toHaveBeenLastCalledWith(1, 20, expect.anything(), undefined),
    );
    expect(screen.queryByText('暂无用户')).toBeNull();
    // 回到默认页即删除 URL 中的 page 参数
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('?pageSize=999：回落 20（请求与分页器口径一致，不显示 999）', async () => {
    stubMatchMedia(false);
    renderUserRouter('/users?pageSize=999');

    await waitFor(() =>
      expect(mockedUsers.list).toHaveBeenLastCalledWith(1, 20, expect.anything(), undefined),
    );
    expect(screen.queryByText(/999/)).toBeNull();
  });
});

// ─── AR-381-01/03：移动卡片 Switch 命中区 / 分页项宽度（CSS 源断言） ─────
describe('UserManagementPage 移动端点击目标（AR-381-01/03）', () => {
  it('375 卡片容器挂 cx-mobile-cards，CSS 为其中 Switch 提供 36×24 命中区', async () => {
    stubMatchMedia(true);
    const { container } = renderPage();
    await screen.findByText('alice');

    expect(container.querySelector('.cx-mobile-cards')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'alice · 状态' }).querySelector('[role=switch]')).toBeTruthy();
    const actions = screen.getByRole('group', { name: 'alice · 操作' });
    expect(actions.querySelector('[role=switch]')).toBeNull();
    expect(findBtn(actions, '删除')).toBeTruthy();
    const css = readFileSync('src/styles/console-lists-v5.css', 'utf-8');
    // 卡片内 Switch：::after inset -4px → 28×16 视觉尺寸的有效命中区 36×24。
    expect(css).toMatch(/\.cx-mobile-cards \.ant-switch::after\s*\{[^}]*inset:\s*-4px/);
    // 分页项 <a> 22px → 至少 24px。
    expect(css).toMatch(/\.cx-mobile-cards \.ant-pagination-item a\s*\{[^}]*min-width:\s*24px/);
  });

  it('1440 桌面表仍渲染表格（卡片规则不外溢）', async () => {
    stubMatchMedia(false);
    renderPage();
    expect(await screen.findByText('alice')).toBeTruthy();
    expect(document.querySelector('.ant-table')).toBeTruthy();
    expect(document.querySelector('.cx-mobile-cards')).toBeNull();
  });
});

// ─── 后端 @Max(10000) 页号上限：深链 ?page=99999 不得把 400 引到页面 ───────
describe('UserManagementPage page 深链上限（后端 @Max(10000)）', () => {
  const pagesOfCalls = () =>
    mockedUsers.list.mock.calls.map((call) => call[0] as number);

  it('?page=99999 → 首帧 list page=10000，全程无 >10000 请求', async () => {
    // 反证口径（旧代码必红）：旧初始 state 与 URL→state setter 只有 `>0`
    // 校验，?page=99999 原样进 usersApi.list → 真栈后端 400。
    renderPage('/users?page=99999');

    await waitFor(() => expect(pagesOfCalls().length).toBeGreaterThan(0));
    // 等 URL→state effect 与可能的二次请求落定。
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });

    expect(pagesOfCalls()[0]).toBe(10000);
    expect(pagesOfCalls().every((p) => p <= 10000)).toBe(true);
  });
});

/**
 * FORM-IDEM 反证（audit-form-validate-race 残留）：新建用户的 loading 来自
 * `createMutation.isPending`，要到 `validateFields()` 之后才置位 ⇒ 校验在途
 * 连点会各建一个用户。把 validateFields 挂起模拟「同一帧双击」：无同步 ref 锁
 * 时两次点击都会进入处理函数；有锁时只有第一次能进入。控制组在同一弹窗实例上
 * 再提交一次（首次 create 故意失败，Modal 不关闭），证明锁在 finally 释放。
 */
describe('UserManagementPage 新建用户提交幂等（FORM-IDEM 反证）', () => {
  function hangValidateFields() {
    const originalUseForm = Form.useForm;
    const pending: Array<(v: unknown) => void> = [];
    const mockUseForm = (...args: unknown[]) => {
      const pair = originalUseForm(...(args as Parameters<typeof Form.useForm>));
      const instance = pair[0] as unknown as Record<string, unknown>;
      instance.validateFields = () =>
        new Promise((resolve) => { pending.push(resolve as (v: unknown) => void); });
      return pair;
    };
    const spy = vi.spyOn(Form, 'useForm').mockImplementation(
      mockUseForm as unknown as typeof Form.useForm,
    );
    return { pending, spy };
  }

  it('挂起 validateFields → 连点两次「创建」只 create 一次；解锁后可再次提交', async () => {
    const { pending, spy } = hangValidateFields();
    mockedUsers.create.mockRejectedValueOnce(new Error('用户名已存在'));
    mockedUsers.create.mockResolvedValue(makeUser({}) as never);
    try {
      renderPage();
      await screen.findByText('alice');
      fireEvent.click(screen.getByText('新建用户'));

      // 两次点击都落在校验在途窗口：loading={createMutation.isPending} 此刻仍为 false
      fireEvent.click(findBtn(document.body, '创建')!);
      fireEvent.click(findBtn(document.body, '创建')!);
      expect(pending).toHaveLength(1); // 第二次点击必须被同步 ref 锁挡掉

      pending.splice(0).forEach((resolve) => resolve({}));
      await waitFor(() => expect(mockedUsers.create).toHaveBeenCalledTimes(1));
      // 首次 create 失败 ⇒ Modal 保持打开（onSuccess 才关闭）⇒ 控制组复用同一实例
      await screen.findAllByText('用户名已存在');

      // 控制组：同一弹窗、同一 createSubmitLockRef，锁已在 finally 释放 ⇒ 仍能再提交
      fireEvent.click(findBtn(document.body, '创建')!);
      expect(pending).toHaveLength(1);
      pending.splice(0).forEach((resolve) => resolve({}));
      await waitFor(() => expect(mockedUsers.create).toHaveBeenCalledTimes(2));
    } finally {
      spy.mockRestore();
    }
  });
});

/**
 * FORM-IDEM 反证（重置密码独立锁）：`resetPwdMutation.isPending` 要到
 * `validateFields()` 之后才置位 ⇒ 校验在途连点会各发一次重置。重置密码与新建用户
 * 是两把**独立**的锁，互不串扰。挂起 validateFields 模拟同一帧双击；控制组首次
 * update 故意失败（Modal 保持打开），同实例再提交证明 finally 解锁。
 * toast 断言用 findAllByText，避免跨用例残留的 antd 通知串扰。
 */
describe('UserManagementPage 重置密码提交幂等（FORM-IDEM 反证）', () => {
  function hangValidateFields() {
    const originalUseForm = Form.useForm;
    const pending: Array<(v: unknown) => void> = [];
    const mockUseForm = (...args: unknown[]) => {
      const pair = originalUseForm(...(args as Parameters<typeof Form.useForm>));
      const instance = pair[0] as unknown as Record<string, unknown>;
      instance.validateFields = () =>
        new Promise((resolve) => { pending.push(resolve as (v: unknown) => void); });
      return pair;
    };
    const spy = vi.spyOn(Form, 'useForm').mockImplementation(
      mockUseForm as unknown as typeof Form.useForm,
    );
    return { pending, spy };
  }

  it('挂起 validateFields → 连点两次「确认重置」只 update 一次；解锁后可再次提交', async () => {
    const { pending, spy } = hangValidateFields();
    mockedUsers.update.mockRejectedValueOnce(new Error('首次重置失败'));
    mockedUsers.update.mockResolvedValue(makeUser({}) as never);
    try {
      renderPage();
      await screen.findByText('alice');

      const row = screen.getByText('alice').closest('tr') as HTMLElement;
      fireEvent.click(findBtn(row, '重置密码')!);
      await screen.findByPlaceholderText('请输入新密码');

      // 两次点击都落在校验在途窗口：loading={resetPwdMutation.isPending} 此刻仍为 false
      fireEvent.click(findBtn(document.body, '确认重置')!);
      fireEvent.click(findBtn(document.body, '确认重置')!);
      expect(pending).toHaveLength(1); // 第二次点击必须被独立 ref 锁挡掉

      pending.splice(0).forEach((resolve) => resolve({ newPassword: 'NewPass1!' }));
      await waitFor(() => expect(mockedUsers.update).toHaveBeenCalledTimes(1));
      expect((await screen.findAllByText('首次重置失败')).length).toBeGreaterThan(0);
      // 首次失败 ⇒ setResetPwdModalOpen(false)（onSuccess）未执行 ⇒ 控制组复用同一实例

      fireEvent.click(findBtn(document.body, '确认重置')!);
      expect(pending).toHaveLength(1); // 锁已在 finally 释放
      pending.splice(0).forEach((resolve) => resolve({ newPassword: 'NewPass1!' }));
      await waitFor(() => expect(mockedUsers.update).toHaveBeenCalledTimes(2));
    } finally {
      spy.mockRestore();
    }
  });
});
