/**
 * C4 员工会话 SSE 订阅器（主进程）。
 *
 * 后端契约（只读核对，admin-api 为唯一事实源）：
 *  - 建连鉴权：先 `POST /api/auth/sse-ticket`（Bearer access token，30s TTL）
 *    拿 `{ticket, expiresAt}`，再 `GET /api/agent/sessions/:id/stream?ticket=&fromSeq=`。
 *    ticket 只在 /stream 路径上被接受（EventSource 不能带 Authorization 头）。
 *  - 帧：`event: synced` 重放边界 {sessionId,lastSeq,status,activeStream,snapshot?,hasMore,truncated}
 *    → `event: event` 持久事件 DurableAgentEvent {seq,kind,payload,createdAt}
 *    → `event: delta` AgentDeltaFrame {type,text?,name?,args?,phase?,status?}
 *    → 每 15s 一条注释心跳 `: ping`。
 *    `event: resync_required` = 有界队列溢出：必须断开并带 fromSeq 重放；
 *    `event: error` = 服务端读流失败（随后服务端会 end）。
 *
 * 本模块只做「订阅 → 解析 → 回调」：不碰 IPC/窗口、不落盘、不把 token 写进
 * 错误串。所有副作用（fetch / timer / now / random）可注入，单测零真网。
 */
import { getActiveContext, onSessionInvalidated, refreshAccessToken } from './auth';
import { acfFetch, buildAcfUrl, sanitizeText } from './client';
import type { AcfResult } from './types';

/** 后端每 15s 一条 `: ping`；连续 3 个周期没收到任何字节即判死连接。 */
export const SSE_HEARTBEAT_TIMEOUT_MS = 45_000;
export const SSE_RETRY_BASE_MS = 500;
/** 退避上限压到 5s：断网恢复后最多再等一个周期就能带 fromSeq 续传。 */
export const SSE_RETRY_MAX_MS = 5_000;
const MAX_SESSION_ID = 120;
const TERMINAL_STATUSES: readonly string[] = ['succeeded', 'failed', 'aborted', 'budget_exceeded'];
/** R79：本客户端声明消费的增强能力（服务端据此下发 generation/baseSequence/readCursor）。 */
export const EMPLOYEE_STREAM_CAPABILITIES: readonly string[] = ['dual_cursor', 'read_cursor'];

// ── 帧形状（与 admin-api agent-event-stream.service.ts 同形）────────────────

export interface EmployeeStreamSnapshot {
  content?: string;
  reasoning?: string;
  phase?: string;
}

export interface EmployeeStreamSyncedFrame {
  kind: 'synced';
  sessionId?: string;
  lastSeq: number;
  status: string;
  activeStream: boolean;
  snapshot?: EmployeeStreamSnapshot;
  hasMore?: boolean;
  truncated?: boolean;
  /** R79：双游标元数据（服务端可选下发；老客户端忽略）。 */
  generation?: string;
  baseSequence?: number;
  readCursor?: number;
  /** R79：上次 `lost` 帧的原因（带原因重连；真实终态落库后服务端不再携带）。 */
  lostReason?: string;
  exitCode?: number;
  signal?: string;
}

export interface EmployeeStreamDurableEvent {
  seq: number;
  kind: string;
  payload: Record<string, unknown>;
  createdAt?: string;
}

export interface EmployeeStreamEventFrame {
  kind: 'event';
  event: EmployeeStreamDurableEvent;
}

export interface EmployeeStreamDelta {
  type: string;
  text?: string;
  name?: string;
  args?: unknown;
  phase?: string;
  status?: string;
}

export interface EmployeeStreamDeltaFrame {
  kind: 'delta';
  delta: EmployeeStreamDelta;
}

export interface EmployeeStreamResyncFrame {
  kind: 'resync_required';
  sessionId?: string;
  reason?: string;
  /** R79：服务端 `event: resync` 下发的重建起点（队列溢出时缺省）。 */
  generation?: string;
  baseSequence?: number;
  /** R79：来源裁决——server = 服务端游标失效（已自动从 baseSequence 重放）；queue = 有界队列溢出（需重连）。 */
  source?: 'server' | 'queue';
}

