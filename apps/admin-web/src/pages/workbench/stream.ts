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

export type WorkbenchStreamStatus = 'connecting' | 'live' | 'polling';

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
  next[idx] = { ...next[idx], ...incoming };
  return next;
}

function parseToolCall(value: unknown): WorkbenchToolCall | null {
  if (!isRecord(value) || typeof value.toolName !== 'string') return null;
  return {
    id: asString(value.id) ?? undefined,
    toolName: value.toolName,
    status: asString(value.status) ?? 'unknown',
    argsPreview: asString(value.argsPreview),
    outputPreview: asString(value.outputPreview),
    errorSummary: asString(value.errorSummary),
    createdAt: asString(value.createdAt),
    stateChangedAt: asString(value.stateChangedAt),
  };
}

function parseApproval(value: unknown): WorkbenchApprovalItem | null {
  if (!isRecord(value) || typeof value.approvalKey !== 'string') return null;
  return {
    approvalKey: value.approvalKey,
    toolName: asString(value.toolName) ?? 'tool',
    status: asString(value.status) ?? 'pending',
    reason: asString(value.reason),
    argsDigest: asString(value.argsDigest),
    decidedBy: asString(value.decidedBy),
    createdAt: asString(value.createdAt),
    canDecide: value.canDecide === true,
    canWithdraw: value.canWithdraw === true,
    reviewUrl: asString(value.reviewUrl),
  };
}

function mergeApproval(items: WorkbenchApprovalItem[], incoming: WorkbenchApprovalItem): WorkbenchApprovalItem[] {
  const idx = items.findIndex((item) => item.approvalKey === incoming.approvalKey);
  if (idx < 0) return [incoming, ...items];
  const next = [...items];
  next[idx] = { ...next[idx], ...incoming };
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
    let seq = typeof frame.seq === 'number' ? frame.seq : deltaStepSeq(next.steps, role);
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
    const content = `${previous?.content ?? ''}${text}`;
    next = { ...next, steps: mergeStep(next.steps, { seq, role, content }) };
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
  for (const key of ['sessionId', 'title', 'status', 'phase', 'errorMessage', 'waitingFor', 'createdAt', 'updatedAt'] as const) {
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
    if (eventName === 'resync_required' || eventName === 'error') {
      const payload = isRecord(parsed.payload) ? parsed.payload : {};
      return {
        ...parsed,
        ...payload,
        type: eventName,
        message: asString(payload.message) ?? asString(parsed.message) ?? undefined,
      };
    }
    const type = asString(parsed.type) ?? eventName ?? 'message';
    return { ...parsed, type };
  } catch {
    return null;
  }
}

export function maxObservedSeq(detail: WorkbenchSessionDetail): number {
  const stepSeq = detail.steps.reduce((max, step) => Math.max(max, step.seq), 0);
  return stepSeq;
}
