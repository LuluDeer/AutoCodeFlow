/**
 * FEAT-15：设置区「事件订阅」Tab 组件测试（FEAT-07 后端消费）。
 * mock api 层（api-keys-settings.test 先例形态，React Query）。
 * 覆盖：列表渲染 / 新建 payload（secret 留空=服务端代生成）/ 一次性回显弹窗 /
 * 编辑 payload（secret 留空不提交）/ enabled 开关 / 删除确认 / 死信列表 /
 * 死信 replay（成功删行 + 失败保留文案）/ 纯函数 failureStats。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  act,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { useAuthStore } from '../store/auth';
import EventSubscriptionsSettings, {
  subscriptionFailureStats,
  isValidWebhookUrl,
  WEBHOOK_URL_MAX_LENGTH,
} from '../pages/settings/EventSubscriptionsSettings';
import {
  eventSubscriptionsApi,
  EVENT_TYPE_OPTIONS,
  EventSubscription,
  EventSubscriptionDeadLetter,
} from '../api/event-subscriptions';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';
import { Form } from 'antd';
import i18n from '../i18n';

vi.mock('../api/event-subscriptions', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../api/event-subscriptions')>();
  return {
    ...actual,
    eventSubscriptionsApi: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      listDeadLetters: vi.fn(),
      replayDeadLetter: vi.fn(),
    },
  };
});

vi.mock('react-router-dom', async () => {
  const actual =
    await vi.importActual<typeof import('react-router-dom')>(
      'react-router-dom',
    );
  return {
    ...actual,
    Link: (p: { to: string; children: React.ReactNode }) => (
      <a href={p.to}>{p.children}</a>
    ),
  };
});

const mocked = vi.mocked(eventSubscriptionsApi);

// jsdom 缺口 polyfill（api-keys-settings.test 先例）：antd Table/Modal 需要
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

/** useIsMobile 桩：仅 `(max-width: 768px)` 命中移动端分支。 */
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

const subRow = (over: Partial<EventSubscription> = {}): EventSubscription => ({
  id: 'e1111111-1111-4111-8111-111111111111',
  eventTypes: ['execution.failed'],
  url: 'https://ci.example.com/hooks',
  secret: '******',
  enabled: true,
  consecutiveFailures: 0,
  lastFailureAt: null,
  lastFailureError: null,
  userId: 1,
  createdAt: '2026-09-08T00:00:00Z',
  updatedAt: '2026-09-08T00:00:00Z',
  ...over,
});