/**
 * R79：`lost` 帧——服务端宣告流已失去上游（执行器退出/网络中断/世代丢失/服务关闭）。
 * **非终态**：会话本身未必结束；`resumable=false` 表示不应自动重连。
 */
export interface EmployeeStreamLostFrame {
  kind: 'lost';
  sessionId?: string;
  reason: string;
  exitCode?: number;
  signal?: string;
  resumable: boolean;
}

export interface EmployeeStreamErrorFrame {
  kind: 'error';
  sessionId?: string;
  message: string;
}

export interface EmployeeStreamHeartbeatFrame {
  kind: 'heartbeat';
  at: number;
}

export type EmployeeStreamConnectionState = 'connecting' | 'open' | 'reconnecting';

export interface EmployeeStreamConnectionFrame {
  kind: 'connection';
  state: EmployeeStreamConnectionState;
  attempt?: number;
  delayMs?: number;
  reason?: string;
}

export type EmployeeStreamFrame =
  | EmployeeStreamSyncedFrame
  | EmployeeStreamEventFrame
  | EmployeeStreamDeltaFrame
  | EmployeeStreamResyncFrame
  | EmployeeStreamLostFrame
  | EmployeeStreamErrorFrame
  | EmployeeStreamHeartbeatFrame
  | EmployeeStreamConnectionFrame;

// ── 纯函数：SSE 帧边界解析（WHATWG event-stream 口径）─────────────────────

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
}

export type SseParsedItem = { type: 'event'; event: SseEvent } | { type: 'heartbeat' };

/**
 * 增量 SSE 解析器：喂任意切块的文本，吐出完整事件（空行分隔）与心跳。
 *
 * 处理：LF / CRLF / CR 三种行结束符（含跨块 CRLF）、`data:` 多行（以 `\n`
 * 连接）、`event:`、`:` 开头的注释（心跳）、未知字段忽略、空 data 不分发。
 * 解析纪律与 WHATWG 一致：字段值只剥掉冒号后的**一个**空格。
 */
export class SseFrameParser {
  private buffer = '';
  private dataLines: string[] = [];
  private eventName = '';
  private eventId: string | undefined;

  push(chunk: string): SseParsedItem[] {
    const out: SseParsedItem[] = [];
    if (typeof chunk !== 'string' || chunk.length === 0) return out;
    this.buffer += this.buffer.length === 0 ? chunk.replace(/^\uFEFF/, '') : chunk;
    for (;;) {
      const match = /\r\n|\n|\r/.exec(this.buffer);
      if (!match) break;
      // 末尾的 CR 可能是跨块的 CRLF：等下一块再判。
      if (match[0] === '\r' && match.index === this.buffer.length - 1) break;
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      this.consumeLine(line, out);
    }
    return out;
  }

  /** 流结束时丢弃半截事件（保守：不把不完整的 JSON 当事实）。 */
  reset(): void {
    this.buffer = '';
    this.dataLines = [];
    this.eventName = '';
    this.eventId = undefined;
  }

  private consumeLine(line: string, out: SseParsedItem[]): void {
    if (line === '') {
      this.dispatch(out);
      return;
    }
    if (line.startsWith(':')) {
      // 注释行（后端心跳 `: ping`）——不进入 data 缓冲。
      out.push({ type: 'heartbeat' });
      return;
    }
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.eventName = value;
    else if (field === 'data') this.dataLines.push(value);
    else if (field === 'id') this.eventId = value.includes('\u0000') ? this.eventId : value;
    // retry / 未知字段：忽略。
  }

