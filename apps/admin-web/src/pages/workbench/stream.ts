/**
 * Pure helpers for applying workbench session snapshots and SSE frames.
 *
 * Kept separate from React so the delta semantics can be unit-tested without
 * mounting a page. Every reducer is immutable and ignores malformed frames.
 */
import type {
  WorkbenchApprovalItem,
  WorkbenchSessionDetail,
  WorkbenchStep,
  WorkbenchToolCall,
} from './types';
import { stripActorPrefix } from './format';
import { isTerminalStatus } from './session-status';

export type WorkbenchStreamStatus = 'connecting' | 'live' | 'polling' | 'lost';

/** 与后端 `AgentStreamLostReason` 同值的白名单；白名单外的值不透传。 */
export type WorkbenchStreamLostReason =
  | 'worker_exit'
  | 'network_lost'
  | 'generation_lost'
  | 'server_shutdown';

export interface WorkbenchDeltaFrame {
  type: string;
  seq?: number;
  lastSeq?: number;
  step?: unknown;
  toolCall?: unknown;
  approval?: unknown;
  artifact?: unknown;
  text?: string;
  delta?: string;
  phase?: string;
  status?: string;
  message?: string;
  session?: unknown;
  snapshot?: unknown;
  truncated?: boolean;
  hasMore?: boolean;
  /** `lost` 帧 / `synced.lostReason`：断流原因（解析时按白名单归一）。 */
  lostReason?: string;
  /** `synced.readCursor`：当前 viewer 已读到的最大事件 seq（0 合法；缺失 = 未知）。 */
  readCursor?: number;
  /** `lost` 帧载荷。 */
  reason?: string;
  resumable?: boolean;
  exitCode?: number;
  signal?: string;
  /** 双游标元数据（`synced` 可选字段）。 */
  generation?: string;
  baseSequence?: number;
  name?: string;
  toolName?: string;
  toolCallId?: string;
  args?: unknown;
  argsPreview?: string | null;
  outputPreview?: string | null;
  errorSummary?: string | null;
  [key: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function mergeStep(steps: WorkbenchStep[], incoming: WorkbenchStep): WorkbenchStep[] {
  const idx = steps.findIndex((s) => s.seq === incoming.seq);
  if (idx < 0) return [...steps, incoming].sort((a, b) => a.seq - b.seq);
  const next = [...steps];
  next[idx] = { ...next[idx], ...incoming };
  return next;
}

function parseStep(value: unknown): WorkbenchStep | null {
  if (!isRecord(value) || typeof value.seq !== 'number' || typeof value.role !== 'string') return null;
  const content = asString(value.content);
  const preview = asString(value.contentPreview);
  return {
    seq: value.seq,
    role: value.role,
    ...(content !== null ? { content: stripActorPrefix(value.role, content) } : {}),
    ...(preview !== null ? { contentPreview: stripActorPrefix(value.role, preview) } : {}),
    ...(typeof value.createdAt === 'string' ? { createdAt: value.createdAt } : {}),
  };
}

function mergeToolCall(items: WorkbenchToolCall[], incoming: WorkbenchToolCall): WorkbenchToolCall[] {
  const key = (item: WorkbenchToolCall) => item.id ?? item.toolName;
  const idx = items.findIndex((item) => key(item) === key(incoming));
  if (idx < 0) return [...items, incoming];
  const next = [...items];
  const merged = { ...next[idx], ...incoming };
  // 增量帧可能不带新 DTO 关联字段：缺省（null/undefined）时不抹掉已有值。
  if (merged.callId == null && next[idx].callId != null) merged.callId = next[idx].callId;
  if (merged.approvalId == null && next[idx].approvalId != null) merged.approvalId = next[idx].approvalId;
  next[idx] = merged;
  return next;
}

export function parseToolCall(value: unknown): WorkbenchToolCall | null {
  if (!isRecord(value) || typeof value.toolName !== 'string') return null;
  return {
    id: asString(value.id) ?? undefined,
    callId: asString(value.callId),
    approvalId: asString(value.approvalId),
    toolName: value.toolName,
    status: asString(value.status) ?? 'unknown',
    argsPreview: asString(value.argsPreview),
    outputPreview: asString(value.outputPreview),
    errorSummary: asString(value.errorSummary),
    createdAt: asString(value.createdAt),
    stateChangedAt: asString(value.stateChangedAt),
  };
}

export function parseApproval(value: unknown): WorkbenchApprovalItem | null {
  if (!isRecord(value) || typeof value.approvalKey !== 'string') return null;
  return {
    approvalKey: value.approvalKey,
    toolName: asString(value.toolName) ?? 'tool',
    status: asString(value.status) ?? 'pending',
    reason: asString(value.reason),
    argsDigest: asString(value.argsDigest),
    preview: asString(value.preview),
    callId: asString(value.callId),
    decidedBy: asString(value.decidedBy),
    decidedAt: asString(value.decidedAt),
    createdAt: asString(value.createdAt),
    canDecide: value.canDecide === true,
    canWithdraw: value.canWithdraw === true,
    reviewUrl: asString(value.reviewUrl),
    ...(typeof value.sessionGrantEligible === 'boolean'
      ? { sessionGrantEligible: value.sessionGrantEligible }
      : {}),
  };
}

function mergeApproval(items: WorkbenchApprovalItem[], incoming: WorkbenchApprovalItem): WorkbenchApprovalItem[] {
  const idx = items.findIndex((item) => item.approvalKey === incoming.approvalKey);
  if (idx < 0) return [incoming, ...items];
  const next = [...items];
  const merged = { ...next[idx], ...incoming };
  // 增量帧可能不带新 DTO 旁路字段：缺省（null/undefined）时不抹掉已有值。
  if (merged.preview == null && next[idx].preview != null) merged.preview = next[idx].preview;
  if (merged.callId == null && next[idx].callId != null) merged.callId = next[idx].callId;
  if (merged.decidedAt == null && next[idx].decidedAt != null) merged.decidedAt = next[idx].decidedAt;
  next[idx] = merged;
  return next;
}

function frameText(frame: WorkbenchDeltaFrame): string {
  return frame.text ?? frame.delta ?? '';
}

/**
 * Free-text delta frames (token/reasoning) have no seq. They belong to the
 * step being streamed now: keep appending while the tail step already has the
 * same role, otherwise open a new step after the highest known seq.
 *
 * The tail step can be the user message that started this turn (`step_appended`
 * is published before the LLM call), so appending blindly to `steps[last].seq`
 * would move the model's answer into the user's bubble and change its role.
 */
function deltaStepSeq(steps: WorkbenchStep[], role: string): number {
  const last = steps[steps.length - 1];
  if (last && last.role === role) return last.seq;
  return steps.reduce((max, step) => Math.max(max, step.seq), 0) + 1;
}

function previewArgs(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return null;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

/**
 * Backend `delta` frames carry `{type:'tool_call_delta',name,args}` and durable
 * `event` frames carry tool identity inside `payload.payload`. Normalize both
 * into the existing tool-call reducer instead of dropping them.
 */
function frameToolCall(frame: WorkbenchDeltaFrame): WorkbenchToolCall | null {
  const direct = parseToolCall(frame.toolCall);
  if (direct) return direct;
  if (
    frame.type !== 'tool_call_delta'
    && frame.type !== 'tool_call_recorded'
    && frame.type !== 'tool_call_status_changed'
  ) return null;
  const toolName = asString(frame.name) ?? asString(frame.toolName);
  if (!toolName) return null;
  return parseToolCall({
    id: asString(frame.id) ?? asString(frame.toolCallId),
    toolName,
    status: asString(frame.status)
      ?? (frame.type === 'tool_call_delta' ? 'in_flight' : 'unknown'),
    argsPreview: asString(frame.argsPreview) ?? previewArgs(frame.args),
    outputPreview: asString(frame.outputPreview),
    errorSummary: asString(frame.errorSummary),
    createdAt: asString(frame.createdAt),
    stateChangedAt: asString(frame.stateChangedAt),
  });
}

/**
 * Apply durable frames / deltas to the current snapshot.
 * Unknown frame types are ignored: a resync must follow for real gaps.
 */
export function applyWorkbenchFrame(
  current: WorkbenchSessionDetail,
  frame: WorkbenchDeltaFrame,
): WorkbenchSessionDetail {
  let next = current;
  const step = parseStep(frame.step);
  if (step) {
    next = { ...next, steps: mergeStep(next.steps, step) };
  }

  const toolCall = frameToolCall(frame);
  if (toolCall) {
    next = { ...next, toolCalls: mergeToolCall(next.toolCalls, toolCall) };
  }

  const approval = parseApproval(frame.approval);
  if (approval) {
    next = { ...next, approvalItems: mergeApproval(next.approvalItems, approval) };
  }

  const text = frameText(frame);
  if (text && frame.type.includes('delta')) {
    // Delta frames from the realtime channel carry no seq: append to the
    // current streaming step of the same role instead of contaminating the
    // last persisted step (often the user message that started this turn).
    const role = frame.type.startsWith('reasoning') ? 'reasoning' : 'assistant';
    const explicitSeq = typeof frame.seq === 'number' ? frame.seq : null;
    let seq = explicitSeq ?? deltaStepSeq(next.steps, role);
    let previous = next.steps.find((s) => s.seq === seq);
    // A durable delta with an explicit seq must never overwrite a step of a
    // different role (event seq and step seq are independent namespaces).
    if (previous && previous.role !== role) {
      seq = deltaStepSeq(next.steps, role);
      // `deltaStepSeq` may return the tail step's seq when that step already
      // has the target role; re-resolve after rewriting `seq`, otherwise the
      // existing content is overwritten instead of appended.
      previous = next.steps.find((s) => s.seq === seq);
    }
    // R274: a durable event seq identifies exactly one token_delta. When the
    // replay queue overlaps the live stream the same seq can arrive twice;
    // re-appending would double the text. If the target step already exists
    // for this explicit seq (and still matches the role), the event was
    // already applied — skip it. The role-conflict path above rewrites `seq`
    // away from `explicitSeq`, so it stays appendable; seq-less realtime
    // deltas (which carry no event seq) also stay appendable.
    const alreadyApplied = explicitSeq !== null && seq === explicitSeq && !!previous;
    if (!alreadyApplied) {
      const content = `${previous?.content ?? ''}${text}`;
      next = { ...next, steps: mergeStep(next.steps, { seq, role, content }) };
    }
  }

  if (frame.type.includes('phase') && frame.phase) {
    next = { ...next, phase: frame.phase };
  }

  // `tool_call_*` payload.status is the tool status, never the session status.
  if (frame.status && !frame.type.startsWith('tool_call')) {
    next = { ...next, status: frame.status };
  }

  const snapshot = parseSessionSnapshot(frame.session ?? frame.snapshot);
  if (snapshot) {
    next = { ...next, ...snapshot };
  }

  return next;
}

/** Parse partial session projections carried by status/phase frames. */
export function parseSessionSnapshot(value: unknown): Partial<WorkbenchSessionDetail> | null {
  if (!isRecord(value)) return null;
  const out: Partial<WorkbenchSessionDetail> = {};
  const sink = out as unknown as Record<string, unknown>;
  for (const key of ['sessionId', 'title', 'status', 'phase', 'errorMessage', 'waitingFor', 'createdBy', 'createdAt', 'updatedAt'] as const) {
    const text = asString(value[key]);
    if (text !== null) sink[key] = text;
  }
  if (isRecord(value.approvals)) out.approvals = value.approvals as Record<string, number>;
  if ('conclusion' in value) out.conclusion = value.conclusion;
  const steps = Array.isArray(value.steps) ? value.steps.map(parseStep).filter((s): s is WorkbenchStep => s !== null) : [];
  if (steps.length > 0) out.steps = steps;
  const toolCalls = Array.isArray(value.toolCalls)
    ? value.toolCalls.map(parseToolCall).filter((t): t is WorkbenchToolCall => t !== null)
    : [];
  if (toolCalls.length > 0) out.toolCalls = toolCalls;
  const approvalItems = Array.isArray(value.approvalItems)
    ? value.approvalItems.map(parseApproval).filter((a): a is WorkbenchApprovalItem => a !== null)
    : [];
  if (approvalItems.length > 0) out.approvalItems = approvalItems;
  return Object.keys(out).length > 0 ? out : null;
}

const TERMINAL_EVENT_KINDS = new Set([
  'succeeded', 'failed', 'aborted', 'budget_exceeded',
]);

function numericField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function durableStatus(kind: string, payload: Record<string, unknown>): string | null {
  const status = asString(payload.status);
  if (status) return status;
  if (kind === 'session_started' || kind === 'session_running') return 'running';
  if (TERMINAL_EVENT_KINDS.has(kind)) return kind;
  return null;
}

/**
 * Backend replay/realtime durable frame: `event: event` with payload
 * `{seq, kind, payload, createdAt}`. `kind` is the reducer type; the nested
 * `payload` carries token/status/tool facts. Never send `kind` as its own SSE
 * event name — that was the original contract mismatch.
 */
function normalizeDurableEvent(parsed: Record<string, unknown>): WorkbenchDeltaFrame {
  const kind = asString(parsed.kind) ?? 'event';
  const payload = isRecord(parsed.payload) ? parsed.payload : {};
  const out: WorkbenchDeltaFrame = { ...parsed, type: kind };
  const seq = numericField(parsed.seq);
  if (seq !== undefined) out.seq = seq;

  switch (kind) {
    case 'token_delta':
    case 'reasoning_delta': {
      out.text = asString(payload.text) ?? asString(payload.delta) ?? '';
      break;
    }
    case 'phase_changed': {
      out.phase = asString(payload.phase) ?? '';
      break;
    }
    case 'status_changed':
    case 'session_status_changed':
    case 'session_started':
    case 'session_running':
    case 'session_finished':
    case 'succeeded':
    case 'failed':
    case 'aborted':
    case 'budget_exceeded': {
      const status = durableStatus(kind, payload);
      if (status) out.status = status;
      break;
    }
    case 'tool_call_delta': {
      const toolName = asString(payload.name) ?? asString(payload.toolName);
      if (toolName) {
        out.toolCall = {
          toolName,
          status: 'in_flight',
          argsPreview: previewArgs(payload.args),
        };
      }
      delete out.status;
      break;
    }
    case 'tool_call_recorded':
    case 'tool_call_status_changed': {
      const toolName = asString(payload.toolName);
      if (toolName) {
        out.toolCall = {
          id: asString(payload.toolCallId) ?? undefined,
          toolName,
          status: asString(payload.status) ?? 'unknown',
          outputPreview: asString(payload.errorMessage) ?? undefined,
          errorSummary: asString(payload.errorMessage) ?? undefined,
        };
      }
      delete out.status;
      break;
    }
    case 'approval_requested':
    case 'approval_decided': {
      const approvalKey = asString(payload.approvalKey);
      if (approvalKey) {
        out.approval = {
          approvalKey,
          toolName: asString(payload.toolName) ?? 'tool',
          status: asString(payload.status) ?? 'pending',
          reason: asString(payload.reason),
          decidedBy: asString(payload.decidedBy),
          createdAt: asString(payload.createdAt),
        };
      }
      delete out.status;
      break;
    }
    case 'step_appended':
    case 'step_recorded': {
      if (isRecord(payload.step)) {
        out.step = payload.step;
      } else {
        const stepSeq = numericField(payload.stepSeq);
        const role = asString(payload.role);
        if (stepSeq !== undefined && role) {
          const content = asString(payload.content);
          const preview = asString(payload.contentPreview);
          out.step = {
            seq: stepSeq,
            role,
            ...(content ? { content: stripActorPrefix(role, content) } : {}),
            ...(preview ? { contentPreview: stripActorPrefix(role, preview) } : {}),
          };
        }
      }
      delete out.status;
      break;
    }
    default:
      break;
  }
  return out;
}

/** Backend `event: delta` payload is the delta object itself (`AgentDeltaFrame`). */
function normalizeDeltaEvent(parsed: Record<string, unknown>): WorkbenchDeltaFrame {
  const payload = isRecord(parsed.payload) ? parsed.payload : parsed;
  const type = asString(payload.type) ?? 'delta';
  const out: WorkbenchDeltaFrame = { ...parsed, ...payload, type };
  if (type === 'token_delta' || type === 'reasoning_delta') {
    out.text = asString(payload.text) ?? asString(payload.delta) ?? '';
  } else if (type === 'phase_changed') {
    out.phase = asString(payload.phase) ?? '';
  } else if (type === 'status_changed') {
    out.status = asString(payload.status) ?? '';
  } else if (type === 'tool_call_delta') {
    const toolName = asString(payload.name) ?? asString(payload.toolName);
    if (toolName) {
      out.toolCall = {
        toolName,
        status: 'in_flight',
        argsPreview: previewArgs(payload.args),
      };
    }
    delete out.status;
  }
  return out;
}

/** Backend `event: synced` boundary; carries replay cursor and truncation flags. */
function normalizeSyncedEvent(parsed: Record<string, unknown>): WorkbenchDeltaFrame {
  const payload = isRecord(parsed.payload) ? parsed.payload : parsed;
  const out: WorkbenchDeltaFrame = { ...parsed, ...payload, type: 'synced' };
  const lastSeq = numericField(payload.lastSeq) ?? numericField(parsed.lastSeq);
  if (lastSeq !== undefined) out.lastSeq = lastSeq;
  const status = asString(payload.status);
  if (status) out.status = status;
  else delete out.status;
  out.hasMore = payload.hasMore === true;
  out.truncated = payload.truncated === true || out.hasMore === true;
  return out;
}

/** Payload parser shared by the unnamed `message` frame and named events. */
export function parseWorkbenchFrame(
  /**
   * EventSource 的原生事件（如具名 `error`）不是 MessageEvent，`e.data` 为
   * `undefined`；未命名 `message` 帧在断流重连瞬间也可能给空串。两者都必须
   * 在解析边界被挡掉，否则 `.trim()` 会把异常抛进 SSE 回调，整页变红。
   */
  data: string | null | undefined,
  sseEventName?: string,
): WorkbenchDeltaFrame | null {
  if (typeof data !== 'string' || !data.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(data);
    if (!isRecord(parsed)) return null;
    const eventName = sseEventName ?? asString(parsed.event);
    if (eventName === 'event') return normalizeDurableEvent(parsed);
    if (eventName === 'delta') return normalizeDeltaEvent(parsed);
    if (eventName === 'synced') return normalizeSyncedEvent(parsed);
    if (eventName === 'resync' || eventName === 'resync_required' || eventName === 'error') {
      const payload = isRecord(parsed.payload) ? parsed.payload : {};
      return {
        ...parsed,
        ...payload,
        type: eventName,
        message: asString(payload.message) ?? asString(parsed.message) ?? undefined,
      };
    }
    if (eventName === 'lost') {
      const payload = isRecord(parsed.payload) ? parsed.payload : {};
      return {
        ...parsed,
        ...payload,
        type: 'lost',
        reason: asString(payload.reason) ?? asString(parsed.reason) ?? undefined,
        resumable: payload.resumable === false || parsed.resumable === false ? false : true,
      };
    }
    const type = asString(parsed.type) ?? eventName ?? 'message';
    return { ...parsed, type };
  } catch {
    return null;
  }
}

const WORKBENCH_LOST_REASONS: readonly WorkbenchStreamLostReason[] = [
  'worker_exit',
  'network_lost',
  'generation_lost',
  'server_shutdown',
];

export function normalizeWorkbenchLostReason(value: unknown): WorkbenchStreamLostReason | null {
  for (const reason of WORKBENCH_LOST_REASONS) {
    if (value === reason) return reason;
  }
  return null;
}

export interface WorkbenchStreamLostInfo {
  reason: WorkbenchStreamLostReason;
  resumable: boolean;
  exitCode?: number;
  signal?: string;
}

/** `lost` 帧载荷归一；原因不在白名单内返回 null（不渲染服务端内部 token）。 */
export function parseWorkbenchStreamLost(
  frame: WorkbenchDeltaFrame,
): WorkbenchStreamLostInfo | null {
  const reason = normalizeWorkbenchLostReason(frame.reason ?? frame.lostReason);
  if (!reason) return null;
  const info: WorkbenchStreamLostInfo = { reason, resumable: frame.resumable !== false };
  if (typeof frame.exitCode === 'number' && Number.isFinite(frame.exitCode)) {
    info.exitCode = frame.exitCode;
  }
  if (typeof frame.signal === 'string' && frame.signal) info.signal = frame.signal;
  return info;
}

/** 读游标：0 合法（一条未读）；缺失/负数/非数 = null（未知），调用方必须沿用旧行为。 */
export function normalizeReadCursor(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : null;
}

/** null = 未知；true/false = 已知游标下的确定性判断。 */
export function hasUnreadBeyondCursor(
  lastSeq: number,
  readCursor: number | null | undefined,
): boolean | null {
  const cursor = normalizeReadCursor(readCursor);
  if (cursor === null) return null;
  const last = typeof lastSeq === 'number' && Number.isFinite(lastSeq)
    ? Math.max(0, Math.trunc(lastSeq))
    : 0;
  return last > cursor;
}

export function maxObservedSeq(detail: WorkbenchSessionDetail): number {
  const stepSeq = detail.steps.reduce((max, step) => Math.max(max, step.seq), 0);
  return stepSeq;
}

/**
 * R259：`synced` 边界的 REST 快照可能落后于本地流式尾部（最后一拍 delta 尚未
 * 落库）。全量 replace 会把已显示的 assistant/reasoning 文本截短，因此按
 * `step.seq` + role 合并：同一步本地更长时保留本地，服务端更长/新增步骤才采用。
 */
function longerText(
  local: string | null | undefined,
  server: string | null | undefined,
): string | null | undefined {
  const localLength = typeof local === 'string' ? local.length : 0;
  const serverLength = typeof server === 'string' ? server.length : 0;
  if (localLength > serverLength) return local;
  return server !== undefined ? server : local;
}

function mergeSyncedStep(local: WorkbenchStep, server: WorkbenchStep): WorkbenchStep {
  // seq 是步骤身份；role 不一致说明服务端已把该序号落成另一条消息，不能
  // 把本地助手文本塞进服务端权威步骤里。
  if (local.role !== server.role) return server;
  const merged: WorkbenchStep = { ...server };
  const content = longerText(local.content, server.content);
  if (content !== undefined) merged.content = content;
  const preview = longerText(local.contentPreview, server.contentPreview);
  if (preview !== undefined) merged.contentPreview = preview;
  merged.createdAt = server.createdAt ?? local.createdAt ?? null;
  return merged;
}

/** 按 seq 合并服务端快照与本地流式步骤；本地独有的尾部步骤保留（尚未落库）。 */
export function mergeSyncedSteps(
  localSteps: WorkbenchStep[],
  serverSteps: WorkbenchStep[],
): WorkbenchStep[] {
  const bySeq = new Map<number, WorkbenchStep>();
  for (const step of serverSteps) bySeq.set(step.seq, { ...step });
  for (const step of localSteps) {
    const server = bySeq.get(step.seq);
    bySeq.set(step.seq, server ? mergeSyncedStep(step, server) : { ...step });
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function stateTime(value: string | null | undefined): number {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : 0;
}

function mergeSyncedToolCall(local: WorkbenchToolCall, server: WorkbenchToolCall): WorkbenchToolCall {
  // 同一把工具调用：REST 是权威，但本地 stateChangedAt 更新时保留本地状态
  // （REST 请求在途期间可能又收到 tool_call_status_changed）。
  const merged: WorkbenchToolCall = stateTime(local.stateChangedAt) > stateTime(server.stateChangedAt)
    ? { ...server, ...local }
    : { ...server };
  // callId/approvalId 是 R31 新 DTO 字段：本地较新时可能没带它们，用两侧互补避免丢失。
  const callId = merged.callId ?? local.callId ?? server.callId;
  if (callId !== undefined) merged.callId = callId;
  const approvalId = merged.approvalId ?? local.approvalId ?? server.approvalId;
  if (approvalId !== undefined) merged.approvalId = approvalId;
  return merged;
}

/** 工具调用按 `id ?? toolName` 合并：服务端列表为主，保留本地尚未落库的行。 */
export function mergeSyncedToolCalls(
  localCalls: WorkbenchToolCall[],
  serverCalls: WorkbenchToolCall[],
): WorkbenchToolCall[] {
  const keyOf = (call: WorkbenchToolCall) => call.id ?? call.toolName;
  const byKey = new Map<string, WorkbenchToolCall>();
  for (const call of serverCalls) byKey.set(keyOf(call), { ...call });
  for (const call of localCalls) {
    const server = byKey.get(keyOf(call));
    byKey.set(keyOf(call), server ? mergeSyncedToolCall(call, server) : { ...call });
  }
  return [...byKey.values()];
}

function mergeSyncedApprovals(local: WorkbenchApprovalItem[], server: WorkbenchApprovalItem[]): WorkbenchApprovalItem[] {
  const byKey = new Map<string, WorkbenchApprovalItem>();
  for (const item of server) byKey.set(item.approvalKey, { ...item });
  for (const item of local) {
    const existing = byKey.get(item.approvalKey);
    if (!existing) {
      // 已知审批键以服务端状态为准；本地独有的增量行（尚未进 REST）不能丢。
      byKey.set(item.approvalKey, { ...item });
      continue;
    }
    // 服务端状态权威；但旧快照可能缺席 R31 新字段，不能让缺省值抹掉本地已有的值。
    const merged = { ...existing };
    if (merged.preview == null && item.preview != null) merged.preview = item.preview;
    if (merged.callId == null && item.callId != null) merged.callId = item.callId;
    if (merged.decidedAt == null && item.decidedAt != null) merged.decidedAt = item.decidedAt;
    byKey.set(item.approvalKey, merged);
  }
  return [...byKey.values()];
}

/**
 * `synced` 帧的 REST 快照与本地 detail 合并。除步骤外还处理工具调用/审批
 * 增量行、stepCount/toolCallCount 以及本地已落定的终态，避免一次慢查询把
 * 界面从「已完成」打回「运行中」。
 */
export function mergeSyncedDetail(
  local: WorkbenchSessionDetail | null,
  server: WorkbenchSessionDetail,
): WorkbenchLiveTextDetail {
  if (!local) return server;
  // 终态 REST 带完整落库文本，是权威 steps：本地流式/快照文本一律让位，
  // 否则「本地更长」会把 mid-stream 的临时文本永久留在终态时间线里。
  const serverTerminal = isTerminalStatus(server.status);
  const steps = serverTerminal ? server.steps : mergeSyncedSteps(local.steps, server.steps);
  const toolCalls = mergeSyncedToolCalls(local.toolCalls, server.toolCalls);
  const approvalItems = mergeSyncedApprovals(local.approvalItems, server.approvalItems);
  const keepLocalTerminal = isTerminalStatus(local.status) && !isTerminalStatus(server.status);
  const localConclusionPresent = local.conclusion !== null && local.conclusion !== undefined;
  const serverConclusionPresent = server.conclusion !== null && server.conclusion !== undefined;
  // 生产读面把 conclusion 投影为 `resultJson ?? null`：滞后的 running 快照
  // 会带 null，不能覆盖本地终态里已有的结论。
  const conclusion = localConclusionPresent && (keepLocalTerminal || !serverConclusionPresent)
    ? local.conclusion
    : serverConclusionPresent
      ? server.conclusion
      : local.conclusion;
  const live = local as WorkbenchLiveTextDetail;
  return {
    ...server,
    // 观测字段只在非终态保留：终态由权威 steps 收敛，避免累计文本残影。
    ...(!serverTerminal && live.liveStreamText !== undefined
      ? { liveStreamText: live.liveStreamText } : {}),
    ...(!serverTerminal && live.liveReasoningText !== undefined
      ? { liveReasoningText: live.liveReasoningText } : {}),
    status: keepLocalTerminal ? local.status : server.status,
    conclusion,
    errorMessage: server.errorMessage ?? local.errorMessage,
    waitingFor: server.waitingFor ?? local.waitingFor,
    phase: server.phase ?? local.phase,
    createdBy: server.createdBy ?? local.createdBy,
    stepCount: Math.max(server.stepCount ?? 0, steps.length),
    steps,
    toolCallCount: Math.max(server.toolCallCount ?? 0, toolCalls.length),
    toolCalls,
    approvals: server.approvals ?? local.approvals,
    approvalItems,
    usage: server.usage ?? local.usage,
  };
}

/** `synced.snapshot` 契约：mid-stream 刷新时补回的累计文本/推理/阶段。 */
export interface WorkbenchLiveSnapshot {
  content?: string;
  reasoning?: string;
  phase?: string;
}

/**
 * R261：`synced.snapshot` 的 content/reasoning 是**会话级累计**文本（后端
 * `ActiveStreamAccumulator` 只在终态清空），没有 step 边界。工具循环等一轮里
 * 出现多次 LLM 调用时，累计文本无法归属到某个具体 step —— 塞进尾部 assistant
 * step 会把上一轮的正文重复一遍。这类文本只落到 detail 上的观测字段，
 * **绝不写进 steps**；steps 仍由增量 delta 帧与终态 REST 权威快照驱动。
 */
export interface WorkbenchLiveTextDetail extends WorkbenchSessionDetail {
  liveStreamText?: string;
  liveReasoningText?: string;
}

/**
 * 最后一个 user step 之后是否夹着 tool/system 等非文本步骤。
 * 有 ⇒ 当前处于 tool-loop（user → assistant(tool call) → tool → assistant streaming），
 * 尾部 assistant 是上一轮或新开一轮，累计快照都不能按「尾部同类 step」归属。
 */
function hasInterleavedToolStep(steps: WorkbenchStep[]): boolean {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const role = steps[i].role;
    if (role === 'user') return false;
    if (role !== 'assistant' && role !== 'reasoning') return true;
  }
  return false;
}

export function parseWorkbenchLiveSnapshot(value: unknown): WorkbenchLiveSnapshot | null {
  if (!isRecord(value)) return null;
  const out: WorkbenchLiveSnapshot = {};
  // 空串不是可用的累计文本：它既不能补回内容，也不能证明 REST 已无新增数据。
  // 只有非空字符串才把 snapshot 视为权威、允许调用方跳过 REST。
  const content = asString(value.content);
  if (content !== null) out.content = content;
  const reasoning = asString(value.reasoning);
  if (reasoning !== null) out.reasoning = reasoning;
  const phase = asString(value.phase);
  if (phase !== null) out.phase = phase;
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * 单轮（最后一个 user step 之后没有 tool 步骤）的快照归属：累计文本等于当前
 * LLM 回合文本，按「尾部同类 step」覆盖式取更长；没有目标步骤时新建一步。
 * tool-loop 由 `mergeWorkbenchLiveSnapshot` 提前分流，不会走到这里。
 */
function mergeSnapshotRole(
  detail: WorkbenchSessionDetail,
  role: 'assistant' | 'reasoning',
  text: string,
): WorkbenchSessionDetail {
  // 只找当前回合（最后一个 user step 之后）的同类步骤：更早回合的 assistant
  // 不能吃掉本回合快照；尾部没有同类步骤时在最大 seq 之后新建一步。
  let targetIndex = -1;
  for (let i = detail.steps.length - 1; i >= 0; i -= 1) {
    const step = detail.steps[i];
    if (step.role === 'user') break;
    if (step.role === role) {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex >= 0) {
    const target = detail.steps[targetIndex];
    if ((target.content ?? '').length >= text.length) return detail;
    const nextSteps = [...detail.steps];
    nextSteps[targetIndex] = { ...target, content: text };
    return {
      ...detail,
      steps: nextSteps,
      stepCount: Math.max(detail.stepCount ?? 0, nextSteps.length),
    };
  }
  if (!text) return detail;
  const maxSeq = detail.steps.reduce((max, step) => Math.max(max, step.seq), 0);
  const nextSteps = [...detail.steps, { seq: maxSeq + 1, role, content: text }];
  return {
    ...detail,
    steps: nextSteps,
    stepCount: Math.max(detail.stepCount ?? 0, nextSteps.length),
  };
}

/**
 * 用 `synced.snapshot` 的累计文本合并本地 detail（覆盖式取更长，绝不缩短）。
 * 先 reasoning 后 assistant，保持「思考步骤在前、回答步骤在后」的时间线顺序。
 *
 * 两条边界：终态让位给 REST 权威 steps；tool-loop 的会话级累计文本只进观测
 * 字段，不写 steps（避免把上一轮正文重复进 assistant step）。
 */
export function mergeWorkbenchLiveSnapshot(
  detail: WorkbenchSessionDetail,
  snapshot: WorkbenchLiveSnapshot,
): WorkbenchLiveTextDetail {
  let next: WorkbenchLiveTextDetail = detail;
  if (snapshot.phase) next = { ...next, phase: snapshot.phase };
  // 终态会话的落库文本已由 REST steps 全量承载；迟到的 snapshot 不得再改 steps。
  if (isTerminalStatus(detail.status)) return next;
  if (hasInterleavedToolStep(detail.steps)) {
    if (snapshot.reasoning !== undefined) next = { ...next, liveReasoningText: snapshot.reasoning };
    if (snapshot.content !== undefined) next = { ...next, liveStreamText: snapshot.content };
    return next;
  }
  if (snapshot.reasoning !== undefined) {
    next = mergeSnapshotRole(next, 'reasoning', snapshot.reasoning);
  }
  if (snapshot.content !== undefined) {
    next = mergeSnapshotRole(next, 'assistant', snapshot.content);
  }
  return next;
}
