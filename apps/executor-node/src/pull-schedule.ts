/**
 * 2026-12-03（第十一轮①，PULL-CADENCE）：pull 取件循环的**纯节拍函数**。
 *
 * 背景：旧 `startPullLoop` 是固定 `setInterval(1000)` 无条件 `void pullOnce()`
 * ——idle 时每秒一次空转、error 时也按 1s 节奏重试（服务端故障时形成惊群），
 * 且没有任何抖动。executor-python 侧已改为「单轮 + 外层节拍」：claimed 立即
 * 续轮、idle 只在「快得不像长轮询」时短退避、error 指数退避 + 抖动。
 *
 * 本模块只做「这一轮结束后下一轮等多久」的纯计算，便于用注入 random/now
 * 做确定性单测（测试不靠真实 sleep）。循环本体（单飞、停机 abort、定时器
 * 生命周期）留在 pull.ts。
 */

export type PullOutcome = 'claimed' | 'idle' | 'error';

export interface PullScheduleConfig {
  /** error 退避基线（毫秒），python 同值 500。 */
  errorBackoffBaseMs: number;
  /** error 退避封顶（毫秒），python 同值 30s。 */
  errorBackoffMaxMs: number;
  /** error 退避正抖动比例（0–1，python 同值 0.2 = 0–20%）。 */
  errorBackoffJitterRatio: number;
  /** 快空轮小退避下限（毫秒），python 同值 200。 */
  idleBackoffMinMs: number;
  /** 快空轮小退避上限（毫秒），python 同值 1000。 */
  idleBackoffMaxMs: number;
}

/** 默认值与 executor-python scheduler.py 的 `_PULL_*` 常量逐项对齐。 */
export const DEFAULT_PULL_SCHEDULE_CONFIG: PullScheduleConfig = {
  errorBackoffBaseMs: 500,
  errorBackoffMaxMs: 30_000,
  errorBackoffJitterRatio: 0.2,
  idleBackoffMinMs: 200,
  idleBackoffMaxMs: 1_000,
};

/**
 * 「整轮往返快得不像长轮询」的阈值（毫秒）。python 侧
 * `_PULL_EMPTY_ROUND_FAST_SECONDS = 0.2`。
 *
 * 服务端正常长轮询会阻塞 waitMs=25s；只有限流档返回空体、旧中台不认 waitMs、
 * 反代提前断流等退化形态才会在这个量级内返回——此时补小退避，避免本地热循环。
 */
export const PULL_EMPTY_ROUND_FAST_MS = 200;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * 连续失败 N 次后的 error 退避（毫秒）：
 * `min(max / (1 + ratio), base * 2^(N-1)) * (1 + ratio * rand)`，再夹回 max。
 *
 * 与 python `_pull_error_backoff_seconds` 同口径：**只加正向抖动**（0–ratio），
 * 不是 ±——退避路径宁可多等一点也不要因为负抖动突破下限形成密集重试。
 *
 * BUG-PLAT-11：先用 `max / (1 + ratio)` 对指数基线封顶再乘 `(1 + ratio * rand)`，
 * 确保触顶时在 `[max / (1 + ratio), max]` 区间内保持均匀随机抖动，既不突破 `max`
 * 上限，又避免先夹 `max` 再加正抖动导致触顶后抖动被钳死为 0ms（多节点同步惊群）。
 */
export function pullErrorBackoffMs(
  consecutiveFailures: number,
  random: () => number,
  config: PullScheduleConfig = DEFAULT_PULL_SCHEDULE_CONFIG,
): number {
  const failures = Math.max(
    1,
    Math.floor(Number.isFinite(consecutiveFailures) ? consecutiveFailures : 1),
  );
  const base = Math.max(1, config.errorBackoffBaseMs);
  const max = Math.max(base, config.errorBackoffMaxMs);
  const ratio = clamp(config.errorBackoffJitterRatio, 0, 1);
  const exponent = Math.min(failures - 1, 16);
  const cappedBase = max / (1 + ratio);
  const exponential = Math.min(cappedBase, base * 2 ** exponent);
  const jittered = exponential * (1 + ratio * clamp(random(), 0, 1));
  return Math.max(1, Math.round(Math.min(max, jittered)));
}

/** 快空轮小退避：`min + (max-min) * rand`，默认 200–1000ms。 */
export function pullIdleBackoffMs(
  random: () => number,
  config: PullScheduleConfig = DEFAULT_PULL_SCHEDULE_CONFIG,
): number {
  const min = Math.max(0, config.idleBackoffMinMs);
  const max = Math.max(min, config.idleBackoffMaxMs);
  return Math.round(min + (max - min) * clamp(random(), 0, 1));
}

export interface PullNextDelayInput {
  outcome: PullOutcome;
  /** error 分支使用：**已递增**的连续失败次数（首次失败 = 1）。 */
  consecutiveFailures: number;
  /** 本轮从发起到 settle 的墙钟耗时（毫秒）。 */
  roundElapsedMs: number;
  random: () => number;
  config?: Partial<PullScheduleConfig>;
}

/**
 * 下一轮延迟（毫秒）：
 *   · claimed → 0（立即续轮，把旧实现被固定 1s sleep 钉死的吞吐还回来）；
 *   · error → 指数退避 + 正抖动；
 *   · idle → 正常长轮询（>=200ms）为 0；只有退化快返回才补 200–1000ms。
 *
 * 注意：claimed=0 与 idle 长轮询=0 都是「立即发起下一轮」，但语义不同——
 * claimed 是还有空槽可连续领取；idle 是服务端已经替我们阻塞了 25s。两者都
 * 不会形成热循环。
 */
export function pullNextDelayMs(input: PullNextDelayInput): number {
  const config: PullScheduleConfig = {
    ...DEFAULT_PULL_SCHEDULE_CONFIG,
    ...(input.config ?? {}),
  };
  if (input.outcome === 'claimed') return 0;
  if (input.outcome === 'error') {
    return pullErrorBackoffMs(input.consecutiveFailures, input.random, config);
  }
  if (input.roundElapsedMs < PULL_EMPTY_ROUND_FAST_MS) {
    return pullIdleBackoffMs(input.random, config);
  }
  return 0;
}