  private dispatch(out: SseParsedItem[]): void {
    const data = this.dataLines.join('\n');
    const event = this.eventName || 'message';
    const id = this.eventId;
    this.dataLines = [];
    this.eventName = '';
    this.eventId = undefined;
    // 空 data 块（只有注释/event 名）不分发。
    if (data === '') return;
    out.push({ type: 'event', event: { event, data, ...(id !== undefined ? { id } : {}) } });
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** SSE 具名事件 + 原始 data → 强类型帧；未知事件/坏 JSON 返回 null（保守忽略）。 */
export function parseEmployeeStreamEvent(eventName: string, data: string): EmployeeStreamFrame | null {
  if (typeof data !== 'string' || data.trim() === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  const rec = record(parsed);
  if (!rec) return null;

  if (eventName === 'synced') {
    const lastSeq = finiteNumber(rec.lastSeq);
    const status = typeof rec.status === 'string' ? rec.status : '';
    if (lastSeq === null || !status) return null;
    const snapshot = record(rec.snapshot);
    let snap: EmployeeStreamSnapshot | undefined;
    if (snapshot) {
      snap = {};
      if (typeof snapshot.content === 'string') snap.content = snapshot.content;
      if (typeof snapshot.reasoning === 'string') snap.reasoning = snapshot.reasoning;
      if (typeof snapshot.phase === 'string') snap.phase = snapshot.phase;
    }
    return {
      kind: 'synced',
      lastSeq,
      status,
      activeStream: rec.activeStream === true,
      ...(typeof rec.sessionId === 'string' ? { sessionId: rec.sessionId } : {}),
      ...(snap ? { snapshot: snap } : {}),
      ...(rec.hasMore === true ? { hasMore: true } : {}),
      ...(rec.truncated === true ? { truncated: true } : {}), // mutation-residue-ok: 由输入长度或数据可用性推导的契约字段，非钉死常量
      // R79：双游标 / 读游标 / 带原因重连字段（服务端全部可选下发；缺省不伪造）。
      ...(typeof rec.generation === 'string' && rec.generation
        ? { generation: rec.generation }
        : {}),
      ...(typeof rec.baseSequence === 'number' && Number.isFinite(rec.baseSequence)
        ? { baseSequence: Math.max(0, Math.trunc(rec.baseSequence)) }
        : {}),
      ...(typeof rec.readCursor === 'number' && Number.isFinite(rec.readCursor)
        ? { readCursor: Math.max(0, Math.trunc(rec.readCursor)) }
        : {}),
      ...(typeof rec.lostReason === 'string' && rec.lostReason
        ? { lostReason: rec.lostReason }
        : {}),
      ...(typeof rec.exitCode === 'number' && Number.isFinite(rec.exitCode)
        ? { exitCode: Math.trunc(rec.exitCode) }
        : {}),
      ...(typeof rec.signal === 'string' && rec.signal ? { signal: rec.signal } : {}),
    };
  }

  if (eventName === 'event') {
    const seq = finiteNumber(rec.seq);
    const kind = typeof rec.kind === 'string' ? rec.kind : '';
    if (seq === null || !kind) return null;
    const payload = record(rec.payload) ?? {};
    return {
      kind: 'event',
      event: {
        seq,
        kind,
        payload,
        ...(typeof rec.createdAt === 'string' ? { createdAt: rec.createdAt } : {}),
      },
    };
  }

  if (eventName === 'delta') {
    const type = typeof rec.type === 'string' ? rec.type : '';
    if (!type) return null;
    return {
      kind: 'delta',
      delta: {
        type,
        ...(typeof rec.text === 'string' ? { text: rec.text } : {}),
        ...(typeof rec.name === 'string' ? { name: rec.name } : {}),
        ...(rec.args !== undefined ? { args: rec.args } : {}),
        ...(typeof rec.phase === 'string' ? { phase: rec.phase } : {}),
        ...(typeof rec.status === 'string' ? { status: rec.status } : {}),
      },
    };
  }

  // R79：服务端有两种游标裁决事件——`resync`（世代/窗口失配，服务端随后自动
  // 从 baseSequence 重放）与 `resync_required`（有界队列溢出，客户端必须重连）。
  // 帧形状归一到同一类型，用 `source` 区分处置路径。
  if (eventName === 'resync' || eventName === 'resync_required') {
    return {
      kind: 'resync_required',
      source: eventName === 'resync' ? 'server' : 'queue',
      ...(typeof rec.sessionId === 'string' ? { sessionId: rec.sessionId } : {}),
      ...(typeof rec.reason === 'string' ? { reason: rec.reason } : {}),
      ...(typeof rec.generation === 'string' && rec.generation
        ? { generation: rec.generation }
        : {}),
      ...(typeof rec.baseSequence === 'number' && Number.isFinite(rec.baseSequence)
        ? { baseSequence: Math.max(0, Math.trunc(rec.baseSequence)) }
        : {}),
    };
  }

  // R79：`lost` 帧——上游丢失（非终态）。resumable=false 时调用方不得自动重连。
  if (eventName === 'lost') {
    return {
      kind: 'lost',
      reason: typeof rec.reason === 'string' && rec.reason ? rec.reason : 'unknown',
      resumable: rec.resumable !== false,
      ...(typeof rec.sessionId === 'string' ? { sessionId: rec.sessionId } : {}),
      ...(typeof rec.exitCode === 'number' && Number.isFinite(rec.exitCode)
        ? { exitCode: Math.trunc(rec.exitCode) }
        : {}),
      ...(typeof rec.signal === 'string' && rec.signal ? { signal: rec.signal } : {}),
    };
  }

  if (eventName === 'error') {
    return {
      kind: 'error',
      message: typeof rec.message === 'string' && rec.message ? rec.message : '事件流读取失败',
      ...(typeof rec.sessionId === 'string' ? { sessionId: rec.sessionId } : {}),
    };
  }

  return null;
}

// ── 订阅器（fetch + ReadableStream，Node 24）───────────────────────────────

export interface EmployeeStreamTimers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
  random: () => number;
}

const DEFAULT_TIMERS: EmployeeStreamTimers = {
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
  random: () => Math.random(),
};

export interface EmployeeStreamOptions {
  /** 中台 baseUrl（由 auth 内存态给出；绝不来自渲染层）。 */
  baseUrl: string;
  /** 每次建连前取最新 access token（401 刷新后拿到的就是新值）。 */
  getAccessToken: () => string | null;
  /** 401 时刷新 access token（复用 auth.refreshAccessToken 单飞）；返回 null = 登录态失效。 */
  onUnauthorized?: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  timers?: Partial<EmployeeStreamTimers>;
  /** 起始游标：只重放 seq 大于该值的事件；缺省 0。 */
  fromSeq?: number;
  heartbeatTimeoutMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
}

export interface EmployeeStreamSubscription {
  stop(): void;
  /** 已见最大 durable seq（fromSeq 续传游标）。 */
  getCursor(): number;
  /** 订阅是否仍处于活跃状态（未 stop 且未因终态自行收尾）。 */
  isActive?: () => boolean;
}

function positiveMs(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** 错误串脱敏：绝不把 ?ticket= 或 JWT 原文带进 connection.reason。 */
export function employeeStreamReason(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const clean = sanitizeText(raw).replace(/ticket=[^&\s]+/gi, 'ticket=***').slice(0, 200);
  return clean || 'SSE 连接失败';
}

/** 路径段：与 employee-desk.uuidSegment 同口径（UUID 形状 + 限长 + 拒 `..`）。 */
export function employeeStreamSessionId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  if (!s || s.length > MAX_SESSION_ID || s.includes('..')) return '';
  return /^[0-9a-fA-F][0-9a-fA-F-]*$/.test(s) ? s : '';
}

/** R79：双游标协商的建连参数（全部可选；缺省 = 旧客户端口径）。 */
export interface EmployeeStreamPathCursor {
  capabilities?: readonly string[];
  generation?: string;
  baseSequence?: number;
}

/**
 * GET /api/agent/sessions/:id/stream?ticket=&fromSeq=&capabilities=&generation=&baseSequence=（纯函数，便于断言）。
 * 第 4 参缺省 → 与旧签名逐字节一致的 URL（老调用方不受影响）。
 */
export function employeeStreamPath(
  sessionId: string,
  ticket: string,
  fromSeq: number,
  cursor: EmployeeStreamPathCursor = {},
): string {
  const params = new URLSearchParams();
  params.set('ticket', ticket);
  if (Number.isFinite(fromSeq) && fromSeq > 0) params.set('fromSeq', String(Math.trunc(fromSeq)));
  const capabilities = (cursor.capabilities ?? []).filter(
    (cap) => typeof cap === 'string' && cap.length > 0,
  );
  if (capabilities.length > 0) params.set('capabilities', capabilities.join(','));
  if (typeof cursor.generation === 'string' && cursor.generation) {
    params.set('generation', cursor.generation);
  }
  if (
    typeof cursor.baseSequence === 'number' &&
    Number.isFinite(cursor.baseSequence) &&
    cursor.baseSequence >= 0
  ) {
    params.set('baseSequence', String(Math.trunc(cursor.baseSequence)));
  }
  return `/api/agent/sessions/${encodeURIComponent(sessionId)}/stream?${params.toString()}`;
}

class TerminalStreamError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'TerminalStreamError';
    this.status = status;
  }
}

function isTerminalStreamStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 404;
}

async function requestSseTicket(
  baseUrl: string,
  token: string,
  fetchImpl: typeof fetch,
  onUnauthorized?: () => Promise<string | null>,
): Promise<string> {
  const res = await acfFetch<{ ticket?: unknown }>(baseUrl, '/api/auth/sse-ticket', {
    method: 'POST',
    token,
    fetchImpl,
    onUnauthorized,
  });
  if (!res.ok) {
    const message = res.error || 'SSE 票据请求失败';
    // P1 #9：不可恢复的鉴权/权限/资源缺失（401/403/404）直接终态，不再无限重连。
    if (res.unauthorized || isTerminalStreamStatus(res.status)) {
      throw new TerminalStreamError(message, res.status || 401);
    }
    throw new Error(message);
  }
  const data = res.data && typeof res.data === 'object' && !Array.isArray(res.data)
    ? (res.data as { ticket?: unknown })
    : null;
  return data && typeof data.ticket === 'string' ? data.ticket : '';
}

function frameIsTerminal(frame: EmployeeStreamFrame): boolean {
  if (frame.kind === 'synced') return TERMINAL_STATUSES.includes(frame.status);
  if (frame.kind === 'delta' && frame.delta.type === 'status_changed') {
    return TERMINAL_STATUSES.includes(String(frame.delta.status ?? ''));
  }
  if (frame.kind === 'event' && frame.event.kind === 'session_finished') {
    return TERMINAL_STATUSES.includes(String(frame.event.payload.status ?? ''));
  }
  return false;
}

