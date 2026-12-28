/**
 * P3 中台管控 · 能力注册表页面单测。
 *
 * 覆盖：列表字段渲染、ADMIN 按钮门控、创建 Modal 的 DTO（含 scope 组合）、
 * managed⇒L3 前端拦截、resolve 生效配置与决策徽标、dump 三栏审计表格。
 * API 全部按后端 6 条路由契约 mock，不触网。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CapabilitiesPage from '../pages/CapabilitiesPage';
import { capabilitiesApi, type Capability, type CapabilityDump } from '../api/capabilities';
import { client } from '../api/client';
import { useIsMobile } from '../hooks/useIsMobile';
import { message } from '../utils/toast';
import i18n from '../i18n';
import type { AuthUser } from '../store/auth';

const authState = vi.hoisted(() => ({
  user: { id: 7, username: 'tester', role: 'user' } as AuthUser | null,
}));

vi.mock('../api/capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/capabilities')>();
  return {
    ...actual,
    capabilitiesApi: {
      list: vi.fn(),
      // R38：浏览面走分页信封 + 详情读口（非 ADMIN 用例会渲染市场页签）。
      page: vi.fn(),
      detail: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      resolve: vi.fn(),
      dump: vi.fn(),
      transfer: vi.fn(),
    },
  };
});

vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

// `useIsMobile` 统一 mock：既有桌面前提显式钉成 false，移动场景显式 true，
// 不再依赖 jsdom 的 matchMedia 桩是否恰好是 false。
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: vi.fn() }));

vi.mock('../store/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/auth')>();
  const fakeHook = ((
    selector?: (s: ReturnType<typeof actual.useAuthStore.getState>) => unknown,
  ) =>
    selector
      ? selector({ ...actual.useAuthStore.getState(), user: authState.user })
      : (undefined as never)) as typeof actual.useAuthStore;
  return { ...actual, useAuthStore: Object.assign(fakeHook, actual.useAuthStore) };
});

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

const CAPS: Capability[] = [
  {
    id: '11111111-2222-4333-8444-555555555555',
    key: 'browser',
    kind: 'mcp',
    label: '浏览器能力',
    description: '浏览器自动化',
    version: '1.2.0',
    source: { type: 'builtin' },
    visibility: 'global',
    scope: { mode: 'managed', guidance: 'L2' },
    manifest: { timeout: 60 },
    enabled: true,
    createdBy: null,
    owner: null,
    backer: null,
    versionPin: null,
    attestation: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  },
  {
    id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    key: 'filesystem',
    kind: 'skill',
    label: '文件能力',
    description: null,
    version: '2.0.0',
    source: { type: 'registry', ref: 'local' },
    visibility: 'private',
    scope: { mode: 'self_service', guidance: 'L3' },
    manifest: {},
    enabled: false,
    createdBy: null,
    owner: null,
    backer: null,
    versionPin: null,
    attestation: null,
    createdAt: '2026-01-03T00:00:00.000Z',
    updatedAt: '2026-01-03T00:00:00.000Z',
  },
];

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CapabilitiesPage />
    </QueryClientProvider>,
  );
}

/** 从 antd Select 的下拉里点选一个选项（jsdom 没有真实点击定位）。 */
async function chooseOption(selectTestId: string, optionText: string) {
  const root = screen.getByTestId(selectTestId);
  // 当前 antd 版本的 Select 把 data-* 透传到外层容器，内部触发层是
  // .ant-select-content（旧版是 .ant-select-selector），两种结构都兼容。
  const target =
    (root.querySelector('.ant-select-selector') as HTMLElement | null) ??
    (root.querySelector('.ant-select-content') as HTMLElement | null) ??
    root;
  fireEvent.mouseDown(target);
  const option = await screen.findByText(optionText, {
    selector: '.ant-select-item-option-content',
  });
  fireEvent.click(option);
}

async function openCreateModal() {
  fireEvent.click(screen.getByRole('button', { name: /新建能力/ }));
  return screen.findByRole('dialog');
}

async function openTransferModal() {
  fireEvent.click(screen.getByRole('button', { name: '移交能力 browser' }));
  return screen.findByRole('dialog');
}

