/**
 * R80-U2 · 中台统一连接三态（online / degraded / offline）判据与去抖/重试计划。
 *
 * 纯模块（不 import React / DOM）：所有判定可直接单测。
 *   - 三态：online（不提示）/ degraded（原因 + 倒计时）/ offline（显式 + 手动重试）
 *   - 去抖：短于 CONNECTION_DEBOUNCE_MS（~2s）的抖动不对外闪提示；恢复 online 立即生效
 *   - 自动恢复预算：CONNECTION_AUTO_RETRY_DELAYS_MS 用尽后转人工（manualOnly）
 */

export type ConnectionState = 'online' | 'degraded' | 'offline';

export type ConnectionReason =
  | 'browser_offline'
  | 'stream_lost'
  | 'stream_polling'
  | 'stream_reconnecting'
  | 'stream_connecting'
  | 'stale';

export type ConnectionStreamStatus =
  | 'connecting'
  | 'live'
  | 'polling'
  | 'reconnecting'
  | 'lost'
  | null
  | undefined;

export interface ConnectionFacts {
  /** navigator.onLine 真值（false = 浏览器离线） */
  browserOnline: boolean;
  /** 工作台实时流状态（null = 无会话/终态，不参与判定） */
  streamStatus?: ConnectionStreamStatus;
  /** 最近一次成功同步时间（ms epoch）；null = 未知，不做陈旧判定 */
  lastSyncedAt?: number | null;
  /** 当前时刻（ms epoch）；缺省 Date.now() */
  now?: number;
}

export interface ConnectionVerdict {
  state: ConnectionState;
  reason: ConnectionReason | null;
}

/** 断线去抖窗口：短于该时长的抖动不闪提示。 */
export const CONNECTION_DEBOUNCE_MS = 2000;

/** 自动恢复预算（毫秒阶梯）：走完即转人工（不无限静默重试）。 */
export const CONNECTION_AUTO_RETRY_DELAYS_MS = [5_000, 15_000, 30_000] as const;

/** live 但久未同步的陈旧阈值。 */
export const CONNECTION_STALE_MS = 120_000;

export function resolveConnectionState(
  facts: ConnectionFacts,
  options: { staleAfterMs?: number } = {},
): ConnectionVerdict {
  if (facts.browserOnline === false) return { state: 'offline', reason: 'browser_offline' };
  const status = facts.streamStatus ?? null;
  if (status === 'lost') return { state: 'offline', reason: 'stream_lost' };
  if (status === 'polling') return { state: 'degraded', reason: 'stream_polling' };
  if (status === 'reconnecting') return { state: 'degraded', reason: 'stream_reconnecting' };
  if (status === 'connecting') return { state: 'degraded', reason: 'stream_connecting' };
  if (status === 'live') {
    const last = facts.lastSyncedAt;
    const now = facts.now ?? Date.now();
    const staleAfterMs = options.staleAfterMs ?? CONNECTION_STALE_MS;
    if (typeof last === 'number' && Number.isFinite(last) && now - last > staleAfterMs) {
      return { state: 'degraded', reason: 'stale' };
    }
  }
  return { state: 'online', reason: null };
}

export interface ConnectionDebounceState {
  /** 已对外展示的状态 */
  shown: ConnectionState;
  /** 待确认的候选状态 */
  candidate: ConnectionState;
  /** 候选状态首次出现的时刻 */
  candidateSince: number;
}

export function createConnectionDebounce(now: number): ConnectionDebounceState {
  return { shown: 'online', candidate: 'online', candidateSince: now };
}

export function stepConnectionDebounce(
  prev: ConnectionDebounceState,
  next: ConnectionState,
  now: number,
  debounceMs: number = CONNECTION_DEBOUNCE_MS,
): ConnectionDebounceState {
  if (next === prev.shown) {
    return prev.candidate === prev.shown ? prev : { shown: prev.shown, candidate: next, candidateSince: now };
  }
  // 恢复 online 不延迟：提示立刻消失
  if (next === 'online') return { shown: 'online', candidate: 'online', candidateSince: now };
  if (next !== prev.candidate) return { shown: prev.shown, candidate: next, candidateSince: now };
  if (now - prev.candidateSince < debounceMs) return prev;
  return { shown: next, candidate: next, candidateSince: now };
}

