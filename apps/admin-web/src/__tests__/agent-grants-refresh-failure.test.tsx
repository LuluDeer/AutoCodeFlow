/**
 * R310 · 刷新失败回归：首拍成功后换筛选/刷新失败，旧数据不得冒充新结果。
 *
 * 仅 mock `agentApi.getAgentGrantInventory`，覆盖页面三态装配，不证明真实 HTTP。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import AgentGrantsPage from '../pages/AgentGrantsPage';
import {
  agentApi,
  type AgentGrantInventoryItem,
  type AgentGrantInventoryResponse,
} from '../api/agent';
import { setLanguage } from '../i18n';

vi.mock('../api/agent', () => ({
  agentApi: { getAgentGrantInventory: vi.fn(), downloadGrantInventoryCsv: vi.fn() },
}));

const api = vi.mocked(agentApi, true);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
window.matchMedia = ((q: string) => ({
  matches: false, media: q, onchange: null,
  addListener: () => {}, removeListener: () => {},
  addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const itemOf = (over: Partial<AgentGrantInventoryItem> = {}): AgentGrantInventoryItem => ({
  approvalKey: 'aprs-alice',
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

const responseOf = (items: AgentGrantInventoryItem[], total: number = items.length): AgentGrantInventoryResponse => ({
  items,
  total,
  page: 1,
  pageSize: 20,
  summary: { total: items.length, current: 1, stale: 0, unknown: 0, expiringSoon: 0 },
});

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/agent-grants']}>
      <Routes>
        <Route path="/agent-grants" element={<AgentGrantsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  await setLanguage('zh');
  cleanup();
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('AgentGrantsPage · 刷新失败', () => {
  it('换筛选后请求失败 ⇒ 出现错误+重试，旧行与旧 KPI 不再作为当前结果展示', async () => {
    api.getAgentGrantInventory
      .mockResolvedValueOnce(responseOf([itemOf()], 42))
      .mockRejectedValueOnce(new Error('boom'));
    renderPage();

    expect(await screen.findByText('bash')).toBeTruthy();

    const usernameInput = screen.getByPlaceholderText('按发起人过滤，如 alice');
    fireEvent.change(usernameInput, { target: { value: 'bob' } });
    fireEvent.keyDown(usernameInput, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.submit(document.querySelector('form')!);

    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('免审授权盘点失败')).toBeTruthy();
    expect(screen.getByRole('button', { name: /重\s*试/ })).toBeTruthy();
    expect(screen.queryByText('bash')).toBeNull();
    expect(screen.queryByText('生效授权')).toBeNull();
  });
});
