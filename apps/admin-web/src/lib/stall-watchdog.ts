/**
 * R110-X3 · 卡住看门狗可控时钟纯函数模型（不 import React / DOM，不设真实定时器）。
 *
 * 借 R6 createArmableStallWatchdog 的 arm/touch/disarm/stop 四态与
 * R12 background-stall.ts 的「仅进展事件折进活动快照 / executionId 拒绝旧执行迟到事件 /
 * 等待授权不算真卡住 / 超远到期分段等待」口径，供后续接入真实轮询与诊断入口。
 */

export const STALL_WATCHDOG_DEFAULTS = {
  /** 首次闲置提醒阈值（15 分钟） */
  idleMs: 15 * 60_000,
  /** 硬卡住判定阈值（4 小时） */
  timeoutMs: 4 * 60 * 60_000,
  /** 最大定时器等待分段（2^31-1 ms，防止超远到期变忙循环） */
  maxTimerDelayMs: 2_147_483_647,
  /** 最小检查间隔（250ms） */
  minCheckDelayMs: 250,
  /** 待审批工具 id 限幅（其余只给个数，避免提醒无限变长） */
  maxPendingApprovalIds: 5,
} as const;

export type StallWatchdogStatus = 'idle' | 'armed' | 'stopped';
export type StallVerdictKind = 'idle' | 'stopped' | 'active' | 'idle-warning' | 'waiting-approval' | 'stalled';
export type StallEventKind = 'progress' | 'approval-wait' | 'approval-resume';

export interface StallWatchdogThresholds {
  readonly idleMs: number;
  readonly timeoutMs: number;
}

export interface StallWatchdogState extends StallWatchdogThresholds {
  readonly status: StallWatchdogStatus;
  readonly executionId: string | null;
  /** 最近一次「有进展」的时间戳；等待审批不会刷新它 */
  readonly lastProgressAt: number | null;
  readonly waitingForApproval: boolean;
  readonly pendingApprovalIds: readonly string[];
  readonly pendingApprovalCount: number;
}

export interface StallWatchdogVerdict extends StallWatchdogThresholds {
  readonly kind: StallVerdictKind;
  readonly elapsedMs: number;
  /** 等待审批或终态/停用时为 false；只有真正卡住为 true */
  readonly isRealStall: boolean;
}