export interface ConnectionRetryPlan {
  /** 已消耗的自动重试次数（0-based） */
  attempt: number;
  /** 距下一次自动重试的毫秒；null = 不再自动重试 */
  delayMs: number | null;
  /** true = 自动恢复封顶，只能人工重试 */
  manualOnly: boolean;
}

export function planConnectionRetry(attempt: number): ConnectionRetryPlan {
  const index = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  const delayMs = CONNECTION_AUTO_RETRY_DELAYS_MS[index];
  if (delayMs === undefined) return { attempt: index, delayMs: null, manualOnly: true };
  return { attempt: index, delayMs, manualOnly: false };
}

export const CONNECTION_AUTO_RETRY_LIMIT = CONNECTION_AUTO_RETRY_DELAYS_MS.length;

/** 倒计时秒数（向上取整，永不为负）；delayMs=null（已转人工）→ null。 */
export function retryCountdownSeconds(delayMs: number | null, elapsedMs: number): number | null {
  if (delayMs === null) return null;
  const remaining = delayMs - (Number.isFinite(elapsedMs) ? elapsedMs : 0);
  return remaining <= 0 ? 0 : Math.ceil(remaining / 1000);
}
/** 连接指示器运行时状态（去抖 + 自动恢复预算的单一状态机）。 */
export interface ConnectionRuntime {
  shown: ConnectionState;
  candidate: ConnectionState;
  candidateSince: number;
  reason: ConnectionReason | null;
  attempt: number;
  deadlineAt: number | null;
  manualOnly: boolean;
}

export const INITIAL_CONNECTION_RUNTIME: ConnectionRuntime = {
  shown: 'online',
  candidate: 'online',
  candidateSince: 0,
  reason: null,
  attempt: 0,
  deadlineAt: null,
  manualOnly: false,
};

/** 每次 tick 的纯推进：返回新运行时 + 是否应触发一次自动重试。 */
export function advanceConnectionRuntime(
  prev: ConnectionRuntime,
  verdict: ConnectionVerdict,
  now: number,
  options: { debounceMs?: number; delaysMs?: readonly number[] } = {},
): { runtime: ConnectionRuntime; fireRetry: boolean } {
  const debounceMs = options.debounceMs ?? CONNECTION_DEBOUNCE_MS;
  const delays = options.delaysMs ?? CONNECTION_AUTO_RETRY_DELAYS_MS;

  const deb = stepConnectionDebounce(
    { shown: prev.shown, candidate: prev.candidate, candidateSince: prev.candidateSince },
    verdict.state,
    now,
    debounceMs,
  );
  let next: ConnectionRuntime = { ...prev, ...deb };

  if (deb.shown === 'online') {
    if (
      prev.shown !== 'online' ||
      prev.attempt !== 0 ||
      prev.deadlineAt !== null ||
      prev.manualOnly ||
      prev.reason !== null
    ) {
      next = { ...next, reason: null, attempt: 0, deadlineAt: null, manualOnly: false };
    }
    return { runtime: next, fireRetry: false };
  }

  if (prev.shown === 'online') {
    // 刚进入可见的非 online 态：开启自动恢复预算
    const first = delays[0] ?? null;
    next = {
      ...next,
      reason: verdict.reason,
      attempt: 0,
      deadlineAt: first === null ? null : now + first,
      manualOnly: first === null,
    };
  } else if (verdict.state === deb.shown) {
    next = { ...next, reason: verdict.reason };
  }

  let fireRetry = false;
  if (next.deadlineAt !== null && now >= next.deadlineAt) {
    const attempt = next.attempt + 1;
    const delay = delays[attempt] ?? null;
    fireRetry = true;
    next = {
      ...next,
      attempt,
      deadlineAt: delay === null ? null : now + delay,
      manualOnly: delay === null,
    };
  }
  return { runtime: next, fireRetry };
}

/** 距下次自动重试的秒数（向上取整）；无倒计时（online / 已转人工 / 未排程）→ null。 */
export function connectionCountdownSeconds(deadlineAt: number | null, now: number): number | null {
  if (deadlineAt === null) return null;
  const remaining = deadlineAt - now;
  if (!Number.isFinite(remaining)) return null;
  return remaining <= 0 ? 0 : Math.ceil(remaining / 1000);
}
