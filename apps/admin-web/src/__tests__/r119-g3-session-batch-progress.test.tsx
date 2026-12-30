/**
 * R119-G3: bulk-resume-progress wired into useSessionBatch / SessionBatchBar.
 * Real antd DOM (Modal.confirm + Button) + pure operationId-scoped model tests.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Modal } from 'antd';
import i18n from '../i18n';
import zhAgentSessions from '../locales/groups/agentSessions.zh';
import enAgentSessions from '../locales/groups/agentSessions.en';
import { agentApi, type AgentSession } from '../api/agent';
import { useSessionBatch } from '../pages/agent-sessions/useSessionBatch';
import SessionBatchBar from '../pages/agent-sessions/SessionBatchBar';
import type { SessionBatchController } from '../pages/agent-sessions/useSessionBatch';
import {
  beginSessionBatchProgress,
  closeSessionBatchProgress,
  createSessionBatchProgress,
  markSessionBatchStarting,
  preStartSessionBatchProgress,
  sessionBatchProgressTotals,
  settleSessionBatchItem,
} from '../pages/agent-sessions/sessionBatchProgress';

vi.mock('../api/agent', () => ({
  agentApi: { resume: vi.fn(), cancelSession: vi.fn() },
}));

function nestLocale(flat: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flat)) {
    const parts = key.split('.');
    let node = out;
    for (const part of parts.slice(0, -1)) {
      if (typeof node[part] !== 'object' || node[part] === null) node[part] = {};
      node = node[part] as Record<string, unknown>;
    }
    node[parts[parts.length - 1]] = value;
  }
  return out;
}
i18n.addResourceBundle('zh', 'translation', nestLocale(zhAgentSessions as Record<string, string>), true, true);
i18n.addResourceBundle('en', 'translation', nestLocale(enAgentSessions as Record<string, string>), true, true);

const sessionOf = (id: string, status: string): AgentSession => ({
  id,
  kind: 'incident',
  status,
  title: `session-${id}`,
  triggerSource: 'cron',
  createdBy: 'user:alice',
  parentSessionId: null,
  contextJson: {},
  scopeJson: {},
  budgetJson: null,
  resultJson: null,
  summary: null,
  errorMessage: null,
  totalSteps: 1,
  totalTokensIn: 1,
  totalTokensOut: 1,
  totalToolCalls: 0,
  waitingFor: null,
  startedAt: null,
  finishedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

function Harness({ items, onController }: {
  items: AgentSession[];
  onController?: (batch: SessionBatchController) => void;
}) {
  const t = i18n.getFixedT('zh');
  const batch = useSessionBatch({
    items,
    pendingApprovalIds: new Set<string>(),
    scopeKey: 'r119-g3',
    load: async () => true,
    t,
  });
  onController?.(batch);
  return <SessionBatchBar batch={batch} />;
}

beforeEach(async () => {
  await i18n.changeLanguage('zh');
  vi.mocked(agentApi.resume).mockReset();
  vi.mocked(agentApi.cancelSession).mockReset();
});
afterEach(() => {
  cleanup();
  Modal.destroyAll();
});

describe('R119-G3 session batch bulk-resume progress', () => {
  it('announces accepted/skipped summary before start, tracks phases, and causes zero duplicate API calls', async () => {
    vi.mocked(agentApi.resume).mockImplementation(async (id: string) =>
      id === 's-ok' ? { ok: true } : { ok: false, reason: 'blocked' },
    );
    let controller: SessionBatchController | null = null;
    render(<Harness items={[sessionOf('s-ok', 'failed'), sessionOf('s-fail', 'pending')]} onController={(c) => { controller = c; }} />);

    fireEvent.click(screen.getByTestId('session-batch-select-all'));
    await waitFor(() => expect(screen.getByTestId('session-batch-count').textContent).toContain('已选 2 项'));

    // Pre-start state exists before any API call and carries accepted/skipped summary.
    const preStartProgress = createSessionBatchProgress('resume', ['s-ok', 's-fail', 's-skip'], ['s-ok', 's-fail'], 100);
    expect(preStartProgress).not.toBeNull();
    const summary = preStartSessionBatchProgress(preStartProgress);
    expect(summary?.acceptedCount).toBe(2);
    expect(summary?.skippedCount).toBe(1);
    expect(summary?.ready).toBe(true);
    expect(agentApi.resume).toHaveBeenCalledTimes(0);

    fireEvent.click(screen.getByTestId('session-batch-resume'));
    expect((await screen.findAllByText('批量恢复 2 个会话？')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: '确认恢复 2 项' }));

    await waitFor(() => expect(agentApi.resume).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const el = screen.getByTestId('session-batch-progress');
      expect(el.getAttribute('data-started')).toBe('true');
      expect(el.getAttribute('data-closed')).toBe('true');
      expect(el.getAttribute('data-accepted')).toBe('2');
      expect(el.getAttribute('data-skipped')).toBe('0');
      expect(el.querySelector('[data-session-id="s-ok"]')?.getAttribute('data-phase')).toBe('continued');
      expect(el.querySelector('[data-session-id="s-fail"]')?.getAttribute('data-phase')).toBe('unconfirmed');
    });
    expect(vi.mocked(agentApi.resume).mock.calls.map((c) => c[0]).sort()).toEqual(['s-fail', 's-ok']);
    const totals = sessionBatchProgressTotals((controller as unknown as SessionBatchController).progress ?? null);
    expect(totals?.accepted).toBe(2);
    expect(totals?.continued).toBe(1);
    expect(totals?.unconfirmed).toBe(1);
    expect(totals?.finished).toBe(true);
  });

  it('scopes every write by operationId: idempotent phases, late events ignored, close freezes state', () => {
    let state = createSessionBatchProgress('cancel', ['s-1', 's-2'], ['s-1'], 100);
    expect(state).not.toBeNull();
    const opId = state!.operationId;
    const pre = preStartSessionBatchProgress(state);
    expect(pre?.acceptedIds).toEqual(['s-1']);
    expect(pre?.skippedIds).toEqual(['s-2']);

    state = beginSessionBatchProgress(state, opId);
    expect(state?.started).toBe(true);
    state = markSessionBatchStarting(state, opId, 's-1', 110);
    expect(state?.entries['s-1'].phase).toBe('starting');

    const settled = settleSessionBatchItem(state, opId, 's-1', true, 'cancel', 120);
    expect(settled?.entries['s-1'].phase).toBe('continued');
    // Repeating same operationId + same phase is idempotent (same reference).
    expect(settleSessionBatchItem(settled, opId, 's-1', true, 'cancel', 999)).toBe(settled);
    // Late event from a prior operationId cannot overwrite.
    expect(settleSessionBatchItem(settled, 'batch-cancel-0-0', 's-1', false, 'cancel', 999)).toBe(settled);
    expect(closeSessionBatchProgress(settled, 'batch-cancel-0-0')).toBe(settled);

    const closed = closeSessionBatchProgress(settled, opId);
    expect(closed?.closed).toBe(true);
    expect(markSessionBatchStarting(closed, opId, 's-1', 200)).toBe(closed);
    // Skipped item never advances.
    expect(markSessionBatchStarting(closed, opId, 's-2', 200)).toBe(closed);
  });
});