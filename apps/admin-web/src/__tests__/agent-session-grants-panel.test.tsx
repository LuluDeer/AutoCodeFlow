/**
 * R296 · 本会话生效免审授权只读面板（`SessionGrantsPanel`）三态回归。
 *
 * ① 有授权 ⇒ 标题 / 工具名 / 8 位参数摘要短码 / 到期时间可见；
 * ② 返回 `[]` ⇒ 空态（不渲染表格、不谎报有授权）；
 * ③ reject ⇒ 失败态 + 重试；第二次成功后表格出现（面板自取数，不阻塞审批表）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react';
import '../i18n';
import SessionGrantsPanel from '../components/agent/SessionGrantsPanel';
import { agentApi, type AgentSessionGrant } from '../api/agent';

vi.mock('../api/agent', () => ({
  agentApi: { listSessionGrants: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（既有页面测试先例）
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

const grantOf = (overrides: Partial<AgentSessionGrant> = {}): AgentSessionGrant => ({
  approvalKey: 'aprs-s-wait-1700000000000',
  toolName: 'task_restart',
  argsDigest: 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef',
  decidedBy: 'admin',
  decidedAt: '2026-01-01T00:01:00Z',
  expiresAt: '2026-01-02T00:00:00Z',
  createdAt: '2026-01-01T00:00:00Z',
  reason: '派生免审',
  ...overrides,
});

afterEach(() => cleanup());

describe('R296 · SessionGrantsPanel', () => {
  it('① 有授权 ⇒ 标题、工具名、8 位短码、到期时间可见', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    render(<SessionGrantsPanel sessionId="s-wait" />);

    expect(await screen.findByText('本会话生效的免审授权')).toBeTruthy();
    const tool = await screen.findByText('task_restart');
    const row = tool.closest('tr')!;
    // 参数摘要只露前 8 位 + `…`
    expect(within(row).getByText('a1b2c3d4…')).toBeTruthy();
    // 到期时间走 formatDateTime（locale 感知），落本地时区文本
    expect(within(row).queryAllByText(/2026/).length).toBeGreaterThan(0);
  });

  it('② 返回 [] ⇒ 空态（不渲染表格、不谎报有授权）', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([]);
    render(<SessionGrantsPanel sessionId="s-wait" />);

    expect(await screen.findByText('本会话没有生效中的免审授权')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('③ reject ⇒ 失败态 + 重试；第二次成功后表格出现', async () => {
    vi.mocked(agentApi.listSessionGrants)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce([grantOf()]);
    render(<SessionGrantsPanel sessionId="s-wait" />);

    expect(await screen.findByText('免审授权读取失败')).toBeTruthy();
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('task_restart')).toBeTruthy();
  });
});
