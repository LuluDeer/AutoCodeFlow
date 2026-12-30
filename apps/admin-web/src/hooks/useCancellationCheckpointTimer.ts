/**
 * R116-D3 · 把 R115-C3 的 cancellation-checkpoint 纯函数模型接到真实定时器与 React 生命周期。
 *
 * 可控时钟（now/setTimer/clearTimer）可注入，生产默认使用 Date.now/setTimeout/clearTimeout；
 * 单在途定时器、5s 节流 check(force)、级联传播一次后幂等不再重复；stop/disarm 与 unmount
 * dispose 都清理定时器（StrictMode 双挂载安全，不写 stopped 终态）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CANCELLATION_DEFAULTS,
  createCancellationGraph,
  nextCancellationCheckDelayMs,
  requestCancellation,
  runCancellationCheckpoint,
  type CancellationCheckpointResult,
  type CancellationEvent,
  type CancellationGraphState,
  type CancellationNodeSpec,
} from '../lib/cancellation-checkpoint';

export interface CancellationCheckpointClock {
  readonly now: () => number;
  readonly setTimer: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer: (handle: ReturnType<typeof setTimeout>) => void;
}

export const REAL_CANCELLATION_CHECKPOINT_CLOCK: CancellationCheckpointClock = {
  now: () => Date.now(),
  setTimer: (fn, delayMs) => setTimeout(fn, delayMs),
  clearTimer: (handle) => clearTimeout(handle),
};

export interface CancellationCheckpointSchedulerOptions {
  readonly clock?: CancellationCheckpointClock;
  readonly onChange?: (state: CancellationGraphState | null, result: CancellationCheckpointResult | null) => void;
}

export interface CancellationCheckpointScheduler {
  setGraph(graph: CancellationGraphState | null): CancellationGraphState | null;
  request(event: CancellationEvent): CancellationGraphState | null;
  check(force?: boolean): CancellationCheckpointResult | null;
  stop(): void;
  dispose(): void;
  getState(): CancellationGraphState | null;
  getResult(): CancellationCheckpointResult | null;
}

/** 非 React 调度器：单在途定时器，model 决定 5s 节流与幂等，不忙循环。 */
export function createCancellationCheckpointScheduler(
  options: CancellationCheckpointSchedulerOptions = {},
): CancellationCheckpointScheduler {
  const clock = options.clock ?? REAL_CANCELLATION_CHECKPOINT_CLOCK;
  let state: CancellationGraphState | null = null;
  let result: CancellationCheckpointResult | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clear = (): void => {
    if (timer !== null) {
      clock.clearTimer(timer);
      timer = null;
    }
  };
  const emit = (): void => options.onChange?.(state, result);
  const schedule = (): void => {
    clear();
    if (!state || state.cancelAppliedAtMs !== null) return;
    const delayMs = nextCancellationCheckDelayMs(state, clock.now());
    if (delayMs === null || !Number.isFinite(delayMs) || delayMs < 0) return;
    timer = clock.setTimer(() => {
      timer = null;
      if (state) {
        result = runCancellationCheckpoint(state, clock.now(), false);
        state = result.state;
      }
      emit();
      schedule();
    }, delayMs);
  };
  const update = (next: CancellationGraphState | null): CancellationGraphState | null => {
    state = next;
    result = null;
    schedule();
    emit();
    return state;
  };

  return {
    setGraph(graph) { return update(graph); },
    request(event) {
      if (!state) return null;
      const next = requestCancellation(state, event);
      return next === state ? state : update(next);
    },
    check(force = false) {
      if (!state) return null;
      result = runCancellationCheckpoint(state, clock.now(), force);
      state = result.state;
      schedule();
      emit();
      return result;
    },
    stop() {
      clear();
      state = null;
      result = null;
      emit();
    },
    dispose() { clear(); },
    getState() { return state; },
    getResult() { return result; },
  };
}

export interface UseCancellationCheckpointTimerOptions {
  readonly taskId: string | null;
  readonly nodeSpecs: readonly CancellationNodeSpec[];
  readonly cancelEvent: CancellationEvent | null;
  readonly enabled?: boolean;
  readonly clock?: CancellationCheckpointClock;
}

export function useCancellationCheckpointTimer(options: UseCancellationCheckpointTimerOptions) {
  const clock = options.clock ?? REAL_CANCELLATION_CHECKPOINT_CLOCK;
  const specsKey = JSON.stringify(options.nodeSpecs);
  const [view, setView] = useState<{
    state: CancellationGraphState | null;
    result: CancellationCheckpointResult | null;
  }>({ state: null, result: null });
  const scheduler = useMemo(
    () => createCancellationCheckpointScheduler({
      clock,
      onChange: (state, result) => setView({ state, result }),
    }),
    [clock],
  );
  const cancelEventRef = useRef<CancellationEvent | null>(options.cancelEvent);
  cancelEventRef.current = options.cancelEvent;

  useEffect(() => {
    if (options.enabled === false || !options.taskId || options.nodeSpecs.length === 0) {
      scheduler.stop();
      return;
    }
    const graph = createCancellationGraph({
      taskId: options.taskId,
      nodeSpecs: options.nodeSpecs,
      intervalMs: CANCELLATION_DEFAULTS.intervalMs,
    });
    scheduler.setGraph(graph);
    const pending = cancelEventRef.current;
    if (graph && pending) scheduler.request(pending);
    return () => scheduler.dispose();
    // specsKey 代表真实节点谱系内容（id/kind/parentId/status）变化。
  }, [scheduler, options.enabled, options.taskId, specsKey]);

  useEffect(() => {
    if (!options.cancelEvent || !scheduler.getState()) return;
    scheduler.request(options.cancelEvent);
  }, [scheduler, options.cancelEvent]);

  useEffect(() => () => scheduler.dispose(), [scheduler]);

  const check = useCallback((force = false) => scheduler.check(force), [scheduler]);
  const stop = useCallback(() => scheduler.stop(), [scheduler]);
  return { ...view, check, stop };
}