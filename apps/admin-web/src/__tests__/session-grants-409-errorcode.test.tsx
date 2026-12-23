/**
 * 409 双错误码回归：同一 HTTP 409 下，只有 ALREADY_DECIDED 是「对方已撤」；
 * SESSION_MISMATCH 是不同的业务失败，必须走本地化错误提示且不能伪造撤销事实。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '../i18n';
import SessionGrantsPanel from '../components/agent/SessionGrantsPanel';
import { agentApi, type AgentSessionGrant } from '../api/agent';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';

vi.mock('../api/agent', () => ({
  agentApi: { listSessionGrants: vi.fn(), revokeSessionGrant: vi.fn(), revokeStaleSessionGrants: vi.fn() },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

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

const grantOf = (): AgentSessionGrant => ({
  approvalKey: 'aprs-s-wait-1700000000000',
  toolName: 'task_restart',
  argsDigest: 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef',
  decidedBy: 'admin',
  decidedAt: '2026-01-01T00:01:00Z',
  expiresAt: '2026-01-02T00:00:00Z',
  createdAt: '2026-01-01T00:00:00Z',
  reason: '派生免审',
  policyState: 'current',
  usable: true,
});

const revokeViaConfirm = async (onRevocationChanged?: () => void) => {
  vi.mocked(agentApi.listSessionGrants).mockResolvedValue([grantOf()]);
  render(
    <SessionGrantsPanel sessionId="s-wait" onRevocationChanged={onRevocationChanged} />,
  );
  await screen.findByText('task_restart');

  const modalSpy = vi.spyOn(confirmModal, 'confirm');
  fireEvent.click(screen.getByRole('button', { name: /撤\s*销/ }));
  await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
  await act(async () => {
    await modalSpy.mock.calls[0][0].onOk?.();
  });
};

afterEach(async () => {
  cleanup();
  await act(async () => { confirmModal.destroyAll(); });
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('SessionGrantsPanel · 409 errorCode 分流', () => {
  it('SESSION_MISMATCH：展示本地化错误，不当成已撤销、不 reload、不通知历史', async () => {
    const onRevocationChanged = vi.fn();
    vi.mocked(agentApi.revokeSessionGrant).mockRejectedValue({
      __status: 409,
      errorCode: 'AGENT_APPROVAL_SESSION_MISMATCH',
      params: { sessionId: 's-2' },
    });

    await revokeViaConfirm(onRevocationChanged);

    await waitFor(() => expect(message.error).toHaveBeenCalledTimes(1));
    expect(message.error).toHaveBeenCalledWith(
      expect.stringContaining('审批单不属于会话 s-2'),
    );
    expect(message.warning).not.toHaveBeenCalledWith(
      expect.stringContaining('已被撤销或状态已变更'),
    );
    // 唯一一次 list 是首载；失败后既不重拉，也不广播历史已变。
    expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(1);
    expect(onRevocationChanged).not.toHaveBeenCalled();
  });

  it('ALREADY_DECIDED：仍按良性冲突提示 warning + reload + 通知历史', async () => {
    const onRevocationChanged = vi.fn();
    vi.mocked(agentApi.revokeSessionGrant).mockRejectedValue({
      __status: 409,
      errorCode: 'AGENT_APPROVAL_ALREADY_DECIDED',
      params: { approvalKey: 'aprs-s-wait-1700000000000', status: 'revoked' },
    });

    await revokeViaConfirm(onRevocationChanged);

    await waitFor(() => expect(message.warning).toHaveBeenCalledWith(
      expect.stringContaining('已被撤销或状态已变更'),
    ));
    expect(message.error).not.toHaveBeenCalled();
    await waitFor(() => expect(agentApi.listSessionGrants).toHaveBeenCalledTimes(2));
    expect(onRevocationChanged).toHaveBeenCalledTimes(1);
  });
});
