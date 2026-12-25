/**
 * 员工会话对话面（ADR-054 一期）：detail 轮询渲染 steps/toolCalls、
 * 多轮发送、steer、取消、审批卡（grant/deny + scope + phrase）。
 *
 * 实时纪律（C4）：active 且会话非终态时订阅主进程 SSE
 * （acfConsole:employeeStreamStart → acfConsole:employeeStreamFrame）。
 * 首帧 synced 后停 3s 轮询；SSE 连续失败 3 次回退轮询兜底（SSE 仍在后台
 * 退避重连，恢复 synced 后再停轮询）；离开/切会话/终态即 stop。
 * 桥缺失或启动失败时与旧行为一致：继续轮询，不空白。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import { Badge, Button, Spinner } from '../ui';
import * as api from './api';
import { isTerminalStatus, shouldPollDetail, type PendingApprovalView } from './model';
import { tEmployee, type EmployeeTextKey } from './texts';
import {
  emptyEmployeeStreamState,
  reduceEmployeeStreamFrame,
  shouldPollAfterStreamFailure,
  withStreamingStep,
  type EmployeeStreamFrame,
  type EmployeeStreamState,
} from './employee-stream-merge';
import { subscribeEmployeeSessionStream } from './employee-stream-client';
import { EmployeeSessionExportButton } from './employee-session-export-button';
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
  const [stream, setStream] = useState<EmployeeStreamState>(() => emptyEmployeeStreamState());
  const streamRef = useRef<EmployeeStreamState>(stream);
  const [sse, setSse] = useState<{ live: boolean; failures: number }>({ live: false, failures: 0 });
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

  // 流式草稿（未落 step 的 token 累积）以尾部合成 assistant step 呈现。
  const detail = useMemo(() => withStreamingStep(stream), [stream]);
  const status = detail?.session.status ?? null;
  const terminal = status !== null && isTerminalStatus(status);

  const applyStream = useCallback((next: EmployeeStreamState): void => {
    streamRef.current = next;
    setStream(next);
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const next = await api.getSessionDetail(sessionId);
      if (!aliveRef.current) return;
      // 服务端 detail 是权威：整拉后丢弃流式草稿（后续 delta 会重新累积）。
      applyStream({ ...streamRef.current, detail: next, streaming: '' });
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
  }, [sessionId, onStatusChange, applyStream]);

  // 首次/切换会话加载；非 active 不发请求。
  useEffect(() => {
    statusRef.current = null;
    applyStream(emptyEmployeeStreamState());
    setSse({ live: false, failures: 0 });
    setApprovals([]);
    if (!active) return;
    setLoading(true);
    void refresh().finally(() => {
      if (aliveRef.current) setLoading(false);
    });
  }, [active, sessionId, refresh, applyStream]);

  const handleStreamFrame = useCallback(
    (frame: EmployeeStreamFrame): void => {
      if (frame.kind === 'synced') {
        // 首帧 synced = 重放边界已到：停轮询，之后由增量帧驱动。
        setSse({ live: true, failures: 0 });
      } else if (frame.kind === 'connection' && frame.state === 'reconnecting') {
        setSse((prev) => ({ ...prev, failures: prev.failures + 1 }));
      }

      const current = streamRef.current;
      const result = reduceEmployeeStreamFrame(current, frame);
      if (result.state !== current) {
        streamRef.current = result.state;
        setStream(result.state);
      }
      const nextStatus = result.state.detail?.session.status;
      if (nextStatus && statusRef.current !== nextStatus) {
        statusRef.current = nextStatus;
        onStatusChange?.(sessionId, nextStatus);
      }
      // resync_required / synced 被截断 → 整拉一次 detail 补齐。
      if (result.resync) void refresh();
    },
    [sessionId, onStatusChange, refresh],
  );

  // SSE 生命周期：active 且非终态才订阅；离开/切会话/终态 → stop。
  const streamEligible = active && status !== null && !terminal;
  useEffect(() => {
    if (!streamEligible) return undefined;
    const subscription = subscribeEmployeeSessionStream(sessionId, {
      fromSeq: streamRef.current.lastSeq,
      onFrame: handleStreamFrame,
      onStartError: () => setSse((prev) => ({ ...prev, failures: prev.failures + 1 })),
    });
    return () => subscription.stop();
  }, [streamEligible, sessionId, handleStreamFrame]);

  // 轮询兜底：未 synced，或 SSE 连续失败 3 次 → 恢复 3s 轮询。
  const pollFallback = shouldPollAfterStreamFailure(sse);
  useEffect(() => {
    if (!shouldPollDetail(active, status) || !pollFallback) return undefined;
    const timer = window.setInterval(() => {
      void refresh();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, status, refresh, pollFallback]);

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

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="employee-session-pane">
      <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-4 py-2">
        <span className="min-w-0 flex-1 truncate text-ui-sm font-medium text-fg-primary">
          {detail?.session.title ?? tEmployee('employee.center.untitled')}
        </span>
        {status ? <Badge tone={statusTone(status)}>{sessionStatusText(status)}</Badge> : null}
        <EmployeeSessionExportButton
          detail={detail}
          approvals={approvals}
          employee={{ name: employeeName ?? null }}
          label={tEmployee('employee.export.markdown')}
          jsonLabel={tEmployee('employee.export.json')}
        />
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
