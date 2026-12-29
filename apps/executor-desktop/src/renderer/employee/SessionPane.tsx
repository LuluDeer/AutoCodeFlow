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
 *
 * C3 草稿持久化（Wave 30）：`draft` / `steerDraft` 按（员工 + 会话 + 类别）分键落在
 * localStorage（纯函数见 `employee-draft.ts`）：进入/切会话先恢复、输入防抖落盘、
 * 发送成功或清空即删键、空草稿不写键。恢复时给一次可关的「已恢复上次未发送内容」提示。
 *
 * C4 会话内查找（Wave 30）：`Ctrl/Cmd+F` 打开 `SessionFindBar`（只在会话面可见时拦截
 * 浏览器默认查找），命中由纯函数 `session-find.ts` 在**已加载**的步骤/工具调用上算；
 * 当前命中行靠 `focusSeq` 已经具备的「窗口化钉住 + 滚到中央」能力定位，不另造滚动逻辑。
 *
 * C5 SSE 降级可见（Wave 30）：把 `connection/reconnecting` 帧里被丢掉的 `attempt`/`delayMs`
 * 记进状态，由纯函数 `employee-stream-connection-view.ts` 判成一行状态挂到会话头；
 * 退避算法仍在主进程，本文件不参与。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Square } from 'lucide-react';
import { Badge, Button, Spinner } from '../ui';
import { useSmoothStream } from '../hooks/useSmoothStream';
import { prefersReducedMotion } from '../utils/scroll-reduced';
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
// R68-C2（Wave 32）：等待原因 → 人话一行。三态由中台派生，本文件不解析前缀。
import { resolveWaitingBanner } from './session-waiting';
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
import { nextReadCursorAck } from './employee-read-cursor';
import {
  applyStreamConnectionFrame,
  initialStreamConnectionState,
  markStreamInterrupted,
  markStreamStartFailure,
  markStreamSynced,
  streamConnectionStatus,
  type StreamConnectionState,
} from './employee-stream-connection-view';
import {
  DRAFT_DEBOUNCE_MS,
  isDraftEmpty,
  persistDraft,
  readDraft,
  resolveDraftStorage,
  type DraftKind,
  type DraftStorageLike,
} from './employee-draft';
import { tDraft } from './employee-draft-texts';
import { findInSession, nextHit, prevHit, type SessionFindHit } from './session-find';
import { SessionFindBar } from './SessionFindBar';
import { SessionStreamStatus } from './SessionStreamStatus';
import { SessionStreamLostNotice } from './SessionStreamLostNotice';
import { streamLostNotice } from './employee-stream-lost-view';
// R80-U3（D-6）：会话不可访问的终态判定与终态页（已删 / 无权 / 登录失效）。
import {
  classifySessionTerminalFailure,
  shouldOpenSessionStream,
  type SessionTerminalKind,
} from './employee-session-terminal';
import { SessionTerminalNotice } from './SessionTerminalNotice';
import { classifyNeedsYouDecideFailure } from '../components/needsYou/needs-you-model';
import { requestTabSwitch } from '../tab-switch';
import { useEmployeeSessionFocus } from './employee-session-focus';
import {
  deriveSessionQueueLine,
  QUEUE_FACTS_POLL_MS,
  readEmployeeSessionQueue,
  SESSION_QUEUE_STATUSES,
  type EmployeeSessionQueueFacts,
} from './session-queue-view';
import { tSessionQueue } from './session-queue-texts';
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
  SessionContextFoldSection,
  SessionMessageList,
} from './SessionPaneParts';
import {
  loadSessionContextFolds,
  type ContextFoldLoadResult,
} from './session-context-fold';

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

/**
 * C3：草稿恢复提示。只出现**一次**（每次挂载/切会话判一次），可关；文案说的是
 * 「上次未发送内容」，并明确草稿只在本机——不能让人以为它在云端（换设备就没有了）。
 */
