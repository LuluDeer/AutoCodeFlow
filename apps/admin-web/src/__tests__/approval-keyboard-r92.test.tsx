/**
 * R92-F2 · inline approval keyboard semantics (R13 paradigm) + answerability single lock +
 * time-left m:ss formatter (R15 paradigm).
 *
 * Pure helpers live in components/agent/approval-answer.ts and
 * components/agent/approval-remember-preference.ts; the component wiring is tested here.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ApprovalActions from '../components/agent/ApprovalActions';
import {
  canAnswerApproval,
  formatApprovalTimeLeft,
  resolveApprovalKeyAction,
} from '../components/agent/approval-answer';
import {
  canPersistApprovalRemember,
  writeApprovalRemember,
} from '../components/agent/approval-remember-preference';
import ApprovalUrgencyBadge from '../components/inbox/ApprovalUrgencyBadge';
import type { AgentApproval } from '../api/agent';

afterEach(() => cleanup());

function approval(over: Partial<AgentApproval> = {}): AgentApproval {
  return {
    id: 'ap-1',
    approvalKey: 'apr-1',
    sessionId: 'sess-1',
    toolName: 'shell.exec',
    reason: 'needs approval',
    status: 'pending',
    decidedBy: null,
    decidedAt: null,
    consumedAt: null,
    createdAt: new Date().toISOString(),
    ...over,
  } as AgentApproval;
}

const LABELS = {
  grantOnce: 'Once',
  grantSession: 'Approve session',
  grant: 'Approve',
  deny: 'Deny',
  rememberChoice: 'Remember my choice',
};

describe('formatApprovalTimeLeft', () => {
  it('formats remaining time as m:ss', () => {
    expect(formatApprovalTimeLeft(1000, 1000 + 125_000)).toBe('2:05');
    expect(formatApprovalTimeLeft(0, 59_900)).toBe('0:59');
    expect(formatApprovalTimeLeft(0, 60_000)).toBe('1:00');
    expect(formatApprovalTimeLeft(0, 10 * 60_000)).toBe('10:00');
  });

  it('returns null when expired or unknown (never 0:00)', () => {
    expect(formatApprovalTimeLeft(2000, 1000)).toBeNull();
    expect(formatApprovalTimeLeft(1000, 1000)).toBeNull();
    expect(formatApprovalTimeLeft(1000, null)).toBeNull();
    expect(formatApprovalTimeLeft(1000, undefined)).toBeNull();
    expect(formatApprovalTimeLeft(1000, 'not-a-date')).toBeNull();
    expect(formatApprovalTimeLeft(1000, Number.NaN)).toBeNull();
  });
});

describe('canAnswerApproval — answerability single lock', () => {
  it('pending approval without contention is answerable', () => {
    expect(canAnswerApproval({ approvalKey: 'a1', status: 'pending' })).toEqual({ answerable: true, reason: null });
  });

  it('non-pending / expired approval cannot be answered again', () => {
    expect(canAnswerApproval({ approvalKey: 'a1', status: 'granted' })).toEqual({ answerable: false, reason: 'not_pending' });
    expect(canAnswerApproval({ approvalKey: 'a1', status: 'denied' })).toEqual({ answerable: false, reason: 'not_pending' });
    expect(canAnswerApproval({ approvalKey: 'a1', status: 'expired' })).toEqual({ answerable: false, reason: 'expired' });
  });

  it('revoked or superseded request is locked', () => {
    expect(canAnswerApproval({ approvalKey: 'a1', status: 'pending', revoked: true })).toEqual({ answerable: false, reason: 'revoked' });
    expect(canAnswerApproval({ approvalKey: 'a1', status: 'pending', superseded: true })).toEqual({ answerable: false, reason: 'superseded' });
  });

  it('past deadline blocks answer', () => {
    expect(canAnswerApproval({ approvalKey: 'a1', status: 'pending', expiresAt: 500, now: 1000 })).toEqual({ answerable: false, reason: 'expired' });
    expect(canAnswerApproval({ approvalKey: 'a1', status: 'pending', expiresAt: 1500, now: 1000 }).answerable).toBe(true);
  });

  it('in-flight decision locks both the same and other approvals', () => {
    expect(canAnswerApproval({ approvalKey: 'a1', status: 'pending', decidingKey: 'a1' })).toEqual({ answerable: false, reason: 'busy' });
    expect(canAnswerApproval({ approvalKey: 'a1', status: 'pending', decidingKey: 'a2' })).toEqual({ answerable: false, reason: 'locked' });
  });
});

describe('resolveApprovalKeyAction — Enter grants / Escape denies', () => {
  it('maps Enter to grant and Escape to deny', () => {
    const base = { editableTarget: false, answerable: true };
    expect(resolveApprovalKeyAction({ ...base, key: 'Enter' })).toBe('grant');
    expect(resolveApprovalKeyAction({ ...base, key: 'Escape' })).toBe('deny');
    expect(resolveApprovalKeyAction({ ...base, key: 'a' })).toBeNull();
  });

  it('never steals keys from editable targets', () => {
    expect(resolveApprovalKeyAction({ key: 'Enter', editableTarget: true, answerable: true })).toBeNull();
    expect(resolveApprovalKeyAction({ key: 'Escape', editableTarget: true, answerable: true })).toBeNull();
  });

  it('blocked state disables keyboard for both keys', () => {
    expect(resolveApprovalKeyAction({ key: 'Enter', editableTarget: false, answerable: false })).toBeNull();
    expect(resolveApprovalKeyAction({ key: 'Escape', editableTarget: false, answerable: false })).toBeNull();
  });

  it('Enter does not grant when the grant needs secondary confirmation', () => {
    expect(resolveApprovalKeyAction({ key: 'Enter', editableTarget: false, answerable: true, grantRequiresConfirm: true })).toBeNull();
    expect(resolveApprovalKeyAction({ key: 'Escape', editableTarget: false, answerable: true, grantRequiresConfirm: true })).toBe('deny');
  });
});

describe('approval remember-choice preference storage', () => {
  it('reports unavailable when storage throws', () => {
    const broken = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect(canPersistApprovalRemember(broken)).toBe(false);
    expect(canPersistApprovalRemember(null)).toBe(false);
  });

  it('writes preference to a working storage', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    expect(canPersistApprovalRemember(storage)).toBe(true);
    expect(writeApprovalRemember(true, storage)).toBe(true);
    expect(Array.from(store.values())).toContain('true');
  });
});

describe('ApprovalActions keyboard semantics', () => {
  it('Enter grants and Escape denies when answerable', () => {
    const onGrant = vi.fn();
    const onDeny = vi.fn();
    render(<ApprovalActions approval={approval()} decidingKey={null} labels={LABELS} onGrant={onGrant} onDeny={onDeny} />);
    const group = screen.getByTestId('approval-actions');
    fireEvent.keyDown(group, { key: 'Enter' });
    expect(onGrant).toHaveBeenCalledTimes(1);
    expect(onGrant.mock.calls[0][0].approvalKey).toBe('apr-1');
    fireEvent.keyDown(group, { key: 'Escape' });
    expect(onDeny).toHaveBeenCalledTimes(1);
  });

  it('does not steal keys when focus is inside an editable element', () => {
    const onGrant = vi.fn();
    const onDeny = vi.fn();
    render(<ApprovalActions approval={approval()} decidingKey={null} labels={LABELS} onGrant={onGrant} onDeny={onDeny} />);
    const group = screen.getByTestId('approval-actions');
    const input = document.createElement('input');
    group.appendChild(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onGrant).not.toHaveBeenCalled();
    expect(onDeny).not.toHaveBeenCalled();
  });

  it('does not grant on Enter when the grant needs secondary confirmation', () => {
    const onGrant = vi.fn();
    const onDeny = vi.fn();
    render(<ApprovalActions approval={approval()} decidingKey={null} labels={LABELS} onGrant={onGrant} onDeny={onDeny} grantRequiresConfirm />);
    const group = screen.getByTestId('approval-actions');
    fireEvent.keyDown(group, { key: 'Enter' });
    expect(onGrant).not.toHaveBeenCalled();
    fireEvent.keyDown(group, { key: 'Escape' });
    expect(onDeny).toHaveBeenCalledTimes(1);
  });

  it('revoked / superseded approval disables buttons and ignores keyboard', () => {
    const onGrant = vi.fn();
    const onDeny = vi.fn();
    render(<ApprovalActions approval={approval()} decidingKey={null} labels={LABELS} onGrant={onGrant} onDeny={onDeny} revoked />);
    const group = screen.getByTestId('approval-actions');
    fireEvent.keyDown(group, { key: 'Enter' });
    fireEvent.keyDown(group, { key: 'Escape' });
    expect(onGrant).not.toHaveBeenCalled();
    expect(onDeny).not.toHaveBeenCalled();
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  it('another in-flight decision locks buttons and keyboard', () => {
    const onGrant = vi.fn();
    render(<ApprovalActions approval={approval()} decidingKey="apr-other" labels={LABELS} onGrant={onGrant} onDeny={vi.fn()} />);
    const group = screen.getByTestId('approval-actions');
    fireEvent.keyDown(group, { key: 'Enter' });
    expect(onGrant).not.toHaveBeenCalled();
    for (const b of screen.getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  it('remember-choice checkbox is unchecked by default and reported on toggle', () => {
    const onChange = vi.fn();
    render(<ApprovalActions approval={approval()} decidingKey={null} labels={LABELS} onGrant={vi.fn()} onDeny={vi.fn()} rememberChoice={{ available: true, onChange }} />);
    const box = screen.getByTestId('approval-remember-choice') as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('shows m:ss countdown on the urgency badge and hides it when overdue', () => {
    const now = Date.parse('2026-12-30T12:00:00.000Z');
    const labels = { elevated: 'Waiting long', urgent: 'Overdue', dueSoon: 'Due soon', overdue: 'Overdue' };
    const { rerender } = render(
      <ApprovalUrgencyBadge labels={labels} now={now} dueAt={new Date(now + 125_000).toISOString()} />,
    );
    expect(screen.getByTestId('approval-urgency-countdown').textContent).toBe('2:05');
    rerender(<ApprovalUrgencyBadge labels={labels} now={now} dueAt={new Date(now - 1000).toISOString()} />);
    expect(screen.queryByTestId('approval-urgency-countdown')).toBeNull();
  });

  it('hides remember-choice checkbox when preference storage is unavailable', () => {
    render(<ApprovalActions approval={approval()} decidingKey={null} labels={LABELS} onGrant={vi.fn()} onDeny={vi.fn()} rememberChoice={{ available: false, onChange: vi.fn() }} />);
    expect(screen.queryByTestId('approval-remember-choice')).toBeNull();
  });

  it('session-eligible approval uses session scope when remember is checked', () => {
    const onGrant = vi.fn();
    render(<ApprovalActions approval={approval({ sessionGrantEligible: true })} decidingKey={null} labels={LABELS} onGrant={onGrant} onDeny={vi.fn()} rememberChoice={{ available: true, onChange: vi.fn() }} />);
    const box = screen.getByTestId('approval-remember-choice') as HTMLInputElement;
    fireEvent.click(box);
    fireEvent.click(screen.getByTestId('approval-grant-once'));
    expect(onGrant).toHaveBeenCalledWith(expect.objectContaining({ approvalKey: 'apr-1' }), 'session');
  });
});