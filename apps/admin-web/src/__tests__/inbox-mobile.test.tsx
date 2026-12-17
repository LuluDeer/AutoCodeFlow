/**
 * R12 · 375 收件箱移动端：分组折叠 + 分页 + 首屏主操作。
 *
 * 说明：jsdom 不做真实布局，**像素级 375×812 断言在浏览器探针里**
 * （artifacts/verification/client-ui-r12/inbox/inbox-probe.json）。本文件钉住
 * 结构契约：≤768px 时第二/第三组默认折叠、首组首行主按钮先出现、每节按
 * 10 条分页且「加载更多」后全部数据可达；桌面端（matchMedia=false）不折叠不分页。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import '../i18n';
import InboxPage from '../pages/InboxPage';
import { loadInbox } from '../api/inbox';
import { useAuthStore } from '../store/auth';
import type { InboxSections, InboxItem, QueueStallSnapshot } from '../api/inbox';

vi.mock('../api/inbox', { spy: true });

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function installMatchMedia(mobile: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: mobile && query.includes('max-width: 768px'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const deploymentItem = (n: number): InboxItem => ({
  id: `dep-${n}`,
  section: 'deployments',
  title: `应用 ${n}`,
  subtitle: `王运维-${n}`,
  waitingSince: `2026-01-01T00:${String(n).padStart(2, '0')}:00Z`,
  detailUrl: `/applications/app-${n}`,
  deployment: { id: `dep-${n}`, applicationId: `app-${n}` } as never,
});

const approvalItem = (n: number): InboxItem => ({
  id: `apr-${n}`,
  section: 'agentApprovals',
  title: `审批会话 ${n}`,
  subtitle: 'shell.exec',
  waitingSince: `2026-01-01T01:${String(n).padStart(2, '0')}:00Z`,
  detailUrl: `/agent-sessions?session=sess-${n}&tab=approvals`,
  session: { id: `sess-${n}`, status: 'waiting_input', title: `审批会话 ${n}`, kind: 'chat' } as never,
});

const waitingItem = (n: number): InboxItem => ({
  id: `wait-${n}`,
  section: 'agentWaiting',
  title: `等待会话 ${n}`,
  subtitle: '等待人工输入',
  waitingSince: `2026-01-01T02:${String(n).padStart(2, '0')}:00Z`,
  detailUrl: `/agent-sessions?session=wait-${n}`,
  canResume: true,
  session: { id: `wait-${n}`, status: 'waiting_input', title: `等待会话 ${n}`, kind: 'chat' } as never,
});

const snapshot: QueueStallSnapshot = {
  stalled: false,
  reason: null,
  pendingJobs: 0,
  degraded: false,
  degradedCounts: false,
  workersKnown: true,
};

function sections(items: Partial<Record<keyof InboxSections, InboxItem[]>> = {}): InboxSections {
  const ready = (key: keyof InboxSections, extra: Record<string, unknown> = {}) => ({
    key,
    status: 'ready' as const,
    items: items[key] ?? [],
    error: null,
    ...extra,
  });
  return {
    deployments: ready('deployments', { total: (items.deployments ?? []).length }),
    agentApprovals: ready('agentApprovals', { total: (items.agentApprovals ?? []).length }),
    agentWaiting: ready('agentWaiting', { total: (items.agentWaiting ?? []).length }),
    agentFailures: ready('agentFailures', { total: 0 }),
    sopClarifications: ready('sopClarifications', { total: 0 }),
    sopBlocked: ready('sopBlocked', { total: 0 }),
    stalled: ready('stalled', { total: 0 }),
    backlogged: ready('backlogged', { total: 0 }),
    queueStall: ready('queueStall', { snapshot }),
    recentFailures: ready('recentFailures'),
  } as InboxSections;
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/inbox']}>
      <InboxPage />
    </MemoryRouter>,
  );
}

/** 12 部署 + 6 审批 + 5 等待 = 首组 18 行（部署节按 10 条分页）。 */
function mobileFixture() {
  return sections({
    deployments: Array.from({ length: 12 }, (_, i) => deploymentItem(i + 1)),
    agentApprovals: Array.from({ length: 6 }, (_, i) => approvalItem(i + 1)),
    agentWaiting: Array.from({ length: 5 }, (_, i) => waitingItem(i + 1)),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadInbox).mockReset();
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('R12 收件箱 · 375 移动端结构契约', () => {
  it('≤768：第一组默认展开（首行主按钮为首个主按钮），其余组默认折叠', async () => {
    installMatchMedia(true);
    vi.mocked(loadInbox).mockResolvedValue(mobileFixture());
    renderPage();

    const approvalsToggle = await screen.findByTestId('inbox-group-toggle-approvals');
    expect(approvalsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('inbox-group-toggle-needsInput').getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('inbox-group-toggle-signals').getAttribute('aria-expanded')).toBe('false');

    const rows = screen.getAllByTestId('inbox-row-deployments');
    expect(rows).toHaveLength(10); // 每节第一页 10 条
    const firstRow = rows[0];
    const firstPrimary = screen.getAllByRole('button', { name: /批\s*准/ })[0];
    expect(firstRow.contains(firstPrimary)).toBe(true);
    // 首屏主操作在 DOM 顺序上先于任何后组内容（真实 top 由浏览器探针断言）。
    expect(screen.queryByTestId('inbox-row-agentWaiting')).toBeNull();
  });

  it('≤768：小节「加载更多」追加下一页；展开分组后全部 23 条可达', async () => {
    installMatchMedia(true);
    vi.mocked(loadInbox).mockResolvedValue(mobileFixture());
    renderPage();

    const loadMore = await screen.findByTestId('inbox-load-more-deployments');
    expect(screen.getAllByTestId('inbox-row-deployments')).toHaveLength(10);
    fireEvent.click(loadMore);
    await waitFor(() => expect(screen.getAllByTestId('inbox-row-deployments')).toHaveLength(12));
    expect(screen.queryByTestId('inbox-load-more-deployments')).toBeNull();

    // 展开「等待人工输入」组：5 条等待行 + 每行「接管/恢复」主按钮可达。
    fireEvent.click(screen.getByTestId('inbox-group-toggle-needsInput'));
    await waitFor(() => expect(screen.getAllByTestId('inbox-row-agentWaiting')).toHaveLength(5));
    expect(screen.getAllByRole('button', { name: '接管/恢复' })).toHaveLength(5);

    // 展开「信号」组也不应丢失任何已有行。
    fireEvent.click(screen.getByTestId('inbox-group-toggle-signals'));
    const totalRows = document.querySelectorAll('[data-testid^="inbox-row-"]').length;
    expect(totalRows).toBe(12 + 6 + 5);
  });

  it('≤768：搜索后分组头计数只统计匹配行，不回退到服务端未过滤条数', async () => {
    installMatchMedia(true);
    vi.mocked(loadInbox).mockResolvedValue(mobileFixture());
    renderPage();

    const search = await screen.findByRole('textbox', { name: '全局搜索' });
    fireEvent.change(search, { target: { value: '应用 1' } });

    await waitFor(() => expect(screen.getAllByTestId('inbox-row-deployments')).toHaveLength(4));
    expect(screen.getByTestId('inbox-group-count-approvals').textContent).toContain('共 4 条');
    expect(screen.getByTestId('inbox-group-count-approvals').textContent).not.toContain('18');
  });

  it('部署/审批都为空时：默认展开第一个有行的「等待人工输入」组，首行主按钮为接管/恢复', async () => {
    installMatchMedia(true);
    vi.mocked(loadInbox).mockResolvedValue(sections({
      agentWaiting: Array.from({ length: 2 }, (_, i) => waitingItem(i + 1)),
    }));
    renderPage();

    const approvalsToggle = await screen.findByTestId('inbox-group-toggle-approvals');
    expect(approvalsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('inbox-group-toggle-needsInput').getAttribute('aria-expanded')).toBe('true');
    const firstRow = screen.getAllByTestId('inbox-row-agentWaiting')[0];
    const firstPrimary = screen.getAllByRole('button', { name: '接管/恢复' })[0];
    expect(firstRow.contains(firstPrimary)).toBe(true);
  });

  it('桌面（matchMedia=false）：不折叠、不分页，首组直接渲染全部行', async () => {
    installMatchMedia(false);
    vi.mocked(loadInbox).mockResolvedValue(mobileFixture());
    renderPage();

    await screen.findByText('应用 1');
    expect(screen.queryByTestId('inbox-group-toggle-approvals')).toBeNull();
    expect(screen.getAllByTestId('inbox-row-deployments')).toHaveLength(12);
    expect(screen.queryByTestId('inbox-load-more-deployments')).toBeNull();
    expect(screen.getAllByTestId('inbox-row-agentWaiting')).toHaveLength(5);
  });

  it('所有收件箱文字链带 qp-tap-link（CSS 补足 ≥24px 有效高度的唯一入口）', async () => {
    installMatchMedia(true);
    vi.mocked(loadInbox).mockResolvedValue(mobileFixture());
    renderPage();

    await screen.findByText('应用 1');
    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link.className).toContain('qp-tap-link');
    }
    // 静态 CSS 契约：tap-link 的 min-height 与移动端 row-main 主轴修正必须存在。
    const css = readFileSync(join(__dirname, '..', 'styles', 'queue-pages-v5.css'), 'utf8');
    expect(css).toMatch(/a\.qp-tap-link\s*\{[^}]*min-height:\s*24px/s);
    expect(css).toMatch(/\.qp-row-main\s*\{\s*flex:\s*0 0 auto/s);
    expect(css).toMatch(/\.qp-filterbar\s+\.ant-segmented-item\s*\{[^}]*min-height:\s*24px/s);
  });
});