const deadLetterRow = (
  over: Partial<EventSubscriptionDeadLetter> = {},
): EventSubscriptionDeadLetter => ({
  id: 'd1111111-1111-4111-8111-111111111111',
  subscriptionId: 'e1111111-1111-4111-8111-111111111111',
  eventType: 'execution.failed',
  payload: { event: 'execution.failed', data: { taskId: 'task-1' } },
  error: 'connect ECONNREFUSED',
  attempts: 3,
  createdAt: '2026-09-08T01:00:00Z',
  ...over,
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <EventSubscriptionsSettings />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Popconfirm/Modal.confirm 确认键：最后一个弹层的最后一个按钮（既有先例） */
async function confirmDialog(titleText: string) {
  await waitFor(() => {
    expect(screen.queryAllByText(titleText).length).toBeGreaterThanOrEqual(1);
  });
  const holders = Array.from(
    document.body.querySelectorAll('.ant-modal-confirm, .ant-popover'),
  ) as HTMLElement[];
  const layer =
    holders.length > 0 ? holders[holders.length - 1] : document.body;
  const layerBtns = Array.from(
    layer.querySelectorAll('button'),
  ) as HTMLButtonElement[];
  const okBtn = layerBtns[layerBtns.length - 1];
  expect(okBtn).toBeTruthy();
  await act(async () => {
    fireEvent.click(okBtn);
    // confirmDanger 经 Promise<boolean> 单次 settle 后在微任务里继续副作用；
    // 在 act 内排空微任务，避免上一用例的异步 toast 串到下一用例。
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** antd v6 多选 Select：mousedown 展开下拉后点选项（api-keys-deep 先例） */
async function selectEventOption(label: string) {
  await waitFor(() =>
    expect(document.body.querySelector('.ant-select')).toBeTruthy(),
  );
  await act(async () => {
    fireEvent.mouseDown(document.body.querySelector('.ant-select')!);
  });
  await screen.findByText(label);
  await act(async () => {
    fireEvent.click(screen.getByText(label));
  });
}

beforeEach(() => {
  stubMatchMedia(false);
  vi.clearAllMocks();
  mocked.list.mockResolvedValue([subRow()]);
  mocked.listDeadLetters.mockResolvedValue({
    data: [deadLetterRow()],
    total: 1,
  });
  // SUB-SCOPE-01：新建订阅已收紧为 ADMIN-only，前端据此渲染入口。既有用例默认
  // 以 ADMIN 身份跑（它们验证的是创建/回显流程本身）；非管理员分支另有用例。
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
});

afterEach(() => {
  cleanup();
  // 静态 antd holder 挂在 body、cleanup() 清不掉：跨用例残留的 message/modal
  // 会污染 confirmDanger 之后的异步 toast 判据，显式清理（不削弱任何断言）。
  message.destroy();
  confirmModal.destroyAll?.();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
});

describe('FEAT-15 EventSubscriptionsSettings', () => {
  it('375：订阅/死信两张表转移动卡片，URL/状态/操作可见（AR-381-05）', async () => {
    stubMatchMedia(true);
    renderPage();

    expect(await screen.findByTestId('sub-mobile-list')).toBeTruthy();
    const subCard = await screen.findByTestId(
      'sub-mobile-card-e1111111-1111-4111-8111-111111111111',
    );
    expect(subCard.textContent).toContain('https://ci.example.com/hooks');
    expect(subCard.textContent).toContain('启用');
    expect(
      within(subCard).getByTestId(
        'sub-enabled-e1111111-1111-4111-8111-111111111111',
      ),
    ).toBeTruthy();
    expect(
      within(subCard).getByTestId(
        'sub-edit-e1111111-1111-4111-8111-111111111111',
      ),
    ).toBeTruthy();
    // 桌面订阅表与死信表都不渲染（无 .ant-table 内滚）。
    expect(screen.queryByTestId('sub-table')).toBeNull();
    expect(screen.queryByTestId('dead-letter-table')).toBeNull();

    expect(await screen.findByTestId('dead-letter-mobile-list')).toBeTruthy();
    const dlCard = await screen.findByTestId(
      'dead-letter-mobile-card-d1111111-1111-4111-8111-111111111111',
    );
    expect(dlCard.textContent).toContain('connect ECONNREFUSED');
    expect(
      within(dlCard).getByTestId(
        'dead-letter-replay-d1111111-1111-4111-8111-111111111111',
      ),
    ).toBeTruthy();
  });

  it('渲染订阅列表：事件类型 Tag / URL / secret 恒脱敏提示 / 投递状态', async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText('https://ci.example.com/hooks')).toBeTruthy(),
    );
    expect(
      screen.getAllByText('execution.failed').length,
    ).toBeGreaterThanOrEqual(1);
    // 失败统计：健康订阅显示「正常」
    await waitFor(() =>
      expect(screen.getAllByText('正常').length).toBeGreaterThanOrEqual(1),
    );
  });

  it('失败统计列：连续失败订阅显示红色统计与失败摘要 Tooltip', async () => {
    mocked.list.mockResolvedValue([
      subRow({
        consecutiveFailures: 3,
        lastFailureError: 'connect timeout after 10s',
        lastFailureAt: '2026-09-08T02:00:00Z',
      }),
    ]);
    renderPage();
    await waitFor(() => expect(screen.getByText('连续失败 3 次')).toBeTruthy());
  });

  it('新建订阅：URL 校验非法拦截提交；合法 payload 不带 secret（=服务端代生成）', async () => {
    mocked.create.mockResolvedValue({
      subscription: subRow({ id: 'e2222222-2222-4222-8222-222222222222' }),
      generatedSecret: 'a'.repeat(64),
    });
    renderPage();
    fireEvent.click(await screen.findByTestId('sub-create'));
    const urlInput = await screen.findByTestId('sub-url-input');
    // 非法 URL：校验错误经 .ant-form-item-explain-error 呈现（文本跨元素拆分，
    // api-keys-deep 先例）；校验 reject 已被 submitSwallowingRejection 吞掉。
    const swallowed: unknown[] = [];
    const onRejection = (reason: unknown) => {
      swallowed.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    await act(async () => {
      fireEvent.click(screen.getByText('创 建'));
    });
    await waitFor(() => {
      expect(
        document.body.querySelector('.ant-form-item-explain-error'),
      ).toBeTruthy();
    });
    expect(mocked.create).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 0));
    process.removeListener('unhandledRejection', onRejection);

    fireEvent.change(urlInput, {
      target: { value: 'https://ci.example.com/hooks' },
    });
    await selectEventOption('执行失败（execution.failed）');
    await act(async () => {
      fireEvent.click(screen.getByText('创 建'));
    });
    await waitFor(() => expect(mocked.create).toHaveBeenCalledTimes(1));
    const payload = mocked.create.mock.calls[0][0];
    expect(payload.url).toBe('https://ci.example.com/hooks');
    expect(payload.eventTypes).toEqual(['execution.failed']);
    expect(payload.secret).toBeUndefined();
  });

  it('新建成功且服务端代生成时弹一次性回显：警示文案 + 密钥值 + 复制按钮', async () => {
    const generated = 'a'.repeat(64);
    mocked.create.mockResolvedValue({
      subscription: subRow({ id: 'e2222222-2222-4222-8222-222222222222' }),
      generatedSecret: generated,
    });
    renderPage();
    fireEvent.click(await screen.findByTestId('sub-create'));
    fireEvent.change(await screen.findByTestId('sub-url-input'), {
      target: { value: 'https://ci.example.com/hooks' },
    });
    await selectEventOption('执行失败（execution.failed）');
    await act(async () => {
      fireEvent.click(screen.getByText('创 建'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('generated-secret')).toBeTruthy(),
    );
    expect(screen.getByTestId('generated-secret').textContent).toBe(generated);
    expect(screen.getByText(/仅此一次显示/)).toBeTruthy();
    expect(screen.getByText('复制密钥')).toBeTruthy();
  });

  it('编辑订阅：secret 留空 = 不提交 secret 字段（保持现有密钥语义）', async () => {
    renderPage();
    await waitFor(() =>
      expect(
        screen.getByTestId('sub-edit-e1111111-1111-4111-8111-111111111111'),
      ).toBeTruthy(),
    );
    fireEvent.click(
      screen.getByTestId('sub-edit-e1111111-1111-4111-8111-111111111111'),
    );
    const urlInput = await screen.findByTestId('sub-url-input');
    expect((urlInput as HTMLInputElement).value).toBe(
      'https://ci.example.com/hooks',
    );
    fireEvent.click(screen.getByText('保 存'));
    await waitFor(() => expect(mocked.update).toHaveBeenCalledTimes(1));
    const [id, payload] = mocked.update.mock.calls[0];
    expect(id).toBe('e1111111-1111-4111-8111-111111111111');
    expect(payload.url).toBe('https://ci.example.com/hooks');
    expect(payload.secret).toBeUndefined();
  });

  it('enabled 开关切换调用 update({ enabled })', async () => {
    renderPage();
    const sw = await screen.findByTestId(
      'sub-enabled-e1111111-1111-4111-8111-111111111111',
    );
    fireEvent.click(sw.querySelector('button') ?? sw);
    await waitFor(() => expect(mocked.update).toHaveBeenCalled());
    expect(mocked.update.mock.calls[0][1].enabled).toBe(false);
  });

  it('删除确认：Popconfirm 确认后调 remove 并提示死信级联', async () => {
    mocked.remove.mockResolvedValue({ ok: true });
    renderPage();
    fireEvent.click(
      await screen.findByTestId(
        'sub-delete-e1111111-1111-4111-8111-111111111111',
      ),
    );
    await waitFor(() =>
      expect(screen.getByText(/关联死信级联删除/)).toBeTruthy(),
    );
    await confirmDialog('确认删除该订阅？');
    await waitFor(() =>
      expect(mocked.remove).toHaveBeenCalledWith(
        'e1111111-1111-4111-8111-111111111111',
      ),
    );
  });

  it('死信列表段渲染：事件/失败原因/尝试次数 + 重放按钮', async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText('https://ci.example.com/hooks')).toBeTruthy(),
    );
    await waitFor(() =>
      expect(screen.getByTestId('dead-letter-table')).toBeTruthy(),
    );
    // NETOPT-E P2-2: 页面 queryFn 已接 AbortSignal（listDeadLetters 第 4 参）。
    expect(mocked.listDeadLetters).toHaveBeenCalledWith(
      'e1111111-1111-4111-8111-111111111111',
      1,
      20,
      expect.anything(),
    );
    expect(
      screen.getAllByText('connect ECONNREFUSED').length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByTestId(
        'dead-letter-replay-d1111111-1111-4111-8111-111111111111',
      ),
    ).toBeTruthy();
  });

  it('死信 payload 安全截断（audit-truncation 反证）：敏感字段不进入 DOM/title/全文 tooltip', async () => {
    // 后端 listDeadLetters 未脱敏：data 可含 taskName / errorMessage / logHead /
    // aiAnalysis 等用户与任务内容，全文 tooltip 会把它们挂到任意悬停上。
    const sensitive = 'SENSITIVE_TASK_CONTENT_MUST_NOT_LEAK';
    const payload = {
      event: 'execution.failed',
      occurredAt: '2026-01-01T00:00:00.000Z',
      schemaVersion: 1,
      data: {
        taskName: sensitive,
        errorMessage: sensitive,
        logHead: sensitive,
        aiAnalysis: sensitive,
      },
    };
    mocked.listDeadLetters.mockResolvedValue({
      data: [deadLetterRow({ payload })],
      total: 1,
    });
    renderPage();
    const table = await screen.findByTestId('dead-letter-table');
    const full = JSON.stringify(payload);
    await waitFor(() => expect(table.textContent).toContain(full.slice(0, 40)));

    // 正证：仍展示既定 80 字截断前缀（行为未回归）
    expect(table.textContent).toContain(full.slice(0, 80));
    // 反证：完整 payload 与敏感尾段不得以任何形式出现在 UI（含 antd ellipsis 自动 title）
    expect(document.body.textContent).not.toContain(sensitive);
    expect(document.body.textContent).not.toContain(full);
    const titles = Array.from(document.querySelectorAll('[title]')).map(
      (el) => el.getAttribute('title') ?? '',
    );
    expect(titles.some((title) => title.includes(sensitive))).toBe(false);
  });

  it('死信 payload 缺失（畸形数据）反证：format 不抛 TypeError、整页不挂载失败', async () => {
    // 反证（渲染异常，非数据畸形 null 行）：DTO 标 payload required，但 JSON 序列化
    // 会丢弃 undefined 字段，后端偶发返回缺该键的死信行。旧实现
    // JSON.stringify(undefined) → undefined，紧接 .slice(0, 80) 抛 TypeError ⇒
    // 事件订阅整页被路由错误边界替换（用户看到错误页而非列表）。
    mocked.listDeadLetters.mockResolvedValue({
      data: [deadLetterRow({ payload: undefined as never })],
      total: 1,
    });
    renderPage();
    const table = await screen.findByTestId('dead-letter-table');
    await waitFor(() =>
      expect(table.textContent).toContain('execution.failed'),
    );
    // 缺失 payload 以安全占位呈现（不再把 undefined 当字符串渲染）
    expect(table.textContent).not.toContain('JSON.stringify');
    expect(document.body.textContent).not.toContain('TypeError');
  });

  it('订阅 URL 畸形反证：死信订阅切换按钮的 new URL() 不抛错、整页不挂载失败', async () => {
    // 反证（format 函数抛错）：订阅列表来自后端，系统级订阅可能由配置/迁移写入，
    // url 未必经过前端校验。旧实现 new URL(sub.url).host 无条件执行 ⇒
    // Invalid URL TypeError ⇒ 事件订阅整页挂载失败。
    mocked.list.mockResolvedValue([
      subRow(),
      subRow({
        id: '33333333-3333-4333-8333-333333333333',
        url: 'not-a-valid-url',
      }),
    ]);
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('dead-letter-table')).toBeTruthy(),
    );
    // 畸形 URL 原样落到按钮文案（safe host 兜底），页面仍可用
    expect(
      screen.getAllByText('not-a-valid-url').length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('死信 replay：确认后调 replay；ok=true 提示成功并刷新死信', async () => {
    mocked.replayDeadLetter.mockResolvedValue({ ok: true });
    renderPage();
    const replayBtn = await screen.findByTestId(
      'dead-letter-replay-d1111111-1111-4111-8111-111111111111',
    );
    await waitFor(() => expect(replayBtn).toBeTruthy());
    fireEvent.click(replayBtn);
    await confirmDialog('确认重放该死信？');
    await waitFor(() =>
      expect(mocked.replayDeadLetter).toHaveBeenCalledWith(
        'e1111111-1111-4111-8111-111111111111',
        'd1111111-1111-4111-8111-111111111111',
      ),
    );
    await waitFor(() => expect(screen.getByText(/重放成功/)).toBeTruthy());
  });

  it('死信 replay 失败：ok=false 展示 error 且提示死信保留', async () => {
    mocked.replayDeadLetter.mockResolvedValue({
      ok: false,
      error: 'target unreachable',
    });
    renderPage();
    const replayBtn = await screen.findByTestId(
      'dead-letter-replay-d1111111-1111-4111-8111-111111111111',
    );
    await waitFor(() => expect(replayBtn).toBeTruthy());
    fireEvent.click(replayBtn);
    await confirmDialog('确认重放该死信？');
    await waitFor(() =>
      expect(screen.getByText(/重放失败：target unreachable/)).toBeTruthy(),
    );
    // 死信保留可再次重放——重放按钮仍在
    expect(
      screen.getByTestId(
        'dead-letter-replay-d1111111-1111-4111-8111-111111111111',
      ),
    ).toBeTruthy();
  });

  // ── UI-15：请求级失败（reject）反馈断言——此前仅覆盖 ok=false 业务失败 ──
  it('死信 replay 请求 reject → 兜底 toast（UI-15 onError 补齐）', async () => {
    mocked.replayDeadLetter.mockRejectedValue(new Error('network reset'));
    renderPage();
    const replayBtn = await screen.findByTestId(
      'dead-letter-replay-d1111111-1111-4111-8111-111111111111',
    );
    await waitFor(() => expect(replayBtn).toBeTruthy());
    fireEvent.click(replayBtn);
    await confirmDialog('确认重放该死信？');
    await waitFor(() =>
      expect(mocked.replayDeadLetter).toHaveBeenCalledWith(
        'e1111111-1111-4111-8111-111111111111',
        'd1111111-1111-4111-8111-111111111111',
      ),
    );
    expect(await screen.findByText('network reset')).toBeTruthy();
  });

  // A11Y 反证：antd v6 的 loading 只加 spinner / disabled，不带 aria-busy，
  // 读屏在异步重放期间无「忙」提示（与 a11y-login-page.test.tsx 同一口径）。
  it('A11Y：死信 replay 在途时按钮暴露 aria-busy，请求结束后复位', async () => {
    let resolveReplay!: (value: { ok: boolean }) => void;
    mocked.replayDeadLetter.mockImplementation(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          resolveReplay = resolve;
        }),
    );
    // 直接触发确认回调：antd 静态 Modal.confirm 的 body holder 会跨用例残留，
    // 点 DOM 会误中点旧 onOk；spy 掉 confirm 只针对本用例的回调，消除串扰。
    const confirmSpy = vi
      .spyOn(confirmModal, 'confirm')
      .mockImplementation((props) => {
        void (props.onOk as (() => void) | undefined)?.();
        return { destroy() {}, update() {} } as unknown as ReturnType<
          typeof confirmModal.confirm
        >;
      });
    try {
      renderPage();
      const replayBtn = await screen.findByTestId(
        'dead-letter-replay-d1111111-1111-4111-8111-111111111111',
      );
      expect(replayBtn.getAttribute('aria-busy')).toBe('false');
      await act(async () => {
        fireEvent.click(replayBtn);
      });
      // 请求在途：spinner/disabled 之外必须有 AT 可读的 busy 语义
      await waitFor(() =>
        expect(replayBtn.getAttribute('aria-busy')).toBe('true'),
      );
      await act(async () => {
        resolveReplay({ ok: true });
      });
      await waitFor(() =>
        expect(replayBtn.getAttribute('aria-busy')).toBe('false'),
      );
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('删除订阅请求 reject → 错误 toast（UI-15）', async () => {
    mocked.remove.mockRejectedValue(
      Object.assign(new Error('bad'), {
        response: { data: { message: '订阅正在投递中' } },
      }),
    );
    renderPage();
    fireEvent.click(
      await screen.findByTestId(
        'sub-delete-e1111111-1111-4111-8111-111111111111',
      ),
    );
    // 前一用例成功 toast「订阅已删除（关联死信级联删除）」在 message holder 中
    // 残留 → getByText 多命中报错，改 getAllByText 容忍（notification-silences 先例）
    await waitFor(() =>
      expect(
        screen.getAllByText(/关联死信级联删除/).length,
      ).toBeGreaterThanOrEqual(1),
    );
    await confirmDialog('确认删除该订阅？');
    await waitFor(() => expect(mocked.remove).toHaveBeenCalled());
    // onError toast 文案 = getErrMsg 取 response.data.message
    await waitFor(() => {
      expect(
        screen.getAllByText('订阅正在投递中').length,
      ).toBeGreaterThanOrEqual(1);
    });
  });

  // ENG 审计 E-P2-F1：图标型删除按钮必须有 aria-label（旧实现裸 icon，屏幕阅读器
  // 读不出操作名；对照 components/ArtifactsList.tsx:82 的 aria-label 范式）。
  it('ENG E-P2-F1：图标删除按钮带 aria-label', async () => {
    renderPage();
    const del = await screen.findByTestId(
      'sub-delete-e1111111-1111-4111-8111-111111111111',
    );
    expect(del.getAttribute('aria-label')).toBeTruthy();
  });
  it('无订阅时死信段不渲染', async () => {
    mocked.list.mockResolvedValue([]);
    renderPage();
    await waitFor(() => expect(screen.getByTestId('sub-table')).toBeTruthy());
    expect(screen.queryByTestId('dead-letter-table')).toBeNull();
  });

  it('subscriptionFailureStats 纯函数：健康 vs 连续失败', () => {
    // i18n 化后纯函数需注入 t；此用例关心健康/失败判定与插值，用最小 stub
    const t = ((k: string, opts?: Record<string, unknown>): string => {
      if (k === 'eventSub.stats.failures')
        return `连续失败 ${String(opts?.count ?? 0)} 次`;
      if (k === 'eventSub.stats.healthy') return '正常';
      return k;
    }) as unknown as import('i18next').TFunction;
    const ok = subscriptionFailureStats(subRow(), t);
    expect(ok.label).toBe('正常');
    expect(ok.color).toBe('green');
    const bad = subscriptionFailureStats(
      subRow({
        consecutiveFailures: 2,
        lastFailureError: 'boom',
        lastFailureAt: '2026-09-08T02:00:00Z',
      }),
      t,
    );
    expect(bad.label).toBe('连续失败 2 次');
    expect(bad.color).toBe('red');
    expect(bad.detail).toBe('boom');
  });

  // ── F-9（UIAUDIT P3-2）：URL 形状闸门对齐后端 @IsUrl + 2048 上限 ──────────
  it('F-9 isValidWebhookUrl：合法 http(s) 通过，@IsUrl 必拒的串不再放行', () => {
    expect(isValidWebhookUrl('https://ci.example.com/hooks/autoflow')).toBe(
      true,
    );
    expect(isValidWebhookUrl('http://192.168.1.10:8080/hook')).toBe(true);
    // 空值 / 非 http(s) 协议 / 纯空白
    expect(isValidWebhookUrl('')).toBe(false);
    expect(isValidWebhookUrl(undefined)).toBe(false);
    expect(isValidWebhookUrl('ftp://ci.example.com')).toBe(false);
    expect(isValidWebhookUrl('https:// ')).toBe(false);
    // 旧 URL_PATTERN 放行、@IsUrl 必拒：纯符号 host / 结构垃圾
    expect(isValidWebhookUrl('https://!!!')).toBe(false);
    expect(isValidWebhookUrl('https://..')).toBe(false);
    expect(isValidWebhookUrl('http://!!')).toBe(false);
  });

  it('F-9 WEBHOOK_URL_MAX_LENGTH = 2048（与后端 @MaxLength 对齐的常量契约）', () => {
    expect(WEBHOOK_URL_MAX_LENGTH).toBe(2048);
    // 恰好 2048 的合法 URL 仍通过；上限判断在 Form 规则层（max 规则），这里钉常量
    // 'https://'(8) + host(2023) + '.example.com/hook'(17) = 2048
    const url = `https://${'a'.repeat(2023)}.example.com/hook`;
    expect(url.length).toBe(2048);
    expect(isValidWebhookUrl(url)).toBe(true);
  });
});

/**
 * SUB-SCOPE-01（本轮审计，行为变更）：新建订阅收紧为 ADMIN-only。
 *
 * 投递端按 `where: { enabled: true }` 选取订阅、不做属主过滤，而可订阅事件是
 * 平台级全局发布的 —— 此前任何人建一条订阅即可持续收到别人任务的终态 webhook
 * （含 taskName/errorMessage/logs）。出站通道属管理面。
 *
 * 关键：收紧的只有「新增」，读面与已有订阅的编辑/启停/删除都保持原样。
 */
describe('SUB-SCOPE-01 非管理员：可读不可建', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: { id: 2, username: 'dev', role: 'user' } });
  });

  it('非管理员不渲染可点击的「新建」入口，改为禁用 + 说明', async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText('https://ci.example.com/hooks')).toBeTruthy(),
    );

    // 可点击的入口不在了
    expect(screen.queryByTestId('sub-create')).toBeNull();
    // 取而代之的是禁用按钮
    const disabled = screen.getByTestId('sub-create-disabled');
    expect((disabled as HTMLButtonElement).disabled).toBe(true);
  });

  it('非管理员点不到新建 Modal（入口已禁用）', async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText('https://ci.example.com/hooks')).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId('sub-create-disabled'));
    // 表单未打开
    expect(screen.queryByTestId('sub-url-input')).toBeNull();
  });

  it('读面不受影响：仍能看到订阅列表与死信入口', async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText('https://ci.example.com/hooks')).toBeTruthy(),
    );
    expect(
      screen.getAllByText('execution.failed').length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('自有订阅仍可编辑（PATCH 是 ADMIN 或属主，未收紧）', async () => {
    mocked.list.mockResolvedValue([subRow({ userId: 2 })]);
    renderPage();
    const editBtn = await screen.findByTestId(
      'sub-edit-e1111111-1111-4111-8111-111111111111',
    );
    expect(editBtn).toBeTruthy();
    fireEvent.click(editBtn);
    // 编辑 Modal 能打开
    expect(await screen.findByTestId('sub-url-input')).toBeTruthy();
  });
});