beforeEach(async () => {
  await i18n.changeLanguage('zh');
  vi.mocked(useIsMobile).mockReturnValue(false);
  // R38：页面拆成「市场（浏览）」+「治理（ADMIN）」两个页签后，本文件的既有用例
  // 断言的是**治理面**内容（表格/治理列/resolve/dump），故缺省主体取 ADMIN
  // （它也是拆分前的唯一视图）。角色差异由专门的「非 ADMIN」用例显式切换。
  authState.user = { id: 7, username: 'tester', role: 'admin' };
  vi.mocked(capabilitiesApi.list).mockReset().mockResolvedValue(CAPS);
  vi.mocked(capabilitiesApi.page).mockReset().mockResolvedValue({
    list: CAPS,
    items: CAPS,
    total: CAPS.length,
    page: 1,
    pageSize: 20,
    totalPages: 1,
  });
  vi.mocked(capabilitiesApi.create).mockReset().mockResolvedValue(CAPS[0]);
  vi.mocked(capabilitiesApi.update).mockReset().mockResolvedValue(CAPS[0]);
  vi.mocked(capabilitiesApi.remove).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(capabilitiesApi.transfer).mockReset().mockResolvedValue(CAPS[0]);
  vi.mocked(capabilitiesApi.resolve).mockReset().mockResolvedValue({
    key: 'browser',
    effective: { timeout: 60, model: 'gpt-x' },
    decision: 'ask',
  });
  vi.mocked(capabilitiesApi.dump).mockReset().mockResolvedValue({
    key: 'browser',
    dump: [
      {
        field: 'timeout',
        layers: [
          { name: 'managed', value: 60 },
          { name: 'project', value: 45 },
        ],
        effective: 45,
        source: 'project',
        rule: 'replace',
      },
      {
        field: 'apiKey',
        layers: [{ name: 'managed', value: '<redacted>' }],
        effective: '<redacted>',
        source: 'managed',
        rule: 'replace',
      },
    ] satisfies CapabilityDump['dump'],
  });
  vi.mocked(message.success).mockClear();
  vi.mocked(message.error).mockClear();
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('zh');
});

