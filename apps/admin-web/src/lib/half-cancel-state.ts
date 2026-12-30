/**
 * R113-A2 · 跨 RPC 半取消态防复活纯函数模型（不 import React / DOM / 后端）。
 *
 * 借 R12 feedbackSubmissionJob.ts 的 cancelRequested 跨 RPC 闸门与 ticketCreated 分档口径：
 *  - 创建请求返回后若已收到取消，绝不恢复旧 job、不继续上传附件；
 *  - 按「已创建 / 未创建 / 不确定」分档提示，避免半完成后重试造成重复工单。
 *
 * 所有状态深度冻结、operationId 归属校验、非法迁移 fail-closed（不猜、不复活）。
 */

export type HalfCancelPhase =
  | 'idle'
  | 'creating'
  | 'created'
  | 'canceling'
  | 'canceled'
  | 'completed'
  | 'failed';

export type HalfCancelEventType =
  | 'start'
  | 'cancel-request'
  | 'create-resolved'
  | 'create-rejected'
  | 'complete'
  | 'post-create-failed';

export type HalfCancelEvent =
  | { readonly type: 'start'; readonly operationId: string }
  | { readonly type: 'cancel-request'; readonly operationId?: string }
  | { readonly type: 'create-resolved'; readonly operationId: string; readonly ticketId: string }
  | { readonly type: 'create-rejected'; readonly operationId: string }
  | { readonly type: 'complete'; readonly operationId: string }
  | { readonly type: 'post-create-failed'; readonly operationId: string };

/** 已创建证据分档：submitted=已创建工单，not-submitted=确认无副作用，uncertain=创建 RPC 未落定 */
export type TicketCreatedTier = 'submitted' | 'not-submitted' | 'uncertain';
export type HalfCancelHint = 'open-existing' | 'verify-existing' | 'safe-retry' | 'in-progress';

export interface HalfCancelState {
  readonly phase: HalfCancelPhase;
  readonly operationId: string | null;
  /** 单调闸门：一旦 cancelRequested 为 true，永不复位 */
  readonly cancelRequested: boolean;
  /** 仅 create-resolved 被接受后置 true；取消后的迟到创建只记证据，不推进 phase */
  readonly ticketCreated: boolean;
  readonly ticketId: string | null;
  /** 创建 RPC 结局是否已观测（迟到成功/拒绝均算已观测） */
  readonly createSettled: boolean;
  readonly lastEvent: HalfCancelEventType | null;
}

export interface HalfCancelDecision {
  readonly state: HalfCancelState;
  /** 是否发生真实状态或证据变化（用于幂等判定） */
  readonly changed: boolean;
  /** 是否允许继续上传附件 / 恢复旧 job；cancelRequested 后恒 false */
  readonly continueAllowed: boolean;
  /** 是否允许重新发起全新提交（只有确认无副作用的 not-submitted 档为真） */
  readonly resubmitAllowed: boolean;
  readonly tier: TicketCreatedTier;
  readonly hint: HalfCancelHint;
}

const PHASES: ReadonlySet<string> = new Set<HalfCancelPhase>([
  'idle', 'creating', 'created', 'canceling', 'canceled', 'completed', 'failed',
]);
const EVENT_TYPES: ReadonlySet<string> = new Set<HalfCancelEventType>([
  'start', 'cancel-request', 'create-resolved', 'create-rejected', 'complete', 'post-create-failed',
]);
const TERMINAL_PHASES: ReadonlySet<HalfCancelPhase> = new Set(['canceled', 'completed', 'failed']);
const MAX_ID_LENGTH = 200;

function isValidId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

export function sanitizeOperationId(value: unknown): string | null {
  return isValidId(value) ? value : null;
}

function freeze<T extends object>(value: T): Readonly<T> {
  return Object.freeze(value);
}

export function createHalfCancelState(): HalfCancelState {
  return freeze({
    phase: 'idle',
    operationId: null,
    cancelRequested: false,
    ticketCreated: false,
    ticketId: null,
    createSettled: false,
    lastEvent: null,
  });
}

export function isHalfCancelTerminal(state: HalfCancelState): boolean {
  return TERMINAL_PHASES.has(state.phase);
}

/** 状态不合法时一律收敛到 fail-closed 的已取消态，不放行任何续跑或重试。 */
function sanitizeState(state: unknown): HalfCancelState | null {
  if (!state || typeof state !== 'object') return null;
  const s = state as Record<string, unknown>;
  if (typeof s.phase !== 'string' || !PHASES.has(s.phase)) return null;
  if (s.operationId !== null && !isValidId(s.operationId)) return null;
  if (s.ticketId !== null && !isValidId(s.ticketId)) return null;
  if (typeof s.cancelRequested !== 'boolean' || typeof s.ticketCreated !== 'boolean') return null;
  if (typeof s.createSettled !== 'boolean') return null;
  if (s.lastEvent !== null && (typeof s.lastEvent !== 'string' || !EVENT_TYPES.has(s.lastEvent))) return null;
  if (s.phase === 'idle' && s.operationId !== null) return null;
  if (s.ticketCreated && s.ticketId === null) return null;
  if (s.cancelRequested && s.phase === 'idle') return null;
  // 已通过校验的状态原样返回（保持恒等引用，便于幂等判定）；新状态构造时再冻结。
  return state as unknown as HalfCancelState;
}

function failClosedState(): HalfCancelState {
  return freeze({
    phase: 'canceled',
    operationId: null,
    cancelRequested: true,
    ticketCreated: false,
    ticketId: null,
    createSettled: true,
    lastEvent: null,
  });
}

