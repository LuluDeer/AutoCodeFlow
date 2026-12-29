/**
 * 工作台会话详情首屏装载的失败状态机（R10-02）。
 *
 * 背景：详情 `GET /workbench/sessions/:id` 持续 500 时，旧实现把失败当作
 * 「暂时抖动」无限轮询（约 2s 一拍），右栏永久 spinner 且没有错误出口。
 * 这里把首屏失败收敛为：
 *   1. 首查失败立即回调 `onError`（右栏切错误块 + 重试按钮，不再伪装「等待开始」）；
 *   2. 自动重试有界退避 [0, 2s, 4s]：单次挂载最多 4 次请求，25s 窗口远低于 6 次；
 *   3. 用户点「重试」立即重查，成功即恢复；失败保持错误块且按钮可再次点击；
 *   4. `dispose()`（会话切换 / 卸载）清定时器并丢弃在途结果。
 *
 * 说明：首档延迟为 0，与旧 `startPolling()` 的「立即补一拍」一致，保证一次
 * 网络抖动仍能自动恢复；持续失败时后续按 2s / 4s 退避后停止，不再狂打。
 */
import { useCallback, useEffect, useState } from 'react';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';

/** 首查失败后的自动重试节奏（每档都是「失败后再等」，合计最多 4 次请求）。 */
export const DETAIL_RETRY_DELAYS_MS = [0, 2000, 4000] as const;

export interface DetailRetryControllerOptions {
  load: () => Promise<WorkbenchSessionDetail | null>;
  onLoaded: (detail: WorkbenchSessionDetail | null) => void;
  onError: (error: unknown) => void;
  /** 403/404 等不可恢复错误；返回 true 表示已处理且不再重试。 */
  onAuthError: (error: unknown) => boolean;
  onRetryingChange: (retrying: boolean) => void;
}

export class DetailRetryController {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private attemptIndex = 0;
  private disposed = false;
  private inFlight = false;
  private manualQueued = false;

  constructor(private readonly options: DetailRetryControllerOptions) {}

  /** 首查（bootstrap）；失败后自动进入有界退避。 */
  start(): void {
    void this.run(false);
  }

  /** 用户点击「重试」：立即重查并重置退避档位。 */
  retry(): void {
    if (this.disposed) return;
    this.clearTimer();
    this.attemptIndex = 0;
    if (this.inFlight) {
      // 在途请求若可重试地失败，立即补一次手查；成功或不可恢复错误则不再查。
      this.manualQueued = true;
      return;
    }
    void this.run(true);
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    if (this.disposed) return;
    const delay = DETAIL_RETRY_DELAYS_MS[this.attemptIndex];
    if (delay === undefined) return;
    this.attemptIndex += 1;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.run(false);
    }, delay);
  }

  private async run(manual: boolean): Promise<void> {
    if (this.disposed || this.inFlight) return;
    this.inFlight = true;
    if (manual) this.options.onRetryingChange(true);
    try {
      const detail = await this.options.load();
      if (this.disposed) return;
      this.attemptIndex = 0;
      this.manualQueued = false;
      this.options.onLoaded(detail);
    } catch (error) {
      if (this.disposed) return;
      if (this.options.onAuthError(error)) {
        this.manualQueued = false;
        return;
      }
      this.options.onError(error);
      // 排队手查接管本次失败。只有它也失败时，才从首档重新开始自动退避。
      if (!this.manualQueued) this.schedule();
    } finally {
      this.inFlight = false;
      if (manual && !this.disposed) this.options.onRetryingChange(false);
      if (this.manualQueued && !this.disposed) {
        this.manualQueued = false;
        this.attemptIndex = 0;
        void this.run(true);
      }
    }
  }
}

/** 详情错误态 + 重试 loading 的页面级状态；`sessionId` 变化时自动复位。 */
export interface WorkbenchDetailErrorState {
  detailError: unknown | null;
  detailRetrying: boolean;
  setDetailError: (error: unknown | null) => void;
  setDetailRetrying: (retrying: boolean) => void;
  clearDetailError: () => void;
}