function DraftRestoreNotice({ onDismiss }: { onDismiss: () => void }): React.JSX.Element {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="employee-draft-restored"
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border-subtle px-4 py-1.5 text-ui-xs text-fg-secondary"
    >
      <Badge tone="info">{tDraft('employee.draft.badge')}</Badge>
      <span className="min-w-0 flex-1 truncate">{tDraft('employee.draft.restored')}</span>
      <span className="hidden min-w-0 truncate text-fg-subtle sm:inline">
        {tDraft('employee.draft.restoredHint')}
      </span>
      <Button type="button" variant="ghost" size="xs" onClick={onDismiss}>
        {tDraft('employee.draft.dismiss')}
      </Button>
    </div>
  );
}

export function sessionStatusText(status: string): string {
  const key = `employee.session.status.${status}` as EmployeeTextKey;
  const text = tEmployee(key);
  return text === key ? tEmployee('employee.session.status.unknown') : text;
}

/**
 * R68-C2（Wave 32）：自动续跑倒计时的 1s 秒针。
 *
 * `active` 为假时**不挂 timer**（不空转、不因无关会话持续 render）；
 * 为真时每秒推进一次 now，纯函数据此算"还有几秒"。
 * 为什么不用 `time-tick.ts` 的 `useNowTicker`：那个 hook 的判定要求
 * `status === 'running'`，而自动续跑期间会话恰恰是 `waiting_input`。
 */
function useWaitingClock(active: boolean): number {
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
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
  /** 宿主（EmployeeCenter）已渲染唯一会话标题栏时隐藏重复标题，只保留紧凑状态与动作条。 */
  hideTitle?: boolean;
  /** R80-U3（D-6）：终态页「返回会话列表」主操作（宿主把打开的会话关掉回到列表）。 */
  onBackToList?: () => void;
  /**
   * R81-V1（D-8）：已读游标确认成功（宿主据此把该会话的未读徽标清零）。
   * `unread` 为服务端回传的剩余未读数（形状不认识时为 null）。
   */
  onReadCursorAck?: (sessionId: string, lastReadSeq: number, unread: number | null) => void;
}

