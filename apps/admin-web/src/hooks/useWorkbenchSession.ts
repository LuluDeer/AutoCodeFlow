/** ALLOW: DIAGWB 会话装载：分页续拉、筛选态续载与去重逻辑集中在同一数据流 hook，主函数 306 行；保持单一数据源避免竞态，拆分另立任务。 */
/**
 * Workbench session orchestration: creation, live SSE timeline, error/recovery,
 * and refresh restoration.
 *
 * Recovery source priority: URL query `session` > localStorage; when both are
 * missing the user picks from "my sessions" (GET /workbench/sessions).
 *
 * Live updates use SSE (`createSseClient` + short-lived ticket) with dynamic
 * `fromSeq` resume. REST polling is a fallback that starts ONLY when the stream
 * reports a reconnect/error state, and stops again once the stream is live.
 * Every effect owns its client and aborts it on cleanup, so switching sessions
 * can never leave two streams behind.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as workbenchApiModule from '../api/workbench';
import type { CommitResult, WorkbenchApprovalScope } from '../api/workbench';
import type { WorkbenchSessionView } from '../components/workbench/WorkbenchSessionPanel';
import { hasUnreadBeyondCursor, type WorkbenchStreamStatus } from '../pages/workbench/stream';
import { useWorkbenchLiveSession } from './workbench/useWorkbenchLiveSession';
import { useDetailErrorState } from './workbench/detail-error';
import { stripActorPrefix } from '../pages/workbench/format';
import type {
  WorkbenchApprovalDecision,
  WorkbenchContextUsage,
  WorkbenchCreateChatInput,
  WorkbenchMessageMode,
  WorkbenchSessionDetail,
  WorkbenchSessionListItem,
} from '../pages/workbench/types-public';

/** Namespace lookups tolerate partial mocks: a missing export is undefined, never a throw. */
type WorkbenchApiModule = typeof workbenchApiModule;
function pickApi<K extends keyof WorkbenchApiModule>(key: K): WorkbenchApiModule[K] | undefined {
  return Object.prototype.hasOwnProperty.call(workbenchApiModule, key)
    ? workbenchApiModule[key]
    : undefined;
}
const createWorkbenchSession = pickApi('createWorkbenchSession');
const getWorkbenchSession = pickApi('getWorkbenchSession');
const listWorkbenchSessions = pickApi('listWorkbenchSessions');
const createWorkbenchChatSession = pickApi('createWorkbenchChatSession');
const postWorkbenchMessage = pickApi('postWorkbenchMessage');
const cancelWorkbenchSession = pickApi('cancelWorkbenchSession');
const decideWorkbenchApproval = pickApi('decideWorkbenchApproval');

const SESSION_QUERY_KEY = 'session';
const SESSION_QUERY_ALIAS_KEY = 'sessionId';
const LAUNCH_STARTER_QUERY_KEYS = ['starter', 'prompt'] as const;
const SESSION_STORAGE_KEY = 'workbench.sessionId';
const ANCHOR_STORAGE_KEY = 'workbench.anchor';
const COMMIT_STORAGE_KEY = 'workbench.commitResult';
const SESSION_PAGE_SIZE = 50;

export interface WorkbenchAnchor {
  sopId: string;
  goal: string;
  expectedCardHash: string;
}

type SessionListState = 'idle' | 'loading' | 'ready' | 'error';