export function useDetailErrorState(sessionId: string | null): WorkbenchDetailErrorState {
  const [detailError, setDetailError] = useState<unknown | null>(null);
  const [detailRetrying, setDetailRetrying] = useState(false);
  useEffect(() => {
    setDetailError(null);
    setDetailRetrying(false);
  }, [sessionId]);
  const clearDetailError = useCallback(() => setDetailError(null), []);
  return { detailError, detailRetrying, setDetailError, setDetailRetrying, clearDetailError };
}

/**
 * SSE 断线后的 REST 轮询兜底：2s 一拍、失败继续、终态停止、健康一拍提升回 SSE；
 * 页面切至后台（`document.visibilityState === 'hidden'`）时暂停轮询，切回可见时
 * 立刻恢复拉取，停止轮询时严格摘除 `visibilitychange` 监听。
 */
export interface RestPollingOptions {
  intervalMs: number;
  load: () => Promise<WorkbenchSessionDetail | null>;
  apply: (detail: WorkbenchSessionDetail | null) => WorkbenchSessionDetail | null;
  isTerminal: (detail: WorkbenchSessionDetail) => boolean;
  canPromote: () => boolean;
  onPromote: () => void;
}

export interface RestPollingHandle {
  start: () => void;
  stop: () => void;
  isActive: () => boolean;
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function canListenVisibility(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof document.addEventListener === 'function' &&
    typeof document.removeEventListener === 'function'
  );
}

export function createRestPolling(options: RestPollingOptions): RestPollingHandle {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  let paused = false;
  let inFlight = false;
  let listening = false;
  let runEpoch = 0;

  const clearTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const scheduleNext = (): void => {
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      void poll();
    }, options.intervalMs);
  };

  const onVisibilityChange = (): void => {
    if (!polling) return;
    if (isDocumentHidden()) {
      paused = true;
      clearTimer();
      return;
    }
    if (paused) {
      paused = false;
      clearTimer();
      if (!inFlight) {
        void poll();
      }
    }
  };

  const attachVisibilityListener = (): void => {
    if (listening || !canListenVisibility()) return;
    document.addEventListener('visibilitychange', onVisibilityChange);
    listening = true;
  };

  const detachVisibilityListener = (): void => {
    if (!listening || !canListenVisibility()) return;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    listening = false;
  };

  const stop = (): void => {
    runEpoch += 1;
    polling = false;
    paused = false;
    inFlight = false;
    clearTimer();
    detachVisibilityListener();
  };

  const poll = async (): Promise<void> => {
    if (!polling || inFlight) return;
    if (isDocumentHidden()) {
      paused = true;
      clearTimer();
      return;
    }
    const epoch = runEpoch;
    inFlight = true;
    try {
      const next = await options.load();
      if (!polling || epoch !== runEpoch) return;
      // 轮询快照只含已落库步骤：与本地 detail 合并，避免 SSE 断开后把
      // 已流式显示的 assistant/reasoning 尾部截短，或把终态打回运行中。
      const merged = options.apply(next);
      if (merged && options.isTerminal(merged)) {
        stop();
        return;
      }
      // A transient bootstrap failure must not downgrade the whole session.
      // The first healthy poll restores the SSE primary; epoch guard in the
      // caller keeps frames queued by the pre-recovery client out of the new one.
      if (next && options.canPromote()) {
        stop();
        options.onPromote();
        return;
      }
    } catch {
      // Keep the last snapshot; retry on the next tick.
    } finally {
      if (epoch === runEpoch) {
        inFlight = false;
      }
    }
    if (!polling || epoch !== runEpoch) return;
    if (isDocumentHidden()) {
      paused = true;
      clearTimer();
      return;
    }
    scheduleNext();
  };

  return {
    start: () => {
      if (polling) return;
      polling = true;
      attachVisibilityListener();
      if (isDocumentHidden()) {
        paused = true;
        return;
      }
      paused = false;
      void poll();
    },
    stop,
    isActive: () => polling,
  };
}
