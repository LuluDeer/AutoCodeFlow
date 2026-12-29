/**
 * C4 员工会话 SSE：帧 → 现有 SessionDetailView 的纯函数归并。
 *
 * 帧契约与 admin-api `agent-event-stream.service.ts` / `.contract.ts` 同形：
 *  - `synced`：{ sessionId, lastSeq, status, activeStream, snapshot?, hasMore, truncated }
 *  - `event`（持久事件 DurableAgentEvent）：{ seq, kind, payload, createdAt }
 *      · step_appended        { stepId, stepSeq, role, body:{content,summary} }
 *      · tool_call_recorded   { toolCallId, toolName, status, ... , body:{error} }
 *      · tool_call_status_changed（同上，带 status/durationMs）
 *      · session_finished     { status, totalSteps, ... }
 *  - `delta`（AgentDeltaFrame）：{ type, text?, name?, args?, phase?, status? }
 *  - `resync_required` / `error` / 主进程合成的 `heartbeat` / `connection`
 *
 * 纪律：只做「按 seq 去重 + 追加/更新」；未知 kind / delta 一律忽略，不伪造。
 * `synced.snapshot` 是**会话级累计**文本（后端 accumulator 只在终态清空），
 * 不能无条件写进 steps（tool-loop 会把上一轮正文重复一遍）——只在「本会话还
 * 没有任何 assistant 正文、也没有工具调用」时，才把它当作当前在途正文。
 */
import type { SessionDetailView, SessionStepView, SessionToolCallView } from './model';
import { employeeUnreadFromCursor, normalizeReadCursor } from './employee-read-cursor';

// ── 帧类型（与 main/acf-console/employee-stream.ts 逐字段对齐）──────────────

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
  /** R79：双游标元数据（服务端可选下发；缺省 = 老服务端，不伪造）。 */
  generation?: string;
  baseSequence?: number;
  readCursor?: number;
  /** R79：上次 `lost` 帧的原因（带原因重连；真实终态后服务端不再携带）。 */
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
  /** R79：来源——server = 服务端游标失效（已自动重放）；queue = 有界队列溢出。 */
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

export interface EmployeeStreamConnectionFrame {
  kind: 'connection';
  state: 'connecting' | 'open' | 'reconnecting';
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

// ── 小工具 ────────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** `payload.body.<slot>` 是 AgentEventBody 信封 {text,bytes,originalBytes,truncated}（老事件可能直接是字符串）。 */
function eventBodyText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return null;
  return typeof value.text === 'string' ? value.text : null;
}

const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'aborted', 'budget_exceeded']);

/** 流式正文的合成 step id（不落库，只用于渲染；真实 step 到达后即被替换）。 */
export const EMPLOYEE_STREAM_STEP_ID = 'employee-stream:live';

/** SSE 连续失败达到该次数 → 回退 3s 轮询兜底（SSE 仍在后台退避重连）。 */
export const EMPLOYEE_STREAM_FALLBACK_FAILURES = 3;

export interface EmployeeStreamHealth {
  /** 是否已收到过 synced（重放边界）。 */
  live: boolean;
  /** 连续失败次数（connection.reconnecting 帧 / 启动失败）。 */
  failures: number;
}

/** 轮询兜底判据：尚未 synced，或 SSE 连续失败 3 次。 */
export function shouldPollAfterStreamFailure(health: EmployeeStreamHealth): boolean {
  return !health.live || health.failures >= EMPLOYEE_STREAM_FALLBACK_FAILURES;
}

// ── 归并状态 ──────────────────────────────────────────────────────────────

/** R79：断流事实（来自 `lost` 帧或 `synced.lostReason`）。 */
export interface EmployeeStreamLostInfo {
  reason: string;
  exitCode?: number;
  signal?: string;
  resumable: boolean;
  /** true = 流已重新建立（synced 带回原因）；false = 当前仍中断。 */
  recovered: boolean;
}

export interface EmployeeStreamState {
  detail: SessionDetailView | null;
  /** 已应用的最大 durable event seq（fromSeq 游标；去重判据）。 */
  lastSeq: number;
  /** 尚未落 step 的 token 累积（由 withStreamingStep 渲染成尾部草稿 step）。 */
  streaming: string;
  /** R79：断流事实；null = 没收到过 `lost`（不等于健康，只说无此事实）。 */
  lost?: EmployeeStreamLostInfo | null;
  /**
   * R81-V1（D-8）：服务端 `synced.readCursor`（会话级读位点）。
   * `null` = 未知（老服务端没下发 / 尚未 synced）——**不得当成 0**，否则会把未知未读误清。
   */
  readCursor: number | null;
}

