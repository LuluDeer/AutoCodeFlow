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

export interface EmployeeStreamState {
  detail: SessionDetailView | null;
  /** 已应用的最大 durable event seq（fromSeq 游标；去重判据）。 */
  lastSeq: number;
  /** 尚未落 step 的 token 累积（由 withStreamingStep 渲染成尾部草稿 step）。 */
  streaming: string;
}

export function emptyEmployeeStreamState(): EmployeeStreamState {
  return { detail: null, lastSeq: 0, streaming: '' };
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

function applySynced(
  state: EmployeeStreamState,
  frame: EmployeeStreamSyncedFrame,
): EmployeeStreamMergeResult {
  const lastSeq = Math.max(state.lastSeq, Number.isFinite(frame.lastSeq) ? frame.lastSeq : 0);
  const resync = frame.truncated === true || frame.hasMore === true;
  if (!state.detail) return { state: { ...state, lastSeq }, resync };
  const detail = cloneDetail(state.detail);
  detail.session.status = frame.status;
  const streaming = TERMINAL_STATUSES.has(frame.status) ? '' : snapshotStreaming(detail, frame.snapshot);
  return { state: { ...state, detail, lastSeq, streaming }, resync };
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
      return { state: { ...base, detail, streaming: '' }, resync: false };
    }

    case 'status_changed':
    case 'session_status_changed': {
      const status = text(payload.status);
      if (!status) return { state: base, resync: false };
      const detail = cloneDetail(state.detail);
      detail.session.status = status;
      return {
        state: { ...base, detail, ...(TERMINAL_STATUSES.has(status) ? { streaming: '' } : {}) },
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
      state: { ...state, detail, ...(TERMINAL_STATUSES.has(status) ? { streaming: '' } : {}) },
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
    case 'resync_required':
      return { state, resync: true };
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
    case 'resync_required':
      return {
        kind: 'resync_required',
        ...(typeof raw.sessionId === 'string' ? { sessionId: raw.sessionId } : {}),
        ...(typeof raw.reason === 'string' ? { reason: raw.reason } : {}),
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