describe('事件订阅写控件属主可见性', () => {
  const systemSubId = 'e3333333-3333-4333-8333-333333333333';
  const systemDeadId = 'd3333333-3333-4333-8333-333333333333';

  function expectWriteControls(id: string, deadId: string, enabled: boolean) {
    const sw = screen.getByTestId(`sub-enabled-${id}`) as HTMLButtonElement;
    expect(sw.disabled || sw.classList.contains('ant-switch-disabled')).toBe(
      !enabled,
    );
    expect(
      (screen.getByTestId(`sub-edit-${id}`) as HTMLButtonElement).disabled,
    ).toBe(!enabled);
    expect(
      (screen.getByTestId(`sub-delete-${id}`) as HTMLButtonElement).disabled,
    ).toBe(!enabled);
    expect(
      (screen.getByTestId(`dead-letter-replay-${deadId}`) as HTMLButtonElement)
        .disabled,
    ).toBe(!enabled);
  }

  it('普通用户 + 系统级订阅（userId=null）：启停/编辑/删除/replay 均禁用，仅保留只读展示', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'dev', role: 'user' } });
    mocked.list.mockResolvedValue([subRow({ id: systemSubId, userId: null })]);
    mocked.listDeadLetters.mockResolvedValue({
      data: [deadLetterRow({ id: systemDeadId, subscriptionId: systemSubId })],
      total: 1,
    });
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId(`sub-enabled-${systemSubId}`)).toBeTruthy(),
    );
    await screen.findByTestId(`dead-letter-replay-${systemDeadId}`);
    expectWriteControls(systemSubId, systemDeadId, false);
    // 只读展示仍在：URL/事件类型照常可见。
    expect(screen.getByText('https://ci.example.com/hooks')).toBeTruthy();
    expect(screen.queryByTestId('sub-create')).toBeNull();
  });

  it('普通用户 + 自有订阅：启停/编辑/删除/replay 均可用', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'dev', role: 'user' } });
    mocked.list.mockResolvedValue([subRow({ id: systemSubId, userId: 2 })]);
    mocked.listDeadLetters.mockResolvedValue({
      data: [deadLetterRow({ id: systemDeadId, subscriptionId: systemSubId })],
      total: 1,
    });
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId(`sub-enabled-${systemSubId}`)).toBeTruthy(),
    );
    await screen.findByTestId(`dead-letter-replay-${systemDeadId}`);
    expectWriteControls(systemSubId, systemDeadId, true);
  });

  it('ADMIN + 系统级订阅（userId=null）：写控件仍可用', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
    mocked.list.mockResolvedValue([subRow({ id: systemSubId, userId: null })]);
    mocked.listDeadLetters.mockResolvedValue({
      data: [deadLetterRow({ id: systemDeadId, subscriptionId: systemSubId })],
      total: 1,
    });
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId(`sub-enabled-${systemSubId}`)).toBeTruthy(),
    );
    await screen.findByTestId(`dead-letter-replay-${systemDeadId}`);
    expectWriteControls(systemSubId, systemDeadId, true);
    expect(screen.getByTestId('sub-create')).toBeTruthy();
  });
});

