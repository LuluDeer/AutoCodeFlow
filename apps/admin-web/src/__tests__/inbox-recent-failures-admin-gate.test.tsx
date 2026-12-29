/**
 * 收件箱「最近失败」小节按角色门控。
 *
 * 缺陷：`GET /metrics/failures` 是全局读面（后端未按用户过滤），普通用户打开
 * `/inbox` 会看到管理员的任务失败，点详情又被任务读面 403 拦截。
 *
 * 期望：
 * - 非 ADMIN：不调用 `metricsApi.getRecentFailures`、不渲染 `recentFailures` 小节
 *   （含 `?sections=recentFailures` 深链），且不因缺少该小节而破坏全清判定；
 * - ADMIN：仍调用并渲染，行为不变。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '../i18n';
import i18n from '../i18n';
import InboxPage from '../pages/InboxPage';
import { loadInbox } from '../api/inbox';
import { metricsApi } from '../api/metrics';
import { client } from '../api/client';
import { useAuthStore } from '../store/auth';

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

const failure = {
  id: 'exec-1',
  taskId: 'task-admin',
  taskName: 'demo-cron-report',
  errorMessage: 'boom',
  createdAt: '2026-01-01T00:00:00Z',
  duration: 10,
};

/** 在 HTTP 读边界注入数据（真实 loadInbox 照常运行）。 */
function mockBackend(opts: { failures?: unknown[]; stalled?: boolean } = {}) {
  const requests: string[] = [];
  vi.spyOn(client, 'get').mockImplementation(async (url, config) => {
    requests.push(url);
    if (url === '/metrics/failures') return opts.failures ?? [];
    if (url === '/agent/inbox/counts') {
      return {
        pendingApprovals: 0,
        waitingSessions: 0,
        stalled: 0,
        backlogged: 0,
        backlogTruncated: false,
        deployments: 0,
        queueStall: 0,
        degraded: false,
        failedSessions: 0,
        failedWindowHours: 24,
      };
    }
    if (url === '/agent/sessions') {
      const params = config?.params as { stalled?: number; status?: string } | undefined;
      if (params?.stalled) {
        if (opts.stalled === false) return { items: [], total: 0 };
        return {
          items: [{
            id: 'sess-1',
            title: '卡住的会话',
            status: 'running',
            kind: 'chat',
            createdBy: 'user:dev',
          }],
          total: 1,
        };
      }
      return { items: [], total: 0 };
    }
    if (url === '/agent/approvals/pending') {
      return { items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false };
    }
    if (url === '/app-deployments/approvals/pending') return { data: [], total: 0 };
    if (url === '/sop/clarifications/pending') {
      return { items: [], total: 0, returned: 0, truncated: false, degraded: false };
    }
    if (url === '/sop/assignments/lagging') {
      return { items: [], total: 0, returned: 0, truncated: false, degraded: false };
    }
    if (url === '/agent/sessions/backlogged') {
      return { sessionIds: [], count: 0, probed: 0, truncated: false };
    }
    if (url === '/agent/sessions/queue-stall') {
      return {
        stalled: false,
        reason: null,
        pendingJobs: 0,
        degraded: false,
        degradedCounts: false,
        workersKnown: true,
      };
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  return requests;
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

const asUser = () => useAuthStore.setState({ user: { id: 3, username: 'dev', role: 'user' } });
const asAdmin = () => useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });

beforeEach(() => {
  vi.clearAllMocks();
  asAdmin();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('InboxPage 最近失败：非 ADMIN 门控', () => {
  it('非 ADMIN 打开 /inbox：不请求 /metrics/failures，不渲染最近失败小节或他人任务', async () => {
    asUser();
    const requests = mockBackend({ failures: [failure] });
    const getRecentFailures = vi.spyOn(metricsApi, 'getRecentFailures');

    renderPage('/inbox');

    expect(await screen.findByTestId('inbox-section-deployments')).toBeTruthy();
    expect(screen.queryByTestId('inbox-section-recentFailures')).toBeNull();
    expect(screen.queryByTestId('inbox-row-recentFailures')).toBeNull();
    expect(screen.queryByText('demo-cron-report')).toBeNull();
    expect(screen.queryByRole('link', { name: /查看详情|View detail/ })).toBeNull();
    expect(getRecentFailures).not.toHaveBeenCalled();
    expect(requests).not.toContain('/metrics/failures');
  });

  it('非 ADMIN 深链 ?sections=recentFailures：不请求也不渲染该小节', async () => {
    asUser();
    const requests = mockBackend({ failures: [failure] });
    const getRecentFailures = vi.spyOn(metricsApi, 'getRecentFailures');

    renderPage('/inbox?sections=recentFailures');

    // 非管理员视角该键等价于未知/不可见小节：fail-open 回落其余可见小节。
    expect(await screen.findByTestId('inbox-section-deployments')).toBeTruthy();
    expect(screen.queryByTestId('inbox-section-recentFailures')).toBeNull();
    expect(screen.queryByText('demo-cron-report')).toBeNull();
    expect(getRecentFailures).not.toHaveBeenCalled();
    expect(requests).not.toContain('/metrics/failures');
  });

  it('非 ADMIN 混合深链 ?sections=stalled,recentFailures：只显示 stalled', async () => {
    asUser();
    const requests = mockBackend({ failures: [failure] });
    const getRecentFailures = vi.spyOn(metricsApi, 'getRecentFailures');

    renderPage('/inbox?sections=stalled,recentFailures');

    expect(await screen.findByTestId('inbox-section-stalled')).toBeTruthy();
    expect(screen.queryByTestId('inbox-section-recentFailures')).toBeNull();
    expect(getRecentFailures).not.toHaveBeenCalled();
    expect(requests).not.toContain('/metrics/failures');
  });

  it('非 ADMIN 其余小节全清时仍能展示全局清空文案（不因缺少 recentFailures 而破坏全清判定）', async () => {
    asUser();
    const requests = mockBackend({ stalled: false });
    const getRecentFailures = vi.spyOn(metricsApi, 'getRecentFailures');

    renderPage('/inbox');

    expect(await screen.findByText(i18n.t('inbox.empty.title'))).toBeTruthy();
    expect(screen.queryByTestId('inbox-section-recentFailures')).toBeNull();
    expect(getRecentFailures).not.toHaveBeenCalled();
    expect(requests).not.toContain('/metrics/failures');
  });
});

describe('InboxPage 最近失败：ADMIN 行为不变', () => {
  it('ADMIN 打开 /inbox：仍请求并渲染最近失败小节', async () => {
    asAdmin();
    const requests = mockBackend({ failures: [failure] });
    const getRecentFailures = vi.spyOn(metricsApi, 'getRecentFailures');

    renderPage('/inbox');

    const section = await screen.findByTestId('inbox-section-recentFailures');
    expect(within(section).getByText('demo-cron-report')).toBeTruthy();
    expect(getRecentFailures).toHaveBeenCalled();
    expect(requests).toContain('/metrics/failures');
  });

  it('ADMIN 深链 ?sections=recentFailures：仍只渲染该小节', async () => {
    asAdmin();
    const requests = mockBackend({ failures: [failure] });
    const getRecentFailures = vi.spyOn(metricsApi, 'getRecentFailures');

    renderPage('/inbox?sections=recentFailures');

    const section = await screen.findByTestId('inbox-section-recentFailures');
    expect(within(section).getByText('demo-cron-report')).toBeTruthy();
    expect(screen.queryByTestId('inbox-section-deployments')).toBeNull();
    expect(getRecentFailures).toHaveBeenCalled();
    expect(requests).toContain('/metrics/failures');
  });

  it('loadInbox({ isAdmin: false }) 不请求最近失败且该小节为空 ready 态', async () => {
    const requests = mockBackend({ failures: [failure] });

    const sections = await loadInbox(undefined, { isAdmin: false });

    expect(sections.recentFailures).toMatchObject({ key: 'recentFailures', status: 'ready', items: [] });
    expect(requests).not.toContain('/metrics/failures');
  });
});
