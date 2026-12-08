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
import { loadInbox, isSectionVisible } from '../api/inbox';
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
  // R260：本文件只有隐藏组用例会改写 isSectionVisible；恢复原实现，避免污染其它用例。
  vi.mocked(isSectionVisible).mockRestore();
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
    // 指定小节里仍有可见成员时，所在分组必须保留（R260 不能把组也一起筛掉）。
    expect(screen.getByTestId('inbox-group-signals')).toBeTruthy();
  });

  it('未知/空 sections 回落全量视图（fail-open，不制造空白页）', async () => {
    renderAt('/inbox?sections=not-a-section');

    expect(await screen.findByTestId('inbox-section-deployments')).toBeTruthy();
    expect(screen.getByTestId('inbox-section-stalled')).toBeTruthy();
    expect(screen.getByTestId('inbox-section-recentFailures')).toBeTruthy();
  });

  it('R260：指定小节被 isSectionVisible 隐藏时，不渲染只有组标题的空卡片', async () => {
    // 反证点：agentFailures 的数据本身按真实规则是可见的（total: 5），
    // 只有 mock 的可见性判定说它隐藏——若组 keys 不看 isSectionVisible，
    // signals 组会渲染一张只有「最近失败」标题、没有任何小节的空卡片。
    vi.mocked(loadInbox).mockResolvedValue({
      ...sections(),
      agentFailures: ready('agentFailures', [], { total: 5 }),
    });
    vi.mocked(isSectionVisible).mockImplementation((section) => section.key !== 'agentFailures');

    renderAt('/inbox?sections=agentFailures,deployments');

    // deployments 卡片在 ⇒ 页面已过 loading，后面的「不存在」不是加载期的假阴性。
    expect(await screen.findByTestId('inbox-section-deployments')).toBeTruthy();
    expect(screen.getByTestId('inbox-group-approvals')).toBeTruthy();
    expect(screen.queryByTestId('inbox-section-agentFailures')).toBeNull();
    expect(screen.queryByTestId('inbox-group-signals')).toBeNull();
  });

  it('R260：默认全量视图仍显示所有含可见小节的分组（隐藏小节只让出自己）', async () => {
    renderAt('/inbox');

    expect(await screen.findByTestId('inbox-section-deployments')).toBeTruthy();
    expect(screen.getByTestId('inbox-group-approvals')).toBeTruthy();
    expect(screen.getByTestId('inbox-group-needsInput')).toBeTruthy();
    expect(screen.getByTestId('inbox-group-signals')).toBeTruthy();
    // agentFailures total: 0 ⇒ 自身隐藏，但同组还有 stalled/backlogged/recentFailures。
    expect(screen.queryByTestId('inbox-section-agentFailures')).toBeNull();
    expect(screen.getByTestId('inbox-section-stalled')).toBeTruthy();
    expect(screen.getByTestId('inbox-section-backlogged')).toBeTruthy();
    expect(screen.getByTestId('inbox-section-recentFailures')).toBeTruthy();
  });
});