describe('事件类型选项目录（前后端一致性反证）', () => {
  it('选项列表为 13 项且含 execution.killed / executor.online（目录与后端事件词表同步）', () => {
    expect(EVENT_TYPE_OPTIONS.map((o) => o.value)).toEqual([
      'execution.completed',
      'execution.failed',
      'execution.killed',
      'executor.offline',
      'executor.online',
      'deployment.completed',
      'agent.session.finished',
      'agent.session.escalated',
      'orchestration.node.run.completed',
      'orchestration.run.finished',
      'orchestration.gate.decided',
      'orchestration.merge.decided',
      'orchestration.task.completed',
    ]);
  });

  it('新增事件在 zh/en 字典均有词条（非裸 value 兜底）', () => {
    expect(i18n.t('eventSub.eventType.executionKilled', { lng: 'zh' })).toBe(
      '执行终止（execution.killed）',
    );
    expect(i18n.t('eventSub.eventType.executorOnline', { lng: 'zh' })).toBe(
      '执行器上线（executor.online）',
    );
    expect(i18n.t('eventSub.eventType.executionKilled', { lng: 'en' })).toBe(
      'Execution killed (execution.killed)',
    );
    expect(i18n.t('eventSub.eventType.executorOnline', { lng: 'en' })).toBe(
      'Executor online (executor.online)',
    );
    expect(i18n.t('eventSub.eventType.orchestrationGateDecided', { lng: 'zh' })).toBe(
      '闸门裁决（orchestration.gate.decided）',
    );
    expect(i18n.t('eventSub.eventType.orchestrationMergeDecided', { lng: 'zh' })).toBe(
      '汇合裁决（orchestration.merge.decided）',
    );
    expect(i18n.t('eventSub.eventType.orchestrationTaskCompleted', { lng: 'zh' })).toBe(
      '脚本/SOP 任务完成（orchestration.task.completed）',
    );
    expect(i18n.t('eventSub.eventType.orchestrationGateDecided', { lng: 'en' })).toBe(
      'Gate decision (orchestration.gate.decided)',
    );
    expect(i18n.t('eventSub.eventType.orchestrationMergeDecided', { lng: 'en' })).toBe(
      'Merge decision (orchestration.merge.decided)',
    );
    expect(i18n.t('eventSub.eventType.orchestrationTaskCompleted', { lng: 'en' })).toBe(
      'Script/SOP task completed (orchestration.task.completed)',
    );
  });

  it('切到 en 后，新建表单下拉里新事件标签为英文', async () => {
    await i18n.changeLanguage('en');
    try {
      renderPage();
      fireEvent.click(await screen.findByTestId('sub-create'));
      await waitFor(() =>
        expect(document.body.querySelector('.ant-select')).toBeTruthy(),
      );
      await act(async () => {
        fireEvent.mouseDown(document.body.querySelector('.ant-select')!);
      });
      expect(
        await screen.findByText('Execution killed (execution.killed)'),
      ).toBeTruthy();
      expect(
        await screen.findByText('Executor online (executor.online)'),
      ).toBeTruthy();
    } finally {
      await i18n.changeLanguage('zh');
    }
  });
});

