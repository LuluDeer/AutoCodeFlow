/**
 * R296 / R298 · 本会话生效免审授权面板（`SessionGrantsPanel`）回归。
 *
 * R296 三态：
 * ① 有授权 ⇒ 标题 / 工具名 / 8 位参数摘要短码 / 到期时间可见；
 * ② 返回 `[]` ⇒ 空态（不渲染表格、不谎报有授权）；
 * ③ reject ⇒ 失败态 + 重试；第二次成功后表格出现（面板自取数，不阻塞审批表）。
 *
 * R298 撤销：
 * ④ 点撤销 ⇒ 二次确认（正文含「正在执行的调用不受影响」）⇒ `revokeSessionGrant`
 *    两参调用 + reload 面板（`listSessionGrants` 再次被调）；
 * ⑤ 409（对方已撤 / 单据已变）⇒ `revokeAlready` 文案 + reload，表格仍在；
 * ⑥ 非 409 失败 ⇒ `revokeFailed` 文案，表格仍在、未 reload。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, within, act } from '@testing-library/react';
import '../i18n';
import SessionGrantsPanel from '../components/agent/SessionGrantsPanel';
import { agentApi, type AgentSessionGrant } from '../api/agent';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';

vi.mock('../api/agent', () => ({
  agentApi: { listSessionGrants: vi.fn(), revokeSessionGrant: vi.fn() },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('R296 / R298 · SessionGrantsPanel', () => {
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

  it('④ 撤销 ⇒ 二次确认（含「正在执行的调用不受影响」）⇒ revoke 两参调用 + reload 面板', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    const revokeSpy = vi.mocked(agentApi.revokeSessionGrant);
    revokeSpy.mockResolvedValue({ ok: true } as never);

    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    const confirmProps = modalSpy.mock.calls[0][0];
    // 正文必须写明：正在执行的调用不受影响，只关闭后续同参免审
    expect(String(confirmProps.content)).toContain('正在执行的调用不受影响');

    await act(async () => {
      await confirmProps.onOk?.();
    });

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledTimes(1));
    // 两参：sessionId + approvalKey（不发空 body、不掺第三参）
    expect(revokeSpy).toHaveBeenCalledWith('s-wait', 'aprs-s-wait-1700000000000');
    // 成功后 reload 面板：listSessionGrants 被再次调用
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
    expect(vi.mocked(message.success)).toHaveBeenCalledWith(expect.stringContaining('task_restart'));
  });

  it('⑤ 409（已撤 / 单据已变）⇒ revokeAlready 文案 + reload；表格仍在', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    const revokeSpy = vi.mocked(agentApi.revokeSessionGrant);
    revokeSpy.mockRejectedValue({ __status: 409, message: 'AGENT_APPROVAL_ALREADY_DECIDED' });

    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => {
      await modalSpy.mock.calls[0][0].onOk?.();
    });

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(message.warning)).toHaveBeenCalledWith(expect.stringContaining('已被撤销或状态已变更'));
    // 409 如实跟进：列表刷新
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('table')).toBeTruthy();
  });

  it('⑥ 非 409 失败 ⇒ revokeFailed 文案；表格仍在、未 reload', async () => {
    vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
    const revokeSpy = vi.mocked(agentApi.revokeSessionGrant);
    revokeSpy.mockRejectedValue({ __status: 500, message: 'boom' });

    render(<SessionGrantsPanel sessionId="s-wait" />);
    await screen.findByText('task_restart');

    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
    await act(async () => {
      await modalSpy.mock.calls[0][0].onOk?.();
    });

    await waitFor(() => expect(revokeSpy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(message.error)).toHaveBeenCalledWith(expect.stringContaining('撤销失败'));
    // 其它失败不 reload：列表调用次数保持 1，表格保留以便重试
    expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('table')).toBeTruthy();
  });
});
