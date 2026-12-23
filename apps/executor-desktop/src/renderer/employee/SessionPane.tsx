/**
 * 员工会话对话面（ADR-054 一期）：detail 轮询渲染 steps/toolCalls、
 * 多轮发送、steer、取消、审批卡（grant/deny + scope + phrase）。
 *
 * 轮询纪律：仅面板 active 且会话非终态时每 3s 拉一次 detail+待审批；
 * 切走（active=false）或终态即停。SSE 流式留后续切片（主进程未转发）。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import { Badge, Button, Spinner } from '../ui';
import * as api from './api';
import {
  isTerminalStatus,
  shouldPollDetail,
  type PendingApprovalView,
  type SessionDetailView,
} from './model';
import { tEmployee, type EmployeeTextKey } from './texts';
import {
  SessionApprovalSection,
  SessionArtifactsSection,
  SessionComposer,
  SessionMessageList,
} from './SessionPaneParts';

const POLL_MS = 3000;

export function sessionStatusText(status: string): string {
  const key = `employee.session.status.${status}` as EmployeeTextKey;
  const text = tEmployee(key);
  return text === key ? tEmployee('employee.session.status.unknown') : text;
}

function statusTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  if (status === 'succeeded') return 'success';
  if (status === 'running') return 'info';
  if (status === 'waiting_input' || status === 'pending') return 'warning';
  if (status === 'failed' || status === 'budget_exceeded') return 'danger';
  return 'neutral';
}

export interface SessionPaneProps {
  active: boolean;
  sessionId: string;
  employeeId: string;
  employeeName?: string;
  employeeAvatar?: string | null;
  /** 会话状态变化回调（父级刷新历史列表状态徽标）。 */
  onStatusChange?: (sessionId: string, status: string) => void;
}

export default function SessionPane({
  active,
  sessionId,
  employeeId,
  employeeName,
  employeeAvatar,
  onStatusChange,
}: SessionPaneProps): React.JSX.Element {
  const [detail, setDetail] = useState<SessionDetailView | null>(null);
  const [approvals, setApprovals] = useState<PendingApprovalView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [steerDraft, setSteerDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [scope, setScope] = useState<'once' | 'session'>('once');
  const [denyReasons, setDenyReasons] = useState<Record<string, string>>({});
  const [phrases, setPhrases] = useState<Record<string, string>>({});
  const aliveRef = useRef(true);
  const statusRef = useRef<string | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const next = await api.getSessionDetail(sessionId);
      if (!aliveRef.current) return;
      setDetail(next);
      setError(null);
      if (statusRef.current !== next.session.status) {
        statusRef.current = next.session.status;
        onStatusChange?.(sessionId, next.session.status);
      }
    } catch (err) {
      if (aliveRef.current) setError(api.employeeErrorMessage(err));
    }
    try {
      const pending = await api.listSessionApprovals(sessionId);
      if (aliveRef.current) {
        setApprovals(pending);
        setApprovalError(null);
      }
    } catch (err) {
      if (aliveRef.current) setApprovalError(api.employeeErrorMessage(err));
    }
  }, [sessionId, onStatusChange]);

  // 首次/切换会话加载；非 active 不发请求。
  useEffect(() => {
    statusRef.current = null;
    setDetail(null);
    setApprovals([]);
    if (!active) return;
    setLoading(true);
    void refresh().finally(() => {
      if (aliveRef.current) setLoading(false);
    });
  }, [active, sessionId, refresh]);

  const status = detail?.session.status ?? null;
  useEffect(() => {
    if (!shouldPollDetail(active, status)) return undefined;
    const timer = window.setInterval(() => {
      void refresh();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, status, refresh]);

  const run = async (key: string, action: () => Promise<void>): Promise<boolean> => {
    if (busy) return false;
    setBusy(key);
    setError(null);
    try {
      await action();
      await refresh();
      return true;
    } catch (err) {
      if (aliveRef.current) setError(api.employeeErrorMessage(err));
      return false;
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const terminal = status !== null && isTerminalStatus(status);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="employee-session-pane">
      <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-4 py-2">
        <span className="min-w-0 flex-1 truncate text-ui-sm font-medium text-fg-primary">
          {detail?.session.title ?? tEmployee('employee.center.untitled')}
        </span>
        {status ? <Badge tone={statusTone(status)}>{sessionStatusText(status)}</Badge> : null}
        {loading ? <Spinner size="xs" /> : null}
        {!terminal && status ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy !== null}
            onClick={() => void run('cancel', () => api.cancelSession(sessionId))}
          >
            <Square className="size-3" aria-hidden="true" />
            {tEmployee('employee.composer.cancelSession')}
          </Button>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {error ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-caption text-fg-primary"
          >
            <span className="min-w-0">{error}</span>
            <Button type="button" variant="ghost" size="xs" onClick={() => void refresh()}>
              {tEmployee('employee.action.retry')}
            </Button>
          </div>
        ) : null}

        {detail?.session.waitingFor ? (
          <p className="text-ui-xs text-warning">
            {tEmployee('employee.session.waitingFor', detail.session.waitingFor)}
          </p>
        ) : null}
        {detail?.session.errorMessage ? (
          <p className="text-ui-xs text-danger">
            {tEmployee('employee.session.errorLabel')}：{detail.session.errorMessage}
          </p>
        ) : null}

        {detail && detail.steps.length === 0 ? (
          <p className="py-6 text-center text-ui-xs text-fg-muted">
            {tEmployee('employee.session.emptySteps')}
          </p>
        ) : null}

        <SessionMessageList
          detail={detail}
          status={status}
          employeeName={employeeName}
          employeeAvatar={employeeAvatar}
        />
        <SessionArtifactsSection sessionId={sessionId} active={active} />
        {detail?.session.summary ? (
          <div className="mx-auto w-full max-w-3xl rounded-card border border-success/30 bg-success-soft/30 px-4 py-3">
            <div className="mb-1 text-ui-xs font-medium text-fg-secondary">
              {tEmployee('employee.session.resultCard')}
            </div>
            <p className="whitespace-pre-wrap break-words text-ui-sm text-fg-primary">
              {detail.session.summary}
            </p>
          </div>
        ) : null}

        <SessionApprovalSection
          sessionId={sessionId}
          approvals={approvals}
          approvalError={approvalError}
          busy={busy}
          scope={scope}
          onScopeChange={setScope}
          denyReasons={denyReasons}
          onDenyReasonsChange={setDenyReasons}
          phrases={phrases}
          onPhrasesChange={setPhrases}
          run={run}
        />
      </div>

      <SessionComposer
        sessionId={sessionId}
        employeeId={employeeId}
        employeeName={employeeName}
        terminal={terminal}
        busy={busy}
        draft={draft}
        onDraftChange={setDraft}
        steerDraft={steerDraft}
        onSteerDraftChange={setSteerDraft}
        run={run}
      />
    </div>
  );
}