export function emptyEmployeeStreamState(): EmployeeStreamState {
  return { detail: null, lastSeq: 0, streaming: '', lost: null, readCursor: null };
}

/** R81-V1：本会话未读数；readCursor 未知 ⇒ null（不伪造 0，旧行为不变）。 */
export function employeeStreamUnread(state: EmployeeStreamState): number | null {
  return employeeUnreadFromCursor(state.lastSeq, state.readCursor ?? null);
}

export interface EmployeeStreamMergeResult {
  state: EmployeeStreamState;
  /** true = 调用方应整拉一次 detail（resync_required / synced 被截断）。 */
  resync: boolean;
}

function cloneDetail(detail: SessionDetailView): SessionDetailView {
  return {
    session: { ...detail.session },
    steps: detail.steps.slice(),
    toolCalls: detail.toolCalls.slice(),
    childrenCount: detail.childrenCount,
  };
}

function hasAssistantText(detail: SessionDetailView): boolean {
  return detail.steps.some(
    (step) => step.role === 'assistant' && typeof step.content === 'string' && step.content.trim() !== '',
  );
}

/**
 * synced.snapshot.content 是**会话级累计**文本（后端 accumulator 只在终态清空）。
 * 只有在「本会话还没有任何 assistant 正文、也没有工具调用」时，它才等于当前
 * 这一轮的在途正文；其它情形一律不用它改 steps（避免把上一轮正文重复出来）。
 */
function snapshotStreaming(detail: SessionDetailView, snapshot: EmployeeStreamSnapshot | undefined): string {
  const content = snapshot && typeof snapshot.content === 'string' ? snapshot.content : '';
  if (!content) return '';
  if (hasAssistantText(detail) || detail.toolCalls.length > 0) return '';
  return content;
}

function lostInfoFromSynced(frame: EmployeeStreamSyncedFrame): EmployeeStreamLostInfo | null {
  if (!frame.lostReason) return null;
  return {
    reason: frame.lostReason,
    ...(typeof frame.exitCode === 'number' ? { exitCode: frame.exitCode } : {}),
    ...(typeof frame.signal === 'string' ? { signal: frame.signal } : {}),
    resumable: true,
    recovered: true,
  };
}

function applySynced(
  state: EmployeeStreamState,
  frame: EmployeeStreamSyncedFrame,
): EmployeeStreamMergeResult {
  const lastSeq = Math.max(state.lastSeq, Number.isFinite(frame.lastSeq) ? frame.lastSeq : 0);
  const resync = frame.truncated === true || frame.hasMore === true;
  // R79：服务端是 lost 事实的唯一来源——重连后的 synced 带原因才是「已恢复」，
  // 不带原因即说明服务端已清空该事实（终态落库或正常重连），不得把旧标识留在界面上。
  const lost = lostInfoFromSynced(frame);
  // R81-V1（D-8）：游标只认服务端下发的数字；缺省 ⇒ null（未知），不沿用/不伪造。
  const readCursor = normalizeReadCursor(frame.readCursor);
  if (!state.detail) return { state: { ...state, lastSeq, lost, readCursor }, resync };
  const detail = cloneDetail(state.detail);
  detail.session.status = frame.status;
  const streaming = TERMINAL_STATUSES.has(frame.status) ? '' : snapshotStreaming(detail, frame.snapshot);
  return { state: { ...state, detail, lastSeq, streaming, lost, readCursor }, resync };
}

