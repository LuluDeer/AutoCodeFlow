/**
 * QA-03 第一阶段：AuditLogPage（pages/audit）组件测试扩面（此前零覆盖）。
 *
 * 覆盖核心交互：
 *  1) 列表渲染（操作人+IP / 结果 Tag 双态 / 资源ID 截断 / 时间本地化）；
 *  2) 分页（total 文案 + 翻页触发带 page 参数的重新查询）；
 *  3) 筛选链路（关键词输入 → 搜索按钮点击 → 查询串含 action/username/
 *     resource 参数 + 重置按钮出现并清空）；
 *  4) 详情 Modal（detail 非空渲染「查看」→ Modal 展示 JSON；空 detail 不渲染按钮）；
 *  5) 空态（「暂无审计记录」+ UI-08 PageSkeleton 首屏形态）。
 *
 * 页面消费裸 client.get（/audit?qs），mock api/client 层（对齐
 * notification-silences 先例）；useQuery 页面用 QueryClientProvider 包裹。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import AuditLogPage from '../pages/audit';
import { formatAuditIp } from '../pages/audit/resourceOptions';
import { client } from '../api/client';
import { message } from '../utils/toast';
import dayjs from 'dayjs';
import { eventsRangeToSinceUntil } from '../utils/timeRange';

vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
const mockedClient = vi.mocked(client, true);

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

const makeLog = (over: Record<string, unknown>) => ({
  id: 1,
  action: 'task.create',
  resource: 'task',
  resourceId: 'abcd1234-5678-90ab-cdef-1234567890ab',
  userId: 1,
  username: 'root',
  ip: '10.0.0.1',
  result: 'success',
  detail: undefined as Record<string, unknown> | undefined,
  createdAt: '2026-09-07T10:00:00Z',
  ...over,
});

function renderPage(entries: string[] = ['/']) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // AUDIT-03：资源ID 列改用 react-router <Link> 跳转详情页 → 渲染需 Router 上下文
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={entries}>
        <AuditLogPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const findBtn = (root: ParentNode, text: string): HTMLButtonElement | null =>
  (Array.from(root.querySelectorAll('button')) as HTMLButtonElement[]).find(
    (b) => (b.textContent ?? '').replace(/\s/g, '') === text,
  ) ?? null;

/** 读取最近一次 /audit 查询的 URL 查询串 */
function lastAuditQuery(): string {
  const calls = mockedClient.get.mock.calls.filter(([url]) => String(url).startsWith('/audit'));
  return String(calls[calls.length - 1]?.[0] ?? '');
}

/** 读取最近一次 /audit/actions（动作清单）请求的 URL */
function lastActionsQuery(): string {
  const calls = mockedClient.get.mock.calls.filter(([url]) => String(url).startsWith('/audit/actions'));
  return String(calls[calls.length - 1]?.[0] ?? '');
}

/**
 * R67-A1：定位 action 过滤器（tags 模式 Select）的根节点。
 *
 * 不能像改造前那样用 `getByPlaceholderText('操作关键词')`：antd 6 的 Select 把
 * placeholder 渲染成**浮层文本**（`.ant-select-placeholder`），input 上没有
 * placeholder 属性——而且一旦选中值，那段文本就消失了。`.ant-select-multiple`
 * 只出现在本页唯一的多选/可自由输入控件上（资源类型、执行结果都是单选），
 * 故选它做稳定锚点。
 */
function actionSelect(): HTMLElement {
  const root = document.querySelector('.ant-select-multiple') as HTMLElement | null;
  expect(root, '未找到 action 过滤器（tags 模式 Select）').toBeTruthy();
  return root!;
}

/**
 * R67-A1：往 action 过滤器里**自由输入**一个关键词。
 *
 * 该过滤器已从 Input 换成 tags 模式 Select：键入的文字要**回车**才会成为一个 tag
 * （= 一个过滤值），change 只更新搜索词。这是真实用户手势的等价物（打字 + Enter），
 * 也是"自由输入没有被下拉吃掉"的可执行证据。
 */
function typeActionKeyword(value: string) {
  const input = actionSelect().querySelector('input') as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
}

/** R67-A1：点掉 action 上的 tag（tags 模式的「×」）——清草稿但不触发搜索。 */
function clearActionDraft() {
  const remove = actionSelect().querySelector('.ant-select-selection-item-remove') as HTMLElement | null;
  expect(remove, '未找到 action tag 的移除按钮').toBeTruthy();
  // antd 6 的 tag 移除走 onClick（mouseDown 不会触发移除）
  fireEvent.click(remove!);
}