export interface UseWorkbenchSessionResult {
  sessionId: string | null;
  session: WorkbenchSessionView | null;
  detail: WorkbenchSessionDetail | null;
  /** 首屏详情请求失败（R10-02）；null 表示无错误。 */
  detailError: unknown | null;
  /** 用户点「重试」后的 loading 反馈。 */
  detailRetrying: boolean;
  retryDetail: () => void;
  streamStatus: WorkbenchStreamStatus;
  /** R79：上次断流原因（synced.lostReason 透出）；普通重连/终态为 null。 */
  reconnectReason: string | null;
  /** R79：当前 viewer 的会话级读位点；null = 未知（不得当 0）。 */
  readCursor: number | null;
  /** R79：读位点之后是否还有事件；null = 未知（沿用旧行为，不显示未读）。 */
  hasUnread: boolean | null;
  /** R82-X4：最近一次成功同步时刻（ms epoch：synced 帧 / 流建立 / durable 事件）；null = 未知。 */
  lastSyncedAt: number | null;
  historyTruncated: boolean;
  error: string | null;
  actionError: string | null;
  starting: boolean;
  startingChat: boolean;
  sessions: WorkbenchSessionListItem[];
  sessionsState: SessionListState;
  sessionsError: string | null;
  sessionsTotal: number;
  hasMoreSessions: boolean;
  loadingMoreSessions: boolean;
  loadMoreSessions: () => void;
  start: () => Promise<void>;
  /** 聊天建会话：成功返回 true，被并发挡下 / 接口失败 / 回执非法返回 false。 */
  startChat: (input: WorkbenchCreateChatInput) => Promise<boolean>;
  /** 会话内追加消息：成功返回 true，无会话上下文 / 终态拒绝 / 接口失败返回 false。 */
  sendMessage: (content: string, mode?: WorkbenchMessageMode) => Promise<boolean>;
  cancel: () => Promise<void>;
  decideApproval: (
    approvalKey: string,
    decision: WorkbenchApprovalDecision,
    options?: { note?: string; scope?: WorkbenchApprovalScope },
  ) => Promise<boolean | void>;
  restore: (id: string) => void;
  reloadSessions: () => void;
  reset: () => void;
}

function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
}

function readStorage(key: string): string | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private mode / quota exhaustion: URL query is still the primary path.
  }
}

function removeStorage(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Same as above.
  }
}

function hasLaunchStarterParam(params: URLSearchParams): boolean {
  return LAUNCH_STARTER_QUERY_KEYS.some((key) => Boolean(params.get(key)?.trim()));
}

export function readSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const fromSession = url.searchParams.get(SESSION_QUERY_KEY)?.trim();
    if (isSessionId(fromSession)) return fromSession;
    const fromAlias = url.searchParams.get(SESSION_QUERY_ALIAS_KEY)?.trim();
    if (isSessionId(fromAlias)) return fromAlias;
    // 无显式会话深链但携带 starter/prompt 启动参数时，不回落旧 localStorage 会话。
    if (hasLaunchStarterParam(url.searchParams)) return null;
  } catch {
    // Malformed URL: fall through to localStorage.
  }
  const stored = readStorage(SESSION_STORAGE_KEY);
  return isSessionId(stored) ? stored : null;
}

export function persistSessionId(id: string): void {
  if (!isSessionId(id) || typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    url.searchParams.set(SESSION_QUERY_KEY, id);
    url.searchParams.delete(SESSION_QUERY_ALIAS_KEY);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // History API unavailable: localStorage fallback still applies.
  }
  writeStorage(SESSION_STORAGE_KEY, id);
}

export function clearSessionId(): void {
  if (typeof window !== 'undefined') {
    try {
      const url = new URL(window.location.href);
      const hadSession = url.searchParams.has(SESSION_QUERY_KEY);
      const hadAlias = url.searchParams.has(SESSION_QUERY_ALIAS_KEY);
      if (hadSession || hadAlias) {
        url.searchParams.delete(SESSION_QUERY_KEY);
        url.searchParams.delete(SESSION_QUERY_ALIAS_KEY);
        window.history.replaceState(
          window.history.state,
          '',
          `${url.pathname}${url.search}${url.hash}`,
        );
      }
    } catch {
      // Same as above.
    }
  }
  removeStorage(SESSION_STORAGE_KEY);
}

export function readWorkbenchAnchor(): WorkbenchAnchor | null {
  const raw = readStorage(ANCHOR_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<WorkbenchAnchor> | null;
    if (!parsed) return null;
    if (
      typeof parsed.sopId !== 'string'
      || typeof parsed.goal !== 'string'
      || typeof parsed.expectedCardHash !== 'string'
      || !parsed.sopId || !parsed.goal || !parsed.expectedCardHash
    ) return null;
    return {
      sopId: parsed.sopId,
      goal: parsed.goal,
      expectedCardHash: parsed.expectedCardHash,
    };
  } catch {
    return null;
  }
}