export interface StallWatchdogEvent {
  readonly executionId: string;
  readonly atMs: number;
  readonly kind?: StallEventKind;
  readonly approvalId?: string | null;
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** 校验阈值：任一非法或 timeoutMs < idleMs 一律返回 null（fail-closed，不猜默认值）。 */
export function sanitizeStallThresholds(input: {
  idleMs?: unknown;
  timeoutMs?: unknown;
}): StallWatchdogThresholds | null {
  if (!isFinitePositive(input.idleMs) || !isFinitePositive(input.timeoutMs)) return null;
  if (input.timeoutMs < input.idleMs) return null;
  return Object.freeze({ idleMs: input.idleMs, timeoutMs: input.timeoutMs });
}

export function createStallWatchdog(
  thresholds: Partial<StallWatchdogThresholds> = {},
): StallWatchdogState {
  const safe = sanitizeStallThresholds({
    idleMs: thresholds.idleMs ?? STALL_WATCHDOG_DEFAULTS.idleMs,
    timeoutMs: thresholds.timeoutMs ?? STALL_WATCHDOG_DEFAULTS.timeoutMs,
  }) ?? STALL_WATCHDOG_DEFAULTS;
  return Object.freeze({
    status: 'idle',
    executionId: null,
    lastProgressAt: null,
    waitingForApproval: false,
    pendingApprovalIds: Object.freeze([]),
    pendingApprovalCount: 0,
    ...safe,
  });
}

/** arm 新执行；stopped 后不再重启（fail-closed），同执行重复 arm 不改变已有进展时间。 */
export function armStallWatchdog(
  state: StallWatchdogState,
  executionId: string,
  atMs: number,
): StallWatchdogState {
  if (state.status === 'stopped') return state;
  if (typeof executionId !== 'string' || !executionId.trim() || !Number.isFinite(atMs)) return state;
  if (state.status === 'armed' && state.executionId === executionId) return state;
  return Object.freeze({
    ...state,
    status: 'armed',
    executionId,
    lastProgressAt: atMs,
    waitingForApproval: false,
    pendingApprovalIds: Object.freeze([]),
    pendingApprovalCount: 0,
  });
}

/** touch 只刷新有进展事件；旧 executionId 的迟到事件一律忽略，等待审批不刷新进展时间。 */
export function noteStallProgress(
  state: StallWatchdogState,
  event: StallWatchdogEvent,
): StallWatchdogState {
  // executionId 校验是防「旧执行迟到事件污染新执行」的核心不变量。
  if (state.status !== 'armed' || state.executionId !== event.executionId) return state;
  if (!Number.isFinite(event.atMs)) return state;
  const kind: StallEventKind = event.kind ?? 'progress';
  if (state.lastProgressAt !== null && event.atMs < state.lastProgressAt) return state;

  if (kind === 'progress') {
    return Object.freeze({
      ...state,
      lastProgressAt: event.atMs,
      waitingForApproval: false,
      pendingApprovalIds: Object.freeze([]),
      pendingApprovalCount: 0,
    });
  }
  if (kind === 'approval-resume') {
    return Object.freeze({
      ...state,
      lastProgressAt: event.atMs,
      waitingForApproval: false,
      pendingApprovalIds: Object.freeze([]),
      pendingApprovalCount: 0,
    });
  }
  // approval-wait：记录等待审批但不算真实进展，也不让看门狗误判为真卡住。
  const ids = [...state.pendingApprovalIds];
  const isNewApproval =
    typeof event.approvalId === 'string' &&
    event.approvalId.trim() !== '' &&
    !ids.includes(event.approvalId);
  if (isNewApproval && event.approvalId) ids.push(event.approvalId);
  const capped = ids.slice(0, STALL_WATCHDOG_DEFAULTS.maxPendingApprovalIds);
  return Object.freeze({
    ...state,
    waitingForApproval: true,
    pendingApprovalIds: Object.freeze(capped),
    pendingApprovalCount: Math.max(
      state.pendingApprovalCount + (isNewApproval ? 1 : 0),
      capped.length,
    ),
  });
}

/** disarm 只解除告警资格，保持 executionId/lastProgressAt 供后续 touch 复用。 */
export function disarmStallWatchdog(state: StallWatchdogState): StallWatchdogState {
  if (state.status !== 'armed') return state;
  return Object.freeze({ ...state, status: 'idle' });
}

/** stop 终止看门狗；终态后 arm/touch 均不可复活。 */
export function stopStallWatchdog(state: StallWatchdogState): StallWatchdogState {
  if (state.status === 'stopped') return state;
  return Object.freeze({
    ...state,
    status: 'stopped',
    waitingForApproval: false,
    pendingApprovalIds: Object.freeze([]),
    pendingApprovalCount: 0,
  });
}

/** 可控时间求值：idle 与 timeout 分级；等待审批豁免真卡住但不豁免 idle-warning 记录。 */
export function evaluateStallWatchdog(
  state: StallWatchdogState,
  nowMs: number,
): StallWatchdogVerdict {
  const base = {
    idleMs: state.idleMs,
    timeoutMs: state.timeoutMs,
    elapsedMs: 0,
    isRealStall: false,
  };
  if (state.status === 'stopped') return Object.freeze({ ...base, kind: 'stopped' });
  if (state.status !== 'armed' || state.executionId === null || state.lastProgressAt === null) {
    return Object.freeze({ ...base, kind: 'idle' });
  }
  const elapsedMs = Math.max(0, nowMs - state.lastProgressAt);
  // 等待审批优先豁免：无论闲置多久都不画成「真卡住」，而是提示等待授权。
  if (state.waitingForApproval) {
    return Object.freeze({ ...base, elapsedMs, kind: 'waiting-approval' });
  }
  if (elapsedMs >= state.timeoutMs) {
    return Object.freeze({ ...base, elapsedMs, kind: 'stalled', isRealStall: true });
  }
  if (elapsedMs >= state.idleMs) {
    return Object.freeze({ ...base, elapsedMs, kind: 'idle-warning' });
  }
  return Object.freeze({ ...base, elapsedMs, kind: 'active' });
}

/** 下次检查延迟：分段等待，超远到期也不会返回超大 setTimeout（防忙循环）。 */
export function nextStallCheckDelayMs(
  state: StallWatchdogState,
  nowMs: number,
  maxTimerDelayMs: number = STALL_WATCHDOG_DEFAULTS.maxTimerDelayMs,
): number | null {
  if (state.status !== 'armed' || state.lastProgressAt === null) return null;
  const cap = isFinitePositive(maxTimerDelayMs) ? maxTimerDelayMs : STALL_WATCHDOG_DEFAULTS.maxTimerDelayMs;
  const elapsedMs = Math.max(0, nowMs - state.lastProgressAt);
  const remaining = Math.max(0, state.idleMs - elapsedMs);
  return Math.min(Math.max(remaining, STALL_WATCHDOG_DEFAULTS.minCheckDelayMs), cap);
}
