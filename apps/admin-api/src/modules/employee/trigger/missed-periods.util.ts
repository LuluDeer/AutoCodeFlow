/**
 * G1（长 outage 后补发可见性）：计算一次到期触发相对「上次实际触发」跨过了
 * 多少整拍（missedPeriods）。
 *
 * 语义刻意保持最小（与既有调度节奏一致，不做逐拍回放）：
 * - 本函数**只计数**，不产生任何补跑动作；触发器仍只补发最近一拍。
 * - firedForSlot = 本次补发覆盖的落点（最近一个 ≤ now 的 cron 落点）。
 * - missedPeriods = 严格晚于 lastRunAt、且 ≤ now 的 cron 落点数（含本次补发
 *   覆盖的最近落点）。口径与既有 D 轮复核一致：自上次实际触发以来被跨过/
 *   待补的整拍数；相邻正常拍记 1。补发落点单列到 firedForSlot 供追溯。
 * - 上限保护：计数封顶 MAX_MISSED_PERIODS，防止时钟漂移/损坏的 lastRunAt
 *   把整拍数算成天文数字。
 * - 时钟回拨（lastRunAt 晚于 now）：按 0 拍处理。
 * - 首次运行（lastRunAt 为空）：没有历史基线，按 0 拍处理；firedForSlot 仍
 *   给出当前最近落点供会话追溯。
 *
 * 匹配口径复用 maintenance-window.util 的 lastWindowCronFireBefore（项目内
 * 唯一被跨路径复用的 cron 历史落点反查实现），避免在 employee 链路上再写
 * 一套会漂移的匹配器。
 */
import {
  lastWindowCronFireBefore,
  MAINTENANCE_WINDOW_LOOKBACK_MINUTES,
} from "../../task/maintenance-window.util";

/** 整拍计数封顶：防时钟漂移/脏数据算出天文数字。 */
export const MAX_MISSED_PERIODS = 1000;

export interface MissedPeriodsInput {
  cronExpression: string | null | undefined;
  timezone?: string | null;
  lastRunAt: Date | null;
  now: Date;
}

export interface MissedPeriodsResult {
  /** 自 lastRunAt 以来 ≤ now 的落点数（含本次补发落点）；0 表示首跑/回拨。 */
  missedPeriods: number;
  /** 本次补发覆盖的落点（最近一个 ≤ now 的 cron 落点）；无法解析时为 null。 */
  firedForSlot: Date | null;
  /** missedPeriods >= 2 时打 warn；== 1 保持日志安静。 */
  shouldWarn: boolean;
}

/**
 * 透传给执行侧、写进会话 context 的补发追溯元数据（模型可见、不可改）。
 * 与 MissedPeriodsResult 对齐，但去掉告警判据（那是调度侧职责）。
 */
export interface MissedPeriodsMeta {
  missedPeriods: number;
  lastFiredAt: Date | null;
  firedForSlot: Date | null;
}

const EMPTY: MissedPeriodsResult = {
  missedPeriods: 0,
  firedForSlot: null,
  shouldWarn: false,
};

export function computeMissedPeriods(
  input: MissedPeriodsInput,
): MissedPeriodsResult {
  const { cronExpression, timezone, lastRunAt, now } = input;
  if (!cronExpression || !cronExpression.trim()) return EMPTY;

  // 时钟回拨：lastRunAt 落在未来 → 按 0 拍处理。
  if (lastRunAt && lastRunAt.getTime() >= now.getTime()) return EMPTY;

  // 回看上限（分钟）：按缺口跨度估，封顶到既有维护窗口回看上限（7 天）。
  const lookback = lastRunAt
    ? Math.min(
        Math.max(1, Math.ceil((now.getTime() - lastRunAt.getTime()) / 60_000)),
        MAINTENANCE_WINDOW_LOOKBACK_MINUTES,
      )
    : MAINTENANCE_WINDOW_LOOKBACK_MINUTES;

  let before = now;
  let count = 0;
  let firedForSlot: Date | null = null;

  while (count < MAX_MISSED_PERIODS) {
    const hit = lastWindowCronFireBefore(
      cronExpression,
      before,
      lookback,
      timezone,
    );
    if (!hit) break;
    // 命中点已不晚于上次实际触发：再往前都是上次基线覆盖过的拍，停止。
    if (lastRunAt && hit.getTime() <= lastRunAt.getTime()) break;
    // 从 now 往回走，第一个命中点即本次补发覆盖的最近落点。
    if (count === 0) firedForSlot = hit;
    count += 1;
    // 起点回退整一分钟：避免下一次查询复用同一分钟缓存再次命中刚记录的落点。
    before = new Date(hit.getTime() - 60_000);
  }

  // 首跑（lastRunAt 为空）：没有历史基线，整拍数按 0 处理，不计入 warn。
  const missedPeriods = lastRunAt ? count : 0;

  return {
    missedPeriods,
    firedForSlot,
    shouldWarn: missedPeriods >= 2,
  };
}
