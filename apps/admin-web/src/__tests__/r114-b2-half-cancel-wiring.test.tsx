/**
 * R114-B2：half-cancel-state 接真实审批取消/拒绝反馈路径。
 * 覆盖 cancelRequested 单调闸门、submitted/uncertain/not-submitted 三档引导、
 * operationId 归属校验，以及与 R113-A3「0 次自动重试」的协同。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal, message } from 'antd';
import '../i18n';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentApproval, AgentSession, AgentToolCall } from '../api/agent';
import {
  applyApprovalHalfCancelEvent,
  approvalStatusToHalfCancelEvent,
  halfCancelApprovalTier,
  halfCancelApprovalTierText,
  startHalfCancelApprovalGuard,
} from '../pages/agent-sessions/halfCancelApprovalFeedback';
import { USER_DENIAL_ATTRIBUTION } from '../utils/userDenialFeedback';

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

const APPROVAL_KEY = 'apr-s-wait-1700000000000';
const sessionOf = (id: string): AgentSession => ({
  id, kind: 'incident', status: 'waiting_input', title: `session-${id}`,
  triggerSource: 'cron', createdBy: 'user:alice', parentSessionId: null,
  contextJson: {}, scopeJson: {}, budgetJson: null, resultJson: null, summary: null,
  errorMessage: null, totalSteps: 1, totalTokensIn: 1, totalTokensOut: 1,
  totalToolCalls: 0, waitingFor: `等待审批 ${APPROVAL_KEY}`,
  startedAt: null, finishedAt: null,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});
const approvalOf = (status = 'pending'): AgentApproval => ({
  id: 'apr-1', approvalKey: APPROVAL_KEY, sessionId: 's-wait',
  toolName: 'task_restart', reason: 'write 类操作需要人工点头', status,
  decidedBy: status === 'pending' ? null : 'other-admin', decidedAt: null, consumedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
});
const toolCallOf = (): AgentToolCall => ({
  id: 'tc-1', sessionId: 's-wait', stepId: 'st-1', toolName: 'task_restart',
  tier: 'write', argsJson: { taskId: 't-42' }, resultJson: null, resultTruncated: false,
  status: 'awaiting_approval', errorMessage: null,
  approvalId: APPROVAL_KEY, durationMs: 0,
  createdAt: '2026-01-01T00:00:00Z',
});
const tierLabels = {
  submitted: '服务端已创建该操作，取消不会重复提交；请打开既有记录核对',
  uncertain: '创建结果尚未确认；请先核对既有记录，不要直接重试',
  notSubmitted: '确认未产生副作用；如需继续，请由用户重新发起',
};
let approvalStatus = 'pending';

function confirmLayer(): HTMLElement {
  const layer = document.body.querySelector('.ant-modal-confirm') as HTMLElement | null;
  expect(layer, '未挂载批准确认框').toBeTruthy();
  return layer!;
}

beforeEach(() => {
  approvalStatus = 'pending';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  vi.mocked(agentApi.list).mockReset().mockResolvedValue({
    items: [sessionOf('s-wait')], total: 1,
  });
  vi.mocked(agentApi.detail).mockReset().mockImplementation(async (id: string) => ({
    session: sessionOf(id), steps: [], toolCalls: [toolCallOf()], children: [],
    approvals: [approvalOf(approvalStatus)],
  }));
  vi.mocked(agentApi.resume).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(agentApi.listApprovals).mockReset()
    .mockImplementation(async () => [approvalOf(approvalStatus)]);
  vi.mocked(agentApi.grantApproval).mockReset().mockResolvedValue({
    ok: true,
    approval: { approvalKey: APPROVAL_KEY, status: 'granted', decidedBy: 'admin', decidedAt: '2026-01-01T00:01:00Z', consumedAt: null },
    resumed: false,
  });
  vi.mocked(agentApi.denyApproval).mockReset().mockResolvedValue({
    ok: true,
    approval: { approvalKey: APPROVAL_KEY, status: 'denied', decidedBy: 'admin', decidedAt: '2026-01-01T00:01:00Z', consumedAt: null },
    resumed: false,
  });
  vi.mocked(agentApi.budget).mockReset().mockResolvedValue({
    maxSteps: 40, maxTokens: 1000, wallClockMs: 60000, maxToolCalls: 20,
  });
  vi.mocked(agentApi.listPendingApprovals).mockReset().mockResolvedValue({
    items: [{
      approvalKey: APPROVAL_KEY, sessionId: 's-wait',
      sessionTitle: 'session-s-wait', toolName: 'task_restart',
      reason: 'write 类操作需要人工点头', createdAt: '2026-01-01T00:00:00Z',
      preview: null, argsDigest: null,
    }],
    total: 1, sessionTotal: 1, returned: 1, truncated: false, degraded: false,
  } as never);
});

afterEach(() => {
  vi.useRealTimers();
  message.destroy();
  Modal.destroyAll();
  cleanup();
  vi.restoreAllMocks();
});

describe('halfCancelApprovalFeedback 纯桥接', () => {
  it('开启后置位 cancelRequested 单调闸门，初始为 uncertain 且禁止续跑', () => {
    const guard = startHalfCancelApprovalGuard(APPROVAL_KEY);
    expect(guard).not.toBeNull();
    expect(guard!.operationId).toBe(APPROVAL_KEY);
    expect(guard!.decision.state.cancelRequested).toBe(true);
    expect(guard!.decision.continueAllowed).toBe(false);
    expect(halfCancelApprovalTier(guard!.decision.state)).toBe('uncertain');
    expect(halfCancelApprovalTierText('uncertain', tierLabels)).toBe(tierLabels.uncertain);
    expect(startHalfCancelApprovalGuard('')).toBeNull();
    expect(startHalfCancelApprovalGuard('bad\u0000id')).toBeNull();
  });

  it('迟到 granted 事件收敛到 submitted 且不复活', () => {
    const guard = startHalfCancelApprovalGuard(APPROVAL_KEY)!;
    const event = approvalStatusToHalfCancelEvent(guard.decision.state, APPROVAL_KEY, 'granted');
    expect(event?.type).toBe('create-resolved');
    const late = applyApprovalHalfCancelEvent(guard.decision.state, event!);
    expect(late.changed).toBe(true);
    expect(late.state.phase).toBe('canceled');
    expect(late.continueAllowed).toBe(false);
    expect(halfCancelApprovalTier(late.state)).toBe('submitted');
    const complete = approvalStatusToHalfCancelEvent(late.state, APPROVAL_KEY, 'consumed');
    expect(complete).toBeNull();
  });

  it('operationId 归属校验拒绝错配事件；create-rejected 收敛到 not-submitted', () => {
    const guard = startHalfCancelApprovalGuard(APPROVAL_KEY)!;
    expect(approvalStatusToHalfCancelEvent(guard.decision.state, 'apr-other', 'granted')).toBeNull();
    const rejected = applyApprovalHalfCancelEvent(guard.decision.state, {
      type: 'create-rejected', operationId: 'apr-other',
    });
    expect(rejected.changed).toBe(false);
    expect(rejected.state).toBe(guard.decision.state);
    const own = approvalStatusToHalfCancelEvent(guard.decision.state, APPROVAL_KEY, 'denied');
    const done = applyApprovalHalfCancelEvent(guard.decision.state, own!);
    expect(halfCancelApprovalTier(done.state)).toBe('not-submitted');
    expect(done.state.cancelRequested).toBe(true);
    expect(halfCancelApprovalTierText('submitted', tierLabels)).toBe(tierLabels.submitted);
    expect(halfCancelApprovalTierText('not-submitted', tierLabels)).toBe(tierLabels.notSubmitted);
  });
});

describe('AgentSessionsPage 取消批准后迟到状态对账', () => {
  async function cancelApproval(): Promise<void> {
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
    await act(async () => { fireEvent.click(btns[btns.length - 2]); });
  }

  it('取消后初始 uncertain 引导；15s 轮询到迟到 granted 显示 submitted 且 0 次自动重试', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await cancelApproval();
    const initial = await waitFor(() => {
      const el = document.body.querySelector('.ant-message-notice');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(initial.textContent).toContain(USER_DENIAL_ATTRIBUTION);
    expect(initial.textContent).toContain(tierLabels.uncertain);

    approvalStatus = 'granted';
    await act(async () => {
      vi.advanceTimersByTime(15_000);
      await new Promise((r) => setTimeout(r, 30));
    });
    const late = await waitFor(() => {
      const notices = Array.from(document.body.querySelectorAll('.ant-message-notice'))
        .map((n) => n.textContent ?? '').join(' | ');
      expect(notices).toContain(tierLabels.submitted);
      return notices;
    });
    expect(late).toContain('等待用户指令，不要自动重试');
    expect(agentApi.grantApproval).not.toHaveBeenCalled();
    expect(agentApi.denyApproval).not.toHaveBeenCalled();
    expect(agentApi.resume).not.toHaveBeenCalled();
  });
});
