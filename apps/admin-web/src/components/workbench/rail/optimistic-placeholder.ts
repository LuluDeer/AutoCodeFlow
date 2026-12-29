/**
 * R16 · 会话栏乐观占位行状态机（净室实现，纯函数 + 定时清理）。
 *
 * 会话已创建但列表尚未到达时，在最近时间位置显示「会话初始化中」占位行；
 * 真会话到达即返回 none（原地替换不跳动）。超时切到失败态，失败态再过
 * `failedTtlMs` 或被主动关闭后彻底移除，绝不留下幽灵行。
 */
export const RAIL_OPTIMISTIC_TIMEOUT_MS = 12_000;
export const RAIL_OPTIMISTIC_FAILED_TTL_MS = 8_000;

export type OptimisticPlaceholderPhase = 'none' | 'initializing' | 'failed';
export type OptimisticPlaceholderReason = 'timeout' | 'list-error' | null;

export interface ResolveOptimisticPlaceholderArgs {
  activeId: string | null;
  sessions: readonly { sessionId: string }[];
  state: string;
  startedAt: number | null;
  now: number;
  dismissed: boolean;
  timeoutMs?: number;
  failedTtlMs?: number;
}

export interface OptimisticPlaceholderResult {
  phase: OptimisticPlaceholderPhase;
  reason: OptimisticPlaceholderReason;
  /** 距离下一次状态切换的毫秒数；null 表示无需定时器。 */
  nextTickMs: number | null;
}

export function resolveOptimisticPlaceholder({
  activeId,
  sessions,
  state,
  startedAt,
  now,
  dismissed,
  timeoutMs = RAIL_OPTIMISTIC_TIMEOUT_MS,
  failedTtlMs = RAIL_OPTIMISTIC_FAILED_TTL_MS,
}: ResolveOptimisticPlaceholderArgs): OptimisticPlaceholderResult {
  const idle: OptimisticPlaceholderResult = { phase: 'none', reason: null, nextTickMs: null };
  if (dismissed || !activeId || startedAt === null) return idle;
  // 真会话到达 ⇒ 占位行立即消失，由真行原地接管。
  if (sessions.some((item) => item.sessionId === activeId)) return idle;

  const timeout = Math.max(0, timeoutMs);
  const ttl = Math.max(0, failedTtlMs);
  const elapsed = Math.max(0, now - startedAt);

  if (state === 'error') {
    return elapsed >= timeout + ttl
      ? idle
      : { phase: 'failed', reason: 'list-error', nextTickMs: Math.max(0, timeout + ttl - elapsed) };
  }
  if (elapsed >= timeout) {
    return elapsed >= timeout + ttl
      ? idle
      : { phase: 'failed', reason: 'timeout', nextTickMs: Math.max(0, timeout + ttl - elapsed) };
  }
  return {
    phase: 'initializing',
    reason: null,
    nextTickMs: Math.max(1, timeout - elapsed),
  };
}