/**
 * 订阅一个员工会话的 SSE 流。
 *
 * 行为：建连（ticket → stream）→ 逐块解析 → onFrame；断连/建连失败/心跳超时
 * 按指数退避（带抖动）自动重连，重连 URL 带 `fromSeq=<已见最大 seq>` 续传；
 * 收到 `resync_required` 立即带游标重连；收到终态帧后自行停止。
 * 返回 `{stop(), getCursor()}`；`stop()` 后不再回调、不再发起请求。
 */
export function subscribeEmployeeSession(
  sessionId: string,
  opts: EmployeeStreamOptions,
  onFrame: (frame: EmployeeStreamFrame) => void,
): EmployeeStreamSubscription {
  const sid = employeeStreamSessionId(sessionId);
  if (!sid) {
    // 非法 sessionId：不建连，直接回调一条 error 帧（调用方照旧轮询兜底）。
    try {
      onFrame({ kind: 'error', message: 'sessionId 参数非法' });
    } catch {
      // ignore
    }
    return { stop: () => undefined, getCursor: () => 0, isActive: () => false };
  }
  const timers: EmployeeStreamTimers = { ...DEFAULT_TIMERS, ...(opts.timers ?? {}) };
  const fetchImpl: typeof fetch =
    opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const heartbeatTimeoutMs = positiveMs(opts.heartbeatTimeoutMs, SSE_HEARTBEAT_TIMEOUT_MS);
  const retryBaseMs = positiveMs(opts.retryBaseMs, SSE_RETRY_BASE_MS);
  const retryMaxMs = Math.max(retryBaseMs, positiveMs(opts.retryMaxMs, SSE_RETRY_MAX_MS));

  let stopped = false;
  let cursor = typeof opts.fromSeq === 'number' && Number.isFinite(opts.fromSeq)
    ? Math.max(0, Math.trunc(opts.fromSeq))
    : 0;
  let failures = 0;
  // 连续 resync 次数：队列持续溢出时不能 0ms 无限重连（有真实 durable 进展才清零）。
  let resyncStreak = 0;
  // R79：双游标——服务端在 synced/resync 帧里下发的世代与可回放窗口起点。
  // 只在服务端真的下发时记录（不猜默认值），下次重连原样带回。
  let streamGeneration: string | undefined;
  let streamBaseSequence: number | undefined;
  let controller: AbortController | null = null;
  let retryTimer: unknown = null;
  let heartbeatTimer: unknown = null;
  let abortReason = '';

  const emit = (frame: EmployeeStreamFrame): void => {
    if (stopped) return;
    try {
      onFrame(frame);
    } catch {
      // 回调异常不得掀翻订阅循环。
    }
  };

  const clearRetry = (): void => {
    if (retryTimer !== null) {
      timers.clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const clearHeartbeat = (): void => {
    if (heartbeatTimer !== null) {
      timers.clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const armHeartbeat = (): void => {
    clearHeartbeat();
    heartbeatTimer = timers.setTimeout(() => {
      heartbeatTimer = null;
      if (stopped) return;
      abortReason = '心跳超时';
      controller?.abort();
    }, heartbeatTimeoutMs);
  };

  const scheduleReconnect = (reason: string, immediate: boolean): void => {
    if (stopped) return;
    failures += 1;
    const exp = Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(failures - 1, 20));
    const delay = immediate ? 0 : Math.round(exp * (0.75 + timers.random() * 0.5));
    emit({ kind: 'connection', state: 'reconnecting', attempt: failures, delayMs: delay, reason });
    clearRetry();
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      void connect();
    }, delay);
  };

  const connect = async (): Promise<void> => {
    if (stopped) return;
    clearRetry();
    abortReason = '';
    emit({ kind: 'connection', state: 'connecting', attempt: failures + 1 });
    let terminal = false;
    let resync = false;
    // R79：lost(resumable=false) = 服务端明确要求不要自动重连。
    let halted = false;
    try {
      const token = opts.getAccessToken();
      if (!token) throw new TerminalStreamError('未登录或会话已失效', 401);
      const ticket = await requestSseTicket(opts.baseUrl, token, fetchImpl, opts.onUnauthorized);
      if (stopped) return;
      if (!ticket) throw new Error('SSE 建连票据缺失');
      const url = buildAcfUrl(
        opts.baseUrl,
        employeeStreamPath(sid, ticket, cursor, {
          capabilities: EMPLOYEE_STREAM_CAPABILITIES,
          ...(streamGeneration ? { generation: streamGeneration } : {}),
          ...(typeof streamBaseSequence === 'number' ? { baseSequence: streamBaseSequence } : {}),
        }),
      );
      const ac = new AbortController();
      controller = ac;
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'text/event-stream' },
        signal: ac.signal,
      });
      if (stopped) {
        ac.abort();
        return;
      }
      if (!res.ok || !res.body) {
        const status = typeof res.status === 'number' ? res.status : 0;
        const message = `SSE 建连失败（HTTP ${status}）`;
        if (isTerminalStreamStatus(status)) {
          throw new TerminalStreamError(message, status);
        }
        throw new Error(message);
      }
      emit({ kind: 'connection', state: 'open', attempt: failures + 1 });
      armHeartbeat();
      const parser = new SseFrameParser();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const chunk = await reader.read();
          if (stopped) break;
          if (chunk.done) break;
          armHeartbeat();
          if (chunk.value && chunk.value.length > 0) {
            const text = decoder.decode(chunk.value, { stream: true });
            for (const item of parser.push(text)) {
              if (item.type === 'heartbeat') {
                emit({ kind: 'heartbeat', at: timers.now() });
                continue;
              }
              const frame = parseEmployeeStreamEvent(item.event.event, item.event.data);
              if (!frame) continue;
              if (frame.kind === 'synced') {
                cursor = Math.max(cursor, frame.lastSeq);
                failures = 0;
                if (frame.generation) streamGeneration = frame.generation;
                if (typeof frame.baseSequence === 'number') {
                  streamBaseSequence = frame.baseSequence;
                }
              } else if (frame.kind === 'event' && frame.event.seq > cursor) {
                cursor = frame.event.seq;
                resyncStreak = 0;
              } else if (frame.kind === 'resync_required' && frame.source === 'server') {
                // 服务端已按 baseSequence 自行重放：本连接继续读，绝不断线重连
                // （否则会带旧 generation 再次触发 resync，形成无限重连环）。
                if (frame.generation) streamGeneration = frame.generation;
                if (typeof frame.baseSequence === 'number') {
                  streamBaseSequence = frame.baseSequence;
                  // 契约：收到 resync 即丢弃本地游标，从 baseSequence 起重建——
                  // 否则重放事件的 seq 会小于旧游标，续传与去重判据把它当旧闻吞掉。
                  cursor = Math.max(0, Math.trunc(frame.baseSequence) - 1);
                }
              }
              emit(frame);
              if (frame.kind === 'resync_required' && frame.source !== 'server') {
                resync = true;
                break;
              }
              if (frame.kind === 'lost' && frame.resumable === false) {
                halted = true;
                break;
              }
              if (frameIsTerminal(frame)) terminal = true;
            }
          }
          if (resync || terminal) break;
        }
      } finally {
        clearHeartbeat();
        try {
          await reader.cancel();
        } catch {
          // 已关闭 / 已 abort。
        }
      }
      controller = null;
      if (stopped) return;
      if (halted) {
        // 服务端宣告不可恢复：立即停表，等用户在界面上显式重试。
        stopped = true;
        return;
      }
      if (terminal) {
        // 终态后服务端不再有增量：本订阅自行收尾（渲染层也会调用 stop）。
        stopped = true;
        return;
      }
      if (resync) {
        // 首次 resync 立即重连（带上游标重放）；连续 resync 则走退避，避免空转。
        scheduleReconnect('resync_required', resyncStreak === 0);
        resyncStreak += 1;
        return;
      }
      scheduleReconnect('stream_closed', false);
    } catch (err: unknown) {
      clearHeartbeat();
      controller = null;
      if (stopped) return;
      if (err instanceof TerminalStreamError) {
        // P1 #9：终态鉴权/权限/404 故障——标记 stopped=true，只推一条 error 帧，不再排重连定时器。
        clearRetry();
        stopped = true;
        try {
          onFrame({ kind: 'error', sessionId: sid, message: employeeStreamReason(err) });
        } catch {
          // 回调异常不得掀翻订阅循环。
        }
        return;
      }
      scheduleReconnect(abortReason || employeeStreamReason(err), false);
    }
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearRetry();
    clearHeartbeat();
    const ac = controller;
    controller = null;
    try {
      ac?.abort();
    } catch {
      // ignore
    }
  };

  void connect();

  return { stop, getCursor: () => cursor, isActive: () => !stopped };
}