export function persistWorkbenchAnchor(anchor: WorkbenchAnchor): void {
  writeStorage(ANCHOR_STORAGE_KEY, JSON.stringify(anchor));
}

export function clearWorkbenchAnchor(): void {
  removeStorage(ANCHOR_STORAGE_KEY);
}

export function readWorkbenchCommit(): CommitResult | null {
  const raw = readStorage(COMMIT_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CommitResult> | null;
    if (!parsed || typeof parsed.sopId !== 'string' || typeof parsed.slug !== 'string') return null;
    const status = parsed.approvalStatus;
    if (status !== 'submitted' && status !== 'failed' && status !== 'not_requested') return null;
    return {
      sopId: parsed.sopId,
      slug: parsed.slug,
      status: 'draft',
      approvalStatus: status,
      ...(typeof parsed.policyGeneration === 'string' ? { policyGeneration: parsed.policyGeneration } : {}),
      ...(typeof parsed.approvalKey === 'string' ? { approvalKey: parsed.approvalKey } : {}),
    };
  } catch {
    return null;
  }
}

export function persistWorkbenchCommit(result: CommitResult): void {
  writeStorage(COMMIT_STORAGE_KEY, JSON.stringify({
    sopId: result.sopId,
    slug: result.slug,
    status: 'draft',
    approvalStatus: result.approvalStatus,
    ...(result.policyGeneration ? { policyGeneration: result.policyGeneration } : {}),
    ...(result.approvalKey ? { approvalKey: result.approvalKey } : {}),
  }));
}

export function clearWorkbenchCommit(): void {
  removeStorage(COMMIT_STORAGE_KEY);
}

function asIso(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  return null;
}

export type SessionSnapshot = Awaited<ReturnType<NonNullable<typeof getWorkbenchSession>>>;

/** 用量形状归一：有限非负数保留，其余（缺失/NaN/负数/非数字）一律 null，六个键不丢。 */
function normalizeUsage(value: unknown): WorkbenchContextUsage | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const count = (key: keyof WorkbenchContextUsage): number | null => {
    const n = raw[key];
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
  };
  return {
    total: count('total'),
    window: count('window'),
    cache: count('cache'),
    input: count('input'),
    output: count('output'),
    reasoning: count('reasoning'),
  };
}

