/**
 * R113-A3：用户拒绝/取消归因语与「不要自动重试」（R9 withUserDenialFeedback + R15 Nothing is deleted）。
 * 覆盖纯函数模型 + AgentSessionsPage 批准二次确认的取消路径（真 antd DOM）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal, message } from 'antd';
import '../i18n';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentApproval, AgentSession, AgentToolCall } from '../api/agent';
import {
  USER_DENIAL_ATTRIBUTION,
  buildUserDenialFeedback,
  shouldAutoRetryAfterUserDenial,
} from '../utils/userDenialFeedback';

vi.mock('../api/agent', () => ({
  agentApi: {
    listSessionGrants: vi.fn().mockResolvedValue([]),
    revokeSessionGrant: vi.fn(),
    revokeStaleSessionGrants: vi.fn(),
    listSessionGrantRevocations: vi.fn().mockResolvedValue([]),
    list: vi.fn(),
    detail: vi.fn(),
    resume: vi.fn(),
    budget: vi.fn(),
    create: vi.fn(),
    listApprovals: vi.fn(),
    grantApproval: vi.fn(),
    denyApproval: vi.fn(),
    exportSession: vi.fn(),
    listPendingApprovals: vi.fn(),
  },
  AGENT_SESSION_STATUSES: [
    'pending', 'running', 'waiting_input', 'succeeded', 'failed', 'aborted', 'budget_exceeded',
  ],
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

const sessionOf = (id: string): AgentSession => ({
  id, kind: 'incident', status: 'waiting_input', title: `session-${id}`,
  triggerSource: 'cron', createdBy: 'user:alice', parentSessionId: null,
  contextJson: {}, scopeJson: {}, budgetJson: null, resultJson: null, summary: null,
  errorMessage: null, totalSteps: 1, totalTokensIn: 1, totalTokensOut: 1,
  totalToolCalls: 0, waitingFor: '等待审批 apr-s-wait-1700000000000',
  startedAt: null, finishedAt: null,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});

const approvalOf = (): AgentApproval => ({
  id: 'apr-1', approvalKey: 'apr-s-wait-1700000000000', sessionId: 's-wait',
  toolName: 'task_restart', reason: 'write 类操作需要人工点头', status: 'pending',
  decidedBy: null, decidedAt: null, consumedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
});

const toolCallOf = (): AgentToolCall => ({
  id: 'tc-1', sessionId: 's-wait', stepId: 'st-1', toolName: 'task_restart',
  tier: 'write', argsJson: { taskId: 't-42' }, resultJson: null, resultTruncated: false,
  status: 'awaiting_approval', errorMessage: null,
  approvalId: 'apr-s-wait-1700000000000', durationMs: 0,
  createdAt: '2026-01-01T00:00:00Z',
});

const labels = {
  deniedByUser: '用户已拒绝本次批准',
  noSideEffect: '未执行任何工具调用，也未删除或修改任何内容',
  doNotAutoRetry: '等待用户指令，不要自动重试',
  reasonPrefix: '原因：',
};

function confirmLayer(): HTMLElement {
  const layer = document.body.querySelector('.ant-modal-confirm') as HTMLElement | null;
  expect(layer, '未挂载批准确认框').toBeTruthy();
  return layer!;
}

beforeEach(() => {
  vi.mocked(agentApi.list).mockReset().mockResolvedValue({
    items: [sessionOf('s-wait')], total: 1,
  });
  vi.mocked(agentApi.detail).mockReset().mockImplementation(async (id: string) => ({
    session: sessionOf(id), steps: [], toolCalls: [toolCallOf()], children: [],
  }));
  vi.mocked(agentApi.resume).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(agentApi.listApprovals).mockReset().mockResolvedValue([approvalOf()]);
  vi.mocked(agentApi.grantApproval).mockReset().mockResolvedValue({
    ok: true,
    approval: {
      approvalKey: 'apr-s-wait-1700000000000', status: 'granted',
      decidedBy: 'admin', decidedAt: '2026-01-01T00:01:00Z', consumedAt: null,
    },
    resumed: false,
  });
  vi.mocked(agentApi.denyApproval).mockReset().mockResolvedValue({
    ok: true,
    approval: {
      approvalKey: 'apr-s-wait-1700000000000', status: 'denied',
      decidedBy: 'admin', decidedAt: '2026-01-01T00:01:00Z', consumedAt: null,
    },
    resumed: false,
  });
  vi.mocked(agentApi.budget).mockReset().mockResolvedValue({
    maxSteps: 40, maxTokens: 1000, wallClockMs: 60000, maxToolCalls: 20,
  });
  vi.mocked(agentApi.listPendingApprovals).mockReset().mockResolvedValue({
    items: [{
      approvalKey: 'apr-s-wait-1700000000000', sessionId: 's-wait',
      sessionTitle: 'session-s-wait', toolName: 'task_restart',
      reason: 'write 类操作需要人工点头', createdAt: '2026-01-01T00:00:00Z',
      preview: null, argsDigest: null,
    }],
    total: 1, sessionTotal: 1, returned: 1, truncated: false, degraded: false,
  } as never);
});

afterEach(() => {
  cleanup();
  message.destroy();
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root, .ant-message').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('userDenialFeedback 纯函数模型', () => {
  it('固定归因头 + 副作用边界 + 不自动重试，且不返回重试许可', () => {
    expect(shouldAutoRetryAfterUserDenial()).toBe(false);
    const f = buildUserDenialFeedback({ action: 'task_restart', labels });
    expect(f.attribution).toBe(USER_DENIAL_ATTRIBUTION);
    expect(f.autoRetryAllowed).toBe(false);
    expect(f.text).toContain('[USER_DENIAL] 用户已拒绝本次批准 · task_restart');
    expect(f.text).toContain('未执行任何工具调用，也未删除或修改任何内容');
    expect(f.text).toContain('等待用户指令，不要自动重试');
    expect(f.text).not.toContain('原因：');
  });

  it('用户原因归一控制字符并限长，空原因不输出原因段', () => {
    const f = buildUserDenialFeedback({
      action: 'task_restart',
      reason: '  x\n\ty\u0000'.padEnd(400, 'a'),
      labels,
    });
    expect(f.reason).not.toBeNull();
    expect(f.reason!.length).toBeLessThanOrEqual(200);
    // eslint-disable-next-line no-control-regex -- 断言归一后不得残留控制字符
    expect(f.reason).not.toMatch(/[\u0000-\u001f]/);
    expect(f.text).toContain('原因：');
    const empty = buildUserDenialFeedback({ action: '', reason: '  \n ', labels });
    expect(empty.reason).toBeNull();
    expect(empty.text).not.toContain('原因：');
    expect(empty.text).toContain(USER_DENIAL_ATTRIBUTION);
  });
});

describe('AgentSessionsPage 批准取消 = 用户明确拒绝', () => {
  it('取消批准显示固定归因语与不自动重试，0 次 grant/deny/resume 调用', async () => {
    render(
      <MemoryRouter initialEntries={['/agent-sessions']}>
        <AgentSessionsPage />
      </MemoryRouter>,
    );
    await screen.findByText('session-s-wait');
    fireEvent.click((await screen.findAllByText('详 情'))[0]);
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledWith('s-wait'));
    fireEvent.click(await screen.findByRole('tab', { name: /审批单/ }));
    await screen.findByText('task_restart');

    fireEvent.click(screen.getByText('批 准'));
    await waitFor(() => expect(document.body.querySelector('.ant-modal-confirm')).toBeTruthy());
    const btns = Array.from(confirmLayer().querySelectorAll('button')) as HTMLButtonElement[];
    const cancel = btns[btns.length - 2];
    expect(cancel).toBeTruthy();
    await act(async () => { fireEvent.click(cancel); });

    const notice = await waitFor(() => {
      const el = document.body.querySelector('.ant-message-notice');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(notice.textContent).toContain('[USER_DENIAL] 用户已拒绝本次批准 · task_restart');
    expect(notice.textContent).toContain('未执行任何工具调用，也未删除或修改任何内容');
    expect(notice.textContent).toContain('等待用户指令，不要自动重试');
    // 明确拒绝后：不执行、不删除、不自动重试（无任何后续 API 调用）。
    expect(agentApi.grantApproval).not.toHaveBeenCalled();
    expect(agentApi.denyApproval).not.toHaveBeenCalled();
    expect(agentApi.resume).not.toHaveBeenCalled();
    await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
    expect(agentApi.grantApproval).not.toHaveBeenCalled();
    expect(agentApi.denyApproval).not.toHaveBeenCalled();
    expect(agentApi.resume).not.toHaveBeenCalled();
    // 可再次发起（取消不是终态）
    expect(within(screen.getByRole('tabpanel')).getByText('批 准')).toBeTruthy();
  });
});