describe('能力注册表页面', () => {
  it('列表渲染 key / kind / label / version / visibility / 作用域 / 启用状态', async () => {
    renderPage();
    await screen.findByText('browser');
    expect(screen.getByText('浏览器能力')).toBeTruthy();
    expect(screen.getByText('1.2.0')).toBeTruthy();
    expect(screen.getByText('全局（global）')).toBeTruthy();
    expect(screen.getByText('MCP 服务（mcp）')).toBeTruthy();
    expect(screen.getByTestId('cap-scope-browser').textContent).toContain('强监管（managed）');
    expect(screen.getByTestId('cap-scope-browser').textContent).toContain('L2 · 需确认');
    expect(screen.getByTestId('cap-scope-filesystem').textContent).toContain('自治（self_service） × L3 · 高自治');
    expect(screen.getAllByText('启用').length).toBeGreaterThan(0);
    expect(screen.getAllByText('停用').length).toBeGreaterThan(0);
  });

  it('非 ADMIN 看不到新建/编辑/删除按钮，ADMIN 可见', async () => {
    // R38 / P0-1：非 ADMIN 只有「市场（浏览）」页签——它既没有治理页签，
    // 也没有任何 ADMIN 动作（新建/编辑/删除/移交/启停）。这比"藏按钮"更强：
    // 治理面对非 ADMIN 根本不挂载。
    authState.user = { id: 7, username: 'tester', role: 'user' };
    renderPage();
    await screen.findByTestId('capabilities-market');
    expect(screen.queryByRole('tab', { name: '治理（ADMIN）' })).toBeNull();
    expect(screen.queryByRole('button', { name: /新建能力/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '编辑' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除能力 browser' })).toBeNull();

    cleanup();
    authState.user = { id: 7, username: 'tester', role: 'admin' };
    renderPage();
    await screen.findByText('browser');
    expect(screen.getByRole('button', { name: /新建能力/ })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '编辑' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '删除能力 browser' })).toBeTruthy();
  });

  it('ADMIN 操作列 fixed=right：横向滚动时仍贴右', async () => {
    authState.user = { id: 7, username: 'tester', role: 'admin' };
    renderPage();
    await screen.findByText('browser');

    const actionTh = (Array.from(document.querySelectorAll('.ant-table-thead th')) as HTMLElement[])
      .find((th) => (th.textContent ?? '').trim() === '操作');
    expect(actionTh).toBeTruthy();
    // antd v6 右固定列的类名（旧版 -right 已更名为 -end）。
    expect(actionTh!.className).toContain('ant-table-cell-fix-end');
  });

  it('创建 Modal 提交正确 DTO（含 scope 组合与 JSON manifest）', async () => {
    authState.user = { id: 7, username: 'tester', role: 'admin' };
    renderPage();
    await screen.findByText('browser');
    const dialog = await openCreateModal();

    fireEvent.change(within(dialog).getByTestId('cap-key'), { target: { value: 'new_cap' } });
    fireEvent.change(within(dialog).getByTestId('cap-label'), { target: { value: '开发者工具' } });
    fireEvent.change(within(dialog).getByTestId('cap-manifest'), {
      target: { value: '{"timeout": 30}' },
    });
    await chooseOption('cap-kind', 'MCP 服务（mcp）');
    await chooseOption('cap-visibility', '项目（project）');
    await chooseOption('cap-scope-mode', '强监管（managed）');
    await chooseOption('cap-guidance', 'L2 · 需确认');
    await chooseOption('cap-source-type', '登记处（registry）');

    fireEvent.click(within(dialog).getByRole('button', { name: /提\s*交/ }));
    await waitFor(() => {
      expect(capabilitiesApi.create).toHaveBeenCalledTimes(1);
    });
    expect(capabilitiesApi.create).toHaveBeenCalledWith({
      key: 'new_cap',
      kind: 'mcp',
      label: '开发者工具',
      version: '1.0.0',
      visibility: 'project',
      scope: { mode: 'managed', guidance: 'L2' },
      source: { type: 'registry' },
      manifest: { timeout: 30 },
    });
    await waitFor(() => {
      expect(message.success).toHaveBeenCalled();
    });
  });

  it('managed + L3 在前端被拦住，不发创建请求', async () => {
    authState.user = { id: 7, username: 'tester', role: 'admin' };
    renderPage();
    await screen.findByText('browser');
    const dialog = await openCreateModal();

    fireEvent.change(within(dialog).getByTestId('cap-key'), { target: { value: 'bad_cap' } });
    fireEvent.change(within(dialog).getByTestId('cap-label'), { target: { value: '非法组合' } });
    await chooseOption('cap-scope-mode', '强监管（managed）');
    await chooseOption('cap-guidance', 'L3 · 高自治');

    fireEvent.click(within(dialog).getByRole('button', { name: /提\s*交/ }));
    await waitFor(() => {
      expect(message.error).toHaveBeenCalledWith(
        expect.stringContaining('L3'),
      );
    });
    expect(capabilitiesApi.create).not.toHaveBeenCalled();
  });

  it('resolve 区展示生效配置 JSON 与决策徽标', async () => {
    renderPage();
    await screen.findByText('browser');
    fireEvent.change(screen.getByTestId('resolve-project'), {
      target: { value: '{"timeout": 45}' },
    });
    fireEvent.click(screen.getByTestId('resolve-submit'));

    const result = await screen.findByTestId('resolve-result');
    expect(capabilitiesApi.resolve).toHaveBeenCalledWith({
      key: 'browser',
      layers: [
        { name: 'managed', config: {} },
        { name: 'project', config: { timeout: 45 } },
      ],
    });
    expect(within(result).getByTestId('resolve-decision').textContent).toContain('ask');
    expect(within(result).getByTestId('resolve-effective').textContent).toContain('gpt-x');
    expect(within(result).getByTestId('resolve-effective').textContent).toContain('timeout');
  });

  it('dump 区渲染字段 / 各层来源值 / 生效值 / 来源 / 规则三栏表格', async () => {
    renderPage();
    await screen.findByText('browser');
    fireEvent.click(screen.getByTestId('dump-submit'));

    const table = await screen.findByTestId('dump-table');
    expect(within(table).getByText('各层来源值')).toBeTruthy();
    expect(within(table).getByText('生效值')).toBeTruthy();
    expect(within(table).getByText('生效来源')).toBeTruthy();
    expect(within(table).getByText('合并规则')).toBeTruthy();
    expect(within(table).getAllByTestId('dump-layer-managed')[0].textContent).toContain('60');
    expect(within(table).getByTestId('dump-layer-project').textContent).toContain('45');
    expect(within(table).getAllByText('<redacted>').length).toBeGreaterThan(0);
    expect(capabilitiesApi.dump).toHaveBeenCalledWith('browser', {});
  });

  it('transfer client 命中 POST /capabilities/:id/transfer 且 body 逐字对齐 DTO', async () => {
    const actual = await vi.importActual<typeof import('../api/capabilities')>('../api/capabilities');
    const post = vi.spyOn(client, 'post').mockResolvedValue(CAPS[0]);
    try {
      await actual.capabilitiesApi.transfer('cap-1', { owner: 'alice', backer: 'team-a' });
      expect(post).toHaveBeenCalledWith('/capabilities/cap-1/transfer', {
        owner: 'alice',
        backer: 'team-a',
      });
    } finally {
      post.mockRestore();
    }
  });

  it('点移交 → Modal → 填 owner/backer → 提交命中 transfer 并刷新列表', async () => {
    authState.user = { id: 7, username: 'tester', role: 'admin' };
    renderPage();
    await screen.findByText('browser');
    expect(capabilitiesApi.list).toHaveBeenCalledTimes(1);

    const dialog = await openTransferModal();
    fireEvent.change(within(dialog).getByTestId('transfer-owner'), { target: { value: 'alice' } });
    fireEvent.change(within(dialog).getByTestId('transfer-backer'), { target: { value: 'team-a' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /提\s*交/ }));

    await waitFor(() => {
      expect(capabilitiesApi.transfer).toHaveBeenCalledWith(CAPS[0].id, {
        owner: 'alice',
        backer: 'team-a',
      });
    });
    await waitFor(() => {
      expect(capabilitiesApi.list).toHaveBeenCalledTimes(2);
    });
    expect(message.success).toHaveBeenCalled();
  });

  it('owner / backer 任一为空时提交按钮禁用且不发请求', async () => {
    authState.user = { id: 7, username: 'tester', role: 'admin' };
    renderPage();
    await screen.findByText('browser');
    const dialog = await openTransferModal();
    const submit = within(dialog).getByRole('button', { name: /提\s*交/ }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(capabilitiesApi.transfer).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByTestId('transfer-owner'), { target: { value: 'alice' } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(dialog).getByTestId('transfer-backer'), { target: { value: 'team-a' } });
    expect(submit.disabled).toBe(false);
    expect(capabilitiesApi.transfer).not.toHaveBeenCalled();
  });

  it('transfer 报错时不刷新列表并显示错误提示', async () => {
    authState.user = { id: 7, username: 'tester', role: 'admin' };
    vi.mocked(capabilitiesApi.transfer).mockReset().mockRejectedValue(new Error('boom'));
    renderPage();
    await screen.findByText('browser');
    expect(capabilitiesApi.list).toHaveBeenCalledTimes(1);

    const dialog = await openTransferModal();
    fireEvent.change(within(dialog).getByTestId('transfer-owner'), { target: { value: 'alice' } });
    fireEvent.change(within(dialog).getByTestId('transfer-backer'), { target: { value: 'team-a' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /提\s*交/ }));

    await waitFor(() => {
      expect(message.error).toHaveBeenCalled();
    });
    expect(capabilitiesApi.list).toHaveBeenCalledTimes(1);
  });

  it('英文界面 kind/visibility/scope/guidance 四类枚举本地化', async () => {
    await i18n.changeLanguage('en');
    renderPage();
    await screen.findByText('browser');

    expect(screen.getByText('MCP server')).toBeTruthy();
    expect(screen.getByText('Global')).toBeTruthy();
    expect(screen.getByTestId('cap-scope-browser').textContent).toContain('Managed');
    expect(screen.getByTestId('cap-scope-browser').textContent).toContain('L2 · Confirmation required');
    expect(screen.getByTestId('cap-scope-filesystem').textContent).toContain('Self-service × L3 · High autonomy');
  });

  it('当前 key 被删除后 resolve/dump 默认 key 重置到剩余首项', async () => {
    renderPage();
    await screen.findByText('browser');
    fireEvent.click(screen.getByTestId('resolve-submit'));
    await waitFor(() =>
      expect(capabilitiesApi.resolve).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'browser' }),
      ),
    );

    vi.mocked(capabilitiesApi.list).mockResolvedValue([CAPS[1]]);
    fireEvent.click(screen.getByRole('button', { name: /刷新/ }));
    await waitFor(() => expect(screen.queryByText('browser')).toBeNull());

    fireEvent.click(screen.getByTestId('resolve-submit'));
    await waitFor(() =>
      expect(capabilitiesApi.resolve).toHaveBeenLastCalledWith(
        expect.objectContaining({ key: 'filesystem' }),
      ),
    );
  });

  it('停用必须二次确认：取消不发 PATCH，确认才写 enabled=false', async () => {
    authState.user = { id: 7, username: 'tester', role: 'admin' };
    renderPage();
    await screen.findByText('browser');

    const toggle = screen.getByRole('button', { name: '停用' });
    fireEvent.click(toggle);
    let pop = await waitFor(() => {
      const el = document.querySelector('.ant-popover') ?? document.querySelector('.ant-popconfirm');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    // 测试环境可能未加载 locales（t 返回 key）或已加载（返回中文），两者都证明确认框走了停用分支。
    expect(pop.textContent).toMatch(/capabilities\.toggle\.confirmDisable|确认停用能力/);
    const cancel = Array.from(pop.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').replace(/\s/g, '').includes('取消'),
    ) as HTMLButtonElement;
    fireEvent.click(cancel);
    await waitFor(() => expect(capabilitiesApi.update).not.toHaveBeenCalled());

    fireEvent.click(toggle);
    pop = await waitFor(() => {
      const el = document.querySelector('.ant-popover') ?? document.querySelector('.ant-popconfirm');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const ok = pop.querySelector('.ant-btn-primary') as HTMLButtonElement;
    expect(ok).toBeTruthy();
    fireEvent.click(ok);
    await waitFor(() =>
      expect(capabilitiesApi.update).toHaveBeenCalledWith(CAPS[0].id, { enabled: false }),
    );
  });
});

describe('能力注册表移动端卡片列表（MOBILE-CARD-01）', () => {
  it('≤768 渲染卡片列表而非表格，ADMIN 编辑/移交/停用/删除齐全，删除走二次确认', async () => {
    // 反证：修复前的 `CapabilityTableCard` 没有 `isMobile` 分支——同样的
    // `useIsMobile=true` 下仍渲染 `capabilities-table`，且页面上不存在
    // `capabilities-mobile-list`。下面前两条断言在旧代码上必红。
    authState.user = { id: 7, username: 'tester', role: 'admin' };
    vi.mocked(useIsMobile).mockReturnValue(true);
    vi.mocked(capabilitiesApi.list).mockResolvedValue([CAPS[0]]);
    renderPage();

    // 先等数据落到卡片（首屏先是 skeleton，不能拿加载态容器当最终态）。
    await screen.findByText('浏览器能力');
    const list = screen.getByTestId('capabilities-mobile-list');
    expect(screen.queryByTestId('capabilities-table')).toBeNull();
    expect(within(list).getByText('browser')).toBeTruthy();
    expect(within(list).getByText('浏览器能力')).toBeTruthy();
    expect(within(list).getByText('启用')).toBeTruthy();
    expect(within(list).getByTestId('cap-mobile-edit-browser')).toBeTruthy();
    expect(within(list).getByTestId('cap-mobile-transfer-browser')).toBeTruthy();
    expect(within(list).getByTestId('cap-mobile-toggle-browser')).toBeTruthy();
    expect(within(list).getByTestId('cap-mobile-delete-browser')).toBeTruthy();

    fireEvent.click(within(list).getByTestId('cap-mobile-delete-browser'));
    const pop = await waitFor(() => {
      const el = document.querySelector('.ant-popover') ?? document.querySelector('.ant-popconfirm');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(pop.textContent).toMatch(/capabilities\.delete\.confirm|确认删除/);
    // 只到 Popconfirm，不真正执行删除。
    expect(capabilitiesApi.remove).not.toHaveBeenCalled();
  });

  it('≤768 dump 渲染卡片列表而非表格，字段/分层/生效值/来源/规则可读', async () => {
    // 反证：修复前的 `CapabilityDumpCard` 没有 `isMobile` 分支——同样的
    // `useIsMobile=true` 下仍渲染 `dump-table`，且页面上不存在
    // `cap-dump-mobile-list`。下面前两条断言在旧代码上必红。
    vi.mocked(useIsMobile).mockReturnValue(true);
    vi.mocked(capabilitiesApi.dump).mockResolvedValue({
      key: 'browser',
      dump: [
        {
          field: 'timeout',
          layers: [{ name: 'managed', value: 60 }],
          effective: 60,
          source: 'managed',
          rule: 'override',
        },
      ],
    } as unknown as CapabilityDump);
    renderPage();
    await screen.findByText('browser');
    fireEvent.click(screen.getByTestId('dump-submit'));

    const list = await screen.findByTestId('cap-dump-mobile-list');
    expect(screen.queryByTestId('dump-table')).toBeNull();
    expect(within(list).getByText('timeout')).toBeTruthy();
    expect(within(list).getByText('各层来源值')).toBeTruthy();
    expect(within(list).getByTestId('dump-layer-managed').textContent).toContain('managed：60');
    expect(within(list).getByText('生效值')).toBeTruthy();
    expect(within(list).getByText('60')).toBeTruthy();
    expect(within(list).getByText('生效来源')).toBeTruthy();
    expect(within(list).getByText('managed')).toBeTruthy();
    expect(within(list).getByText('合并规则')).toBeTruthy();
    expect(within(list).getByText('override')).toBeTruthy();
  });

  it('移动端读失败不渲染「暂无已登记的能力」，错误只由 Alert 承担', async () => {
    vi.mocked(useIsMobile).mockReturnValue(true);
    vi.mocked(capabilitiesApi.list).mockRejectedValue(new Error('网关超时'));
    renderPage();

    expect(await screen.findByText('能力列表加载失败')).toBeTruthy();
    expect(screen.getByTestId('capabilities-mobile-list')).toBeTruthy();
    expect(screen.queryByText('暂无已登记的能力')).toBeNull();
  });

  it('权限面审查弹窗在父组件重渲染时保持 previousManifest 引用稳定，不重复触发 diff 或清空勾选', async () => {
    const emptySurface = {
      tools: [],
      dangerousFlags: [],
      egressHosts: [],
      envKeys: [],
      fsScopes: [],
      hooks: [],
      mcpServers: [],
    };
    const postSpy = vi.spyOn(client, 'post').mockResolvedValue({
      hasWidening: true,
      added: { ...emptySurface, tools: ['browser.navigate'] },
      removed: emptySurface,
      previousSurface: emptySurface,
      nextSurface: { ...emptySurface, tools: ['browser.navigate'] },
      previousHash: '0'.repeat(64),
      nextHash: 'a'.repeat(64),
      riskLevel: 'high',
      highRiskReasons: ['Added browser.navigate tool'],
      acceptedSurfaceHash: null,
      requiresConsent: true,
      consent: null,
    });

    try {
      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const { rerender } = render(
        <QueryClientProvider client={qc}>
          <CapabilitiesPage />
        </QueryClientProvider>,
      );

      await screen.findByText('浏览器能力');
      // Select row with non-empty manifest (`CAPS[0].manifest = { timeout: 60 }`)
      fireEvent.click(screen.getByText('浏览器能力'));
      fireEvent.click(screen.getByTestId('capabilities-surface-consent-btn'));

      const consentCheckbox = await screen.findByTestId(
        'capability-surface-consent-ack',
      );
      expect(postSpy).toHaveBeenCalledTimes(1);
      expect(postSpy).toHaveBeenCalledWith(
        '/capabilities/surface/diff',
        expect.objectContaining({
          previousManifest: {},
          nextManifest: { timeout: 60 },
        }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );

      fireEvent.click(consentCheckbox);
      expect((consentCheckbox as HTMLInputElement).checked).toBe(true);

      // Trigger parent re-render while modal is open
      rerender(
        <QueryClientProvider client={qc}>
          <CapabilitiesPage />
        </QueryClientProvider>,
      );

      await new Promise((r) => setTimeout(r, 0));
      expect(postSpy).toHaveBeenCalledTimes(1);
      expect(
        (
          screen.getByTestId(
            'capability-surface-consent-ack',
          ) as HTMLInputElement
        ).checked,
      ).toBe(true);
    } finally {
      postSpy.mockRestore();
    }
  });
});