// ── 主进程注册表（供 employee-ipc.ts 接线；每会话至多一条订阅）──────────────

const activeStreams = new Map<string, EmployeeStreamSubscription>();
const stopAllListeners = new Set<() => void>();

function notifyAllStreamsStopped(): void {
  for (const listener of [...stopAllListeners]) {
    try {
      listener();
    } catch {
      /* 清理回调异常不影响停机/登出 */
    }
  }
}

/**
 * 订阅「全部流被清空（退出登录/停机/最后一条活跃流结束或停止）」通知，
 * 供 IPC 引用计数层同步清表以及主进程 quit-guard 在 wait_and_quit 排水完成时退出。
 */
export function onAllEmployeeStreamsStopped(listener: () => void): () => void {
  stopAllListeners.add(listener);
  return () => {
    stopAllListeners.delete(listener);
  };
}

/** 查询某会话当前是否已有活跃 SSE 订阅（已终态停止的句柄自动摘除）。 */
export function hasActiveEmployeeStreamSubscription(sessionId: string): boolean {
  const sid = employeeStreamSessionId(sessionId);
  if (!sid) return false;
  const handle = activeStreams.get(sid);
  if (!handle) return false;
  if (handle.isActive && !handle.isActive()) {
    const prevSize = activeStreams.size;
    activeStreams.delete(sid);
    if (prevSize > 0 && activeStreams.size === 0) {
      notifyAllStreamsStopped();
    }
    return false;
  }
  return true;
}

