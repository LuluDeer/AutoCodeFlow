/**
 * R115-C2: structured cancellation attribution in ExecutionDetailPage and
 * SessionDetailDrawer, with fail-closed rendering for null/unknown legacy rows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { TFunction } from 'i18next';
import i18n, { setLanguage } from '../i18n';
import { tasksApi } from '../api/tasks';
import ExecutionDetailPage from '../pages/ExecutionDetailPage';
import { SessionDetailDrawer, type SessionDetailDrawerProps } from '../pages/agent-sessions/SessionDetailDrawer';
import { EMPTY_AGENT_LIVE_STATE } from '../hooks/useAgentSessionLiveSession';
import type { AgentSession } from '../api/agent';
import {
  CANCEL_REASON_CODES,
  CANCEL_REASON_LABEL_KEYS,
  resolveCancelAttribution,
} from '../utils/cancelAttribution';
import {
  USER_DENIAL_ATTRIBUTION,
  buildUserDenialFeedback,
  shouldAutoRetryAfterUserDenial,
} from '../utils/userDenialFeedback';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    execution: vi.fn(),
    executionLogs: vi.fn(),
    killExecution: vi.fn(),
    trigger: vi.fn(),
    analyzeExecution: vi.fn(),
    get: vi.fn(),
    executions: vi.fn(),
  },
}));
vi.mock('../api/artifacts', () => ({
  artifactsApi: { listArtifacts: vi.fn(), downloadArtifact: vi.fn() },
}));
vi.mock('../api/execution-reports', () => ({
  executionReportsApi: { get: vi.fn() },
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

const t = ((key: string, opts?: Record<string, unknown>) =>
  i18n.t(key, { ...opts, defaultValue: key })) as unknown as TFunction;

function mockExecution(fields: Record<string, unknown> = {}) {
  vi.mocked(tasksApi.execution).mockReset().mockResolvedValue({
    id: 'e1', taskId: 't1', taskName: 'nightly', status: 'killed',
    triggerType: 'manual', logs: 'line-1', failureReason: 'KILLED',
    errorMessage: '管理员手动终止',
    createdAt: '2026-12-30T09:00:00.000Z',
    ...fields,
  });
  vi.mocked(tasksApi.executionLogs).mockReset().mockResolvedValue({
    lines: [], lineNumbers: [], totalLines: 0, nextCursor: 0, hasMore: false,
  });
  vi.mocked(tasksApi.executions).mockReset().mockResolvedValue({
    items: [{ id: 'e1', taskId: 't1', taskName: 'nightly', triggerType: 'manual', createdAt: '2026-12-30T09:00:00.000Z', retryCount: 0, status: 'killed' }], total: 1, page: 1, pageSize: 100,
  });
}

function renderExecutionPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/tasks/t1/executions/e1']}>
        <Routes>
          <Route path="/tasks/:taskId/executions/:execId" element={<ExecutionDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function makeSession(fields: Record<string, unknown> = {}): AgentSession {
  return {
    id: 'sess-1', kind: 'general', status: 'aborted', title: 'Session 1', triggerSource: 'manual',
    createdBy: null, parentSessionId: null, contextJson: null, scopeJson: null, budgetJson: null,
    resultJson: null, summary: null, errorMessage: null, totalSteps: 3, totalTokensIn: 0,
    totalTokensOut: 0, totalToolCalls: 0, waitingFor: null, startedAt: null, finishedAt: null,
    createdAt: '2026-12-30T09:00:00.000Z', updatedAt: '2026-12-30T09:05:00.000Z',
    ...fields,
  } as AgentSession;
}

function drawerProps(detail: AgentSession): SessionDetailDrawerProps {
  return {
    t, isMobile: false, sessionId: 'sess-1', validId: 'sess-1',
    detail, detailState: 'ready', detailError: null,
    approvalsState: 'ready', approvals: [], visibleApprovals: [], approvalKey: null,
    steps: [], toolCalls: [], childrenSessions: [], stalledOnly: false, tab: 'steps',
    resumable: false, resuming: false, exporting: false, streamStatus: 'polling',
    live: EMPTY_AGENT_LIVE_STATE, revocationRefreshToken: 0,
    stepColumns: [], toolColumns: [], approvalColumns: [], childColumns: [],
    drawerContentRef: { current: null },
    onAfterOpenChange: () => {}, onClose: () => {}, onSelectTab: () => {},
    onConfirmResume: () => {}, onRetryDetail: () => {},
    onRefreshSession: async () => {}, onExportTranscript: () => {}, onRevocationChanged: () => {},
  };
}

beforeEach(async () => {
  await setLanguage('en');
  mockExecution();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('resolveCancelAttribution pure model (R115-C2)', () => {
  it('resolves every known reason to a static i18n key', () => {
    for (const reason of CANCEL_REASON_CODES) {
      const info = resolveCancelAttribution({ cancelReason: reason, cancelledBy: 'alice' });
      expect(info?.reason).toBe(reason);
      expect(info?.reasonLabelKey).toBe(CANCEL_REASON_LABEL_KEYS[reason]);
      expect(info?.by).toBe('alice');
      expect(String(i18n.t(info!.reasonLabelKey))).not.toBe(info!.reasonLabelKey);
    }
  });

  it('fails closed for missing, unknown, prototype-like or non-string reasons', () => {
    expect(resolveCancelAttribution(null)).toBeNull();
    expect(resolveCancelAttribution({ cancelReason: null, cancelledBy: 'alice' })).toBeNull();
    expect(resolveCancelAttribution({ cancelReason: 'legacy_reason', cancelledBy: 'alice' })).toBeNull();
    expect(resolveCancelAttribution({ cancelReason: '__proto__', cancelledBy: 'alice' })).toBeNull();
    expect(resolveCancelAttribution({ cancelReason: 42 as unknown as string, cancelledBy: 'alice' })).toBeNull();
  });

  it('normalizes control characters and caps actor/detail length', () => {
    const info = resolveCancelAttribution({
      cancelReason: 'user_cancel',
      cancelledBy: '  bo\nb\u007f  ',
      cancelReasonDetail: 'x'.repeat(260),
    });
    expect(info?.by).toBe('bo b');
    expect(info?.detail?.length).toBe(200);
  });
});

describe('CancelAttribution wired DOM (R115-C2)', () => {
  it('shows who cancelled, reason and detail on ExecutionDetailPage', async () => {
    mockExecution({
      cancelledBy: 'alice',
      cancelReason: 'admin_kill',
      cancelReasonDetail: 'manual kill by SRE',
    });
    renderExecutionPage();
    const row = await screen.findByTestId('cancel-attribution');
    expect(row.getAttribute('data-cancel-reason')).toBe('admin_kill');
    expect(row.textContent).toContain('Admin kill');
    expect(row.textContent).toContain('Cancelled by: alice');
    expect(row.textContent).toContain('Reason detail: manual kill by SRE');
  });

  it('does not render attribution on ExecutionDetailPage for null or unknown legacy fields', async () => {
    mockExecution({ cancelReason: 'legacy_kill', cancelledBy: 'alice' });
    renderExecutionPage();
    await screen.findAllByText('nightly');
    expect(screen.queryByTestId('cancel-attribution')).toBeNull();
  });

  it('shows structured attribution on SessionDetailDrawer without touching APIs', () => {
    const onRefresh = vi.fn();
    const props = drawerProps(makeSession({
      cancelledBy: 'bob',
      cancelReason: 'user_cancel',
      cancelReasonDetail: 'user stopped the run',
    }));
    render(<SessionDetailDrawer {...props} onRefreshSession={onRefresh} />);
    const row = screen.getByTestId('cancel-attribution');
    expect(row.getAttribute('data-cancel-reason')).toBe('user_cancel');
    expect(row.textContent).toContain('User cancelled');
    expect(row.textContent).toContain('Cancelled by: bob');
    expect(row.textContent).toContain('Reason detail: user stopped the run');
    expect(onRefresh).toHaveBeenCalledTimes(0);
  });

  it('coexists with [USER_DENIAL] feedback and never auto-retries', () => {
    const feedback = buildUserDenialFeedback({
      action: 'grant',
      reason: 'stop now',
      labels: {
        deniedByUser: 'Denied by user',
        noSideEffect: 'Nothing was executed or modified',
        doNotAutoRetry: 'Waiting for user instruction; do not auto-retry',
      },
    });
    expect(feedback.attribution).toBe(USER_DENIAL_ATTRIBUTION);
    expect(feedback.text).toContain(USER_DENIAL_ATTRIBUTION);
    expect(shouldAutoRetryAfterUserDenial()).toBe(false);
    render(<SessionDetailDrawer {...drawerProps(makeSession({
      cancelledBy: 'bob', cancelReason: 'user_cancel',
    }))} />);
    expect(screen.getByTestId('cancel-attribution').textContent).toContain('User cancelled');
    expect(vi.mocked(tasksApi.killExecution)).toHaveBeenCalledTimes(0);
    expect(vi.mocked(tasksApi.trigger)).toHaveBeenCalledTimes(0);
  });
});
