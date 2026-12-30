/**
 * R111-Y3：卡住看门狗接真实轮询/诊断路径。
 * 覆盖：真实定时器受控注入、arm/touch/disarm/stop 生命周期、卸载清理无 timer 泄漏、
 * 等待审批不误判真卡住、旧 executionId 迟到事件忽略、用户可见反馈分流。
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_AGENT_LIVE_STATE } from '../hooks/useAgentSessionLiveSession';
import type { TFunction } from 'i18next';
import {
  createStallWatchdogScheduler,
  REAL_STALL_WATCHDOG_CLOCK,
  type StallWatchdogClock,
} from '../hooks/useStallWatchdogTimer';
import { SessionStallWatchdogBanner, type SessionStallWatchdogBannerProps } from '../pages/agent-sessions/SessionDetailDrawer';
import type { AgentApproval, AgentSession } from '../api/agent';
import i18n from '../i18n';

const clock: StallWatchdogClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle),
};

const t = ((key: string) => i18n.t(key, { defaultValue: key })) as TFunction;

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: 'sess-1',
    kind: 'general',
    status: 'running',
    title: 'Session 1',
    triggerSource: 'manual',
    createdBy: null,
    parentSessionId: null,
    contextJson: null,
    scopeJson: null,
    budgetJson: null,
    resultJson: null,
    summary: null,
    errorMessage: null,
    totalSteps: 0,
    totalTokensIn: 0,
    totalTokensOut: 0,
    totalToolCalls: 0,
    waitingFor: null,
    startedAt: null,
    finishedAt: null,
    createdAt: '2026-12-30T00:00:00.000Z',
    updatedAt: '2026-12-30T00:00:00.000Z',
    ...overrides,
  };
}

function makeApproval(id: string, status: AgentApproval['status'] = 'pending'): AgentApproval {
  return {
    id,
    approvalKey: `apr-${id}`,
    sessionId: 'sess-1',
    status,
    toolName: 'bash',
    reason: 'needs approval',
    createdAt: '2026-12-30T00:00:00.000Z',
    decidedAt: null,
    decidedBy: null,
    consumedAt: null,
  };
}

function bannerProps(overrides: Partial<SessionStallWatchdogBannerProps> = {}): SessionStallWatchdogBannerProps {
  return {
    t,
    sessionId: 'sess-1',
    detail: makeSession(),
    detailState: 'ready' as const,
    live: EMPTY_AGENT_LIVE_STATE,
    stepsCount: 0,
    toolCallsCount: 0,
    approvals: [],
    onRefreshSession: vi.fn(),
    clock,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('R111-Y3 real-timer stall watchdog scheduler', () => {
  it('arms, touches, disarms and stops with exactly one active timer', () => {
    const scheduler = createStallWatchdogScheduler({ clock, thresholds: { idleMs: 1000, timeoutMs: 5000 } });
    expect(vi.getTimerCount()).toBe(0);
    scheduler.arm('sess-1', Date.now());
    expect(vi.getTimerCount()).toBe(1);
    expect(scheduler.getVerdict().kind).toBe('active');

    scheduler.touch({ executionId: 'sess-1', atMs: Date.now() + 500, kind: 'progress' });
    expect(vi.getTimerCount()).toBe(1);
    expect(scheduler.getVerdict(Date.now() + 500).kind).toBe('active');

    scheduler.disarm();
    expect(vi.getTimerCount()).toBe(0);
    expect(scheduler.getVerdict().kind).toBe('idle');

    scheduler.arm('sess-1', Date.now());
    scheduler.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(scheduler.getVerdict().kind).toBe('stopped');
    expect(scheduler.arm('sess-1', Date.now()).status).toBe('stopped');
  });

  it('ignores late events from an old executionId and never misclassifies approval-wait as a real stall', () => {
    const scheduler = createStallWatchdogScheduler({ clock, thresholds: { idleMs: 1000, timeoutMs: 5000 } });
    scheduler.arm('sess-1', Date.now());
    scheduler.touch({ executionId: 'sess-old', atMs: Date.now() + 10_000, kind: 'progress' });
    expect(scheduler.getState().lastProgressAt).toBe(Date.now());

    scheduler.touch({ executionId: 'sess-1', atMs: Date.now() + 100, kind: 'approval-wait', approvalId: 'apr-1' });
    vi.setSystemTime(Date.now() + 10 * 60_000);
    const verdict = scheduler.getVerdict();
    expect(verdict.kind).toBe('waiting-approval');
    expect(verdict.isRealStall).toBe(false);
    expect(scheduler.getState().pendingApprovalCount).toBe(1);
    scheduler.dispose();
  });

  it('uses real injectable timers and clears them on dispose', () => {
    expect(REAL_STALL_WATCHDOG_CLOCK.now()).toBe(Date.now());
    const scheduler = createStallWatchdogScheduler({ clock, thresholds: { idleMs: 600, timeoutMs: 2000 } });
    scheduler.arm('sess-1', Date.now());
    expect(vi.getTimerCount()).toBe(1);
    act(() => { vi.advanceTimersByTime(600); });
    expect(scheduler.getVerdict().kind).toBe('idle-warning');
    // 告警后低频复查，不进入 250ms 忙循环。
    expect(vi.getTimerCount()).toBe(1);
    scheduler.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('R111-Y3 SessionStallWatchdogBanner user-visible feedback', () => {
  it('shows waiting-approval feedback without claiming a real stall even after long idle', () => {
    render(<SessionStallWatchdogBanner {...bannerProps({ approvals: [makeApproval('apr-1')] })} />);
    act(() => { vi.advanceTimersByTime(30 * 60_000); });
    const banner = screen.getByTestId('session-stall-watchdog-banner');
    expect(banner.getAttribute('data-stall-verdict')).toBe('waiting-approval');
    expect(banner.getAttribute('data-real-stall')).toBe('false');
    expect(banner.textContent).toContain(t('agents.approvalBadge'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('distinguishes idle-warning from real stall and provides a refresh action', () => {
    const onRefreshSession = vi.fn();
    render(<SessionStallWatchdogBanner {...bannerProps({ onRefreshSession })} />);
    act(() => { vi.advanceTimersByTime(15 * 60_000); });
    const warning = screen.getByTestId('session-stall-watchdog-banner');
    expect(warning.getAttribute('data-stall-verdict')).toBe('idle-warning');
    expect(warning.getAttribute('data-real-stall')).toBe('false');

    act(() => { vi.advanceTimersByTime(4 * 60 * 60_000); });
    const error = screen.getByTestId('session-stall-watchdog-banner');
    expect(error.getAttribute('data-stall-verdict')).toBe('stalled');
    expect(error.getAttribute('data-real-stall')).toBe('true');
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toContain(t('agents.stalled.label'));
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    expect(onRefreshSession).toHaveBeenCalledWith('sess-1');
  });

  it('clears all timers on unmount and stays silent for non-active session status', () => {
    const { unmount } = render(<SessionStallWatchdogBanner {...bannerProps()} />);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);

    render(<SessionStallWatchdogBanner {...bannerProps({ detail: makeSession({ status: 'completed' }) })} />);
    expect(screen.queryByTestId('session-stall-watchdog-banner')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});