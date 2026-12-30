/**
 * R112-Z1：终态快照短时保留（4s）接入 AgentStepProgress 的真 antd DOM 验收。
 * 覆盖：终态快照捕获与超时消失、新操作清除、executionId 变更替换、卸载定时器清理。
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AgentStepProgress from '../components/AgentStepProgress';
import { setLanguage } from '../i18n';
import type { TFunction } from 'i18next';
import i18n from '../i18n';
import { EMPTY_AGENT_LIVE_STATE } from '../hooks/useAgentSessionLiveSession';
import { SessionDetailDrawer, type SessionDetailDrawerProps } from '../pages/agent-sessions/SessionDetailDrawer';
import type { AgentSession, AgentStep } from '../api/agent';

const STEPS: AgentStep[] = [
  { id: 'step-1', seq: 1, createdAt: '2026-12-30T09:00:00.000Z' } as AgentStep,
  { id: 'step-3', seq: 3, createdAt: '2026-12-30T09:05:00.000Z' } as AgentStep,
];

describe('AgentStepProgress terminal snapshot (R112-Z1)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T10:00:00.000Z'));
    await setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('keeps legacy rendering when status is omitted', () => {
    render(<AgentStepProgress steps={STEPS} />);
    expect(screen.queryByTestId('terminal-progress-snapshot')).toBeNull();
    expect(screen.getByText('Last recorded step: #3')).toBeTruthy();
    // 断言随运行环境时区渲染的 en-US 格式（不把 UTC+8 写死，CI runner 为 UTC）。
    expect(screen.getByText(new Date(STEPS[1].createdAt).toLocaleString('en-US'))).toBeTruthy();
  });

  it('renders normal progress while the session is active', () => {
    render(<AgentStepProgress steps={STEPS} status="running" executionId="s1" />);
    expect(screen.queryByTestId('terminal-progress-snapshot')).toBeNull();
    expect(screen.getByText('Last recorded step: #3')).toBeTruthy();
  });

  it('captures a terminal snapshot, keeps it for 4s, then makes it disappear', () => {
    const { rerender } = render(<AgentStepProgress steps={STEPS} status="running" executionId="s1" />);
    rerender(<AgentStepProgress steps={STEPS} status="succeeded" executionId="s1" />);
    const snap = screen.getByTestId('terminal-progress-snapshot');
    expect(snap.getAttribute('data-snapshot-visible')).toBe('true');
    expect(snap.getAttribute('data-terminal-status')).toBe('succeeded');
    expect(snap.textContent).toContain('Last recorded step: #3');
    act(() => { vi.advanceTimersByTime(3999); });
    expect(screen.getByTestId('terminal-progress-snapshot')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByTestId('terminal-progress-snapshot')).toBeNull();
    expect(screen.queryByText('Last recorded step: #3')).toBeNull();
  });

  it('clears the terminal snapshot immediately on a new operation', () => {
    const { rerender } = render(<AgentStepProgress steps={STEPS} status="failed" executionId="s1" />);
    expect(screen.getByTestId('terminal-progress-snapshot')).toBeTruthy();
    rerender(<AgentStepProgress steps={STEPS} status="running" executionId="s1" />);
    expect(screen.queryByTestId('terminal-progress-snapshot')).toBeNull();
    expect(screen.getByText('Last recorded step: #3')).toBeTruthy();
  });

  it('does not leak timers when unmounted during retention', () => {
    const handles = new Set<ReturnType<typeof setTimeout>>();
    const clock = {
      now: () => Date.now(),
      setTimer: (fn: () => void, ms: number) => {
        const handle = setTimeout(fn, ms);
        handles.add(handle);
        return handle;
      },
      clearTimer: (handle: ReturnType<typeof setTimeout>) => {
        clearTimeout(handle);
        handles.delete(handle);
      },
    };
    const { unmount } = render(
      <AgentStepProgress steps={STEPS} status="succeeded" executionId="s1" clock={clock} />,
    );
    expect(handles.size).toBe(1);
    unmount();
    expect(handles.size).toBe(0);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByTestId('terminal-progress-snapshot')).toBeNull();
  });

  it('replaces the snapshot when executionId changes', () => {
    const { rerender } = render(<AgentStepProgress steps={STEPS} status="succeeded" executionId="s1" />);
    expect(screen.getByTestId('terminal-progress-snapshot').getAttribute('data-terminal-status')).toBe('succeeded');
    rerender(<AgentStepProgress steps={STEPS} status="failed" executionId="s2" />);
    expect(screen.getByTestId('terminal-progress-snapshot').getAttribute('data-terminal-status')).toBe('failed');
  });
});
function makeSession(status: string): AgentSession {
  return {
    id: 'sess-1', kind: 'general', status, title: 'Session 1', triggerSource: 'manual',
    createdBy: null, parentSessionId: null, contextJson: null, scopeJson: null, budgetJson: null,
    resultJson: null, summary: null, errorMessage: null, totalSteps: 3, totalTokensIn: 0,
    totalTokensOut: 0, totalToolCalls: 0, waitingFor: null, startedAt: null, finishedAt: null,
    createdAt: '2026-12-30T09:00:00.000Z', updatedAt: '2026-12-30T09:05:00.000Z',
  };
}

function drawerProps(status: string): SessionDetailDrawerProps {
  const t = ((key: string) => i18n.t(key, { defaultValue: key })) as TFunction;
  return {
    t, isMobile: false, sessionId: 'sess-1', validId: 'sess-1',
    detail: makeSession(status), detailState: 'ready', detailError: null,
    approvalsState: 'ready', approvals: [], visibleApprovals: [], approvalKey: null,
    steps: STEPS, toolCalls: [], childrenSessions: [], stalledOnly: true, tab: 'steps',
    resumable: false, resuming: false, exporting: false, streamStatus: 'polling',
    live: EMPTY_AGENT_LIVE_STATE, revocationRefreshToken: 0,
    stepColumns: [], toolColumns: [], approvalColumns: [], childColumns: [],
    drawerContentRef: { current: null },
    onAfterOpenChange: () => {}, onClose: () => {}, onSelectTab: () => {},
    onConfirmResume: () => {}, onRetryDetail: () => {},
    onRefreshSession: async () => {}, onExportTranscript: () => {}, onRevocationChanged: () => {},
  };
}

describe('SessionDetailDrawer terminal snapshot wiring (R112-Z1)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T10:00:00.000Z'));
    await setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows the terminal progress snapshot from persisted session status and clears it after 4s', () => {
    const { rerender } = render(<SessionDetailDrawer {...drawerProps('succeeded')} />);
    const snap = screen.getByTestId('terminal-progress-snapshot');
    expect(snap.getAttribute('data-terminal-status')).toBe('succeeded');
    expect(snap.textContent).toContain('Last recorded step: #3');
    act(() => { vi.advanceTimersByTime(3999); });
    expect(screen.getByTestId('terminal-progress-snapshot')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByTestId('terminal-progress-snapshot')).toBeNull();
    rerender(<SessionDetailDrawer {...drawerProps('running')} />);
    expect(screen.getByText('Last recorded step: #3')).toBeTruthy();
  });
});