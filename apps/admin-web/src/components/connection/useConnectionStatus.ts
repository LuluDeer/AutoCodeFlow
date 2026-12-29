/**
 * R80-U2 · 连接事实 → 三态视图 hook。
 * 订阅 navigator.onLine 的 online/offline 事件，并用纯状态机推进去抖与自动恢复预算。
 * 仅当对外展示态非 online 时挂载定时器；回到 online 立即停表，避免残留定时器。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  INITIAL_CONNECTION_RUNTIME,
  advanceConnectionRuntime,
  connectionCountdownSeconds,
  resolveConnectionState,
  type ConnectionReason,
  type ConnectionRuntime,
  type ConnectionState,
  type ConnectionStreamStatus,
  type ConnectionVerdict,
} from './connection-status';

export interface UseConnectionStatusOptions {
  streamStatus?: ConnectionStreamStatus;
  lastSyncedAt?: number | null;
  /** 倒计时到点时触发（自动恢复尝试）；手动重试走 retryNow */
  onAutoRetry?: () => void;
  debounceMs?: number;
  /** 注入时钟（测试用） */
  now?: () => number;
}

export interface ConnectionStatusView {
  state: ConnectionState;
  reason: ConnectionReason | null;
  /** 距下次自动重试秒数；null = 不自动重试（online 或已转人工） */
  countdownSeconds: number | null;
  manualOnly: boolean;
  attempts: number;
  retryNow: () => void;
}

function readBrowserOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

export function useConnectionStatus(options: UseConnectionStatusOptions = {}): ConnectionStatusView {
  const { streamStatus = null, lastSyncedAt = null, onAutoRetry, debounceMs, now } = options;
  const nowFn = now ?? Date.now;

  const [browserOnline, setBrowserOnline] = useState<boolean>(readBrowserOnline);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const verdict: ConnectionVerdict = resolveConnectionState({
    browserOnline,
    streamStatus,
    lastSyncedAt,
    now: nowFn(),
  });

  const [runtime, setRuntime] = useState<ConnectionRuntime>(INITIAL_CONNECTION_RUNTIME);
  const [nowTick, setNowTick] = useState<number>(() => nowFn());
  const runtimeRef = useRef<ConnectionRuntime>(runtime);
  const verdictRef = useRef<ConnectionVerdict>(verdict);
  const onAutoRetryRef = useRef(onAutoRetry);
  verdictRef.current = verdict;
  onAutoRetryRef.current = onAutoRetry;

  const tick = useCallback(() => {
    const t = nowFn();
    setNowTick(t);
    const { runtime: next, fireRetry } = advanceConnectionRuntime(runtimeRef.current, verdictRef.current, t, {
      debounceMs,
    });
    if (next !== runtimeRef.current) {
      runtimeRef.current = next;
      setRuntime(next);
    }
    if (fireRetry) onAutoRetryRef.current?.();
  }, [debounceMs, nowFn]);

  // 原始事实变化立即推进（恢复 online 在此刻立刻生效）
  useEffect(() => {
    tick();
  }, [verdict.state, verdict.reason, tick]);

 useEffect(() => {
    // 非 online（已展示或尚未过去抖）才挂 1s 时钟；完全 online 时零定时器
    if (runtime.shown === 'online' && verdict.state === 'online') return undefined;
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [runtime.shown, verdict.state, tick]);

  const countdownSeconds =
    runtime.shown === 'online' || runtime.manualOnly
      ? null
      : connectionCountdownSeconds(runtime.deadlineAt, nowTick);

  const retryNow = useCallback(() => { onAutoRetryRef.current?.(); }, []);

  return {
    state: runtime.shown,
    reason: runtime.reason,
    countdownSeconds,
    manualOnly: runtime.manualOnly,
    attempts: runtime.attempt,
    retryNow,
  };
}