/**
 * resource 过滤器（tags 模式 Select）的根节点。
 *
 * 页面现在有两个 `.ant-select-multiple`（action/resource 各一个，按 DOM 顺序），
 * action 由 actionSelect() 取第 1 个，resource 取第 2 个。不用 placeholder 反查——
 * 一旦选中 tag，placeholder 文案就消失，锚点会失效。
 */
function resourceSelect(): HTMLElement {
  const root = document.querySelectorAll('.ant-select-multiple')[1] as HTMLElement | undefined;
  expect(root, '未找到 resource 过滤器（tags 模式 Select）').toBeTruthy();
  return root!;
}

/** 往 resource 过滤器里自由输入一个 token 并回车成 tag。 */
async function typeResourceToken(value: string) {
  const input = resourceSelect().querySelector('input') as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
  // React 自动批处理下必须等一拍再做下一次输入：否则连续两次 change 会基于同一份
  // 未刷新的内部 state，第二次回车提交的仍是第一个 token。
  await waitFor(() => {
    const tags = Array.from(resourceSelect().querySelectorAll('.ant-select-selection-item'));
    expect(tags.some((t) => (t.textContent ?? '').trim() === value)).toBe(true);
  });
}

/** 输入缩小范围后，从下拉里点选一个已知 resource（tags 模式下新建项与清单项同名，取后者）。 */
async function pickResourceOption(text: string) {
  const options = await screen.findAllByText(text, { selector: '.ant-select-item-option-content' });
  fireEvent.click(options[options.length - 1]);
}

beforeEach(() => {
  mockedClient.get.mockReset().mockResolvedValue({
    data: [
      makeLog({}),
      makeLog({
        id: 2,
        action: 'legacy.unknown_action',
        resource: 'config',
        username: 'dev',
        ip: '10.0.0.2',
        result: 'failure',
        detail: { before: { a: 1 }, after: { a: 2 } },
      }),
      makeLog({ id: 3, action: 'executor.delete', resource: 'executor', resourceId: undefined, detail: {} }),
      // P2 溯源修复：存量行 username 为空但 userId 非空 → 显示「#<userId>」
      makeLog({ id: 4, action: 'application.update', resource: 'application', username: null, userId: 7, ip: undefined }),
      // 真正无操作人（username/userId 均空）→ 仍显示「系统」Tag
      makeLog({ id: 5, action: 'application.deploy', resource: 'application', username: null, userId: null, ip: undefined }),
    ],
    total: 5,
  } as never);
});

afterEach(() => {
  cleanup();
});

describe('AuditLogPage 列表渲染（QA-03）', () => {
  it('渲染操作人/IP、结果 Tag 双态、资源ID 截断与分页 total', async () => {
    renderPage();
    expect(await screen.findByText('创建任务')).toBeTruthy();
    expect(screen.getByText('legacy.unknown_action')).toBeTruthy();
    // 成功/失败 Tag
    expect(screen.getAllByText('成功').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('失败').length).toBeGreaterThanOrEqual(1);
    // 资源ID >8 字符截断为前 8 位+省略号（Tooltip 悬浮层同文案 → 容忍多命中）
    expect(screen.getAllByText(/abcd1234…/).length).toBeGreaterThanOrEqual(1);
    // 资源ID 缺省显示 —
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1);
    // P2 溯源修复：username 为空但 userId=7 的存量行显示「#7」可追溯形态，
    // 不再误标「系统」；真正无操作人行（userId 也空）才显示系统 Tag。
    expect(screen.getByText('#7')).toBeTruthy();
    expect(screen.getByText('系统（调度器/API）')).toBeTruthy();
    // 分页 total
    expect(screen.getByText('共 5 条')).toBeTruthy();
  });

  it('detail 非空渲染「查看」按钮，空/缺省 detail 不渲染', async () => {
    renderPage();
    await screen.findByText('创建任务');
    // 行2（legacy.unknown_action 有 detail）有查看；行1/3 无 detail 或空对象 → 无按钮
    const viewButtons = (Array.from(document.querySelectorAll('button')) as HTMLButtonElement[])
      .filter((b) => (b.textContent ?? '').replace(/\s/g, '') === '查看');
    expect(viewButtons.length).toBe(1);
  });

  it('点「查看」打开详情 Modal 并以 JSON 展示 detail', async () => {
    renderPage();
    await screen.findByText('legacy.unknown_action');

    const viewButtons = (Array.from(document.querySelectorAll('button')) as HTMLButtonElement[])
      .filter((b) => (b.textContent ?? '').replace(/\s/g, '') === '查看');
    fireEvent.click(viewButtons[0]);

    // Modal 标题「详情」（页头描述等处同名风险 → findAllByText 取首个，
    // 断言 JSON 内容出现即代表 modal 打开）
    await screen.findByText(/"before"/);
    expect(screen.getAllByText('详情').length).toBeGreaterThanOrEqual(1);
  });
});