function applyDurable(
  state: EmployeeStreamState,
  frame: EmployeeStreamEventFrame,
): EmployeeStreamMergeResult {
  const ev = frame.event;
  // 去重：重放/实时重叠时同一个 seq 会再次到达。
  if (!Number.isFinite(ev.seq) || ev.seq <= state.lastSeq) return { state, resync: false };
  const base: EmployeeStreamState = { ...state, lastSeq: ev.seq };
  if (!state.detail) return { state: base, resync: false };
  const payload = ev.payload;

  switch (ev.kind) {
    case 'step_appended': {
      const stepId = text(payload.stepId);
      const stepSeq = finiteNumber(payload.stepSeq);
      if (!stepId || stepSeq === null) return { state: base, resync: false };
      const detail = cloneDetail(state.detail);
      const index = detail.steps.findIndex((step) => step.seq === stepSeq);
      const prev = index >= 0 ? detail.steps[index] : null;
      const body = isRecord(payload.body) ? payload.body : null;
      const content = body ? eventBodyText(body.content) : null;
      const summary = body ? eventBodyText(body.summary) : null;
      const next: SessionStepView = {
        id: stepId,
        seq: stepSeq,
        role: text(payload.role) ?? prev?.role ?? 'assistant',
        // 老事件没有 body 时保留已有正文，绝不拿 null 抹掉。
        content: content !== null ? content : (prev?.content ?? null),
        summary: summary !== null ? summary : (prev?.summary ?? null),
        createdAt: prev?.createdAt ?? (typeof ev.createdAt === 'string' ? ev.createdAt : null),
      };
      if (index >= 0) detail.steps[index] = next;
      else detail.steps.push(next);
      detail.steps.sort((a, b) => a.seq - b.seq);
      // step 边界：已落库的正文就是权威，流式草稿让位。
      return { state: { ...base, detail, streaming: '' }, resync: false };
    }

    case 'tool_call_recorded':
    case 'tool_call_status_changed': {
      const toolCallId = text(payload.toolCallId);
      if (!toolCallId) return { state: base, resync: false };
      const detail = cloneDetail(state.detail);
      const index = detail.toolCalls.findIndex((call) => call.id === toolCallId);
      const prev = index >= 0 ? detail.toolCalls[index] : null;
      const toolName = text(payload.toolName) ?? prev?.toolName;
      if (!toolName) return { state: base, resync: false };
      const body = isRecord(payload.body) ? payload.body : null;
      const error = body ? eventBodyText(body.error) : null;
      const durationMs = finiteNumber(payload.durationMs);
      const next: SessionToolCallView = {
        id: toolCallId,
        toolName,
        status: text(payload.status) ?? prev?.status ?? 'unknown',
        errorMessage: error !== null ? error : (prev?.errorMessage ?? null),
        durationMs: durationMs ?? prev?.durationMs ?? null,
        createdAt: prev?.createdAt ?? (typeof ev.createdAt === 'string' ? ev.createdAt : null),
      };
      if (index >= 0) detail.toolCalls[index] = next;
      else detail.toolCalls.push(next);
      return { state: { ...base, detail }, resync: false };
    }

    case 'session_finished': {
      const status = text(payload.status);
      if (!status) return { state: base, resync: false };
      const detail = cloneDetail(state.detail);
      detail.session.status = status;
      // R79：真实终态落库 ⇒ 断流事实作废（服务端已清空 lostStreams）。
      return { state: { ...base, detail, streaming: '', lost: null }, resync: false };
    }

    case 'status_changed':
    case 'session_status_changed': {
      const status = text(payload.status);
      if (!status) return { state: base, resync: false };
      const detail = cloneDetail(state.detail);
      detail.session.status = status;
      return {
        state: {
          ...base,
          detail,
          ...(TERMINAL_STATUSES.has(status) ? { streaming: '', lost: null } : {}),
        },
        resync: false,
      };
    }

    default:
      // prompt_fingerprint / approval_decided / session_context_recorded 等无视图
      // 承载面：忽略正文，但游标照常前进（已确认收到这一条事实）。
      return { state: base, resync: false };
  }
}

function applyDelta(
  state: EmployeeStreamState,
  frame: EmployeeStreamDeltaFrame,
): EmployeeStreamMergeResult {
  const delta = frame.delta;
  if (delta.type === 'token_delta') {
    const chunk = typeof delta.text === 'string' ? delta.text : '';
    if (!chunk) return { state, resync: false };
    return { state: { ...state, streaming: state.streaming + chunk }, resync: false };
  }
  if (delta.type === 'status_changed') {
    const status = text(delta.status);
    if (!status || !state.detail) return { state, resync: false };
    if (state.detail.session.status === status) return { state, resync: false };
    const detail = cloneDetail(state.detail);
    detail.session.status = status;
    return {
      state: {
        ...state,
        detail,
        ...(TERMINAL_STATUSES.has(status) ? { streaming: '', lost: null } : {}),
      },
      resync: false,
    };
  }
  // reasoning_delta / tool_call_delta / phase_changed：现有 SessionDetailView 无
  // 承载面（无 reasoning 字段 / 无 phase），保守忽略；持久事件会补全事实。
  return { state, resync: false };
}