/**
 * FORM-IDEM 反证（audit-form-validate-race 残留）：订阅弹窗的 confirmLoading 来自
 * `createMut.isPending`，要到 `await validateFields()` 之后才置位 ⇒ 校验在途连点会
 * 各建一个订阅（且一次性 secret 回显会被触发两次）。挂起 validateFields 模拟同帧双击。
 * 控制组：首次 create 故意失败（onSuccess 不执行 ⇒ Modal 不关闭），同一实例再提交，
 * 证明外层 try/finally 已在提前 return / 失败路径释放锁。
 */
describe('事件订阅提交幂等（FORM-IDEM 反证）', () => {
  function hangValidateFields() {
    const originalUseForm = Form.useForm;
    const pending: Array<{
      resolve: (v: unknown) => void;
      reject: (err: unknown) => void;
    }> = [];
    const mockUseForm = (...args: unknown[]) => {
      const pair = originalUseForm(
        ...(args as Parameters<typeof Form.useForm>),
      );
      const instance = pair[0] as unknown as Record<string, unknown>;
      instance.validateFields = () =>
        new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
        });
      return pair;
    };
    const spy = vi
      .spyOn(Form, 'useForm')
      .mockImplementation(mockUseForm as unknown as typeof Form.useForm);
    return { pending, spy };
  }

  const values = {
    url: 'https://ci.example.com/hooks',
    eventTypes: ['execution.failed'],
    enabled: true,
  };

  it('挂起 validateFields → 连点两次只放行一次校验；校验失败提前 return 后解锁可再提交', async () => {
    const { pending, spy } = hangValidateFields();
    mocked.create.mockResolvedValue({
      subscription: subRow({ id: 'e2222222-2222-4222-8222-222222222222' }),
      generatedSecret: 'a'.repeat(64),
    });
    try {
      renderPage();
      fireEvent.click(await screen.findByTestId('sub-create'));

      // 两次点击都落在校验在途窗口：confirmLoading={createMut.isPending} 此刻仍为 false
      fireEvent.click(screen.getByText('创 建'));
      fireEvent.click(screen.getByText('创 建'));
      expect(pending).toHaveLength(1); // 第二次点击必须被同步 ref 锁挡掉

      // 放行校验但以表单校验错误 reject ⇒ handleOk 提前 return（不发 create），
      // Modal 保持打开（onSuccess 未调用）⇒ 控制组复用同一实例验证 finally 解锁。
      const validationError = {
        errorFields: [{ name: ['url'], errors: ['invalid'] }],
      };
      await act(async () => {
        pending.splice(0).forEach((p) => p.reject(validationError));
      });
      expect(mocked.create).not.toHaveBeenCalled();

      fireEvent.click(screen.getByText('创 建'));
      expect(pending).toHaveLength(1); // 锁已在 finally 释放
      await act(async () => {
        pending.splice(0).forEach((p) => p.resolve(values));
      });
      await waitFor(() => expect(mocked.create).toHaveBeenCalledTimes(1));
    } finally {
      spy.mockRestore();
    }
  });
});