describe('AuditLogPage 筛选链路（QA-03）', () => {
  it('输入关键词+操作人后点搜索 → 查询串携带 action/username 参数并回到第 1 页', async () => {
    renderPage();
    await screen.findByText('创建任务');

    typeActionKeyword('task');
    fireEvent.change(screen.getByPlaceholderText('操作人'), { target: { value: 'root' } });
    fireEvent.click(findBtn(document.body, '搜索')!);

    await waitFor(() => {
      const qs = lastAuditQuery();
      expect(qs).toContain('actionLike=task');
      expect(qs).toContain('username=root');
      expect(qs).toContain('page=1');
    });
  });

  it('筛选后出现「重置」按钮，点击清空条件重新查询（无筛选参数）', async () => {
    renderPage();
    await screen.findByText('创建任务');

    typeActionKeyword('task');
    fireEvent.click(findBtn(document.body, '搜索')!);
    await waitFor(() => {
      expect(lastAuditQuery()).toContain('actionLike=task');
    });

    fireEvent.click(findBtn(document.body, '重置')!);
    await waitFor(() => {
      const qs = lastAuditQuery();
      expect(qs).not.toContain('action=');
      expect(qs).toContain('page=1');
    });
  });

  it('资源类型选择后查询串携带 resource 参数', async () => {
    renderPage();
    await screen.findByText('创建任务');

    await typeResourceToken('executor');
    fireEvent.click(findBtn(document.body, '搜索')!);

    await waitFor(() => {
      expect(lastAuditQuery()).toContain('resource=executor');
    });
  });
});

