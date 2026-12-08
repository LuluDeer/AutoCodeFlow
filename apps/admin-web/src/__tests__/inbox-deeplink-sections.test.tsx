/**
 * R259 · 收件箱深链：Dashboard「卡住与积压」行动行携带
 * `?sections=stalled,backlogged,queueStall`（见 ActionCenterSection）。
 *
 * 验收口径：页面必须只渲染 URL 指定的已知小节；未知/空值回落全量视图（fail-open），
 * 不能让一个拼错的参数把整页变成空白。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '../i18n';
import InboxPage from '../pages/InboxPage';
import { loadInbox } from '../api/inbox';
import { useAuthStore } from '../store/auth';
import type { InboxItem, InboxSectionState, InboxSections } from '../api/inbox';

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

const item = (section: InboxItem['section'], id: string, title: string): InboxItem => ({
  id,
  section,
  title,
  waitingSince: '2026-01-01T00:00:00Z',
  detailUrl: section === 'deployments' ? '/applications/app-1' : `/agent-sessions?session=${id}`,
});

const ready = (
  key: InboxSectionState['key'],
  items: InboxItem[],
  extra: Partial<InboxSectionState> = {},
): InboxSectionState => ({ key, status: 'ready', items, error: null, ...extra });

const sections = (): InboxSections => ({
  deployments: ready('deployments', [item('deployments', 'dep-1', '部署 A')]),
  agentApprovals: ready('agentApprovals', []),
  agentWaiting: ready('agentWaiting', []),
  agentFailures: ready('agentFailures', [], { total: 0 }),
  sopClarifications: ready('sopClarifications', [], { total: 0 }),
  sopBlocked: ready('sopBlocked', [], { total: 0 }),
  stalled: ready('stalled', [item('stalled', 'stal-1', '卡住会话 A')]),
  backlogged: ready('backlogged', [item('backlogged', 'blg-1', '积压会话 A')]),
  queueStall: ready('queueStall', [], {
    snapshot: {
      stalled: false,
      reason: null,
      pendingJobs: 0,
      degraded: false,
      degradedCounts: false,
      workersKnown: true,
    },
  }),
  recentFailures: ready('recentFailures', [item('recentFailures', 'fail-1', '最近失败 A')]),
});

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/inbox" element={<InboxPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
  vi.mocked(loadInbox).mockResolvedValue(sections());
});

afterEach(() => {
  cleanup();
});

describe('InboxPage ?sections 深链', () => {
  it('只渲染 URL 指定的已知小节（Dashboard 的卡住与积压入口）', async () => {
    renderAt('/inbox?sections=stalled,backlogged,queueStall');

    expect(await screen.findByTestId('inbox-section-stalled')).toBeTruthy();
    expect(screen.getByTestId('inbox-section-backlogged')).toBeTruthy();
    expect(screen.getByTestId('inbox-section-queueStall')).toBeTruthy();
    expect(screen.queryByTestId('inbox-section-deployments')).toBeNull();
    expect(screen.queryByTestId('inbox-section-agentApprovals')).toBeNull();
    expect(screen.queryByTestId('inbox-section-recentFailures')).toBeNull();
    expect(screen.queryByTestId('inbox-group-approvals')).toBeNull();
  });

  it('未知/空 sections 回落全量视图（fail-open，不制造空白页）', async () => {
    renderAt('/inbox?sections=not-a-section');

    expect(await screen.findByTestId('inbox-section-deployments')).toBeTruthy();
    expect(screen.getByTestId('inbox-section-stalled')).toBeTruthy();
    expect(screen.getByTestId('inbox-section-recentFailures')).toBeTruthy();
  });
});
