/**
 * R101-O1 · 幂等 GET 的有界瞬态重试接线（消费 R100-N2 纯函数模型）。
 *
 * 仅处理 HTTP 429 / 502 / 503 / 504 的幂等 GET；非幂等写请求、401/403、业务错误码、
 * skipRetry 与轮询 signal 一律不进入本路径。延迟由 nextTransientRetryDelay
 * 决定（Retry-After 优先且受单次上限约束 + 指数抖动 + 总时长预算），
 * 睡眠期间 AbortSignal 中止会立即以 abort reason 拒绝，不吞取消。
 */
import type { AxiosError } from 'axios';
import {
  nextTransientRetryDelay,
  TRANSIENT_RETRY_DEFAULTS,
  type TransientRetryDecision,
} from '../lib/transient-retry-delay';

export interface TransientGetRetryPlan {
  decision: TransientRetryDecision;
  delayMs: number;
}

function readRetryAfterHeader(err: AxiosError): string | null {
  const headers = err.response?.headers as unknown as
    | { get?: (name: string) => unknown; [key: string]: unknown }
    | undefined;
  if (!headers) return null;
  const raw = typeof headers.get === 'function'
    ? headers.get('retry-after')
    : headers['retry-after'] ?? headers['Retry-After'];
  return typeof raw === 'string' ? raw : null;
}

/** 为幂等 GET 的 429/5xx 计算下一次重试计划；不可重试返回 null。 */
export function planTransientGetRetry(
  err: AxiosError,
  retryCount: number,
  startedAt: number,
  now: number = Date.now(),
): TransientGetRetryPlan | null {
  const config = err.config;
  const status = err.response?.status;
  if (!config || !err.response || typeof status !== 'number') return null;
  if ((config.method || 'get').toLowerCase() !== 'get') return null;
  // F-41 安全不变量保留：HTTP 500 是应用层确定性故障（如坏 id 的 DB cast），
  // 501/505 等亦非网关暂态；只有 429 限流与 502/503/504 网关暂态值得有界重试。
  if (!(status === 429 || status === 502 || status === 503 || status === 504)) return null;
  if (config.skipRetry === true || config.signal?.aborted) return null;
  const decision = nextTransientRetryDelay(
    {
      status,
      retryAfter: readRetryAfterHeader(err),
      now,
      elapsedMs: Math.max(0, now - startedAt),
      jitter: Math.random(),
    },
    retryCount,
    {
      maxDelayMs: TRANSIENT_RETRY_DEFAULTS.maxDelayMs,
      totalBudgetMs: TRANSIENT_RETRY_DEFAULTS.totalBudgetMs,
    },
  );
  if (!decision.retryable || decision.delayMs === null) return null;
  return { decision, delayMs: decision.delayMs };
}

/** 可中止的重试等待：signal 中止时立即按 abort reason 拒绝并清理定时器。 */
export function sleepBeforeRetry(delayMs: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const abortReason = () =>
      signal?.reason ?? new DOMException('Request aborted', 'AbortError');
    if (signal?.aborted) {
      reject(abortReason());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    function onAbort(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(abortReason());
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}