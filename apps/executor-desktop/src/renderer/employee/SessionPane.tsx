/**
 * ALLOW: 会话面聚合消息流 / 待办审批 / 审批历史 / 产物与导出多个小节，共享同一会话订阅与滚动锚点；拆分属独立重构任务。
 * 员工会话对话面（ADR-054 一期）：detail 轮询渲染 steps/toolCalls、
 * 多轮发送、steer、取消、审批卡（grant/deny + scope + phrase）。
 *
 * 实时纪律（C4）：active 且会话非终态时订阅主进程 SSE
 * （acfConsole:employeeStreamStart → acfConsole:employeeStreamFrame）。
 * 首帧 synced 后停 3s 轮询；SSE 连续失败 3 次回退轮询兜底（SSE 仍在后台
 * 退避重连，恢复 synced 后再停轮询）；离开/切会话/终态即 stop。
 * 桥缺失或启动失败时与旧行为一致：继续轮询，不空白。
 *
 * 断线恢复（C13）：每会话最后一次成功 detail 由主进程清洗后落在本机 userData
 * （见 main/acf-console/employee-session-cache.ts）。这里只做三件事：
 *  1. 首屏先读缓存立刻出内容，网络成功再覆盖（避免断网/重启后一片空白）；
 *  2. 拉取失败且当前**没有**任何 detail 时用缓存托底，并显示「这是本机缓存」提示条；
 *  3. 每次成功拿到 detail 写回缓存（fire-and-forget，内容未变则不重复写盘）。
 * 发送/审批仍 fail-closed：缓存里没有发送队列，也不缓存审批。
 *
 * C7 长会话窗口化（Wave 26）：**只**窗口化步骤列表的渲染，数据层/合并/导出/SSE
 * 全部不动。窗口由 SessionPaneParts 的 useSessionWindowing 决定（按滚动容器
 * 实测位移 + 测量行距算可见区间 + 上下 spacer），这里只把滚动容器 `scrollRef`、
 * 检索定位 `focusSeq` 与会话游标 `sessionId` 传下去——不传滚动容器时退化为
 * 原来的全量渲染。边界：窗口化后浏览器内查找/全选只覆盖已渲染的步骤，全文走
 * 「导出 Markdown/JSON」。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Square } from 'lucide-react';
import { Badge, Button, Spinner } from '../ui';
import * as api from './api';
import {
  isTerminalStatus,
  shouldPollDetail,
  type EmployeeArtifactView,
  type PendingApprovalView,
  type SessionDetailView,
} from './model';
import {
  SessionApprovalHistory,
  type ApprovalHistoryState,
} from './SessionApprovalHistory';
import {
  mergeApprovalsForExport,
  type SessionApprovalHistoryRow,
} from './session-approval-history-view';
import { tEmployee, type EmployeeTextKey } from './texts';
import { isEmployeePopoutSupported, requestEmployeePopout } from './employee-popout';
import {
  emptyEmployeeStreamState,
  reduceEmployeeStreamFrame,
  shouldPollAfterStreamFailure,
  withStreamingStep,
  type EmployeeStreamFrame,
  type EmployeeStreamState,
} from './employee-stream-merge';
import { subscribeEmployeeSessionStream } from './employee-stream-client';
import { useEmployeeSessionFocus } from './employee-session-focus';
import {
  readCachedEmployeeSession,
  writeCachedEmployeeSession,
} from './employee-session-cache';
import { employeeSessionCacheTexts } from './employee-session-cache-texts';
import { EmployeeSessionExportButton } from './employee-session-export-button';
import { EmployeeLocalFileAsk } from './employee-local-file-ask';
import { useEmployeeSendDirect } from './employee-send-direct';
import { EmployeeLocalDirectoryAsk } from './employee-local-directory-ask';
import {
  SessionApprovalSection,
  SessionArtifactsSection,
  SessionComposer,
  SessionMessageList,
} from './SessionPaneParts';

const POLL_MS = 3000;

/**
 * 缓存写入判据（C13）：只有内容真的变了才落盘。
 * 3s 轮询下同一份 detail 会被重复拉取，不加这道闸就等于每 3 秒整份重写一次
 * userData 里的缓存文件；这里用「状态 + 条数 + 正文总长」做廉价签名。
 */
function cacheSignature(detail: SessionDetailView): string {
  let chars = 0;
  for (const step of detail.steps) {
    chars += (step.content ?? '').length + (step.summary ?? '').length;
  }
  return [
    detail.session.id,
    detail.session.status,
    detail.steps.length,
    detail.toolCalls.length,
    chars,
    (detail.session.summary ?? '').length,
    (detail.session.errorMessage ?? '').length,
    detail.childrenCount,
  ].join('|');
}