export function ticketCreatedTier(state: HalfCancelState): TicketCreatedTier {
  if (state.ticketCreated) return 'submitted';
  if (!state.cancelRequested) return state.phase === 'idle' ? 'not-submitted' : 'uncertain';
  if (!state.createSettled) return 'uncertain';
  return 'not-submitted';
}

export function halfCancelGuidance(state: HalfCancelState): {
  readonly tier: TicketCreatedTier;
  readonly continueAllowed: boolean;
  readonly resubmitAllowed: boolean;
  readonly hint: HalfCancelHint;
} {
  const tier = ticketCreatedTier(state);
  const continueAllowed = !state.cancelRequested && !isHalfCancelTerminal(state) && (state.phase === 'created');
  const resubmitAllowed = tier === 'not-submitted' && (state.phase === 'canceled' || state.phase === 'failed');
  const hint: HalfCancelHint = tier === 'submitted'
    ? 'open-existing'
    : tier === 'uncertain'
      ? 'verify-existing'
      : resubmitAllowed
        ? 'safe-retry'
        : 'in-progress';
  return { tier, continueAllowed, resubmitAllowed, hint };
}

function decision(state: HalfCancelState, changed: boolean): HalfCancelDecision {
  return freeze({ state, changed, ...halfCancelGuidance(state) });
}

/**
 * 纯状态迁移；任何非法输入/归属不匹配/非法迁移一律返回原状态（fail-closed）。
 * cancelRequested 闸门是不可逆的：一旦置位，create-resolved / complete 绝不推进到 created/completed。
 */
export function applyHalfCancelEvent(
  rawState: HalfCancelState,
  event: HalfCancelEvent,
): HalfCancelDecision {
  const state = sanitizeState(rawState);
  if (!state) {
    const d = decision(failClosedState(), true);
    // 状态已被污染时连「安全重试」都不放行，交由人工核对已有副作用。
    return freeze({ ...d, resubmitAllowed: false, hint: 'verify-existing' as HalfCancelHint });
  }
  if (!event || typeof event !== 'object' || typeof event.type !== 'string' || !EVENT_TYPES.has(event.type)) {
    return decision(state, false);
  }

  // 归属校验：start 负责确立 operationId；其余带 operationId 的事件必须与当前操作一致。
  if (event.type !== 'cancel-request' && event.type !== 'start') {
    const opId = sanitizeOperationId(event.operationId);
    if (!opId || opId !== state.operationId) return decision(state, false);
  } else if (event.operationId !== undefined) {
    const opId = sanitizeOperationId(event.operationId);
    if (!opId || (state.operationId !== null && opId !== state.operationId)) return decision(state, false);
  }

  switch (event.type) {
    case 'start': {
      const opId = sanitizeOperationId(event.operationId);
      if (!opId) return decision(state, false);
      if (state.phase === 'idle') {
        return decision(freeze({ ...state, phase: 'creating', operationId: opId, lastEvent: 'start' }), true);
      }
      // 同一 operationId 的重复 start 幂等；不同 operationId 或终态后重启 fail-closed。
      if (state.operationId === opId && !isHalfCancelTerminal(state) && !state.cancelRequested) {
        return decision(state, false);
      }
      return decision(state, false);
    }
    case 'cancel-request': {
      if (isHalfCancelTerminal(state)) return decision(state, false);
      if (state.cancelRequested) return decision(state, false);
      const phase: HalfCancelPhase = state.phase === 'idle' ? 'canceled' : 'canceling';
      return decision(
        freeze({
          ...state,
          phase,
          cancelRequested: true,
          createSettled: state.phase === 'idle' ? true : state.createSettled,
          lastEvent: 'cancel-request',
        }),
        true,
      );
    }
    case 'create-resolved': {
      const ticketId = sanitizeOperationId(event.ticketId);
      if (!ticketId) return decision(state, false);
      if (state.createSettled) {
        // 重复的迟到创建事件：只补 ticketCreated 证据（若此前为空），绝不复活。
        if (!state.ticketCreated && state.cancelRequested) {
          return decision(freeze({ ...state, ticketCreated: true, ticketId, lastEvent: 'create-resolved' }), true);
        }
        return decision(state, false);
      }
      if (state.cancelRequested) {
        // 核心闸门：取消已请求，即使后端稍后返回 ticket，也不恢复旧 job、不续传附件。
        return decision(
          freeze({
            ...state,
            phase: 'canceled',
            ticketCreated: true,
            ticketId,
            createSettled: true,
            lastEvent: 'create-resolved',
          }),
          true,
        );
      }
      if (state.phase === 'idle') return decision(state, false);
      return decision(
        freeze({ ...state, phase: 'created', ticketCreated: true, ticketId, createSettled: true, lastEvent: 'create-resolved' }),
        true,
      );
    }
    case 'create-rejected': {
      if (state.createSettled) return decision(state, false);
      if (state.phase === 'idle') return decision(state, false);
      const phase: HalfCancelPhase = state.cancelRequested ? 'canceled' : 'failed';
      return decision(
        freeze({ ...state, phase, createSettled: true, lastEvent: 'create-rejected' }),
        true,
      );
    }
    case 'complete': {
      if (state.cancelRequested) return decision(state, false);
      if (state.phase !== 'created') return decision(state, false);
      return decision(freeze({ ...state, phase: 'completed', lastEvent: 'complete' }), true);
    }
    case 'post-create-failed': {
      if (state.cancelRequested) return decision(state, false);
      if (state.phase !== 'created') return decision(state, false);
      return decision(freeze({ ...state, phase: 'failed', lastEvent: 'post-create-failed' }), true);
    }
  }
}