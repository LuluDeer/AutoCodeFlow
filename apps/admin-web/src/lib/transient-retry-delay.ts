/**
 * R100-N2 · HTTP 瞬态失败重试延迟纯函数模型（不 import React / DOM）。
 *
 * 与 components/connection/connection-status.ts 的固定 [5,15,30]s 自动预算互补：
 * 本模型负责带 Retry-After 的 HTTP 瞬态失败（429 / 503 / 5xx / 408）——
 * Retry-After 秒值或 HTTP-date 优先且受单次上限约束，其余走指数退避 + 有界抖动，
 * 并在累计时间预算耗尽时停止（null / stop-budget），不做无限静默重试。
 */

export type TransientStatusClass =
  | 'rate-limit'
  | 'unavailable'
  | 'server-error'
  | 'timeout'
  | 'non-transient'
  | 'unknown';

export type TransientRetrySource =
  | 'retry-after'
  | 'exponential'
  | 'stop-budget'
  | 'stop-non-transient';

export interface TransientRetryFacts {
  /** HTTP 状态码；null/undefined 视为 unknown，不自动重试（fail-closed） */
  status?: number | null;
  /** Retry-After 头（非负秒数或 HTTP-date）；非法/负值安全回退指数退避 */
  retryAfter?: string | null;
  /** 当前时刻（ms epoch）；缺省 Date.now() */
  now?: number;
  /** 自首次失败起已耗时（ms）；缺省 0 */
  elapsedMs?: number;
  /** 确定性抖动 [0,1)；缺省 Math.random() */
  jitter?: number;
}

export interface TransientRetryOptions {
  baseMs?: number;
  factor?: number;
  maxDelayMs?: number;
  totalBudgetMs?: number;
  jitterRatio?: number;
}

export interface TransientRetryDecision {
  retryable: boolean;
  /** 下次重试等待毫秒；null = 停止重试 */
  delayMs: number | null;
  source: TransientRetrySource;
  /** 用于指数退避的 0-based 尝试序号 */
  attempt: number;
}

export const TRANSIENT_RETRY_DEFAULTS = {
  baseMs: 1000,
  factor: 2,
  maxDelayMs: 30_000,
  totalBudgetMs: 120_000,
  jitterRatio: 0.25,
} as const;

/** 把状态码分流，便于 UI/遥测区分限流、不可用与一般 5xx。 */
export function classifyTransientStatus(status: number | null | undefined): TransientStatusClass {
  if (typeof status !== 'number' || !Number.isFinite(status)) return 'unknown';
  const code = Math.floor(status);
  if (code === 429) return 'rate-limit';
  if (code === 503) return 'unavailable';
  if (code >= 500 && code <= 599) return 'server-error';
  if (code === 408) return 'timeout';
  return 'non-transient';
}

function isTransientStatusClass(cls: TransientStatusClass): boolean {
  return cls === 'rate-limit' || cls === 'unavailable' || cls === 'server-error' || cls === 'timeout';
}

function clampFinite(value: number | undefined, fallback: number, min: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min ? value : fallback;
}

/** 解析 Retry-After（非负秒数或 HTTP-date）；负/非法/过去时间返回 null 安全回退。 */
export function parseRetryAfterMs(raw: string | null | undefined, now: number): number | null {
  if (typeof raw !== 'string' || !Number.isFinite(now)) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isFinite(dateMs)) return null;
  const delta = dateMs - now;
  return delta >= 0 ? Math.round(delta) : null;
}

/** 指数退避 + 有界抖动，结果落在 [0, maxDelayMs]。 */
export function computeExponentialDelayMs(
  attempt: number,
  options: TransientRetryOptions = {},
  jitter = 0.5,
): number {
  const baseMs = clampFinite(options.baseMs, TRANSIENT_RETRY_DEFAULTS.baseMs, 1);
  const factor = clampFinite(options.factor, TRANSIENT_RETRY_DEFAULTS.factor, 1);
  const maxDelayMs = clampFinite(options.maxDelayMs, TRANSIENT_RETRY_DEFAULTS.maxDelayMs, 1);
  const jitterRatio = clampFinite(options.jitterRatio, TRANSIENT_RETRY_DEFAULTS.jitterRatio, 0);
  const safeRatio = Math.min(jitterRatio, 1);
  const safeJitter = Number.isFinite(jitter) ? Math.min(1, Math.max(0, jitter)) : 0.5;
  const index = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  // 指数封顶，避免 factor ** index 溢出 Infinity
  const exponent = Math.min(index, 32);
  const raw = Math.min(baseMs * Math.pow(factor, exponent), maxDelayMs);
  const offset = 1 + (safeJitter * 2 - 1) * safeRatio;
  return Math.round(Math.min(Math.max(raw * offset, 0), maxDelayMs));
}

/** 计算下一次瞬态重试延迟；总预算耗尽或非瞬态状态码返回 delayMs=null。 */
export function nextTransientRetryDelay(
  facts: TransientRetryFacts,
  attempt: number,
  options: TransientRetryOptions = {},
): TransientRetryDecision {
  const index = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  const maxDelayMs = clampFinite(options.maxDelayMs, TRANSIENT_RETRY_DEFAULTS.maxDelayMs, 1);
  const totalBudgetMs = clampFinite(options.totalBudgetMs, TRANSIENT_RETRY_DEFAULTS.totalBudgetMs, 1);
  const elapsedMs = clampFinite(facts.elapsedMs, 0, 0);
  const remaining = totalBudgetMs - elapsedMs;

  if (!isTransientStatusClass(classifyTransientStatus(facts.status))) {
    return { retryable: false, delayMs: null, source: 'stop-non-transient', attempt: index };
  }
  if (remaining <= 0) {
    return { retryable: true, delayMs: null, source: 'stop-budget', attempt: index };
  }

  const now = facts.now ?? Date.now();
  const retryAfterMs = parseRetryAfterMs(facts.retryAfter, now);
  const baseDelay =
    retryAfterMs !== null
      ? Math.min(retryAfterMs, maxDelayMs)
      : computeExponentialDelayMs(index, options, facts.jitter);
  const bounded = Math.min(baseDelay, remaining);
  if (bounded <= 0) {
    return { retryable: true, delayMs: null, source: 'stop-budget', attempt: index };
  }
  return {
    retryable: true,
    delayMs: Math.round(bounded),
    source: retryAfterMs !== null ? 'retry-after' : 'exponential',
    attempt: index,
  };
}