/**
 * 把一帧合到当前归并状态。纯函数：不修改入参，未知/坏形状帧原样返回。
 * `resync === true` 时调用方应整拉一次 detail（`api.getSessionDetail`）。
 */
function applyLost(
  state: EmployeeStreamState,
  frame: EmployeeStreamLostFrame,
): EmployeeStreamMergeResult {
  const reason = text(frame.reason) ?? 'unknown';
  const lost: EmployeeStreamLostInfo = {
    reason,
    ...(typeof frame.exitCode === 'number' ? { exitCode: frame.exitCode } : {}),
    ...(typeof frame.signal === 'string' ? { signal: frame.signal } : {}),
    resumable: frame.resumable === true,
    recovered: false,
  };
  // 只记断流事实：不伪造会话 status（终态仍由服务端事件决定）。
  return { state: { ...state, lost }, resync: false };
}

export function reduceEmployeeStreamFrame(
  state: EmployeeStreamState,
  frame: EmployeeStreamFrame,
): EmployeeStreamMergeResult {
  switch (frame.kind) {
    case 'synced':
      return applySynced(state, frame);
    case 'event':
      return applyDurable(state, frame);
    case 'delta':
      return applyDelta(state, frame);
    case 'resync_required': {
      // R79：服务端 resync 带 baseSequence ⇒ 本地游标作废、从 baseSequence 起重建
      // （否则重放事件会因 seq <= lastSeq 被去重吞掉）；队列溢出的
      // resync_required 不带 baseSequence ⇒ 游标不动，只触发整拉。
      const base =
        typeof frame.baseSequence === 'number' && Number.isFinite(frame.baseSequence)
          ? Math.max(0, Math.trunc(frame.baseSequence) - 1)
          : null;
      if (base === null) return { state, resync: true };
      return { state: { ...state, lastSeq: base }, resync: true };
    }
    case 'lost':
      return applyLost(state, frame);
    case 'error':
    case 'heartbeat':
    case 'connection':
    default:
      return { state, resync: false };
  }
}

/**
 * 渲染视图：把流式正文作为尾部合成 assistant step 拼到 detail 上（不修改 state）。
 * 真实 step 到达（step_appended）时 streaming 已清空，合成 step 自然消失。
 */
export function withStreamingStep(state: EmployeeStreamState): SessionDetailView | null {
  const detail = state.detail;
  if (!detail || !state.streaming) return detail;
  const last = detail.steps[detail.steps.length - 1];
  if (last && last.role === 'assistant' && last.content === state.streaming) return detail;
  const maxSeq = detail.steps.reduce((max, step) => Math.max(max, step.seq), 0);
  const step: SessionStepView = {
    id: EMPLOYEE_STREAM_STEP_ID,
    seq: maxSeq + 1,
    role: 'assistant',
    content: state.streaming,
    summary: null,
    createdAt: null,
  };
  return { ...detail, steps: [...detail.steps, step] };
}

// ── IPC 载荷校验（渲染层不可信输入：坏 shape 一律忽略）──────────────────────