describe('审计 resource 筛选（完整清单 + 任意 token + 深链）', () => {
  it('?resource=sop 深链：首屏请求即带 resource=sop（无需点选）', async () => {
    renderPage(['/?resource=sop']);
    await waitFor(() => {
      expect(lastAuditQuery()).toContain('resource=sop');
    });
  });

  it('tags 自由输入自定义 resource（不在清单里）也能进查询', async () => {
    renderPage();
    await screen.findByText('创建任务');

    await typeResourceToken('custom_thing');
    fireEvent.click(findBtn(document.body, '搜索')!);
    await waitFor(() => {
      expect(lastAuditQuery()).toContain('resource=custom_thing');
    });
  });

  it('从完整清单点选 resource（分组 option 可见）', async () => {
    renderPage();
    await screen.findByText('创建任务');

    // 25 个分组 option 在 jsdom 下受 rc-virtual-list 可视区限制，先输入缩小范围再点选
    const input = resourceSelect().querySelector('input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'registry' } });
    fireEvent.mouseDown(resourceSelect());
    await pickResourceOption('registry');
    fireEvent.click(findBtn(document.body, '搜索')!);

    await waitFor(() => {
      expect(lastAuditQuery()).toContain('resource=registry');
    });
  });

  it('再选一个 resource = 替换（单选语义）：界面只留一个 tag，查询串只带最后一个', async () => {
    renderPage();
    await screen.findByText('创建任务');

    await typeResourceToken('sop');
    // 第二次从选项里点选：浮层展开时回车会解释为「选中高亮项」而非「提交输入文本」，
    // 点选才是「已有值时再选一个」的真实用户手势。
    const input = resourceSelect().querySelector('input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'api_key' } });
    fireEvent.mouseDown(resourceSelect());
    await pickResourceOption('api_key');
    expect(resourceSelect().querySelectorAll('.ant-select-selection-item')).toHaveLength(1);

    fireEvent.click(findBtn(document.body, '搜索')!);
    await waitFor(() => {
      const qs = lastAuditQuery();
      expect(qs).toContain('resource=api_key');
      expect(qs).not.toContain('resource=sop');
    });
  });
});

describe('AuditLogPage 分页（QA-03）', () => {
  it('翻页触发 page=2 的重新查询', async () => {
    // total=3、pageSize=20 只有 1 页 → fixture 换成跨页数据（beforeEach 的
    // mock 已被本用例的 mockResolvedValue 覆盖）
    mockedClient.get.mockResolvedValue({
      data: [makeLog({ id: 1, action: 'task.create' })],
      total: 21,
    } as never);
    renderPage();
    // 等 total 文案出现（此时分页器已渲染 page=2 的页码项）
    await screen.findByText('共 21 条');
    // 等一拍让分页器完成渲染（total 文案与页码项同批渲染，jsdom 偶发时序）
    await waitFor(() => {
      expect(document.body.querySelectorAll('li.ant-pagination-item').length).toBeGreaterThanOrEqual(2);
    });

    // antd v6 分页页码 li 内部是 <a> 非 button（diag 验证），点击 li 本体触发
    const page2 = document.body.querySelector('li.ant-pagination-item-2');
    expect(page2).toBeTruthy();
    fireEvent.click((page2!.querySelector('a, button') ?? page2) as HTMLElement);
    await waitFor(() => {
      expect(lastAuditQuery()).toContain('page=2');
    });
  });
});

// ─── AUTH-05: resourceId 精确筛选（与资源类型组合）──────────────────────────
describe('AUTH-05 资源ID 筛选', () => {
  it('输入资源ID后点搜索 → 查询串携带 resourceId 参数', async () => {
    renderPage();
    await screen.findByText('创建任务');

    fireEvent.change(screen.getByPlaceholderText('资源 ID'), {
      target: { value: 'exec-abc-123' },
    });
    fireEvent.click(findBtn(document.body, '搜索')!);

    await waitFor(() => {
      expect(lastAuditQuery()).toContain('resourceId=exec-abc-123');
    });
  });

  it('资源类型 + 资源ID 组合筛选 → 查询串同时携带 resource 与 resourceId', async () => {
    renderPage();
    await screen.findByText('创建任务');

    await typeResourceToken('executor');
    fireEvent.change(screen.getByPlaceholderText('资源 ID'), { target: { value: 'e-42' } });
    fireEvent.click(findBtn(document.body, '搜索')!);

    await waitFor(() => {
      const qs = lastAuditQuery();
      expect(qs).toContain('resource=executor');
      expect(qs).toContain('resourceId=e-42');
    });
  });

  it('重置后查询串不再携带 resourceId', async () => {
    renderPage();
    await screen.findByText('创建任务');

    fireEvent.change(screen.getByPlaceholderText('资源 ID'), { target: { value: 'e-42' } });
    fireEvent.click(findBtn(document.body, '搜索')!);
    await waitFor(() => {
      expect(lastAuditQuery()).toContain('resourceId=e-42');
    });

    fireEvent.click(findBtn(document.body, '重置')!);
    await waitFor(() => {
      expect(lastAuditQuery()).not.toContain('resourceId=');
    });
  });

  /**
   * AUDIT-HASFILTERS（审计 P2，2026-10-17）：「重置」按钮的可见性必须跟随
   * **已应用**的筛选（filters），而不是表单草稿（pending）。
   *
   * 缺陷现场：hasFilters 读 pending，而列表查询与 CSV 导出都用 filters。于是
   * 用户只在输入框里敲了字、还没点搜索时，「重置」按钮就出现了——暗示
   * 「当前有筛选」，但列表其实是全量；此时点导出，导出的也是全量数据。
   */
  it('AUDIT-HASFILTERS：只改输入框（未点搜索）不出现「重置」按钮', async () => {
    renderPage();
    await screen.findByText('创建任务');

    // 初始：无筛选 → 无重置按钮
    expect(findBtn(document.body, '重置')).toBeNull();

    // 只敲字（回车成 tag），不点搜索：草稿变了但筛选未应用 → 仍然不应出现
    typeActionKeyword('task');
    expect(findBtn(document.body, '重置')).toBeNull();

    // 点搜索 → 筛选真正应用 → 按钮出现
    fireEvent.click(findBtn(document.body, '搜索')!);
    await waitFor(() => {
      expect(findBtn(document.body, '重置')).toBeTruthy();
    });
  });

  it('AUDIT-HASFILTERS：应用筛选后再把草稿清空，「重置」按钮仍在（列表仍筛选中）', async () => {
    renderPage();
    await screen.findByText('创建任务');

    typeActionKeyword('task');
    fireEvent.click(findBtn(document.body, '搜索')!);
    await waitFor(() => {
      expect(lastAuditQuery()).toContain('actionLike=task');
    });

    // 把草稿里的 tag 清掉但**不**点搜索：列表仍是筛选态，按钮必须还在
    clearActionDraft();
    expect(findBtn(document.body, '重置')).toBeTruthy();
  });
});

describe('AuditLogPage 空态（QA-03 / UI-08）', () => {
  it('无记录渲染「暂无审计记录」空态', async () => {
    mockedClient.get.mockResolvedValue({ data: [], total: 0 } as never);
    renderPage();
    expect(await screen.findByText('暂无审计记录')).toBeTruthy();
  });
});

// ─── R5：审计主查询 500 ≠ 空库（真栈 1440/390 均复现）────────────────────────
describe('AuditLogPage 错误态（R5：加载失败不伪装成空数据）', () => {
  /**
   * 主列表请求 500；`/audit/actions` 正常返回（页面顶部动作下拉的独立 query）。
   *
   * 反证：修复前移动端 `rows.length === 0` 分支与桌面 `locale.emptyText` 都
   * 没有 `error` 门控，`tablePagination` / 自绘 pager 也未关闭——因此错误块
   * 下面会同时出现「暂无审计记录」或「共 0 条 / 上一页 / 下一页」。下面这些
   * `queryBy* === null` 的断言在旧代码上必红。
   */
  function mockAuditListFailure() {
    mockedClient.get.mockImplementation(((url: unknown) => {
      if (String(url).startsWith('/audit/actions')) {
        return Promise.resolve({ actions: [] });
      }
      return Promise.reject(new Error('audit list failure'));
    }) as never);
  }

  /** 模拟 390px 视口：useIsMobile 的 `(max-width: 768px)` 命中。 */
  function useMobileViewport() {
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 768px)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }

  it('桌面 1440：只显示错误块，不渲染「暂无审计记录 / 暂无数据 / 共 0 条」与页码器', async () => {
    mockAuditListFailure();
    renderPage();

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    // 旧代码：locale.emptyText 无 error 门控 → 该文案与错误块同屏。
    expect(screen.queryByText('暂无审计记录')).toBeNull();
    expect(screen.queryByText('暂无数据')).toBeNull();
    // 旧代码：tablePagination 未在错误态关闭 → showTotal 渲染「共 0 条」。
    expect(screen.queryByText('共 0 条')).toBeNull();
    expect(findBtn(document.body, '上一页')).toBeNull();
    expect(findBtn(document.body, '下一页')).toBeNull();
    expect(document.querySelector('.ant-pagination')).toBeNull();
  });

  it('移动端 390：只显示错误块，不渲染空态与「共 0 条 / 上一页 / 下一页」', async () => {
    const originalMatchMedia = window.matchMedia;
    useMobileViewport();
    try {
      mockAuditListFailure();
      renderPage();

      expect(await screen.findByTestId('state-error')).toBeTruthy();
      // 旧代码：移动端 rows.length === 0 分支无 error 门控 → 「暂无审计记录」。
      expect(screen.queryByText('暂无审计记录')).toBeNull();
      expect(screen.queryByText('暂无数据')).toBeNull();
      // 旧代码：自绘 pager 的左侧总数 + 上一页/下一页在错误态照常渲染。
      expect(screen.queryByText('共 0 条')).toBeNull();
      expect(findBtn(document.body, '上一页')).toBeNull();
      expect(findBtn(document.body, '下一页')).toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});

// ─── A-12: 导出 CSV 入口（GET /audit/export 携带当前 filters，ADMIN-only）───
describe('A-12 审计 CSV 导出', () => {
  const g = globalThis as Record<string, unknown>;
  let origCreateObjectURL: unknown;
  let origRevokeObjectURL: unknown;

  beforeEach(() => {
    origCreateObjectURL = g.URL && (g.URL as Record<string, unknown>).createObjectURL;
    origRevokeObjectURL = g.URL && (g.URL as Record<string, unknown>).revokeObjectURL;
    (URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(() => 'blob:mock-audit-export');
    (URL as unknown as Record<string, unknown>).revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    if (origCreateObjectURL === undefined) {
      delete (URL as unknown as Record<string, unknown>).createObjectURL;
    } else {
      (URL as unknown as Record<string, unknown>).createObjectURL = origCreateObjectURL;
    }
    if (origRevokeObjectURL === undefined) {
      delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    } else {
      (URL as unknown as Record<string, unknown>).revokeObjectURL = origRevokeObjectURL;
    }
  });

  const lastExportQuery = (): string => {
    const calls = mockedClient.get.mock.calls.filter(([url]) =>
      String(url).startsWith('/audit/export'),
    );
    return String(calls[calls.length - 1]?.[0] ?? '');
  };

  it('点击「导出CSV」→ 请求 /audit/export 携带当前筛选参数并提示成功', async () => {
    const successSpy = vi.spyOn(message, 'success').mockImplementation((() => undefined) as never);
    renderPage();
    await screen.findByText('创建任务');

    // 应用一个筛选（自由输入 task ⇒ actionLike=task），导出应携带同一筛选
    typeActionKeyword('task');
    fireEvent.click(findBtn(document.body, '搜索')!);
    await waitFor(() => {
      expect(lastAuditQuery()).toContain('actionLike=task');
    });

    mockedClient.get.mockImplementation((async (url: unknown) => {
      if (String(url).startsWith('/audit/export')) {
        return new Blob(['id,action\n1,task.create'], { type: 'text/csv' });
      }
      return { data: [makeLog({})], total: 1 };
    }) as never);

    fireEvent.click(findBtn(document.body, '导出CSV')!);

    await waitFor(() => {
      expect(lastExportQuery()).toContain('/audit/export?actionLike=task');
    });
    // 列表请求参数（page/pageSize）不应混进导出请求
    expect(lastExportQuery()).not.toContain('page=');
    expect(successSpy).toHaveBeenCalledTimes(1);
    // blob 下载触发（objectURL 建立并回收）
    expect(URL.createObjectURL).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-audit-export');
    successSpy.mockRestore();
  });

  it('导出请求在无筛选时仅携带空查询串', async () => {
    const successSpy = vi.spyOn(message, 'success').mockImplementation((() => undefined) as never);
    renderPage();
    await screen.findByText('创建任务');

    mockedClient.get.mockImplementation((async (url: unknown) => {
      if (String(url).startsWith('/audit/export')) {
        return new Blob(['id\n'], { type: 'text/csv' });
      }
      return { data: [makeLog({})], total: 1 };
    }) as never);

    fireEvent.click(findBtn(document.body, '导出CSV')!);

    await waitFor(() => {
      expect(lastExportQuery()).toBe('/audit/export');
    });
    successSpy.mockRestore();
  });

  // 反证：blob 4xx 的 toast 由页面兜底负责（client.ts MEDIA-TOAST-01 明确不弹）。
  // 修复前 catch 是空的 ⇒ 用户点导出失败后零提示；修复后必须走 showApiError。
  it('导出请求失败 → showApiError 兜底弹错，不静默', async () => {
    const errorSpy = vi
      .spyOn(message, 'error')
      .mockImplementation((() => undefined) as never);
    const successSpy = vi
      .spyOn(message, 'success')
      .mockImplementation((() => undefined) as never);
    renderPage();
    await screen.findByText('创建任务');

    mockedClient.get.mockImplementation((async (url: unknown) => {
      if (String(url).startsWith('/audit/export')) {
        // 模拟拦截器对 blob 错误的 reject：文案挂在 message 上但没弹过 toast
        throw { message: '权限不足，无法导出', __status: 403 };
      }
      return { data: [makeLog({})], total: 1 };
    }) as never);

    fireEvent.click(findBtn(document.body, '导出CSV')!);

    await waitFor(() => {
      expect(errorSpy).toHaveBeenCalledWith('权限不足，无法导出');
    });
    expect(successSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    successSpy.mockRestore();
  });
});

// ─── R67-A1: action 过滤器 = 可发现下拉（GET /audit/actions 供选项）──────────
/**
 * 缺陷现场：动作已有 61 个（19 个域），而 action 过滤器是个自由文本输入框——
 * 用户必须先**知道**动作名（还得分大小写/点号写法）才能筛。"能筛、筛不到"。
 *
 * 本组钉四件事：
 *  ① 首屏向 /audit/actions 拉一次清单，并渲染成**可选**项（可发现）；
 *  ② 选中即筛（查询串带 action），不必手打动作名；
 *  ③ 下拉是**单选**语义（再选一个 = 替换），界面不撒谎（标签数 ≠ 过滤条件数）；
 *  ④ 清单失败**不阻断页面**，且自由输入这条老能力仍在（降级而非坏掉）。
 */
describe('R67-A1 动作下拉（可发现）', () => {
  /** 分别应答 /audit/actions 与 /audit（此前用例共用一个 mockResolvedValue） */
  function mockBackend(actions: string[]) {
    mockedClient.get.mockImplementation((async (url: unknown) => {
      if (String(url).startsWith('/audit/actions')) return { actions };
      return { data: [makeLog({})], total: 1 };
    }) as never);
  }

  it('首屏拉取一次 /audit/actions，并渲染成可选下拉项（未知动作显示原始 code）', async () => {
    mockBackend(['auth.login', 'legacy.unknown_action_2', 'task.create']);
    renderPage();
    await screen.findByText('创建任务');

    await waitFor(() => expect(lastActionsQuery()).toBe('/audit/actions'));

    fireEvent.mouseDown(actionSelect());
    // 断言只看**下拉项**本体：rc-select 另有一个 aria-live 的礼貌播报节点会重复
    // 第一项文案（selector 收窄后不会撞车，也与既有「资源类型」用例同款写法）。
    const option = (text: string) =>
      screen.findByText(text, { selector: '.ant-select-item-option-content' });
    // 已知动作：本地化名 + code（管理员是从文档/CSV 认 code 的）
    expect(await option('创建任务 (task.create)')).toBeTruthy();
    expect(await option('登录 (auth.login)')).toBeTruthy();
    // 未知动作：原样露出 code，不抹成"未知操作"（AUDIT-01 同款口径）
    expect(await option('legacy.unknown_action_2')).toBeTruthy();
    // 清单只拉一次（不随筛选/翻页重复取）
    expect(
      mockedClient.get.mock.calls.filter(([url]) => String(url).startsWith('/audit/actions')),
    ).toHaveLength(1);
  });

  it('从下拉里选一个动作 → 搜索后查询串携带 action（不必背动作名）', async () => {
    mockBackend(['auth.login', 'task.create']);
    renderPage();
    await screen.findByText('创建任务');

    fireEvent.mouseDown(actionSelect());
    fireEvent.click(await screen.findByText('创建任务 (task.create)'));
    fireEvent.click(findBtn(document.body, '搜索')!);

    await waitFor(() => {
      expect(lastAuditQuery()).toContain('action=task.create');
    });
  });

  it('再选一个动作 = 替换（单选语义），界面标签数与过滤条件数一致', async () => {
    mockBackend(['auth.login', 'task.create']);
    renderPage();
    await screen.findByText('创建任务');

    fireEvent.mouseDown(actionSelect());
    fireEvent.click(await screen.findByText('创建任务 (task.create)'));
    fireEvent.mouseDown(actionSelect());
    fireEvent.click(await screen.findByText('登录 (auth.login)'));

    // 只留一个 tag：绝不出现"界面 2 个标签、实际只过滤 1 个"的撒谎 UI
    expect(document.querySelectorAll('.ant-select-selection-item')).toHaveLength(1);

    fireEvent.click(findBtn(document.body, '搜索')!);
    await waitFor(() => {
      const qs = lastAuditQuery();
      expect(qs).toContain('action=auth.login');
      expect(qs).not.toContain('task.create');
    });
  });

  it('清单请求失败 → 页面照常渲染且仍可自由输入（回落而不是坏掉）', async () => {
    mockedClient.get.mockImplementation((async (url: unknown) => {
      if (String(url).startsWith('/audit/actions')) throw new Error('actions boom');
      return { data: [makeLog({})], total: 1 };
    }) as never);

    renderPage();

    // 列表照常渲染
    expect(await screen.findByText('创建任务')).toBeTruthy();
    // 没有页内错误块：那是**列表**查询失败的形态，下拉失败不该冒充它
    expect(screen.queryByText('审计日志加载失败')).toBeNull();

    // 自由输入这条既有路径仍然生效（R6 起走 actionLike 子串匹配，片段即可）
    typeActionKeyword('task');
    fireEvent.click(findBtn(document.body, '搜索')!);
    await waitFor(() => {
      expect(lastAuditQuery()).toContain('actionLike=task');
    });
  });

  it('R104：新落地的审计动作（config / sop）也有本地化标签，不再回退原始 code', async () => {
    mockedClient.get.mockImplementation(((url: string) => {
      if (String(url).startsWith('/audit/actions')) {
        return Promise.resolve({
          data: {
            actions: [
              'config.create',
              'config.update',
              'config.delete',
              'sop.clarification.escalated',
              'sop.timeout.unclaimed',
            ],
          },
        });
      }
      return Promise.resolve({
        data: [
          makeLog({ id: 1, action: 'config.update', resource: 'config', resourceId: 'executor.sharedToken' }),
          makeLog({ id: 2, action: 'sop.clarification.escalated', resource: 'sop_clarification' }),
        ],
        total: 2,
      });
    }) as never);

    renderPage();
    // 列表侧：动作列显示本地化名，而不是原始 code
    expect(await screen.findByText('更新配置项')).toBeTruthy();
    expect(await screen.findByText('SOP 澄清升级')).toBeTruthy();

    // 下拉侧已由上面的「未知动作显示原始 code」用例覆盖机制；这里只钉列表侧，
    // 避免同一 fixture 里既开下拉又断言列表造成选择器互相干扰。
  });
});

describe('AuditLogPage 时间范围筛选（2026-10-24 与 events 统一口径）', () => {
  /**
   * 交互边界（先例：executions-keyset-paging / audit-keyset-paging /
   * application-deployment-events 三处均已记录）：antd 6.6.x RangePicker 的
   * **日期格子**在 jsdom 下无法被 fireEvent 驱动到 onChange（rc-picker 需要
   * 真实指针/布局事件序列）；**presets 预设区间**可以（渲染为真实可点击
   * li）。故交互用例走预设，换算正确性由既有纯函数用例（application-
   * deployment-events.test.tsx 直接断言 eventsRangeToSinceUntil）钉死。
   */

  // 期望值与页面同源 dayjs 现算（时区无关断言——CI 是 UTC、本地是 +08:00，
  // 硬编码 Z 偏移会在一侧红）。
  function expectedPresetParams(days: number) {
    return {
      startTime: dayjs().subtract(days, 'day').startOf('day').toISOString(),
      endTime: dayjs().startOf('day').toISOString(),
    };
  }

  /** 解码 /audit 列表查询的查询串为键值对。 */
  function lastAuditParams(): URLSearchParams {
    const calls = mockedClient.get.mock.calls.filter(([url]) => String(url).startsWith('/audit?'));
    const qs = String(calls[calls.length - 1]?.[0] ?? '').split('?')[1] ?? '';
    return new URLSearchParams(qs);
  }

  /** 打开 RangePicker 面板（click 外层 .ant-picker）。 */
  async function openTimePanel() {
    const picker = document.querySelector('.ant-picker') as HTMLElement | null;
    expect(picker, '未找到时间范围 RangePicker').toBeTruthy();
    fireEvent.click(picker!);
    await waitFor(() => {
      expect(document.querySelector('.ant-picker-dropdown')).toBeTruthy();
    });
  }

  /** 点击面板里的预设区间（antd presets 渲染为 .ant-picker-presets li）。 */
  async function clickPreset(label: string) {
    await openTimePanel();
    const items = [...document.querySelectorAll<HTMLElement>('.ant-picker-presets li')];
    const target = items.find((li) => (li.textContent ?? '') === label);
    if (!target) throw new Error(`未找到预设区间 ${label}（现有：${items.map((i) => i.textContent).join(',')}）`);
    fireEvent.click(target);
  }

  it('预设「最近 7 天」→ startTime/endTime 按整天语义换算（endTime=今天 00:00，今天不计入）', async () => {
    renderPage();
    await screen.findByText('创建任务');

    await clickPreset('最近 7 天');
    // 审计页筛选是「草稿 → 点搜索才应用」两段式：预设只写 pending，
    // 必须点「搜索」才进 filters/请求。
    fireEvent.click(findBtn(document.body, '搜索')!);

    const expected = expectedPresetParams(7);
    await waitFor(() => {
      const p = lastAuditParams();
      expect(p.get('startTime')).toBe(expected.startTime);
      expect(p.get('endTime')).toBe(expected.endTime);
    });
    // 口径钉死：endTime 恰为今天本地 00:00（「最近 7 天」不含今天）——这是
    // 2026-10-24 统一前的缺陷点：旧实现直接 toISOString() 预设的 dayjs()，
    // endTime=当下时刻，与 events 页的整天语义不一致。
    expect(dayjs(lastAuditParams().get('endTime')).isSame(dayjs().startOf('day'))).toBe(true);
  });

  it('换算语义等价于 events 的 since/until：startTime=since、endTime=until（开始日整天计入）', async () => {
    renderPage();
    await screen.findByText('创建任务');

    await clickPreset('最近 1 天');
    fireEvent.click(findBtn(document.body, '搜索')!);

    // eventsRangeToSinceUntil 是 events 页已定口径（半开区间，结束日当天不
    // 计入）。audit 后端虽是闭区间（<= endTime），但 endTime 已归一到结束日
    // 00:00，闭区间多含的只是「恰好 00:00:00.000 整」的一条，用户不可感知
    // （详见页面内注释）。这里直接用共享函数对照，钉死两页换算同源。
    const expected = eventsRangeToSinceUntil([
      dayjs().subtract(1, 'day'),
      dayjs(),
    ]);
    await waitFor(() => {
      const p = lastAuditParams();
      expect(p.get('startTime')).toBe(expected.since);
      expect(p.get('endTime')).toBe(expected.until);
    });
  });
});

describe('formatAuditIp：审计 IP 展示格式化', () => {
  it('剥离 IPv4-mapped IPv6 前缀 ::ffff:', () => {
    expect(formatAuditIp('::ffff:1.2.3.4')).toBe('1.2.3.4');
  });

  it('前缀大小写不敏感（::FFFF:）', () => {
    expect(formatAuditIp('::FFFF:1.2.3.4')).toBe('1.2.3.4');
  });

  it('空值返回空串', () => {
    expect(formatAuditIp(null)).toBe('');
    expect(formatAuditIp(undefined)).toBe('');
    expect(formatAuditIp('')).toBe('');
  });

  it('普通 IPv4 原样返回', () => {
    expect(formatAuditIp('1.2.3.4')).toBe('1.2.3.4');
  });
});