export function normalizeDetail(sessionId: string, raw: SessionSnapshot): WorkbenchSessionDetail {
  return {
    sessionId,
    title: raw.title ?? null,
    kind: raw.kind ?? 'chat',
    status: raw.status ?? 'pending',
    createdBy: raw.createdBy ?? null,
    conclusion: raw.conclusion,
    errorMessage: raw.errorMessage ?? null,
    waitingFor: raw.waitingFor ?? null,
    createdAt: asIso(raw.createdAt),
    updatedAt: asIso(raw.updatedAt),
    stepCount: raw.stepCount,
    steps: (raw.steps ?? []).map((s) => ({
      seq: s.seq,
      role: s.role,
      content: s.content == null ? null : stripActorPrefix(s.role, s.content),
      contentPreview: s.contentPreview == null ? null : stripActorPrefix(s.role, s.contentPreview),
      createdAt: asIso(s.createdAt),
    })),
    toolCallCount: raw.toolCallCount,
    toolCalls: (raw.toolCalls ?? []).map((c) => {
      // Generated schema does not declare `id` yet, but the API may send one.
      const call = c as typeof c & {
        id?: string;
        callId?: string | null;
        approvalId?: string | null;
      };
      return {
        id: call.id,
        callId: call.callId ?? null,
        approvalId: call.approvalId ?? null,
        toolName: call.toolName,
        status: call.status,
        argsPreview: call.argsPreview ?? null,
        outputPreview: call.outputPreview ?? null,
        errorSummary: call.errorSummary ?? null,
        createdAt: asIso(call.createdAt),
        stateChangedAt: asIso(call.stateChangedAt),
      };
    }),
    approvals: (raw as { approvals?: Record<string, number> }).approvals ?? {},
    approvalItems: (raw.approvalItems ?? []).map((a) => {
      const item = a as typeof a & {
        preview?: string | null;
        callId?: string | null;
        decidedAt?: unknown;
        sessionGrantEligible?: boolean;
      };
      return {
        approvalKey: item.approvalKey,
        toolName: item.toolName,
        status: item.status,
        reason: item.reason ?? null,
        argsDigest: item.argsDigest ?? null,
        preview: item.preview ?? null,
        callId: item.callId ?? null,
        decidedBy: item.decidedBy ?? null,
        decidedAt: asIso(item.decidedAt),
        createdAt: asIso(item.createdAt),
        canDecide: item.canDecide ?? false,
        canWithdraw: item.canWithdraw ?? false,
        reviewUrl: item.reviewUrl ?? null,
        ...(typeof item.sessionGrantEligible === 'boolean'
          ? { sessionGrantEligible: item.sessionGrantEligible }
          : {}),
      };
    }),
    artifacts: (raw.artifacts ?? []).map((a) => ({
      id: a.id,
      name: a.name,
      size: a.size,
      createdAt: asIso(a.createdAt),
      downloadUrl: a.downloadUrl ?? null,
      previewUrl: a.previewUrl ?? null,
    })),
    // R31：契约已声明 usage；不重建对象就会把它丢掉，且必须把非数字值归一为 null。
    usage: normalizeUsage(raw.usage),
  };
}

/** Keep the legacy session panel fed from the same live snapshot. */
function projectToView(detail: WorkbenchSessionDetail): WorkbenchSessionView {
  return {
    sessionId: detail.sessionId,
    kind: detail.kind,
    status: detail.status,
    stepCount: detail.stepCount ?? detail.steps.length,
    steps: detail.steps.map((s) => ({
      seq: s.seq,
      role: s.role,
      contentPreview: s.content ?? s.contentPreview ?? null,
      createdAt: s.createdAt,
    })),
    toolCallCount: detail.toolCallCount ?? detail.toolCalls.length,
    toolCalls: detail.toolCalls.map((c) => ({
      toolName: c.toolName,
      status: c.status,
      errorSummary: c.errorSummary,
      createdAt: c.createdAt,
    })),
    approvals: detail.approvals ?? {},
    approvalItems: detail.approvalItems.map((a) => ({
      approvalKey: a.approvalKey,
      toolName: a.toolName,
      status: a.status,
      reason: a.reason,
      decidedBy: a.decidedBy,
      createdAt: a.createdAt,
      reviewUrl: a.reviewUrl,
    })),
    artifacts: detail.artifacts.map((a) => ({
      id: a.id,
      name: a.name,
      size: a.size,
      createdAt: a.createdAt,
      downloadUrl: a.downloadUrl,
    })),
  };
}

function errorCode(err: unknown): number | undefined {
  const obj = err as { __status?: number; status?: number; response?: { status?: number } } | null;
  return obj?.__status ?? obj?.status ?? obj?.response?.status;
}

export function mergeSessionPage(current: WorkbenchSessionListItem[], incoming: WorkbenchSessionListItem[]) {
  const indexById = new Map(current.map((item, index) => [item.sessionId, index]));
  const merged = [...current];
  for (const item of incoming) {
    const existingIndex = indexById.get(item.sessionId);
    if (existingIndex === undefined) {
      indexById.set(item.sessionId, merged.length);
      merged.push(item);
      continue;
    }
    // 同 id 以首项（已展示顺序/标题）为准，但新字段 kind/updatedAt 用后到项的非空值，
    // 否则续页重复行带来的最新分类/更新时间会被直接丢掉。
    const existing = merged[existingIndex];
    const kind = item.kind ?? existing.kind;
    const updatedAt = item.updatedAt ?? existing.updatedAt;
    if (kind !== existing.kind || updatedAt !== existing.updatedAt) {
      merged[existingIndex] = { ...existing, kind, updatedAt };
    }
  }
  return merged;
}

