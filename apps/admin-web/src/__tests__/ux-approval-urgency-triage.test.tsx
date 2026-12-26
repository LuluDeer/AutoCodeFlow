/**
 * UX-OPT-6 · 审批收件箱与自动化待办：紧急度三档脉动、J/K 键盘巡检与我的待办质感回归。
 *
 * 覆盖面（单测 / jsdom + CSS 静态契约）：
 *  1. `ApprovalUrgencyBadge` & `computeApprovalUrgency`：三档阈值（<10m / 10-30m / ≥30m；
 *     >2h / ≤2h / 已逾期）、左侧 3px 竖条类名与紧急态呼吸圆点；
 *  2. `InboxPage` + `useInboxKeyboardNav`：顶部 J/K 键帽提示、J/K 上下巡检聚焦与
 *     `prefersReducedMotion()` 滚动降级、Enter 聚焦主操作钮 / 跳转详情、输入框/弹层护栏、
 *     与全站 `g` 序列快捷键不冲突；
 *  3. `MyTodoPage` + `TodoItemCard`：`<PageSkeleton variant="cards" rows={4} />` 替换裸 Spin、
 *     带工作台/收件箱一键跳转的 `StateBlock` 空态、`ApprovalUrgencyBadge` 与 `.acf-motion-card-lift`；
 *  4. `ux-approval-urgency.css` 契约：零 `transition: all`、亮/暗双主题令牌、完整
 *     `prefers-reduced-motion` 静态高对比实点降级。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import i18n from '../i18n';
import ApprovalUrgencyBadge, {
  computeApprovalUrgency,
  urgencyRowClassName,
} from '../components/inbox/ApprovalUrgencyBadge';
import InboxPage from '../pages/InboxPage';
import MyTodoPage from '../pages/my-todo/MyTodoPage';
import { loadInbox } from '../api/inbox';
import type { InboxItem, InboxSectionState, InboxSections } from '../api/inbox';
import { listMyTodo } from '../pages/my-todo/api';
import type { MyTodoItem, MyTodoListResponse } from '../pages/my-todo/types';
import { useAuthStore } from '../store/auth';
import inboxZh from '../locales/groups/inbox.zh';
import myTodoZh from '../locales/groups/myTodo.zh';

vi.mock('../api/inbox', { spy: true });
vi.mock('../pages/my-todo/api', () => ({
  listMyTodo: vi.fn(),
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

let reducedMotionMock = false;
function setReducedMotion(value: boolean) {
  reducedMotionMock = value;
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reducedMotionMock : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

const ready = (
  key: InboxSectionState['key'],
  items: InboxItem[],
  extra: Partial<InboxSectionState> = {},
): InboxSectionState => ({ key, status: 'ready', items, error: null, ...extra });

function makeInboxSections(overrides: Partial<InboxSections> = {}): InboxSections {
  return {
    deployments: ready('deployments', []),
    agentApprovals: ready('agentApprovals', []),
    agentWaiting: ready('agentWaiting', []),
    agentFailures: ready('agentFailures', [], { total: 0 }),
    sopClarifications: ready('sopClarifications', [], { total: 0 }),
    sopBlocked: ready('sopBlocked', [], { total: 0 }),
    stalled: ready('stalled', []),
    backlogged: ready('backlogged', []),
    queueStall: {
      ...ready('queueStall', []),
      snapshot: {
        stalled: false,
        reason: null,
        pendingJobs: 0,
        degraded: false,
        degradedCounts: false,
        workersKnown: true,
      },
    },
    recentFailures: ready('recentFailures', []),
    ...overrides,
  };
}

function RouteEcho() {
  const loc = useLocation();
  return <output data-testid="route-echo">{`${loc.pathname}${loc.search}`}</output>;
}

function renderInboxPage() {
  return render(
    <MemoryRouter initialEntries={['/inbox']}>
      <Routes>
        <Route path="/inbox" element={<InboxPage />} />
        <Route path="/applications/:id" element={<RouteEcho />} />
        <Route path="/agent-sessions" element={<RouteEcho />} />
      </Routes>
    </MemoryRouter>,
  );
}

function renderMyTodoPage() {
  return render(
    <MemoryRouter initialEntries={['/me/todo']}>
      <Routes>
        <Route path="/me/todo" element={<MyTodoPage />} />
        <Route path="/workbench" element={<RouteEcho />} />
        <Route path="/inbox" element={<RouteEcho />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setReducedMotion(false);
  i18n.addResourceBundle('zh', 'translation', inboxZh, true, true);
  i18n.addResourceBundle('zh', 'translation', myTodoZh, true, true);
  act(() => {
    void i18n.changeLanguage('zh');
  });
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
});

afterEach(() => {
  cleanup();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ApprovalUrgencyBadge — 三档紧急度阈值与渲染', () => {
  const BASE_NOW = Date.parse('2026-12-26T12:00:00.000Z');
  const LABELS = {
    elevated: '等待较久',
    urgent: '滞留超时',
    dueSoon: '2 小时内到期',
    overdue: '已逾期',
  };

  it('按等待时长分三档：<10m normal / 10-30m elevated / ≥30m urgent', () => {
    expect(
      computeApprovalUrgency({
        waitingSince: new Date(BASE_NOW - 9 * 60_000 - 59_000).toISOString(),
        now: BASE_NOW,
      }).level,
    ).toBe('normal');

    expect(
      computeApprovalUrgency({
        waitingSince: new Date(BASE_NOW - 10 * 60_000).toISOString(),
        now: BASE_NOW,
      }),
    ).toMatchObject({ level: 'elevated', reason: 'wait_elevated' });

    expect(
      computeApprovalUrgency({
        waitingSince: new Date(BASE_NOW - 29 * 60_000 - 59_000).toISOString(),
        now: BASE_NOW,
      }).level,
    ).toBe('elevated');

    expect(
      computeApprovalUrgency({
        waitingSince: new Date(BASE_NOW - 30 * 60_000).toISOString(),
        now: BASE_NOW,
      }),
    ).toMatchObject({ level: 'urgent', reason: 'wait_urgent' });
  });

  it('按截止时间分三档：>2h normal / ≤2h elevated / 已逾期 urgent（且压过低档）', () => {
    expect(
      computeApprovalUrgency({
        dueAt: new Date(BASE_NOW + 2 * 3_600_000 + 60_000).toISOString(),
        now: BASE_NOW,
      }).level,
    ).toBe('normal');

    expect(
      computeApprovalUrgency({
        dueAt: new Date(BASE_NOW + 2 * 3_600_000).toISOString(),
        now: BASE_NOW,
      }),
    ).toMatchObject({ level: 'elevated', reason: 'due_soon' });

    expect(
      computeApprovalUrgency({
        waitingSince: new Date(BASE_NOW - 15 * 60_000).toISOString(),
        dueAt: new Date(BASE_NOW - 1_000).toISOString(),
        now: BASE_NOW,
      }),
    ).toMatchObject({ level: 'urgent', reason: 'overdue' });
  });

  it('渲染三档外观：normal 静默不渲染；elevated 琥珀标签无圆点；urgent 危险标签含呼吸圆点', () => {
    const { rerender } = render(
      <ApprovalUrgencyBadge
        waitingSince={new Date(BASE_NOW - 5 * 60_000).toISOString()}
        now={BASE_NOW}
        labels={LABELS}
      />,
    );
    expect(screen.queryByTestId('approval-urgency-badge')).toBeNull();
    expect(urgencyRowClassName('normal')).toBe('');

    rerender(
      <ApprovalUrgencyBadge
        waitingSince={new Date(BASE_NOW - 15 * 60_000).toISOString()}
        now={BASE_NOW}
        labels={LABELS}
      />,
    );
    const elevated = screen.getByTestId('approval-urgency-badge');
    expect(elevated.getAttribute('data-urgency-level')).toBe('elevated');
    expect(elevated.classList.contains('acf-urgency-badge--elevated')).toBe(true);
    expect(elevated.textContent).toContain('等待较久');
    expect(screen.queryByTestId('approval-urgency-dot')).toBeNull();
    expect(urgencyRowClassName('elevated')).toBe('acf-urgency-row--elevated');

    rerender(
      <ApprovalUrgencyBadge
        waitingSince={new Date(BASE_NOW - 45 * 60_000).toISOString()}
        now={BASE_NOW}
        labels={LABELS}
      />,
    );
    const urgent = screen.getByTestId('approval-urgency-badge');
    expect(urgent.getAttribute('data-urgency-level')).toBe('urgent');
    expect(urgent.classList.contains('acf-urgency-badge--urgent')).toBe(true);
    expect(urgent.textContent).toContain('滞留超时');
    expect(screen.getByTestId('approval-urgency-dot')).toBeTruthy();
    expect(urgencyRowClassName('urgent')).toBe('acf-urgency-row--urgent');
  });
});

describe('InboxPage — 紧急度接入与 J/K 键盘快速巡检', () => {
  function sampleItems(): InboxSections {
    const now = Date.now();
    const depUrgent: InboxItem = {
      id: 'dep-urgent',
      section: 'deployments',
      title: '支付网关灰度发布',
      subtitle: 'alice',
      waitingSince: new Date(now - 45 * 60_000).toISOString(),
      detailUrl: '/applications/app-pay',
      deployment: { id: 'dep-urgent', applicationId: 'app-pay', approvalMeta: { requestedBy: 7, requestedByName: 'alice' } } as never,
    };
    const depElevated: InboxItem = {
      id: 'dep-elevated',
      section: 'deployments',
      title: '订单服务配置变更',
      subtitle: 'bob',
      waitingSince: new Date(now - 18 * 60_000).toISOString(),
      detailUrl: '/applications/app-order',
      deployment: { id: 'dep-elevated', applicationId: 'app-order', approvalMeta: { requestedBy: 8, requestedByName: 'bob' } } as never,
    };
    const approvalNormal: InboxItem = {
      id: 'apr-fresh',
      section: 'agentApprovals',
      title: '数据库迁移检查',
      subtitle: 'shell',
      waitingSince: new Date(now - 2 * 60_000).toISOString(),
      detailUrl: '/agent-sessions?session=sess-fresh',
      approval: { approvalKey: 'k1', sessionId: 'sess-fresh', toolName: 'shell', status: 'pending' } as never,
    };
    const readonlyFailure: InboxItem = {
      id: 'fail-old',
      section: 'agentFailures',
      title: '历史巡检失败',
      subtitle: 'timeout',
      waitingSince: new Date(now - 90 * 60_000).toISOString(),
      detailUrl: '/agent-sessions?session=sess-fail',
    };
    return makeInboxSections({
      deployments: ready('deployments', [depUrgent, depElevated]),
      agentApprovals: ready('agentApprovals', [approvalNormal], { total: 1, returned: 1 }),
      agentFailures: ready('agentFailures', [readonlyFailure], { total: 1 }),
    });
  }

  it('行级紧急度呈现正确且顶部展示 J/K + Enter 键帽提示', async () => {
    vi.mocked(loadInbox).mockResolvedValue(sampleItems());
    renderInboxPage();

    const depRows = await screen.findAllByTestId('inbox-row-deployments');
    expect(depRows).toHaveLength(2);
    expect(depRows[0].getAttribute('data-urgency-level')).toBe('urgent');
    expect(depRows[0].classList.contains('acf-urgency-row--urgent')).toBe(true);
    expect(within(depRows[0]).getByTestId('approval-urgency-dot')).toBeTruthy();

    expect(depRows[1].getAttribute('data-urgency-level')).toBe('elevated');
    expect(depRows[1].classList.contains('acf-urgency-row--elevated')).toBe(true);
    expect(within(depRows[1]).queryByTestId('approval-urgency-dot')).toBeNull();

    const aprRow = screen.getByTestId('inbox-row-agentApprovals');
    expect(aprRow.getAttribute('data-urgency-level')).toBe('normal');
    expect(within(aprRow).queryByTestId('approval-urgency-badge')).toBeNull();

    // 只读失败参考行不加紧急脉动噪音
    const failRow = screen.getByTestId('inbox-row-agentFailures');
    expect(failRow.getAttribute('data-urgency-level')).toBe('normal');
    expect(within(failRow).queryByTestId('approval-urgency-badge')).toBeNull();

    // 顶部键帽提示
    const hint = screen.getByTestId('inbox-kbd-hint');
    expect(hint.textContent).toContain('J');
    expect(hint.textContent).toContain('K');
    expect(hint.textContent).toContain('Enter');
  });

  it('J/K 上下移动聚焦行并按 prefersReducedMotion 切换 smooth/auto 滚动', async () => {
    vi.mocked(loadInbox).mockResolvedValue(sampleItems());
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    renderInboxPage();
    const depRows = await screen.findAllByTestId('inbox-row-deployments');
    const aprRow = screen.getByTestId('inbox-row-agentApprovals');

    // 非减弱动效：smooth
    fireEvent.keyDown(window, { key: 'j' });
    expect(depRows[0].getAttribute('data-kb-active')).toBe('true');
    expect(scrollSpy).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'nearest' });

    fireEvent.keyDown(window, { key: 'j' });
    expect(depRows[0].getAttribute('data-kb-active')).toBeNull();
    expect(depRows[1].getAttribute('data-kb-active')).toBe('true');

    // 切换减弱动效：auto
    setReducedMotion(true);
    fireEvent.keyDown(window, { key: 'j' });
    expect(aprRow.getAttribute('data-kb-active')).toBe('true');
    expect(scrollSpy).toHaveBeenLastCalledWith({ behavior: 'auto', block: 'nearest' });

    // k 回到上一行
    fireEvent.keyDown(window, { key: 'k' });
    expect(depRows[1].getAttribute('data-kb-active')).toBe('true');
    expect(aprRow.getAttribute('data-kb-active')).toBeNull();

    // Escape 清除高亮
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(depRows[1].getAttribute('data-kb-active')).toBeNull();
  });

  it('Enter 在主操作行聚焦主按钮（不误批），在链接行跳转详情', async () => {
    vi.mocked(loadInbox).mockResolvedValue(sampleItems());
    Element.prototype.scrollIntoView = vi.fn();

    renderInboxPage();
    const depRows = await screen.findAllByTestId('inbox-row-deployments');

    // 选中部署行（含主操作「批准」按钮）→ Enter 仅聚焦「批准」按钮
    fireEvent.keyDown(window, { key: 'j' });
    fireEvent.keyDown(depRows[0], { key: 'Enter' });
    const approveBtn = within(depRows[0]).getByRole('button', { name: /批\s*准/ });
    expect(document.activeElement).toBe(approveBtn);

    // 继续 j 两次到 agentApprovals 行（无主按钮，主入口是「查看审批」链接）→ Enter 跳转详情
    fireEvent.keyDown(window, { key: 'j' });
    fireEvent.keyDown(window, { key: 'j' });
    const aprRow = screen.getByTestId('inbox-row-agentApprovals');
    expect(aprRow.getAttribute('data-kb-active')).toBe('true');
    fireEvent.keyDown(aprRow, { key: 'Enter' });
    expect((await screen.findByTestId('route-echo')).textContent).toBe(
      '/agent-sessions?session=sess-fresh',
    );
  });

  it('输入态、弹层态与全站 g 快捷键序列均不误触发 J/K 巡检', async () => {
    vi.mocked(loadInbox).mockResolvedValue(sampleItems());
    Element.prototype.scrollIntoView = vi.fn();

    renderInboxPage();
    const depRows = await screen.findAllByTestId('inbox-row-deployments');

    // 1. 搜索输入框内打 j：不触发行聚焦
    const searchInput = screen.getByPlaceholderText('搜索待办标题或摘要');
    searchInput.focus();
    fireEvent.keyDown(searchInput, { key: 'j' });
    expect(depRows[0].getAttribute('data-kb-active')).toBeNull();
    searchInput.blur();

    // 2. 全站 g 序列宽限窗内按 j：让渡给 g 序列，不移动收件箱行
    fireEvent.keyDown(window, { key: 'g' });
    fireEvent.keyDown(window, { key: 'j' });
    expect(depRows[0].getAttribute('data-kb-active')).toBeNull();

    // 序列消费完毕后，单独按 j 恢复生效
    fireEvent.keyDown(window, { key: 'j' });
    expect(depRows[0].getAttribute('data-kb-active')).toBe('true');

    // 3. 弹层打开（模拟 antd modal-wrap 存在）：j 不再移动聚焦
    const modalWrap = document.createElement('div');
    modalWrap.className = 'ant-modal-wrap';
    document.body.appendChild(modalWrap);
    fireEvent.keyDown(window, { key: 'j' });
    expect(depRows[0].getAttribute('data-kb-active')).toBe('true');
    expect(depRows[1].getAttribute('data-kb-active')).toBeNull();
  });
});

describe('MyTodoPage + TodoItemCard — 骨架屏、StateBlock 引导空态与紧急度卡片', () => {
  const mockedListMyTodo = vi.mocked(listMyTodo);

  it('加载态渲染 4 张卡片骨架（PageSkeleton variant="cards" rows={4}）而非裸 Spin', () => {
    mockedListMyTodo.mockReturnValue(new Promise<MyTodoListResponse>(() => {}));
    renderMyTodoPage();

    const skeleton = screen.getByTestId('page-skeleton');
    expect(skeleton).toBeTruthy();
    expect(skeleton.querySelectorAll('.ant-card').length).toBe(4);
    expect(document.querySelector('.ant-spin')).toBeNull();
  });

  it('空态使用 StateBlock 并提供工作台 / 收件箱一键跳转', async () => {
    mockedListMyTodo.mockResolvedValue({
      items: [],
      total: 0,
      counts: {},
      degradedSources: [],
      partialErrors: [],
    });

    const view = renderMyTodoPage();
    expect(await screen.findByText('暂无待办事项')).toBeTruthy();
    const emptyWrap = screen.getByTestId('my-todo-empty');
    expect(emptyWrap.querySelector('.acf-fb-state')).toBeTruthy();

    fireEvent.click(screen.getByTestId('my-todo-empty-workbench'));
    expect((await screen.findByTestId('route-echo')).textContent).toBe('/workbench');
    view.unmount();

    renderMyTodoPage();
    fireEvent.click(await screen.findByTestId('my-todo-empty-inbox'));
    expect((await screen.findByTestId('route-echo')).textContent).toBe('/inbox');
  });

  it('TodoItemCard 接入三档紧急度标签/竖条与 .acf-motion-card-lift 微浮交互', async () => {
    const now = Date.now();
    const items: MyTodoItem[] = [
      {
        id: 'todo-overdue',
        kind: 'approval',
        title: '高危生产变更审批',
        severity: 'critical',
        dueAt: new Date(now - 5 * 60_000).toISOString(),
        sourceId: 'a1',
        actionUrl: '/inbox',
        meta: {},
      },
      {
        id: 'todo-soon',
        kind: 'credential_expiry',
        title: '构建凭据即将过期',
        severity: 'high',
        dueAt: new Date(now + 45 * 60_000).toISOString(),
        sourceId: 'c1',
        actionUrl: '/me/credentials',
        meta: {},
      },
      {
        id: 'todo-normal',
        kind: 'delegation',
        title: '下周巡检委派',
        severity: 'medium',
        dueAt: new Date(now + 48 * 3_600_000).toISOString(),
        sourceId: 'd1',
        actionUrl: '/employee-delegations',
        meta: {},
      },
    ];
    mockedListMyTodo.mockResolvedValue({
      items,
      total: items.length,
      counts: { approval: 1, credential_expiry: 1, delegation: 1 },
      degradedSources: [],
      partialErrors: [],
    });

    renderMyTodoPage();
    await screen.findByText('高危生产变更审批');

    const cards = screen.getAllByTestId('my-todo-card');
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      expect(card.classList.contains('acf-motion-card-lift')).toBe(true);
    }

    expect(cards[0].getAttribute('data-urgency-level')).toBe('urgent');
    expect(cards[0].classList.contains('acf-urgency-row--urgent')).toBe(true);
    expect(within(cards[0]).getByTestId('approval-urgency-dot')).toBeTruthy();
    expect(within(cards[0]).getByText('已逾期')).toBeTruthy();

    expect(cards[1].getAttribute('data-urgency-level')).toBe('elevated');
    expect(cards[1].classList.contains('acf-urgency-row--elevated')).toBe(true);
    expect(within(cards[1]).queryByTestId('approval-urgency-dot')).toBeNull();
    expect(within(cards[1]).getByText('2 小时内到期')).toBeTruthy();

    expect(cards[2].getAttribute('data-urgency-level')).toBe('normal');
    expect(within(cards[2]).queryByTestId('approval-urgency-badge')).toBeNull();
  });
});

describe('静态守卫 — ux-approval-urgency.css 与滚动偏好契约', () => {
  it('CSS 不含全属性 transition，包含暗色主题与 prefers-reduced-motion 降级', () => {
    const rawCss = readFileSync(
      join(__dirname, '..', 'styles', 'ux-approval-urgency.css'),
      'utf-8',
    );
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/transition\s*:\s*all\b/i);
    expect(css).not.toMatch(/transition-property\s*:\s*[^;]*\ball\b/i);
    expect(css).toMatch(/\[data-theme='dark'\]/);
    expect(css).toMatch(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/);
    expect(css).toContain('.acf-urgency-dot');
    expect(css).toContain('animation: none !important');
  });

  it('useInboxKeyboardNav 显式滚动走 prefersReducedMotion() 三元降级', () => {
    const src = readFileSync(
      join(__dirname, '..', 'components', 'inbox', 'useInboxKeyboardNav.ts'),
      'utf-8',
    );
    expect(src).toMatch(
      /behavior:\s*prefersReducedMotion\([^)]*\)\s*\?\s*'auto'\s*:\s*'smooth'/,
    );
    expect(src).not.toMatch(/behavior:\s*'smooth'/);
  });
});