function SessionCacheNotice({
  texts,
}: {
  texts: ReturnType<typeof employeeSessionCacheTexts>;
}): React.JSX.Element {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="employee-session-cache-notice"
      className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-soft/40 px-3 py-2 text-ui-caption text-fg-primary"
    >
      <Badge tone="warning">{texts.badge}</Badge>
      <span className="min-w-0 flex-1">{texts.notice}</span>
    </div>
  );
}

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
  /** C1：检索命中定位 —— detail 加载后滚到该 seq 的步骤并短暂高亮（找不到则不滚）。 */
  focusSeq?: number | null;
}

export default function SessionPane({
  active,
  sessionId,
  employeeId,
  employeeName,
  employeeAvatar,
  onStatusChange,
  focusSeq,
}: SessionPaneProps): React.JSX.Element {
  const [stream, setStream] = useState<EmployeeStreamState>(() => emptyEmployeeStreamState());
  const streamRef = useRef<EmployeeStreamState>(stream);
  const [sse, setSse] = useState<{ live: boolean; failures: number }>({ live: false, failures: 0 });
  const [approvals, setApprovals] = useState<PendingApprovalView[]>([]);
  /**
   * C9：本会话审批**历史**（含已决行）。与 pending 分开存：一个是「还要我点什么」，
   * 一个是「当时批成什么」，合成一个数组就分不清哪行还能操作了。
   */
  const [approvalHistory, setApprovalHistory] = useState<SessionApprovalHistoryRow[]>([]);
  const [historyState, setHistoryState] = useState<ApprovalHistoryState>('loading');
  const [historyError, setHistoryError] = useState<string | null>(null);
  /** C14：产物由 SessionArtifactsSection 自取后回传，导出按钮据此写产物清单。 */
  const [artifacts, setArtifacts] = useState<EmployeeArtifactView[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [steerDraft, setSteerDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [scope, setScope] = useState<'once' | 'session'>('once');
  const [denyReasons, setDenyReasons] = useState<Record<string, string>>({});
  const [phrases, setPhrases] = useState<Record<string, string>>({});
  /** true = 当前 detail 来自本机缓存快照（需显式标注，不能冒充最新）。 */
  const [showingCache, setShowingCache] = useState(false);
  const aliveRef = useRef(true);
  const statusRef = useRef<string | null>(null);
  /** 「当前会话」游标：异步回调据此丢弃串号的缓存读写。 */
  const sessionRef = useRef(sessionId);
  /** 上一次写盘内容签名（避免轮询重复写盘）。 */
  const cacheSigRef = useRef<string | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  // 切会话即更新游标：任何在途的缓存读取/回写都要先核对它。
  useEffect(() => { sessionRef.current = sessionId; }, [sessionId]);

  // 流式草稿（未落 step 的 token 累积）以尾部合成 assistant step 呈现。
  const detail = useMemo(() => withStreamingStep(stream), [stream]);
  const status = detail?.session.status ?? null;
  const terminal = status !== null && isTerminalStatus(status);
  const cacheTexts = employeeSessionCacheTexts();

  // C1：detail 到达后按 focusSeq 定位滚动 + 短暂高亮（细节见独立 hook）。
  const { scrollRef, highlightSeq } = useEmployeeSessionFocus(focusSeq, detail);
  /**
   * C12：桥缺或旧客户端没有这枚方法时不显示按钮（点一次没反应是最差的反馈）。
   * 只在挂载时判一次：桥在窗口生命周期内不会变。
   */
  const [popoutSupported] = useState<boolean>(() => isEmployeePopoutSupported());

  const applyStream = useCallback((next: EmployeeStreamState): void => {
    streamRef.current = next;
    setStream(next);
  }, []);

  /**
   * C13 托底：拉取失败且当前**没有**任何 detail 时读本机缓存填上。
   * 只填空、不覆盖已展示的内容（缓存比当前画面旧）；读失败/无缓存一律静默。
   */
  const fillFromCache = useCallback(async (): Promise<void> => {
    const cached = await readCachedEmployeeSession(sessionId);
    if (!cached) return;
    if (!aliveRef.current || sessionRef.current !== sessionId) return; // 切会话不串号
    if (streamRef.current.detail !== null) return; // 已有内容：不倒退成旧快照
    applyStream({ ...streamRef.current, detail: cached, streaming: '' });
    setShowingCache(true);
  }, [sessionId, applyStream]);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const next = await api.getSessionDetail(sessionId);
      if (!aliveRef.current) return;
      // 服务端 detail 是权威：整拉后丢弃流式草稿（后续 delta 会重新累积）。
      applyStream({ ...streamRef.current, detail: next, streaming: '' });
      setError(null);
      // 新鲜 detail 到手 → 撤掉「本机缓存」提示（不论它来自首屏预读还是失败托底）。
      setShowingCache(false);
      // C13：成功一次就写回缓存；内容未变则跳过（写入本身 fire-and-forget，失败忽略）。
      const signature = cacheSignature(next);
      if (cacheSigRef.current !== signature) {
        cacheSigRef.current = signature;
        void writeCachedEmployeeSession(next);
      }
      if (statusRef.current !== next.session.status) {
        statusRef.current = next.session.status;
        onStatusChange?.(sessionId, next.session.status);
      }
    } catch (err) {
      if (!aliveRef.current) return;
      setError(api.employeeErrorMessage(err));
      // 没有任何 detail 可显示 → 用本机缓存托底（提示条会说明“这是缓存”）。
      if (streamRef.current.detail === null) await fillFromCache();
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
    // C9：审批历史单独取、单独失败——历史读不到不该让 pending 区块也变成错误，
    // 反之亦然（两个区块各自可重试）。
    try {
      const history = await api.listSessionApprovalHistory(sessionId);
      if (aliveRef.current) {
        setApprovalHistory(history);
        setHistoryState('ready');
        setHistoryError(null);
      }
    } catch (err) {
      if (aliveRef.current) {
        setHistoryState('error');
        setHistoryError(api.employeeErrorMessage(err));
      }
    }
  }, [sessionId, onStatusChange, applyStream, fillFromCache]);

  // C4：outbox 补发专用直发（抽到 employee-send-direct.ts，避免主组件函数体超限）。
  const sendDirect = useEmployeeSendDirect({ sessionId, refresh, onError: setError, alive: aliveRef });

  // 首次/切换会话加载；非 active 不发请求。
  useEffect(() => {
    sessionRef.current = sessionId;
    statusRef.current = null;
    cacheSigRef.current = null;
    applyStream(emptyEmployeeStreamState());
    setSse({ live: false, failures: 0 });
    setApprovals([]);
    // 切会话：历史与产物都不许串号（产物回传值一并清空，由新会话重新加载）。
    setApprovalHistory([]);
    setHistoryState(active ? 'loading' : 'ready');
    setHistoryError(null);
    setArtifacts(null);
    setShowingCache(false);
    if (!active) return;
    setLoading(true);
    void (async () => {
      // 首屏先渲染本机缓存快照（断网/重启后不空白），随后网络结果覆盖它。
      const cached = await readCachedEmployeeSession(sessionId);
      if (!aliveRef.current || sessionRef.current !== sessionId) return;
      if (cached && streamRef.current.detail === null) {
        applyStream({ ...streamRef.current, detail: cached, streaming: '' });
        setShowingCache(true);
      }
      await refresh().finally(() => {
        if (aliveRef.current && sessionRef.current === sessionId) setLoading(false);
      });
    })();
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
        {popoutSupported ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title={tEmployee('employee.popout.open')}
            onClick={() => {
              // 会话 id 只走 IPC（不拼 URL）；投递失败不打断会话（静默，UI 不伪造成功）。
              requestEmployeePopout({ sessionId, employeeId });
            }}
          >
            <Maximize2 className="size-3" aria-hidden="true" />
            {tEmployee('employee.popout.open')}
          </Button>
        ) : null}
        <EmployeeSessionExportButton
          detail={detail}
          // C9 + C14：审批段 = 待决 ∪ 已决（按 approvalKey 去重，已决覆盖待决），
          // 产物段 = SessionArtifactsSection 回传的已加载列表；两者缺一，导出的
          // 「审批数/产物数」就会在用户看得出有内容时显示 0。
          approvals={mergeApprovalsForExport(approvals, approvalHistory)}
          artifacts={artifacts}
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

      <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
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

        {showingCache ? <SessionCacheNotice texts={cacheTexts} /> : null}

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
          highlightSeq={highlightSeq} scrollRef={scrollRef} focusSeq={focusSeq ?? null} sessionKey={sessionId}
        />
        <SessionArtifactsSection
          sessionId={sessionId}
          active={active}
          onArtifactsLoaded={setArtifacts}
        />
        <EmployeeLocalFileAsk sessionId={sessionId} active={active} />
        <EmployeeLocalDirectoryAsk sessionId={sessionId} active={active} />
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

        {/* C9：已决审批只读历史（写入口仍在上面「待审批」区块，这里没有按钮）。 */}
        <SessionApprovalHistory
          rows={approvalHistory}
          state={historyState}
          error={historyError}
          onRetry={() => void refresh()}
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
        sendDirect={sendDirect}
        artifacts={artifacts}
        steps={detail?.steps ?? []}
      />
    </div>
  );
}