/**
 * @param getAnchor Returns the (sopId, goal, cardHash) needed by the legacy
 * draft-session flow; null when no draft anchor exists.
 */
export function useWorkbenchSession(
  getAnchor: () => WorkbenchAnchor | null,
): UseWorkbenchSessionResult {
  const { t } = useTranslation();
  const [sessionId, setSessionId] = useState<string | null>(() => readSessionId());
  const detailUi = useDetailErrorState(sessionId);
  const { setDetailError, setDetailRetrying, clearDetailError } = detailUi;
  const [detail, setDetailState] = useState<WorkbenchSessionDetail | null>(null);
  const [session, setSession] = useState<WorkbenchSessionView | null>(null);
  const [streamStatus, setStreamStatus] = useState<WorkbenchStreamStatus>('connecting');
  const [reconnectReason, setReconnectReason] = useState<string | null>(null);
  const [readCursor, setReadCursor] = useState<number | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [historyTruncated, setHistoryTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startingChat, setStartingChat] = useState(false);
  const [sessions, setSessions] = useState<WorkbenchSessionListItem[]>([]);
  const [sessionsState, setSessionsState] = useState<SessionListState>('idle');
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsTotal, setSessionsTotal] = useState(0);
  const [hasMoreSessions, setHasMoreSessions] = useState(false);
  const [loadingMoreSessions, setLoadingMoreSessions] = useState(false);
  const sessionsRef = useRef<WorkbenchSessionListItem[]>([]);
  const pageRef = useRef(1);
  const totalRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const startingRef = useRef(false);
  const mountedRef = useRef(true);
  const sessionListRequestRef = useRef(0);
  const loadMoreRequestRef = useRef(0);
  const detailRef = useRef<WorkbenchSessionDetail | null>(null);
  const detailGenerationRef = useRef(0);
  const lastSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // R79：会话切换必须丢弃上一会话的读游标/断流原因，否则新会话会继承旧提示。
  useEffect(() => {
    setReadCursor(null);
    setReconnectReason(null);
    setLastSyncedAt(null);
  }, [sessionId]);

  const setDetail = useCallback((next: WorkbenchSessionDetail | null) => {
    // A → B → A 仍是两次打开，同一会话的流式更新则保留当前请求。
    if (detailRef.current?.sessionId !== next?.sessionId) detailGenerationRef.current += 1;
    detailRef.current = next;
    setDetailState(next);
    setSession(next ? projectToView(next) : null);
  }, []);

  const commitSessions = useCallback((next: WorkbenchSessionListItem[]) => {
    sessionsRef.current = next;
    setSessions(next);
  }, []);

  const reloadSessions = useCallback(() => {
    if (typeof listWorkbenchSessions !== 'function') return;
    let alive = true;
    const requestId = ++sessionListRequestRef.current;
    loadMoreRequestRef.current += 1;
    pageRef.current = 1;
    totalRef.current = 0;
    loadingMoreRef.current = false;
    setLoadingMoreSessions(false);
    setSessionsState('loading');
    setSessionsError(null);
    setSessionsTotal(0);
    setHasMoreSessions(false);
    commitSessions([]);
    void (async () => {
      try {
        const list = await listWorkbenchSessions({ page: 1, pageSize: SESSION_PAGE_SIZE });
        if (!alive || !mountedRef.current || requestId !== sessionListRequestRef.current) return;
        const items = mergeSessionPage([], list.items as WorkbenchSessionListItem[]);
        const total = typeof list.total === 'number' ? list.total : items.length;
        totalRef.current = total;
        commitSessions(items);
        setSessionsTotal(total);
        setHasMoreSessions(items.length < total);
        setSessionsState('ready');
      } catch {
        if (!alive || !mountedRef.current || requestId !== sessionListRequestRef.current) return;
        commitSessions([]);
        setSessionsState('error');
        setSessionsError(t('workbench.session.listLoadFail'));
      }
    })();
    return () => { alive = false; };
  }, [commitSessions, t]);

  const loadMoreSessions = useCallback(() => {
    if (typeof listWorkbenchSessions !== 'function') return;
    if (loadingMoreRef.current || sessionsRef.current.length >= totalRef.current) return;
    const nextPage = pageRef.current + 1;
    const requestId = ++loadMoreRequestRef.current;
    loadingMoreRef.current = true;
    setLoadingMoreSessions(true);
    setSessionsError(null);
    void (async () => {
      try {
        const list = await listWorkbenchSessions({ page: nextPage, pageSize: SESSION_PAGE_SIZE });
        if (!mountedRef.current || requestId !== loadMoreRequestRef.current) return;
        const previous = sessionsRef.current;
        const merged = mergeSessionPage(previous, list.items as WorkbenchSessionListItem[]);
        const total = typeof list.total === 'number' ? list.total : merged.length;
        totalRef.current = total;
        setSessionsTotal(total);
        setHasMoreSessions(merged.length < total);
        // 空页或重复页不能跳过，否则搜索会一直续拉，手工重试也会漏掉当前页。
        if (merged.length === previous.length && merged.length < total) {
          setSessionsError(t('diagwb.session.loadMoreFail'));
          return;
        }
        pageRef.current = nextPage;
        commitSessions(merged);
        setSessionsState('ready');
      } catch {
        if (!mountedRef.current || requestId !== loadMoreRequestRef.current) return;
        setSessionsError(t('diagwb.session.loadMoreFail'));
      } finally {
        if (mountedRef.current && requestId === loadMoreRequestRef.current) {
          loadingMoreRef.current = false;
          setLoadingMoreSessions(false);
        }
      }
    })();
  }, [commitSessions, t]);

  useEffect(() => {
    const stop = reloadSessions();
    return stop;
  }, [reloadSessions]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => setSessionId(readSessionId());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // SSE primary + polling fallback owned by a dedicated collaborator hook.
  const fetchDetail = useCallback(async (id: string): Promise<WorkbenchSessionDetail | null> => {
    if (typeof getWorkbenchSession !== 'function') return null;
    return normalizeDetail(id, await getWorkbenchSession(id));
  }, []);

  const onUnauthorized = useCallback(() => {
    clearSessionId();
    setDetail(null);
    setSessionId(null);
    setError(t('workbench.session.createFail.notFound'));
  }, [setDetail, t]);

  const liveSession = useWorkbenchLiveSession({
    sessionId,
    detailRef,
    lastSeqRef,
    setDetail,
    setStreamStatus,
    setHistoryTruncated,
    fetchDetail,
    onUnauthorized,
    onDetailError: setDetailError,
    onDetailReady: clearDetailError,
    onDetailRetrying: setDetailRetrying,
    onReconnectReason: setReconnectReason,
    onReadCursor: setReadCursor,
    onSynced: setLastSyncedAt,
  });

  const errorText = useCallback((err: unknown): string => {
    const code = errorCode(err);
    if (code === 403) return t('workbench.session.createFail.forbidden');
    if (code === 400) return t('workbench.session.createFail.notDraft');
    if (code === 404) return t('workbench.session.createFail.notFound');
    if (code === 503) return t('workbench.session.createFail.unavailable');
    return t('workbench.session.createFailed', { reason: t('common.operateFailed') });
  }, [t]);

  const actionErrorText = useCallback((err: unknown): string => {
    const code = errorCode(err);
    if (code === 403) return t('workbench.action.forbidden');
    if (code === 404) return t('workbench.session.createFail.notFound');
    return t('workbench.action.failed');
  }, [t]);

  /** controller 以 ok:false 拒绝终态会话追加消息（不抛错）——必须显式报错。 */
  const isTerminalRejection = (result: unknown): boolean => {
    if (!result || typeof result !== 'object') return false;
    const obj = result as { ok?: unknown; action?: unknown; reason?: unknown; status?: unknown };
    if (obj.ok !== false) return false;
    if (obj.action === 'rejected_terminal' || obj.reason === 'rejected_terminal') return true;
    const reason = typeof obj.reason === 'string' ? obj.reason.toLowerCase() : '';
    return reason.includes('terminal') || reason.includes('closed');
  };

  const start = useCallback(async () => {
    const anchor = getAnchor();
    if (!anchor || startingRef.current || typeof createWorkbenchSession !== 'function') return;
    startingRef.current = true;
    setStarting(true);
    setError(null);
    try {
      const created = await createWorkbenchSession(anchor);
      if (!isSessionId(created.sessionId)) throw new Error('invalid session id');
      persistSessionId(created.sessionId);
      persistWorkbenchAnchor(anchor);
      setSessionId(created.sessionId);
      reloadSessions();
    } catch (err: unknown) {
      setError(errorText(err));
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }, [getAnchor, errorText, reloadSessions]);

  const startChat = useCallback(async (input: WorkbenchCreateChatInput): Promise<boolean> => {
    if (startingRef.current || typeof createWorkbenchChatSession !== 'function') return false;
    startingRef.current = true;
    setStartingChat(true);
    setActionError(null);
    try {
      const created = await createWorkbenchChatSession(input);
      if (!isSessionId(created.sessionId)) throw new Error('invalid session id');
      persistSessionId(created.sessionId);
      setSessionId(created.sessionId);
      reloadSessions();
      return true;
    } catch (err: unknown) {
      setActionError(actionErrorText(err));
      return false;
    } finally {
      startingRef.current = false;
      setStartingChat(false);
    }
  }, [actionErrorText, reloadSessions]);

  const refreshActive = useCallback(async () => {
    const activeId = detailRef.current?.sessionId;
    if (!activeId || typeof getWorkbenchSession !== 'function') return;
    const generation = detailGenerationRef.current;
    try {
      const raw = await getWorkbenchSession(activeId);
      // A fast session switch must not let the old snapshot overwrite the new
      // session's timeline (restore() clears detailRef on purpose).
      if (!mountedRef.current || generation !== detailGenerationRef.current) return;
      setDetail(normalizeDetail(activeId, raw));
    } catch {
      // SSE will deliver the authoritative state; avoid a duplicate error toast.
    }
  }, [setDetail]);

  const sendMessage = useCallback(async (content: string, mode: WorkbenchMessageMode = 'followup'): Promise<boolean> => {
    const activeId = detailRef.current?.sessionId;
    if (!activeId || typeof postWorkbenchMessage !== 'function') return false;
    const generation = detailGenerationRef.current;
    const isCurrent = () => mountedRef.current && generation === detailGenerationRef.current;
    setActionError(null);
    try {
      // Let the originating view report failures; a late receipt must not toast in another view.
      const result = await postWorkbenchMessage(activeId, { content, mode }, { skipGlobalToast: true });
      if (isTerminalRejection(result)) {
        if (isCurrent()) setActionError(t('workbench.session.terminalReject'));
        return false;
      }
      if (isCurrent()) await refreshActive();
      // A successful send still acknowledges the original queue item after a switch.
      return true;
    } catch (err: unknown) {
      if (isCurrent()) setActionError(actionErrorText(err));
      return false;
    }
  }, [actionErrorText, refreshActive, t]);

  const cancel = useCallback(async (): Promise<void> => {
    const activeId = detailRef.current?.sessionId;
    if (!activeId || typeof cancelWorkbenchSession !== 'function') return;
    const generation = detailGenerationRef.current;
    const isCurrent = () => mountedRef.current && generation === detailGenerationRef.current;
    setActionError(null);
    try {
      await cancelWorkbenchSession(activeId, { skipGlobalToast: true });
      // 即使未命中中止，也读取原会话的权威状态；切换后不再触发刷新。
      if (isCurrent()) await refreshActive();
    } catch (err: unknown) {
      if (isCurrent()) setActionError(actionErrorText(err));
    }
  }, [actionErrorText, refreshActive]);

  const decideApproval = useCallback(async (
    approvalKey: string,
    decision: WorkbenchApprovalDecision,
    options?: { note?: string; scope?: WorkbenchApprovalScope },
  ) => {
    const activeId = detailRef.current?.sessionId;
    if (!activeId || typeof decideWorkbenchApproval !== 'function') return;
    const generation = detailGenerationRef.current;
    const isCurrent = () => mountedRef.current && generation === detailGenerationRef.current;
    setActionError(null);
    try {
      // R34：附言 trim 后非空才把 note 键放进 body（空串/纯空白不发送、不写审计）。
      const note = options?.note?.trim();
      const input = { decision, ...(note ? { note } : {}) };
      // R32：只有显式传入 scope 才走四参调用；无 scope 时与旧调用完全一致。
      const result = options?.scope
        ? await decideWorkbenchApproval(activeId, approvalKey, input, { scope: options.scope })
        : await decideWorkbenchApproval(activeId, approvalKey, input);
      if (!isCurrent()) return;
      // applied=false ⇒ 后端回 ok:false（审批单不存在/会话不匹配/已处置）。
      // 不刷新成假成功：如实把失败写进 actionError（见 sendMessage 的同类处理）。
      if (result && result.ok === false) {
        const backendReason = (result as { reason?: unknown }).reason;
        const reason = typeof backendReason === 'string' ? backendReason.trim() : '';
        // 后端 reason 原样展示；无 reason 时复用既有审批失败文案，不改 locales。
        setActionError(reason || t('agents.approval.decideFailed', { key: approvalKey }));
        return false;
      }
      await refreshActive();
      if (isCurrent()) return true;
    } catch (err: unknown) {
      if (!isCurrent()) return;
      setActionError(actionErrorText(err));
      return false;
    }
  }, [actionErrorText, refreshActive, t]);

  const restore = useCallback((id: string) => {
    if (!isSessionId(id)) return;
    persistSessionId(id);
    if (id === sessionId) return;
    setSessionId(id);
    setDetail(null);
    setError(null);
    setActionError(null);
    setHistoryTruncated(false);
    setDetailError(null);
    setDetailRetrying(false);
    lastSeqRef.current = 0;
  }, [sessionId, setDetail, setDetailError, setDetailRetrying]);

  const reset = useCallback(() => {
    clearSessionId();
    setSessionId(null);
    setDetail(null);
    setError(null);
    setActionError(null);
    setHistoryTruncated(false);
    setDetailError(null);
    setDetailRetrying(false);
    lastSeqRef.current = 0;
  }, [setDetail, setDetailError, setDetailRetrying]);

  return {
    sessionId,
    session,
    detail,
    detailError: detailUi.detailError,
    detailRetrying: detailUi.detailRetrying,
    // 兼容只 mock useWorkbenchLiveSession 且不返回值的既有测试替身。
    retryDetail: liveSession?.retryDetail ?? (() => {}),
    streamStatus,
    reconnectReason,
    readCursor,
    lastSyncedAt,
    hasUnread: hasUnreadBeyondCursor(lastSeqRef.current, readCursor),
    historyTruncated,
    error,
    actionError,
    starting,
    startingChat,
    sessions,
    sessionsState,
    sessionsError,
    sessionsTotal,
    hasMoreSessions,
    loadingMoreSessions,
    loadMoreSessions,
    start,
    startChat,
    sendMessage,
    cancel,
    decideApproval,
    restore,
    reloadSessions,
    reset,
  };
}

/** For page logic that needs to know if a preview/commit anchor is complete. */
export function sessionAnchor(
  commit: CommitResult | null,
  cardHash: string | undefined,
  goal: string | undefined,
): WorkbenchAnchor | null {
  if (!commit || !cardHash || !goal) return null;
  return { sopId: commit.sopId, goal, expectedCardHash: cardHash };
}