export default function SessionPane({
  active,
  sessionId,
  employeeId,
  employeeName,
  employeeAvatar,
  onStatusChange,
  focusSeq,
  hideTitle = false,
  onBackToList,
  onReadCursorAck,
}: SessionPaneProps): React.JSX.Element {
  const [stream, setStream] = useState<EmployeeStreamState>(() => emptyEmployeeStreamState());
  const streamRef = useRef<EmployeeStreamState>(stream);
  /** R81-V1（D-8）：本会话已 ack 的最大 seq（单调：相同值不重发；切会话清零）。 */
  const ackedReadSeqRef = useRef<number | null>(null);
  /**
   * C5：SSE 连接健康态。`live` / `failures` 的语义与 Wave 26 之前完全一致（
   * `shouldPollAfterStreamFailure` 的轮询兜底判据仍然读它们）；另外把主进程
   * `connection/reconnecting` 帧本就带着的 `attempt` / `delayMs` 一并存下来，
   * 供会话头那行状态显示——原来这两个字段被直接丢掉，界面上没有任何降级线索。
   */
  const [sse, setSse] = useState<StreamConnectionState>(initialStreamConnectionState);
  /** R79：「重新连接」按钮的重新订阅代次（只用来重跑订阅 effect，不重置数据）。 */
  const [streamEpoch, setStreamEpoch] = useState(0);
  const [approvals, setApprovals] = useState<PendingApprovalView[]>([]);
  /**
   * C9：本会话审批**历史**（含已决行）。与 pending 分开存：一个是「还要我点什么」，
   * 一个是「当时批成什么」，合成一个数组就分不清哪行还能操作了。
   */
  const [approvalHistory, setApprovalHistory] = useState<SessionApprovalHistoryRow[]>([]);
  /**
   * C6：把两处审批行投影成「能跳到哪里」的键集，供工具调用行按 `approvalId` 查表。
   * 只传键（不传整行）：工具调用行只需要判定「这张单在不在本会话视图里」。
   */
  const approvalPendingKeys = useMemo(
    () => approvals.map((row) => row.approvalKey),
    [approvals],
  );
  const approvalHistoryKeys = useMemo(
    () => approvalHistory.map((row) => row.approvalKey),
    [approvalHistory],
  );
  const [historyState, setHistoryState] = useState<ApprovalHistoryState>('loading');
  const [historyError, setHistoryError] = useState<string | null>(null);
  /** C14：产物由 SessionArtifactsSection 自取后回传，导出按钮据此写产物清单。 */
  const [artifacts, setArtifacts] = useState<EmployeeArtifactView[] | null>(null);
  /**
   * C3（Wave 32）：上下文折叠账本（会话面的只读小节）。
   * `unavailable` = 桥缺席（旧客户端/未接线）⇒ 不渲染；`error` = 读了但信封非法
   * ⇒ 一行可重试的提示。两者都**不得**渲染成「未折叠」。
   */
  const [folds, setFolds] = useState<ContextFoldLoadResult>({ kind: 'unavailable' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** R80-U3（D-6）：会话不可访问的终态（已删 / 无权 / 登录失效）；null = 无此事实。 */
  const [terminalKind, setTerminalKind] = useState<SessionTerminalKind | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [steerDraft, setSteerDraft] = useState('');
  /** C3：本会话是否从存储里恢复了草稿（一次性提示，可关；切会话重置）。 */
  const [draftRestored, setDraftRestored] = useState(false);
  const [draftRestoreDismissed, setDraftRestoreDismissed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [scopes, setScopes] = useState<Record<string, 'once' | 'session'>>({});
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
  /**
   * C3 草稿持久化：写入目标按「当前员工+会话」游标走，防抖窗口内切会话时先按旧游标
   * flush（切会话/关窗是最容易丢草稿的时机）。`pending` 里存的是最新一次输入值。
   */
  const draftStorage = useMemo<DraftStorageLike | null>(() => resolveDraftStorage(), []);
  const draftScopeRef = useRef<{ employeeId: string; sessionId: string }>({ employeeId, sessionId });
  const draftTimerRef = useRef<number | null>(null);
  const draftPendingRef = useRef<{ message: string | null; steer: string | null }>({
    message: null,
    steer: null,
  });

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const flushDraftWrites = useCallback((): void => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    const pending = draftPendingRef.current;
    const scope = draftScopeRef.current;
    draftPendingRef.current = { message: null, steer: null };
    for (const kind of ['message', 'steer'] as DraftKind[]) {
      const text = pending[kind];
      if (text === null) continue;
      // 非空 ⇒ 写；空 ⇒ 删键（「发送成功 / 显式清空后删键」与「空草稿不写键」同一入口）。
      persistDraft(scope.employeeId, scope.sessionId, text, { storage: draftStorage, kind });
    }
  }, [draftStorage]);

  /**
   * 输入防抖（`DRAFT_DEBOUNCE_MS`）：连续敲字只写一次；但**清空是立即删键**——
   * 「发送成功后草稿还在存储里躺着」正是这条切片要修的症状。
   */
  const queueDraftWrite = useCallback(
    (kind: DraftKind, text: string): void => {
      draftPendingRef.current[kind] = text;
      if (isDraftEmpty(text)) {
        flushDraftWrites();
        return;
      }
      if (draftTimerRef.current !== null) return;
      draftTimerRef.current = window.setTimeout(() => {
        draftTimerRef.current = null;
        flushDraftWrites();
      }, DRAFT_DEBOUNCE_MS);
    },
    [flushDraftWrites],
  );

  const handleDraftChange = useCallback(
    (value: string): void => {
      setDraft(value);
      queueDraftWrite('message', value);
    },
    [queueDraftWrite],
  );

  const handleSteerDraftChange = useCallback(
    (value: string): void => {
      setSteerDraft(value);
      queueDraftWrite('steer', value);
    },
    [queueDraftWrite],
  );

  // 切会话即更新游标：任何在途的缓存读取/回写都要先核对它。
  useEffect(() => { sessionRef.current = sessionId; }, [sessionId]);

  // 流式草稿（未落 step 的 token 累积）以尾部合成 assistant step 呈现。
  // Wave 57 DESKTOP-3：对实时流式正文应用 useSmoothStream 帧节拍平滑渲染，非流式/终态或 reduced-motion 下立即对齐。
  const rawStatus = stream.detail?.session.status ?? null;
  const rawTerminal = rawStatus !== null && isTerminalStatus(rawStatus);
  const smoothedStreaming = useSmoothStream(stream.streaming, {
    streaming: stream.streaming.length > 0 && !rawTerminal,
  });
  const detail = useMemo(
    () => withStreamingStep(
      smoothedStreaming === stream.streaming
        ? stream
        : { ...stream, streaming: smoothedStreaming },
    ),
    [stream, smoothedStreaming],
  );
  const status = detail?.session.status ?? null;
  const terminal = status !== null && isTerminalStatus(status);
  const cacheTexts = employeeSessionCacheTexts();

  // C1：detail 到达后按 focusSeq 定位滚动 + 短暂高亮（细节见独立 hook）。
  const { scrollRef, highlightSeq } = useEmployeeSessionFocus(focusSeq, detail);

  /**
   * C10：`pending` / `waiting_input` 会话的「为什么还没开始跑」成因行。
   *
   * 只在两种状态出海（运行中/终态不需要成因）；`QUEUE_FACTS_POLL_MS` 比 detail 的
   * 3s 轮询慢一档——队列变化的尺度是分钟，而一次 `/queue` 在服务端要读六个观测量。
   * 桥缺失/读数失败 ⇒ 由纯模块判成「未知」：**不**把读不到渲染成「正在排队」，
   * 也**不**渲染成「队列里没有它的任务」（两者都是假事实）。
   */
  const [queueFacts, setQueueFacts] = useState<EmployeeSessionQueueFacts | null>(null);
  const [queueProbeFailed, setQueueProbeFailed] = useState(false);
  useEffect(() => {
    if (terminalKind !== null || !active || status === null || !SESSION_QUEUE_STATUSES.includes(status)) {
      setQueueFacts(null);
      setQueueProbeFailed(false);
      return undefined;
    }
    let cancelled = false;
    const load = async (): Promise<void> => {
      const probe = await readEmployeeSessionQueue(sessionId);
      if (cancelled) return;
      setQueueFacts(probe.facts);
      setQueueProbeFailed(probe.failed);
    };
    void load();
    const timer = window.setInterval(() => void load(), QUEUE_FACTS_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active, sessionId, status, terminalKind]);
  const queueLine = deriveSessionQueueLine({
    status,
    facts: queueFacts,
    failed: queueProbeFailed,
  });

  /**
   * R68-C2（Wave 32）：自动续跑倒计时的秒针。
   *
   * 只在 `waitingKind === 'auto_resume'` 时走 1s tick，其余状态完全不动
   * （不新增 IPC、不依赖 detail 的轮询节奏——轮询间隔 3s 会让倒计时跳字）。
   * 到期那一刻**不**在这里吞掉文案：`resolveAutoResumeCountdown` 返回 null，
   * 渲染退化为「系统会自动重试」，下一帧服务端把 waitingFor 清掉后整行消失。
   */
  const autoResumeActive = detail?.session.waitingKind === 'auto_resume';
  const waitingNow = useWaitingClock(autoResumeActive);
  const waitingBanner = useMemo(
    () =>
      resolveWaitingBanner({
        waitingKind: detail?.session.waitingKind ?? null,
        waitingFor: detail?.session.waitingFor ?? null,
        resumeAt: detail?.session.resumeAt ?? null,
        autoResumeCount: detail?.session.autoResumeCount ?? null,
        now: waitingNow,
      }),
    [detail, waitingNow],
  );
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
      // R80-U3（D-6）：成功取到 detail ⇒ 之前判过的终态事实作废（如权限恢复）。
      setTerminalKind(null);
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
      const message = api.employeeErrorMessage(err);
      // R80-U3（D-6）：404 会话已删 / 403 权限撤销 / 401 登录失效 → 终态页。
      // 不再用旧缓存冒充正常（跳过 fillFromCache），也不再把错误降到一行提示。
      const kind = classifySessionTerminalFailure(message);
      if (kind) {
        setTerminalKind(kind);
        setError(null);
        setShowingCache(false);
        return;
      }
      setError(message);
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

  /**
   * C3：进入/切换会话时恢复草稿。
   *
   * SessionPane 在 EmployeeCenter 里按 `openSessionId` 重挂，所以「切会话」多数时候就是
   * 一次挂载；但员工/会话 id 变化同样走这里（防御性，保证不串号）。清理函数负责把
   * **上一个作用域**还没落盘（防抖窗口内的输入）写掉——那是最容易丢内容的一秒。
   */
  useEffect(() => {
    draftScopeRef.current = { employeeId, sessionId };
    const stored = readDraft(employeeId, sessionId, { storage: draftStorage, kind: 'message' });
    const storedSteer = readDraft(employeeId, sessionId, { storage: draftStorage, kind: 'steer' });
    draftPendingRef.current = { message: null, steer: null };
    setDraft(stored.text);
    setSteerDraft(storedSteer.text);
    setDraftRestored(stored.restored);
    setDraftRestoreDismissed(false);
    return () => {
      flushDraftWrites();
    };
  }, [employeeId, sessionId, draftStorage, flushDraftWrites]);

  // 首次/切换会话加载；非 active 不发请求。
  useEffect(() => {
    sessionRef.current = sessionId;
    statusRef.current = null;
    cacheSigRef.current = null;
    ackedReadSeqRef.current = null;
    applyStream(emptyEmployeeStreamState());
    setSse(initialStreamConnectionState());
    setApprovals([]);
    setScopes({});
    // 切会话：历史与产物都不许串号（产物回传值一并清空，由新会话重新加载）。
    setApprovalHistory([]);
    setHistoryState(active ? 'loading' : 'ready');
    setHistoryError(null);
    setArtifacts(null);
    setShowingCache(false);
    setTerminalKind(null);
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
        setSse(markStreamSynced);
      } else if (frame.kind === 'connection') {
        // C5：failures 计数语义不变（轮询兜底仍读它），另把 attempt/delayMs 一并记下。
        setSse((prev) => applyStreamConnectionFrame(prev, frame));
      } else if (frame.kind === 'lost') {
        // R79：服务端宣告流失去上游 ⇒ 立即降级到轮询兜底（不等失败计数爬坡）。
        setSse(markStreamInterrupted);
      } else if (frame.kind === 'error') {
        // R80-U3（D-6）：主进程终态流错误（401/403/404）与服务端鉴权复核的
        // error 帧都走这里 —— 分类成终态页，不在界面上留「还在跑」的假象。
        const kind = classifySessionTerminalFailure(frame.message);
        if (kind) setTerminalKind(kind);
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
  const streamEligible = shouldOpenSessionStream({ active, status, terminal, terminalKind });
  useEffect(() => {
    if (!streamEligible) return undefined;
    const subscription = subscribeEmployeeSessionStream(sessionId, {
      fromSeq: streamRef.current.lastSeq,
      onFrame: handleStreamFrame,
      onStartError: () => setSse(markStreamStartFailure),
    });
    return () => subscription.stop();
  }, [streamEligible, sessionId, handleStreamFrame, streamEpoch]);

  // 轮询兜底：未 synced，或 SSE 连续失败 3 次 → 恢复 3s 轮询。
  const pollFallback = shouldPollAfterStreamFailure(sse);
  useEffect(() => {
    if (terminalKind !== null) return undefined;
    if (!shouldPollDetail(active, status) || !pollFallback) return undefined;
    const timer = window.setInterval(() => {
      void refresh();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, status, refresh, pollFallback, terminalKind]);

  // R81-V1（D-8）：用户在会话里（active 且流已 synced）⇒ 尽力把读位点推进到 lastSeq。
  // 失败静默（不阻塞 UI）；相同值不重发（单调）；切会话重置（见上方 effect）。
  useEffect(() => {
    if (!active || !sse.live) return;
    const next = nextReadCursorAck(ackedReadSeqRef.current, stream.lastSeq);
    if (next === null) return;
    ackedReadSeqRef.current = next;
    void api
      .ackSessionReadCursor(sessionId, next)
      .then((res) => {
        if (!aliveRef.current || sessionRef.current !== sessionId) return;
        const cursor = res?.lastReadSeq ?? next;
        const current = streamRef.current;
        if (current.readCursor !== cursor) {
          const updated = { ...current, readCursor: cursor };
          streamRef.current = updated;
          setStream(updated);
        }
        onReadCursorAck?.(sessionId, cursor, res?.unread ?? null);
      })
      .catch(() => {
        // 已读确认尽力而为：失败不提示、不阻塞；下次 lastSeq 前进时会再试。
      });
  }, [active, sse.live, stream.lastSeq, sessionId, onReadCursorAck]);

  // C5：连接健康态 → 会话头那一行（`null` = 不占位）。
  const streamStatus = useMemo(() => streamConnectionStatus(sse), [sse]);
  /** R79：断流事实 → 一行可见状态（没有事实 ⇒ null，不占位）。 */
  const lostNotice = useMemo(() => streamLostNotice(stream), [stream]);

  /**
   * C3：读一次折叠账本。次要小节 ⇒ **永不抛出**，失败也只是这一块降级；
   * 非 active 时清成 `unavailable`（不因为看不见的面板去发请求）。
   */
  const reloadFolds = useCallback((): void => {
    if (!active) {
      setFolds({ kind: 'unavailable' });
      return;
    }
    void loadSessionContextFolds(sessionId).then((next) => {
      if (!aliveRef.current || sessionRef.current !== sessionId) return; // 切会话不串号
      setFolds(next);
    });
  }, [active, sessionId]);

  // 读时机：进/切会话，以及**状态变化**那一刻（终止时要补上成因归因与收敛标记）。
  useEffect(() => {
    reloadFolds();
  }, [reloadFolds, status]);

  // ── C4 会话内查找 ──────────────────────────────────────────────────────
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findCursor, setFindCursor] = useState(0);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  /** 会话面根节点：判断「按键是否发生在会话面内」（焦点在别的浮层里时不去抢键）。 */
  const paneRootRef = useRef<HTMLDivElement | null>(null);
  const findResult = useMemo(() => findInSession(detail, findQuery), [detail, findQuery]);
  const findCount = findResult.hits.length;
  const findIndex = findCount === 0 ? -1 : Math.min(Math.max(findCursor, 0), findCount - 1);
  const findHit: SessionFindHit | null = findIndex >= 0 ? findResult.hits[findIndex] ?? null : null;
  const findHitSeqs = useMemo(
    () =>
      findResult.hits
        .filter((hit) => hit.kind === 'step' && hit.seq !== null)
        .map((hit) => hit.seq as number),
    [findResult],
  );
  const findFocusSeq = findOpen && findHit && findHit.kind === 'step' ? findHit.seq : null;
  const findToolCallId = findOpen && findHit && findHit.kind === 'toolCall' ? findHit.toolCallId : null;

  /**
   * Ctrl/Cmd+F 只在本会话面可见（`active`）时生效，并且 **preventDefault** 掉浏览器
   * 默认的全局查找（会话内的命中高亮/上下条比浏览器查找条有用得多）。Esc 关闭。
   * 注：窗口级监听器，焦点在别处（消息区、审批输入框）按 Ctrl+F 同样可靠；
   * 抽屉打开时按 Esc 会不会同时关抽屉取决于各监听器的注册顺序（见回报的未验证边界）。
   */
  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      // 焦点在**别的**浮层（跨会话搜索抽屉 / 产物预览对话框）里时不抢 Ctrl+F 与 Esc：
      // 那是它们的地盘。焦点在会话面内、或压根没有焦点（body）时才接管。
      const target = event.target as Node | null;
      const insidePane =
        target !== null && paneRootRef.current !== null && paneRootRef.current.contains(target);
      const outsideModal =
        !insidePane &&
        target !== null &&
        typeof document !== 'undefined' &&
        target !== document.body &&
        target !== document.documentElement;
      if (outsideModal) return;
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setFindOpen(true);
        return;
      }
      if (event.key === 'Escape' && findOpen) {
        event.preventDefault();
        setFindOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, findOpen]);

  // 打开（含再次 Ctrl+F）即聚焦输入框并全选：连按两次是「重新输入查询」的常见手势。
  useEffect(() => {
    if (!findOpen) return;
    findInputRef.current?.focus();
    findInputRef.current?.select?.();
  }, [findOpen]);

  /**
   * 当前命中滚到可视区。窗口化会把不在自然窗口里的行**钉**进 DOM（SessionMessageList
   * 收到的 focusSeq 就是这个命中的 seq），所以这里等渲染完再找目标；同一命中不重复
   * 抢滚动（轮询/SSE 刷新 detail 时不能把用户拽回命中点）。工具调用命中滚到折叠区。
   */
  const findScrolledKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!findOpen || !findHit) {
      findScrolledKeyRef.current = null;
      return;
    }
    const root = scrollRef.current;
    if (!root) return;
    if (findScrolledKeyRef.current === findHit.key) return;
    const target = root.querySelector<HTMLElement>(
      findHit.kind === 'step' && findHit.seq !== null
        ? `[data-step-seq="${findHit.seq}"]`
        : '[data-find-toolcalls]',
    );
    if (!target) return; // 目标还没进 DOM（下一次渲染再试），不假装滚过
    findScrolledKeyRef.current = findHit.key;
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({
        block: 'center',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }
  }, [findOpen, findHit, detail, scrollRef]);

  const stepFind = (direction: 1 | -1): void => {
    if (findCount === 0) return;
    setFindCursor(direction > 0 ? nextHit(findIndex, findCount) : prevHit(findIndex, findCount));
  };

  const closeFind = (): void => {
    findScrolledKeyRef.current = null;
    setFindOpen(false);
  };

  const changeFindQuery = (value: string): void => {
    setFindQuery(value);
    setFindCursor(0);
    findScrolledKeyRef.current = null;
  };

  const run = async (key: string, action: () => Promise<void>): Promise<boolean> => {
    if (busy) return false;
    setBusy(key);
    setError(null);
    try {
      await action();
      await refresh();
      return true;
    } catch (err) {
      const message = api.employeeErrorMessage(err);
      if (aliveRef.current) setError(message);
      // R80-U3（D-7）：裁决被判「已失效」（已被处置 / 不存在）→ 立刻重拉审批真值
      // 对齐（该条随服务端列表消失），不把它留在可反复重试的错误态里。
      if (classifyNeedsYouDecideFailure(message) === 'stale') void refresh();
      return false;
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  // R80-U3（D-6）：会话不可访问 ⇒ 整面终态页（不展示旧缓存/旧消息冒充正常）。
  if (terminalKind !== null) {
    return (
      <div ref={paneRootRef} className="flex min-h-0 flex-1 flex-col" data-testid="employee-session-pane">
        <SessionTerminalNotice
          kind={terminalKind}
          onBackToList={onBackToList}
          onRelogin={() => requestTabSwitch('console')}
        />
      </div>
    );
  }

  return (
    <div ref={paneRootRef} className="flex min-h-0 flex-1 flex-col" data-testid="employee-session-pane">
      <div
        className={`flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border-subtle px-4 ${
          hideTitle ? 'min-h-8 py-1 bg-panel/60' : 'py-2'
        }`}
      >
        {!hideTitle ? (
          <span className="min-w-0 flex-1 truncate text-ui-sm font-medium text-fg-primary">
            {detail?.session.title ?? tEmployee('employee.center.untitled')}
          </span>
        ) : null}
        {status ? <Badge tone={statusTone(status)}>{sessionStatusText(status)}</Badge> : null}
        {hideTitle ? <span className="flex-1" aria-hidden="true" /> : null}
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

      {/* C5：SSE 连接状态（健康/首连时不占位；恢复后自己消失）。 */}
      <SessionStreamStatus status={streamStatus} />

      {/* R79：断流/恢复提示（服务端 lost 帧与 synced.lostReason 的唯一可见面）。 */}
      <SessionStreamLostNotice
        notice={lostNotice}
        onRetry={() => {
          setSse(initialStreamConnectionState());
          setStreamEpoch((n) => n + 1);
          void refresh();
        }}
      />

      {/* C10：队列成因行（只说「为什么还没开始跑」，读到不知道就写不知道）。 */}
      {queueLine ? (
        <div
          role="status"
          aria-live="polite"
          aria-label={tSessionQueue('employee.queue.ariaLabel')}
          data-testid="employee-session-queue-line"
          data-state={queueLine.state}
          className="flex shrink-0 items-center gap-2 border-b border-border-subtle/70 px-4 py-1 text-ui-xs text-fg-secondary"
        >
          <Badge tone={queueLine.tone}>{tSessionQueue('employee.queue.badge')}</Badge>
          <span className="min-w-0 flex-1 truncate">{tSessionQueue(queueLine.textKey)}</span>
        </div>
      ) : null}

      {/* C4：会话内查找条（Ctrl/Cmd+F 打开，Esc 关闭）。 */}
      {findOpen ? (
        <SessionFindBar
          query={findQuery}
          result={findResult}
          current={findIndex}
          inputRef={findInputRef}
          onQueryChange={changeFindQuery}
          onStep={stepFind}
          onClose={closeFind}
        />
      ) : null}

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

        {/*
          R68-C2（Wave 32）：等待原因不再原样打印机器码。
          `waitingKind` 由中台派生（本文件**不**解析前缀）：approval ⇒ 「在等你批准」、
          auto_resume ⇒ 倒计时/静态「系统会自动重试」、其余 ⇒ 如实显示原始串。
          `waitingBanner` 为 null（没有任何等待）时整行不渲染，不留空行。
        */}
        {waitingBanner ? (
          <p
            data-testid="employee-session-waiting"
            data-waiting-banner={waitingBanner.key}
            className={
              waitingBanner.tone === 'warning'
                ? 'text-ui-xs text-warning'
                : 'text-ui-xs text-fg-secondary'
            }
          >
            {tEmployee(waitingBanner.key, ...waitingBanner.args)}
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
          highlightSeq={highlightSeq} scrollRef={scrollRef} sessionKey={sessionId}
          // C4：命中的行弱高亮、当前命中强高亮；当前命中的 seq 顶替 focusSeq，
          // 借用窗口化「钉进 DOM + 滚到中央」的既有能力（不另造一套滚动逻辑）。
          findHitSeqs={findOpen ? findHitSeqs : null}
          findCurrentSeq={findFocusSeq}
          findCurrentToolCallId={findToolCallId}
          focusSeq={findFocusSeq ?? focusSeq ?? null}
          approvalPendingKeys={approvalPendingKeys}
          approvalHistoryKeys={approvalHistoryKeys}
        />
        {/* C3：上下文折叠只读小节（未折叠 / 读不到时**不占位**，读失败才显式提示）。 */}
        <SessionContextFoldSection state={folds} onRetry={reloadFolds} />
        <details
          className="mx-auto w-full max-w-3xl rounded-lg border border-border-subtle bg-subtle/30 px-3 py-2 text-ui-xs text-fg-secondary open:space-y-2"
          open={artifacts === null || artifacts.length > 0}
        >
          <summary className="cursor-pointer font-medium">
            {tEmployee('employee.session.resources')}
            {artifacts?.length ? <span className="ml-1 tabular-nums">{artifacts.length}</span> : null}
          </summary>
          <SessionArtifactsSection
            sessionId={sessionId}
            active={active}
            onArtifactsLoaded={setArtifacts}
          />
          <EmployeeLocalFileAsk sessionId={sessionId} active={active} />
          <EmployeeLocalDirectoryAsk sessionId={sessionId} active={active} />
        </details>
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
          scopes={scopes}
          onScopesChange={setScopes}
          denyReasons={denyReasons}
          onDenyReasonsChange={setDenyReasons}
          phrases={phrases}
          onPhrasesChange={setPhrases}
          run={run}
        />

        {/* C9：已决审批只读历史（写入口仍在上面「待审批」区块，这里没有按钮）。 */}
        {historyState !== 'ready' || approvalHistory.length > 0 ? (
          <SessionApprovalHistory
            rows={approvalHistory}
            state={historyState}
            error={historyError}
            onRetry={() => void refresh()}
          />
        ) : null}
      </div>

      {/* C3：恢复提示（一次性、可关；草稿发出去/被清空后自然消失）。 */}
      {draftRestored && !draftRestoreDismissed && !isDraftEmpty(draft) ? (
        <DraftRestoreNotice onDismiss={() => setDraftRestoreDismissed(true)} />
      ) : null}

      <SessionComposer
        sessionId={sessionId}
        employeeId={employeeId}
        employeeName={employeeName}
        terminal={terminal}
        busy={busy}
        draft={draft}
        onDraftChange={handleDraftChange}
        steerDraft={steerDraft}
        onSteerDraftChange={handleSteerDraftChange}
        run={run}
        sendDirect={sendDirect}
        artifacts={artifacts}
        steps={detail?.steps ?? []}
      />
    </div>
  );
}