/**
 * 启动（或替换）某会话的 SSE 订阅：主进程读 auth 内存态，取当前 baseUrl /
 * access token；401 时走 auth 的单飞刷新。返回 AcfResult 形状，便于 IPC 直接
 * 透传 `{ok,data|error}`。`onFrame` 由接线方广播到渲染层。
 */
export function startEmployeeStreamSubscription(
  sessionId: string,
  fromSeq: number | undefined,
  onFrame: (frame: EmployeeStreamFrame) => void,
): AcfResult<null> {
  const sid = employeeStreamSessionId(sessionId);
  if (!sid) return { ok: false, error: 'sessionId 参数非法' };
  const ctx = getActiveContext();
  if (!ctx) return { ok: false, error: '未登录或会话已失效' };
  const prevHandle = activeStreams.get(sid);
  if (prevHandle) {
    activeStreams.delete(sid);
    prevHandle.stop();
  }
  let handleRef: EmployeeStreamSubscription | null = null;
  const handle = subscribeEmployeeSession(
    sid,
    {
      baseUrl: ctx.baseUrl,
      getAccessToken: () => getActiveContext()?.accessToken ?? '',
      onUnauthorized: () => refreshAccessToken(),
      ...(typeof fromSeq === 'number' && Number.isFinite(fromSeq)
        ? { fromSeq: Math.max(0, Math.trunc(fromSeq)) }
        : {}),
    },
    (frame) => {
      let drainedToZero = false;
      // R79：不可恢复的 lost 同样收表（订阅循环随后会 stopped=true，不能等下一次探测）。
      const haltedLost = frame.kind === 'lost' && frame.resumable === false;
      if (
        (frameIsTerminal(frame) || haltedLost || handleRef?.isActive?.() === false) &&
        handleRef &&
        activeStreams.get(sid) === handleRef
      ) {
        const prevSize = activeStreams.size;
        activeStreams.delete(sid);
        drainedToZero = prevSize > 0 && activeStreams.size === 0;
      }
      onFrame(frame);
      if (drainedToZero) {
        notifyAllStreamsStopped();
      }
    },
  );
  handleRef = handle;
  if (handle.isActive?.() !== false) {
    activeStreams.set(sid, handle);
  } else if (prevHandle && activeStreams.size === 0) {
    notifyAllStreamsStopped();
  }
  return { ok: true, data: null };
}

/** 停止某会话的订阅（幂等；无订阅时静默返回）。 */
export function stopEmployeeStreamSubscription(sessionId: string): void {
  const sid = employeeStreamSessionId(sessionId);
  if (!sid) return;
  const handle = activeStreams.get(sid);
  if (!handle) return;
  const prevSize = activeStreams.size;
  activeStreams.delete(sid);
  handle.stop();
  if (prevSize > 0 && activeStreams.size === 0) {
    notifyAllStreamsStopped();
  }
}

/** 退出登录 / 窗口关闭时的总闸：停掉全部在途订阅。 */
export function stopAllEmployeeStreamSubscriptions(): void {
  for (const handle of activeStreams.values()) handle.stop();
  activeStreams.clear();
  notifyAllStreamsStopped();
}

/** 诊断/自检用：当前活跃订阅数。 */
export function activeEmployeeStreamCount(): number {
  return activeStreams.size;
}

// P1 #9：auth.invalidateSession()（含 logout / 401 刷新失败）触发时主动停掉全部在途 SSE 订阅。
onSessionInvalidated(() => {
  stopAllEmployeeStreamSubscriptions();
});
