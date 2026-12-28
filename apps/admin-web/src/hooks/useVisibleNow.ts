import { useEffect, useState } from 'react';

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/**
 * 轻量可见态时钟 Hook（PERF-FE-3 · PERF-10）：
 * - `active` 为 false 时不启动定时器也不挂 `visibilitychange` 监听；
 * - 页面切至后台（`document.visibilityState === 'hidden'`）时停止 tick，避免空转重渲染；
 * - 切回前台（`document.visibilityState !== 'hidden'`）时立即刷新当前时间戳并恢复 tick；
 * - 卸载或 `active` 关闭时严格清理定时器与 `visibilitychange` 监听，零泄漏。
 */
export function useVisibleNow(active = true, intervalMs = 1000): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return undefined;

    const safeIntervalMs = Number.isFinite(intervalMs) ? Math.max(16, intervalMs) : 1000;
    let timer: ReturnType<typeof setInterval> | undefined;

    const stopTimer = (): void => {
      if (timer !== undefined) {
        globalThis.clearInterval(timer);
        timer = undefined;
      }
    };

    const startTimer = (): void => {
      if (timer !== undefined) return;
      timer = globalThis.setInterval(() => {
        if (isDocumentHidden()) {
          stopTimer();
          return;
        }
        setNowMs(Date.now());
      }, safeIntervalMs);
    };

    const handleVisibilityChange = (): void => {
      if (isDocumentHidden()) {
        stopTimer();
        return;
      }
      setNowMs(Date.now());
      startTimer();
    };

    if (!isDocumentHidden()) {
      setNowMs(Date.now());
      startTimer();
    }

    const canListen =
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function' &&
      typeof document.removeEventListener === 'function';

    if (canListen) {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      stopTimer();
      if (canListen) {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [active, intervalMs]);

  return nowMs;
}
