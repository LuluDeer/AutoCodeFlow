/**
 * R111-Y3 · 把 R110-X3 的卡住看门狗纯函数模型接到真实定时器与 React 生命周期。
 *
 * 可控时钟（now/setTimer/clearTimer）可注入，生产默认使用真实 setTimeout/Date.now；
 * arm/touch/disarm/stop/dispose 每一步都只保留至多一个在途定时器，unmount 时 dispose
 * 清理定时器并进入 stopped 终态。等待审批由 watchdog 模型豁免「真卡住」，由上层
 * 依据 verdict.kind 呈现不同用户可见反馈。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  armStallWatchdog,
  createStallWatchdog,
  disarmStallWatchdog,
  evaluateStallWatchdog,
  nextStallCheckDelayMs,
  noteStallProgress,
  stopStallWatchdog,
  STALL_WATCHDOG_DEFAULTS,
  type StallWatchdogEvent,
  type StallWatchdogState,
  type StallWatchdogThresholds,
  type StallWatchdogVerdict,
} from '../lib/stall-watchdog';

export interface StallWatchdogClock {
  readonly now: () => number;
  readonly setTimer: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer: (handle: ReturnType<typeof setTimeout>) => void;
}

export const REAL_STALL_WATCHDOG_CLOCK: StallWatchdogClock = {
  now: () => Date.now(),
  setTimer: (fn, delayMs) => setTimeout(fn, delayMs),
  clearTimer: (handle) => clearTimeout(handle),
};

export interface StallWatchdogSchedulerOptions {
  readonly clock?: StallWatchdogClock;
  readonly thresholds?: Partial<StallWatchdogThresholds>;
  readonly onChange?: (state: StallWatchdogState, verdict: StallWatchdogVerdict) => void;
}

export interface StallWatchdogScheduler {
  arm(executionId: string, atMs?: number): StallWatchdogState;
  touch(event: StallWatchdogEvent): StallWatchdogState;
  disarm(): StallWatchdogState;
  stop(): StallWatchdogState;
  dispose(): void;
  getState(): StallWatchdogState;
  getVerdict(nowMs?: number): StallWatchdogVerdict;
}

/** 非 React 调度器：单在途定时器 + 低频率告警后复查（不忙循环）。 */
export function createStallWatchdogScheduler(
  options: StallWatchdogSchedulerOptions = {},
): StallWatchdogScheduler {
  const clock = options.clock ?? REAL_STALL_WATCHDOG_CLOCK;
  let state = createStallWatchdog(options.thresholds);
  let timer: ReturnType<typeof setTimeout> | null = null;

  const emit = (): void => {
    options.onChange?.(state, evaluateStallWatchdog(state, clock.now()));
  };
  const clear = (): void => {
    if (timer !== null) {
      clock.clearTimer(timer);
      timer = null;
    }
  };
  const schedule = (): void => {
    clear();
    if (state.status !== 'armed') return;
    const now = clock.now();
    const verdict = evaluateStallWatchdog(state, now);
    const cap = STALL_WATCHDOG_DEFAULTS.maxTimerDelayMs;
    // 已进入 idle-warning / stalled / waiting-approval 时改为低频复查，避免 250ms 忙循环。
    const delayMs =
      verdict.kind === 'idle-warning' || verdict.kind === 'stalled' || verdict.kind === 'waiting-approval'
        ? Math.min(Math.max(state.idleMs, STALL_WATCHDOG_DEFAULTS.minCheckDelayMs), cap)
        : nextStallCheckDelayMs(state, now, cap);
    if (delayMs === null) return;
    timer = clock.setTimer(() => {
      timer = null;
      emit();
      schedule();
    }, delayMs);
  };
  const update = (next: StallWatchdogState): StallWatchdogState => {
    state = next;
    schedule();
    emit();
    return state;
  };

  return {
    arm(executionId, atMs = clock.now()) {
      return update(armStallWatchdog(state, executionId, atMs));
    },
    touch(event) {
      return update(noteStallProgress(state, event));
    },
    disarm() {
      return update(disarmStallWatchdog(state));
    },
    stop() {
      return update(stopStallWatchdog(state));
    },
    dispose() {
      // 仅清定时器，不写 stopped 终态：兼容 React StrictMode 的双次挂载/卸载。
      clear();
    },
    getState() {
      return state;
    },
    getVerdict(nowMs = clock.now()) {
      return evaluateStallWatchdog(state, nowMs);
    },
  };
}

export interface UseStallWatchdogTimerOptions {
  readonly executionId: string | null;
  readonly enabled?: boolean;
  readonly thresholds?: Partial<StallWatchdogThresholds>;
  readonly clock?: StallWatchdogClock;
}

export function useStallWatchdogTimer(options: UseStallWatchdogTimerOptions) {
  const clock = options.clock ?? REAL_STALL_WATCHDOG_CLOCK;
  const idleMs = options.thresholds?.idleMs;
  const timeoutMs = options.thresholds?.timeoutMs;
  const [view, setView] = useState<{
    state: StallWatchdogState;
    verdict: StallWatchdogVerdict;
  }>(() => {
    const state = createStallWatchdog({ idleMs, timeoutMs });
    return { state, verdict: evaluateStallWatchdog(state, clock.now()) };
  });
  const scheduler = useMemo(
    () => createStallWatchdogScheduler({
      clock,
      thresholds: { idleMs, timeoutMs },
      onChange: (state, verdict) => setView({ state, verdict }),
    }),
    // 每个执行实例独立调度器：换执行时旧调度器随 cleanup dispose，无旧定时器残留。
    [clock, idleMs, timeoutMs, options.executionId],
  );
  const executionIdRef = useRef<string | null>(options.executionId);
  executionIdRef.current = options.executionId;

  useEffect(() => {
    if (options.enabled !== false && options.executionId) {
      scheduler.arm(options.executionId, clock.now());
    } else {
      scheduler.disarm();
    }
  }, [scheduler, clock, options.executionId, options.enabled]);

  useEffect(() => () => scheduler.dispose(), [scheduler]);

  const touch = useCallback((event: Omit<StallWatchdogEvent, 'executionId'>) => {
    const executionId = executionIdRef.current;
    if (!executionId) return;
    scheduler.touch({ ...event, executionId });
  }, [scheduler]);

  return { ...view, touch, disarm: scheduler.disarm, stop: scheduler.stop };
}