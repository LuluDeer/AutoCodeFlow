/**
 * 会话/设置域已确证缺陷的定向回归：
 *  ① 积压深链在 pageSize=20 时仍可翻到第 2 页（总数取 backlog 端点 count）；
 *  ② 实时横幅截断文案走 i18n，中英切换生效；
 *  ③ polling 降级态只出现一枚 fallback chip。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentSession } from '../api/agent';
import { EMPTY_AGENT_LIVE_STATE } from '../hooks/useAgentSessionLiveSession';
import { liveBannerModel } from '../pages/agent-sessions/liveBannerModel';

vi.mock('../api/agent', () => ({
  agentApi: {
    listSessionGrants: vi.fn().mockResolvedValue([]),
    list: vi.fn(),
    detail: vi.fn(),
    resume: vi.fn(),
    budget: vi.fn(),
    create: vi.fn(),
    listApprovals: vi.fn(),
    grantApproval: vi.fn(),
    denyApproval: vi.fn(),
    exportSession: vi.fn(),
    backloggedCount: vi.fn(),
    listPendingApprovals: vi.fn(),
  },
  AGENT_SESSION_STATUSES: ['pending', 'running', 'waiting_input', 'succeeded', 'failed', 'aborted', 'budget_exceeded'],
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

i18n.addResourceBundle('zh', 'translation', {
  agents: { live: { truncated: '已截断 · 还有更多' } },
}, true, true);
i18n.addResourceBundle('en', 'translation', {
  agents: { live: { truncated: 'Truncated · has more' } },
}, true, true);

const BACKLOG_COUNT = 35;
const backlogIds = Array.from({ length: BACKLOG_COUNT }, (_, i) => `backlog-${String(i + 1).padStart(2, '0')}`);

function sessionOf(id: string): AgentSession {
  return {
    id, kind: 'incident', status: 'pending', title: id, triggerSource: 'cron',
    createdBy: 'system:test', parentSessionId: null, contextJson: {}, scopeJson: {},
    budgetJson: null, resultJson: null, summary: null, errorMessage: null,
    totalSteps: 0, totalTokensIn: 0, totalTokensOut: 0, totalToolCalls: 0,
    waitingFor: null, startedAt: null, finishedAt: null,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  };
}

beforeEach(() => {
  void i18n.changeLanguage('zh');
  vi.mocked(agentApi.backloggedCount).mockReset().mockResolvedValue({
    sessionIds: backlogIds, count: BACKLOG_COUNT, probed: BACKLOG_COUNT, truncated: false,
  });
  vi.mocked(agentApi.list).mockReset().mockImplementation(async (params) => {
    const rows = backlogIds.map(sessionOf);
    const page = params?.page ?? 1;
    const size = params?.pageSize ?? 20;
    return { items: rows.slice((page - 1) * size, page * size), total: rows.length };
  });
  vi.mocked(agentApi.detail).mockReset().mockImplementation(async (id) => ({
    session: sessionOf(id), steps: [], toolCalls: [], children: [],
  }));
  vi.mocked(agentApi.listApprovals).mockReset().mockResolvedValue([]);
  vi.mocked(agentApi.listPendingApprovals).mockReset().mockResolvedValue({
    items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false,
  } as never);
  vi.mocked(agentApi.resume).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(agentApi.budget).mockReset().mockResolvedValue({
    maxSteps: 40, maxTokens: 1000, wallClockMs: 60000, maxToolCalls: 20,
  });
});

afterEach(() => {
  cleanup();
  void i18n.changeLanguage('zh');
  vi.clearAllMocks();
});

describe('积压深链跨页', () => {
  it('35 条 backlog + pageSize=20：第 2 页覆盖 backlog-35，总数不塌成当前页长度', async () => {
    render(
      <MemoryRouter initialEntries={['/agent-sessions?attention=backlog&status=pending&page=2&pageSize=20']}>
        <AgentSessionsPage />
      </MemoryRouter>,
    );

    await screen.findByText('backlog-35');
    expect(screen.getByText('backlog-21')).toBeTruthy();
    expect(screen.queryByText('backlog-20')).toBeNull();
    // 普通列表按 100 补齐行对象；分页由 id 集合在客户端完成。
    expect(agentApi.list).toHaveBeenCalledWith(expect.objectContaining({
      status: 'pending', page: 1, pageSize: 100,
    }));
    expect(screen.queryByTestId('agent-backlog-limit')).toBeNull();
  });
});

describe('实时横幅文案与降级标签', () => {
  it('截断标记随语言切换；polling 只有一枚 fallback chip', () => {
    const live = { ...EMPTY_AGENT_LIVE_STATE, truncated: true };
    const fallbackText = i18n.t('workbench.stream.fallback');
    const zh = liveBannerModel('polling', live, i18n.t);
    expect(zh.chips.find((c) => c.key === 'truncated')?.text).toBe('已截断 · 还有更多');
    expect(zh.chips.filter((c) => c.text === fallbackText)).toHaveLength(1);

    void i18n.changeLanguage('en');
    const en = liveBannerModel('polling', live, i18n.t);
    expect(en.chips.find((c) => c.key === 'truncated')?.text).toBe('Truncated · has more');
    expect(en.chips.filter((c) => c.text === i18n.t('workbench.stream.fallback'))).toHaveLength(1);
  });

  it('reconnecting 仍保留独立 fallback chip（不与状态 chip 合并）', () => {
    const chips = liveBannerModel('reconnecting', EMPTY_AGENT_LIVE_STATE, i18n.t).chips;
    expect(chips.filter((c) => c.text === i18n.t('workbench.stream.fallback'))).toHaveLength(1);
  });
});