/** 把 IPC 来的 unknown 收敛成强类型帧；未知 kind / 缺关键字段 → null。 */
export function normalizeEmployeeStreamFrame(raw: unknown): EmployeeStreamFrame | null {
  if (!isRecord(raw)) return null;
  switch (raw.kind) {
    case 'synced': {
      const lastSeq = finiteNumber(raw.lastSeq);
      const status = text(raw.status);
      if (lastSeq === null || !status) return null;
      const frame: EmployeeStreamSyncedFrame = {
        kind: 'synced',
        lastSeq,
        status,
        activeStream: raw.activeStream === true,
      };
      if (typeof raw.sessionId === 'string') frame.sessionId = raw.sessionId;
      if (isRecord(raw.snapshot)) {
        const snapshot: EmployeeStreamSnapshot = {};
        if (typeof raw.snapshot.content === 'string') snapshot.content = raw.snapshot.content;
        if (typeof raw.snapshot.reasoning === 'string') snapshot.reasoning = raw.snapshot.reasoning;
        if (typeof raw.snapshot.phase === 'string') snapshot.phase = raw.snapshot.phase;
        frame.snapshot = snapshot;
      }
      if (raw.hasMore === true) frame.hasMore = true;
      if (raw.truncated === true) frame.truncated = true;
      // R79：服务端可选的游标 / 读游标 / 带原因重连字段（IPC 输入不可信，逐字段校验）。
      if (typeof raw.generation === 'string' && raw.generation) frame.generation = raw.generation;
      if (typeof raw.baseSequence === 'number' && Number.isFinite(raw.baseSequence)) {
        frame.baseSequence = Math.max(0, Math.trunc(raw.baseSequence));
      }
      if (typeof raw.readCursor === 'number' && Number.isFinite(raw.readCursor)) {
        frame.readCursor = Math.max(0, Math.trunc(raw.readCursor));
      }
      if (typeof raw.lostReason === 'string' && raw.lostReason) frame.lostReason = raw.lostReason;
      if (typeof raw.exitCode === 'number' && Number.isFinite(raw.exitCode)) {
        frame.exitCode = Math.trunc(raw.exitCode);
      }
      if (typeof raw.signal === 'string' && raw.signal) frame.signal = raw.signal;
      return frame;
    }
    case 'event': {
      if (!isRecord(raw.event)) return null;
      const ev = raw.event;
      const seq = finiteNumber(ev.seq);
      const kind = text(ev.kind);
      if (seq === null || !kind) return null;
      return {
        kind: 'event',
        event: {
          seq,
          kind,
          payload: isRecord(ev.payload) ? ev.payload : {},
          ...(typeof ev.createdAt === 'string' ? { createdAt: ev.createdAt } : {}),
        },
      };
    }
    case 'delta': {
      if (!isRecord(raw.delta)) return null;
      const d = raw.delta;
      const type = text(d.type);
      if (!type) return null;
      const delta: EmployeeStreamDelta = { type };
      if (typeof d.text === 'string') delta.text = d.text;
      if (typeof d.name === 'string') delta.name = d.name;
      if (d.args !== undefined) delta.args = d.args;
      if (typeof d.phase === 'string') delta.phase = d.phase;
      if (typeof d.status === 'string') delta.status = d.status;
      return { kind: 'delta', delta };
    }
    // R79：`resync`（服务端游标裁决）与 `resync_required`（队列溢出）走同一
    // 归一形状；`source` 缺省按 queue 处理（老主进程只发 resync_required）。
    case 'resync':
    case 'resync_required':
      return {
        kind: 'resync_required',
        source: raw.kind === 'resync' || raw.source === 'server' ? 'server' : 'queue',
        ...(typeof raw.sessionId === 'string' ? { sessionId: raw.sessionId } : {}),
        ...(typeof raw.reason === 'string' ? { reason: raw.reason } : {}),
        ...(typeof raw.generation === 'string' && raw.generation
          ? { generation: raw.generation }
          : {}),
        ...(typeof raw.baseSequence === 'number' && Number.isFinite(raw.baseSequence)
          ? { baseSequence: Math.max(0, Math.trunc(raw.baseSequence)) }
          : {}),
      };

    case 'lost':
      return {
        kind: 'lost',
        reason: typeof raw.reason === 'string' && raw.reason ? raw.reason : 'unknown',
        resumable: raw.resumable === true,
        ...(typeof raw.sessionId === 'string' ? { sessionId: raw.sessionId } : {}),
        ...(typeof raw.exitCode === 'number' && Number.isFinite(raw.exitCode)
          ? { exitCode: Math.trunc(raw.exitCode) }
          : {}),
        ...(typeof raw.signal === 'string' && raw.signal ? { signal: raw.signal } : {}),
      };
    case 'error': {
      if (typeof raw.message !== 'string') return null;
      return {
        kind: 'error',
        message: raw.message,
        ...(typeof raw.sessionId === 'string' ? { sessionId: raw.sessionId } : {}),
      };
    }
    case 'heartbeat':
      return { kind: 'heartbeat', at: typeof raw.at === 'number' ? raw.at : 0 };
    case 'connection': {
      const state = raw.state;
      if (state !== 'connecting' && state !== 'open' && state !== 'reconnecting') return null;
      return {
        kind: 'connection',
        state,
        ...(typeof raw.attempt === 'number' ? { attempt: raw.attempt } : {}),
        ...(typeof raw.delayMs === 'number' ? { delayMs: raw.delayMs } : {}),
        ...(typeof raw.reason === 'string' ? { reason: raw.reason } : {}),
      };
    }
    default:
      return null;
  }
}
