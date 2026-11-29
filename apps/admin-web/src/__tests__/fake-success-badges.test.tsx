/**
 * 假成功回归：积压 / 队列停摆 / 队列空转徽标点击必须真实导航到会话列表。
 * 组件级（内存替身）：API 全 mock，断言路由变化与 query 参数。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { setLanguage } from '../i18n';
import AgentAttentionBadges from '../components/AgentAttentionBadges';

vi.mock('../api/agent', () => ({
  agentApi: {
    backloggedCount: vi.fn(),
    queueStall: vi.fn(),
    queueIdle: vi.fn(),
    stalledCount: vi.fn(),
    pendingTakeoverCount: vi.fn(),
  },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}

const api = await import('../api/agent');

function Landing() {
  const location = useLocation();
  return <div data-testid="landing">{`${location.pathname}${location.search}`}</div>;
}

function renderBadges(): void {
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={
          <AgentAttentionBadges
            refreshToken={0}
            stalledOnly={false}
            onShowPending={() => {}}
            onShowStalled={() => {}}
            onClearStalled={() => {}}
          />
        } />
        <Route path="/agent-sessions" element={<Landing />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.mocked(api.agentApi.pendingTakeoverCount).mockReset().mockResolvedValue(0 as never);
  vi.mocked(api.agentApi.stalledCount).mockReset().mockResolvedValue(0 as never);
  vi.mocked(api.agentApi.backloggedCount).mockReset().mockResolvedValue({
    sessionIds: ['a'], count: 1, probed: 1, truncated: false,
  } as never);
  vi.mocked(api.agentApi.queueStall).mockReset().mockResolvedValue({
    stalled: true, degraded: false, degradedCounts: false,
    workersKnown: true, reason: 'no-worker', pendingJobs: 2,
  } as never);
  vi.mocked(api.agentApi.queueIdle).mockReset().mockResolvedValue({
    idleStuck: true, degraded: false, suppressedBy: null,
    oldestAgeMs: 1_800_000, waitingCount: 2,
  } as never);
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('徽标点击真实导航（不是弹说明、不是空 onClick）', () => {
  it('积压徽标 ⇒ /agent-sessions?attention=backlog&status=pending', async () => {
    renderBadges();
    const button = await screen.findByTestId('backlog-jump');
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByTestId('landing').textContent)
      .toBe('/agent-sessions?attention=backlog&status=pending'));
  });

  it('停摆徽标 ⇒ /agent-sessions?attention=queue-stall&status=pending', async () => {
    renderBadges();
    const button = await screen.findByTestId('queue-stall-jump');
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByTestId('landing').textContent)
      .toBe('/agent-sessions?attention=queue-stall&status=pending'));
  });

  it('空转徽标 ⇒ /agent-sessions?attention=queue-idle&status=pending', async () => {
    renderBadges();
    const button = await screen.findByTestId('queue-idle-jump');
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByTestId('landing').textContent)
      .toBe('/agent-sessions?attention=queue-idle&status=pending'));
  });
});
