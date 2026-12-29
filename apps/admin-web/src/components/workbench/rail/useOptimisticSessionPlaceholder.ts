/**
 * R16 · 乐观占位行 hook：把纯状态机接到 React 时钟并负责定时清理。
 *
 * 仅对「尚未在列表中出现过的当前会话」启用占位；已见过的会话在列表刷新期间
 * 不误报「会话初始化中」。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  resolveOptimisticPlaceholder,
  type OptimisticPlaceholderResult,
} from './optimistic-placeholder';

export interface UseOptimisticSessionPlaceholderArgs {
  activeId: string | null;
  sessions: readonly { sessionId: string }[];
  state: string;
  timeoutMs?: number;
  failedTtlMs?: number;
  /** 列表刷新入口，供失败态「重试」使用。 */
  onRetry?: () => void;
}

export interface OptimisticSessionPlaceholder extends OptimisticPlaceholderResult {
  dismiss: () => void;
  retry: () => void;
}

export function useOptimisticSessionPlaceholder({
  activeId,
  sessions,
  state,
  timeoutMs,
  failedTtlMs,
  onRetry,
}: UseOptimisticSessionPlaceholderArgs): OptimisticSessionPlaceholder {
  const seenIdsRef = useRef<Set<string>>(
    new Set(sessions.map((item) => item.sessionId)),
  );
  for (const item of sessions) seenIdsRef.current.add(item.sessionId);

  const isEligible = Boolean(activeId) && !seenIdsRef.current.has(activeId as string);
  const trackedId = isEligible ? activeId : null;

  const [startedAt, setStartedAt] = useState<number | null>(() =>
    trackedId ? Date.now() : null,
  );
  const [dismissed, setDismissed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const trackedIdRef = useRef(trackedId);

  useEffect(() => {
    if (trackedIdRef.current === trackedId) return;
    trackedIdRef.current = trackedId;
    setStartedAt(trackedId ? Date.now() : null);
    setDismissed(false);
    setNow(Date.now());
  }, [trackedId]);

  const result = useMemo(
    () =>
      resolveOptimisticPlaceholder({
        activeId: trackedId,
        sessions,
        state,
        startedAt,
        now,
        dismissed,
        timeoutMs,
        failedTtlMs,
      }),
    [trackedId, sessions, state, startedAt, now, dismissed, timeoutMs, failedTtlMs],
  );

  useEffect(() => {
    if (result.nextTickMs === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), result.nextTickMs);
    return () => window.clearTimeout(timer);
  }, [result.nextTickMs, result.phase, result.reason, startedAt, trackedId]);

  const dismiss = useCallback(() => setDismissed(true), []);
  const retry = useCallback(() => {
    setDismissed(false);
    setStartedAt(Date.now());
    setNow(Date.now());
    onRetry?.();
  }, [onRetry]);

  return { ...result, dismiss, retry };
}
