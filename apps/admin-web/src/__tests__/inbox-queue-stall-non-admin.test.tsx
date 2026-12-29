/**
 * 普通用户视角的 `/inbox` 队列停摆快照：
 * 后端对非 ADMIN 有意省略 `pendingJobs`（隐私口径，见 agent-queue-facts.service.ts
 * 的 stallForViewer）。前端不得把缺失值渲染成 `undefined`，也不得把「等待任务
 * undefined 个」或依赖数字的提示句展示给用户；同时，缺失 `pendingJobs` 时不能
 * 据此判定队列小节「已清空」或整页「全清」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '../i18n';
import { setLanguage } from '../i18n';
import InboxPage from '../pages/InboxPage';
import { loadInbox, queueStallPendingLabel } from '../api/inbox';
import type { InboxSections, QueueStallSnapshot } from '../api/inbox';
import { useAuthStore } from '../store/auth';

vi.mock('../api/inbox', { spy: true });
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API（既有页面测试先例）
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

const snapshot = (overrides: Partial<QueueStallSnapshot> = {}): QueueStallSnapshot => ({
  stalled: false,
  reason: null,
  degraded: false,
  degradedCounts: false,
  workersKnown: true,
  ...overrides,
});

/** 所有小节均为 ready 且空；queueStall 使用给定快照。 */
function sectionsWithQueue(queueSnapshot: QueueStallSnapshot): InboxSections {
  const empty = (key: keyof InboxSections) => ({
    key,
    status: 'ready' as const,
    items: [],
    error: null,
  });
  return {
    deployments: empty('deployments'),
    agentApprovals: empty('agentApprovals'),
    agentWaiting: empty('agentWaiting'),
    agentFailures: { ...empty('agentFailures'), total: 0 },
    sopClarifications: { ...empty('sopClarifications'), total: 0 },
    sopBlocked: { ...empty('sopBlocked'), total: 0 },
    stalled: empty('stalled'),
    backlogged: empty('backlogged'),
    queueStall: {
      ...empty('queueStall'),
      snapshot: queueSnapshot,
    },
    recentFailures: empty('recentFailures'),
  } as InboxSections;
}

function renderPage(path = '/inbox') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/inbox" element={<InboxPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  cleanup();
  vi.mocked(loadInbox).mockReset();
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
});

describe('缺陷 A — 非 ADMIN 快照缺 pendingJobs', () => {
  it('停摆提示不出现 undefined/等待任务数字句，改用不依赖数字的文案', async () => {
    useAuthStore.setState({ user: { id: 3, username: 'dev', role: 'user' } });
    vi.mocked(loadInbox).mockResolvedValue(
      sectionsWithQueue(snapshot({ stalled: true, reason: 'paused' })),
    );
    renderPage('/inbox?sections=queueStall');

    const section = await screen.findByTestId('inbox-section-queueStall');
    const alert = within(section).getByRole('alert');
    expect(alert.textContent).not.toContain('undefined');
    expect(alert.textContent).not.toContain('等待任务');
    expect(alert.textContent).not.toContain('{{pending}}');
    expect(alert.textContent).toContain('队列被暂停了');
    expect(queueStallPendingLabel(snapshot())).toBeNull();
  });

  it('ADMIN 视角带 pendingJobs 时正常显示数字与带数字提示', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
    vi.mocked(loadInbox).mockResolvedValue(
      sectionsWithQueue(snapshot({ stalled: true, reason: 'no-worker', pendingJobs: 3 })),
    );
    renderPage('/inbox?sections=queueStall');

    const section = await screen.findByTestId('inbox-section-queueStall');
    const alert = within(section).getByRole('alert');
    expect(alert.textContent).toContain('等待任务 3 个');
    expect(alert.textContent).toContain('有 3 个任务在排队');
    expect(alert.textContent).not.toContain('undefined');
  });

  it('pendingJobs 缺失时队列小节不折叠，也不宣称整页已清空', async () => {
    useAuthStore.setState({ user: { id: 3, username: 'dev', role: 'user' } });
    vi.mocked(loadInbox).mockResolvedValue(sectionsWithQueue(snapshot()));
    renderPage('/inbox');

    const section = await screen.findByTestId('inbox-section-queueStall');
    expect(screen.queryByText('当前没有待你处理的事项')).toBeNull();
    expect(section.closest('[hidden]')).toBeNull();
  });

  it('ADMIN 且 pendingJobs=0 时仍可确认整页全清', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
    vi.mocked(loadInbox).mockResolvedValue(sectionsWithQueue(snapshot({ pendingJobs: 0 })));
    renderPage('/inbox');

    expect(await screen.findByText('当前没有待你处理的事项')).toBeTruthy();
  });
});
