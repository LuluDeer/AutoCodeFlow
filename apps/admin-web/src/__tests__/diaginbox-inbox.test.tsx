/**
 * diaginbox · 审批卡点定位与计数诚实化（组件级单测，内存替身）。
 *
 * 验收三级里的「单测/内存替身」：断言本切片的三条用户可验收路径，
 * 不声称真实进程内集成或浏览器级。真实原因数据依赖后端把
 * `explainConsumeFailure()` 的三态挂到 pending 响应（见报告「后端缺口」）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import '../i18n';
import InboxPage from '../pages/InboxPage';
import { loadInbox, boundedCountText, type InboxSections, type InboxItem } from '../api/inbox';
import { useAuthStore } from '../store/auth';

vi.mock('../api/inbox', { spy: true });
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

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
    matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const EMPTY = { key: 'x', status: 'ready' as const, items: [], error: null };
function readySections(overrides: Partial<InboxSections> = {}): InboxSections {
  return {
    deployments: { ...EMPTY, key: 'deployments' },
    agentApprovals: { ...EMPTY, key: 'agentApprovals' },
    agentWaiting: { ...EMPTY, key: 'agentWaiting' },
    agentFailures: { ...EMPTY, key: 'agentFailures' },
    sopClarifications: { ...EMPTY, key: 'sopClarifications' },
    sopBlocked: { ...EMPTY, key: 'sopBlocked' },
    stalled: { ...EMPTY, key: 'stalled' },
    backlogged: { ...EMPTY, key: 'backlogged' },
    queueStall: {
      ...EMPTY, key: 'queueStall',
      snapshot: { stalled: false, reason: null, pendingJobs: 0, degraded: false, degradedCounts: false, workersKnown: true },
    },
    recentFailures: { ...EMPTY, key: 'recentFailures' },
    ...overrides,
  };
}

function SessionDestination() {
  return <output data-testid="session-dest">{useLocation().search}</output>;
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/inbox']}>
      <Routes>
        <Route path="/inbox" element={<InboxPage />} />
        <Route path="/agent-sessions" element={<SessionDestination />} />
      </Routes>
    </MemoryRouter>,
  );
}

function stalledItem(key: string, reason: 'policy_changed' | 'not_granted' | 'missing'): InboxItem {
  return {
    id: `stl-${key}`,
    section: 'agentApprovals',
    title: '卡点会话',
    subtitle: 'shell',
    waitingSince: '2026-01-01T00:00:00Z',
    detailUrl: `/agent-sessions?session=sess-${key}`,
    session: { id: `sess-${key}` } as never,
    approval: { approvalKey: key, sessionId: `sess-${key}`, toolName: 'shell', status: 'granted' } as never,
    consumeFailureReason: reason,
  };
}

beforeEach(() => {
  vi.mocked(loadInbox).mockReset();
  // 测试环境默认 admin（canWrite），与既有 inbox-page.test.tsx 同口径。
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
});

afterEach(async () => {
  cleanup();
  await import('antd').then(({ Modal }) => Modal.destroyAll());
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('diaginbox · 待办计数 N+', () => {
  it('boundedCountText：下界带 +、确切数不带 +、未知为 —', () => {
    expect(boundedCountText(3, true)).toBe('3+');
    expect(boundedCountText(3, false)).toBe('3');
    expect(boundedCountText(null, true)).toBe('—');
    expect(boundedCountText(undefined, false)).toBe('—');
  });

  it('backlogTruncated=true ⇒ 标题显示 3+；false ⇒ 3', async () => {
    vi.mocked(loadInbox).mockResolvedValue(readySections({
      backlogged: { ...EMPTY, key: 'backlogged', total: 3, truncated: true,
        items: [{ id: 'b1', section: 'backlogged', title: '待处理会话', waitingSince: null }] },
    }));
    renderPage();
    expect((await screen.findByTestId('inbox-backlog-bounded')).textContent).toBe('3+');

    cleanup();
    vi.mocked(loadInbox).mockResolvedValue(readySections({
      backlogged: { ...EMPTY, key: 'backlogged', total: 3, truncated: false,
        items: [{ id: 'b1', section: 'backlogged', title: '待处理会话', waitingSince: null }] },
    }));
    renderPage();
    expect((await screen.findByTestId('inbox-backlog-bounded')).textContent).toBe('3');
  });
});

describe('diaginbox · 卡点三态标签与会话事件跳转', () => {
  it('policy_changed / not_granted / missing 三行各显示一枚原因标签', async () => {
    const items = [
      stalledItem('a', 'policy_changed'),
      stalledItem('b', 'not_granted'),
      stalledItem('c', 'missing'),
    ];
    vi.mocked(loadInbox).mockResolvedValue(readySections({
      agentApprovals: { ...EMPTY, key: 'agentApprovals', items, total: 3, returned: 3 },
    }));
    renderPage();
    expect((await screen.findAllByTestId('inbox-row-agentApprovals')).length).toBe(3);
    expect(await screen.findByTestId('inbox-stall-reason-policy_changed')).toBeTruthy();
    expect(await screen.findByTestId('inbox-stall-reason-not_granted')).toBeTruthy();
    expect(await screen.findByTestId('inbox-stall-reason-missing')).toBeTruthy();
  });

  it('卡点行给出事件时间线深链、不再显示「拒绝」', async () => {
    const item = stalledItem('a', 'policy_changed');
    vi.mocked(loadInbox).mockResolvedValue(readySections({
      agentApprovals: { ...EMPTY, key: 'agentApprovals', items: [item], total: 1, returned: 1 },
    }));
    renderPage();
    const row = await screen.findByTestId('inbox-row-agentApprovals');
    const link = within(row).getByRole('link');
    expect(link.getAttribute('href')).toContain('session=sess-a');
    expect(within(row).queryByRole('button', { name: /拒\s*绝/ })).toBeNull();
  });
});
