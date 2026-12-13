/**
 * AR-389-03：Agent Grants 375px 移动卡片回归。
 *
 * 结构级降级（useIsMobile 命中 max-width:768）后不得再渲染 1100px 桌面表；
 * 卡片必须展示 会话/发起人/工具/策略状态/到期时间/批准人/操作 七组字段。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AgentGrantsPage from '../pages/AgentGrantsPage';
import { agentApi, type AgentGrantInventoryItem } from '../api/agent';
import { setLanguage } from '../i18n';

vi.mock('../api/agent', () => ({
  agentApi: { getAgentGrantInventory: vi.fn(), downloadGrantInventoryCsv: vi.fn() },
}));

const api = vi.mocked(agentApi, true);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}

const itemOf = (over: Partial<AgentGrantInventoryItem> = {}): AgentGrantInventoryItem => ({
  approvalKey: 'aprs-mobile-1',
  sessionId: 'sess-1111222233334444',
  sessionTitle: '官网部署会话',
  sessionCreatedBy: 'user:alice',
  toolName: 'bash',
  decidedBy: 'admin',
  decidedAt: '2026-12-10T08:00:00Z',
  expiresAt: '2026-12-11T08:00:00Z',
  createdAt: '2026-12-10T07:00:00Z',
  policyState: 'current',
  usable: true,
  ...over,
});

beforeEach(async () => {
  await setLanguage('zh');
  window.matchMedia = ((q: string) => ({
    matches: q.includes('max-width: 768px'),
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  api.getAgentGrantInventory.mockResolvedValue({
    items: [itemOf(), itemOf({ approvalKey: 'aprs-mobile-2', toolName: 'git_push' })],
    total: 2,
    page: 1,
    pageSize: 20,
    summary: { total: 2, current: 2, stale: 0, unknown: 0, expiringSoon: 0 },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AR-389-03 AgentGrants mobile cards', () => {
  it('375 走卡片列表，桌面表不渲染，七组字段可见', async () => {
    render(<MemoryRouter><AgentGrantsPage /></MemoryRouter>);
    expect(await screen.findByTestId('grant-mobile-list')).toBeTruthy();
    expect(document.querySelectorAll('[data-testid^="grant-mobile-card-"]').length).toBe(2);
    expect(document.querySelector('.ant-table-content')).toBeNull();
    for (const label of ['会话', '发起人', '工具', '策略状态', '到期时间', '批准人', '操作']) {
      expect(screen.getAllByText(label).length).toBeGreaterThanOrEqual(1);
    }
    expect(screen.getByText('bash')).toBeTruthy();
    expect(screen.getByText('git_push')).toBeTruthy();
  });
});
