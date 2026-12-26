/**
 * W46-3（E4）：预算燃尽率预测与突增异常检测纯函数引擎（无 IO / 无 Nest 依赖）。
 *
 * - `computeBurnRateForecast`：按近 7 天实际消费速率（缺失时回退周期内平均速率）
 *   估算燃尽速率、期末预计总消费、预计耗尽时刻与风险等级；
 * - `detectSpendSpike`：结合 7 天小时均值倍数与最低金额门限判定突增异常，
 *   避免低基数场景下的误报刷屏；
 * - 配套窗口计算、近 N 天日序列补零 + 未来预测点生成、阈值归一化与规则匹配。
 */

export const BUDGET_ALERT_SCOPES = [
  "global",
  "api_key",
  "employee",
  "project",
] as const;

export type BudgetAlertScope = (typeof BUDGET_ALERT_SCOPES)[number];

export const BURN_RATE_RISK_LEVELS = [
  "ok",
  "watch",
  "at_risk",
  "over_pace",
] as const;

export type BurnRateRiskLevel = (typeof BURN_RATE_RISK_LEVELS)[number];

export const DEFAULT_ALERT_THRESHOLDS_PCT: readonly number[] = [70, 90];
export const DEFAULT_SPIKE_MULTIPLIER = 3.0;
export const DEFAULT_MIN_SPIKE_MICRO_USD = 1_000_000;
export const DEFAULT_FORECAST_HISTORY_DAYS = 14;
export const MAX_FORECAST_HISTORY_DAYS = 90;
export const DEFAULT_FORECAST_HORIZON_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
const UTC8_OFFSET_MS = 8 * 60 * 60 * 1000;
/** 周期刚启动时的最小分母（1 小时），避免开局几秒钟算出失真天文燃尽率。 */
const MIN_ELAPSED_DAYS_FLOOR = 1 / 24;
/** 预计耗尽时间上限（10 年），超过该范围视为短期内不会耗尽并返回 null。 */
const MAX_EXHAUSTION_HORIZON_DAYS = 3650;

export interface DailySpendPoint {
  date: string;
  spend: number;
}

export interface BurnRateForecastInput {
  spent: number;
  cap: number;
  periodStart: Date | string | null;
  periodEnd: Date | string | null;
  now?: Date | string;
  recentDailySeries?: readonly DailySpendPoint[];
}

export interface BurnRateForecast {
  utilizationPct: number;
  periodElapsedPct: number;
  burnRatePerDay: number;
  projectedPeriodEndSpend: number;
  projectedExhaustionAt: string | null;
  riskLevel: BurnRateRiskLevel;
}

export interface SpendSpikeInput {
  lastHourSpend: number;
  avgHourlySpend7d: number;
  multiplier: number;
  minThreshold: number;
}

export interface SpendSpikeResult {
  isSpike: boolean;
  ratio: number;
  lastHourSpend: number;
  avgHourlySpend7d: number;
  multiplier: number;
  minThreshold: number;
}

export interface GatewayPeriodWindow {
  periodStart: Date | null;
  periodEnd: Date | null;
  periodKey: string;
}

export interface DailySeriesWithForecastPoint {
  date: string;
  actualMicroUsd: string;
  actualUsd: number;
  projectedMicroUsd: string | null;
  projectedUsd: number | null;
  isForecast: boolean;
}

export interface BudgetAlertRuleConfig {
  id: string;
  scope: BudgetAlertScope;
  targetId: string | null;
  thresholdsPct: number[];
  spikeMultiplier: number;
  minSpikeMicroUsd: number;
  enabled: boolean;
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10_000) / 10_000;
}

export function roundUsd(microUsd: number): number {
  if (!Number.isFinite(microUsd)) return 0;
  return Math.round((microUsd / 1_000_000) * 1_000_000) / 1_000_000;
}

function parseOptionalDate(
  value: Date | string | null | undefined,
): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function nonNegativeFinite(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * 计算单个预算池的燃尽预测与风险分级。
 *
 * - `utilizationPct`：`spent / cap * 100`（保留 2 位小数）；
 * - `periodElapsedPct`：当前时刻在 `[periodStart, periodEnd]` 中已流逝比例（0..100）；
 * - `burnRatePerDay`：优先取 `recentDailySeries` 最近最多 7 个有效日点均速；
 *   若序列缺失或全为 0 且周期内已发生消费，则回退为 `spent / max(elapsedDays, 1/24)`；
 * - `projectedPeriodEndSpend`：有界周期为 `spent + burnRatePerDay * remainingDays`，
 *   无界周期（`periodEnd = null`）取 `spent`；
 * - `projectedExhaustionAt`：已耗尽返回 `now`，否则按 `(cap - spent) / burnRatePerDay`
 *   推算 ISO 时刻（超过 10 年或燃尽率为 0 返回 `null`）；
 * - `riskLevel`：`ok < watch < at_risk < over_pace`。
 */
export function computeBurnRateForecast(
  input: BurnRateForecastInput,
): BurnRateForecast {
  const spent = nonNegativeFinite(input.spent);
  const cap = nonNegativeFinite(input.cap);
  const nowDate = parseOptionalDate(input.now) ?? new Date();
  const startDate = parseOptionalDate(input.periodStart);
  const endDate = parseOptionalDate(input.periodEnd);

  const utilizationPct = cap > 0 ? round2((spent / cap) * 100) : 0;

  let periodElapsedPct = 0;
  let elapsedDays = 0;
  let remainingDays = 0;
  const hasBoundedPeriod =
    startDate !== null &&
    endDate !== null &&
    endDate.getTime() > startDate.getTime();

  if (hasBoundedPeriod) {
    const totalMs = endDate.getTime() - startDate.getTime();
    const rawElapsedMs = nowDate.getTime() - startDate.getTime();
    const clampedElapsedMs = Math.min(totalMs, Math.max(0, rawElapsedMs));
    const remainingMs = Math.max(0, endDate.getTime() - nowDate.getTime());
    periodElapsedPct = round2((clampedElapsedMs / totalMs) * 100);
    elapsedDays = clampedElapsedMs / DAY_MS;
    remainingDays = remainingMs / DAY_MS;
  } else if (startDate !== null) {
    elapsedDays = Math.max(
      0,
      (nowDate.getTime() - startDate.getTime()) / DAY_MS,
    );
  }

  // 优先基于近 7 天实际日消费序列估算燃尽速度；若为空或全 0 则回退周期实耗速度。
  let rawBurnRatePerDay = 0;
  const series = (input.recentDailySeries ?? [])
    .filter((pt) => pt && typeof pt.date === "string" && pt.date.length > 0)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));

  if (series.length > 0) {
    const trailing = series.slice(-7);
    const totalRecent = trailing.reduce(
      (acc, pt) => acc + nonNegativeFinite(pt.spend),
      0,
    );
    if (totalRecent > 0) {
      if (trailing.length === 1 && elapsedDays > 0 && elapsedDays < 1) {
        rawBurnRatePerDay =
          totalRecent / Math.max(elapsedDays, MIN_ELAPSED_DAYS_FLOOR);
      } else {
        rawBurnRatePerDay = totalRecent / trailing.length;
      }
    }
  }

  if (rawBurnRatePerDay <= 0 && spent > 0 && elapsedDays > 0) {
    rawBurnRatePerDay = spent / Math.max(elapsedDays, MIN_ELAPSED_DAYS_FLOOR);
  }
  const burnRatePerDay = round4(rawBurnRatePerDay);

  const projectedPeriodEndSpend = hasBoundedPeriod
    ? round4(spent + rawBurnRatePerDay * remainingDays)
    : round4(spent);

  let projectedExhaustionAt: string | null = null;
  if (cap > 0) {
    if (spent >= cap) {
      projectedExhaustionAt = nowDate.toISOString();
    } else if (rawBurnRatePerDay > 0) {
      const daysLeft = (cap - spent) / rawBurnRatePerDay;
      if (
        Number.isFinite(daysLeft) &&
        daysLeft <= MAX_EXHAUSTION_HORIZON_DAYS
      ) {
        projectedExhaustionAt = new Date(
          nowDate.getTime() + daysLeft * DAY_MS,
        ).toISOString();
      }
    }
  }

  const projectedUtilPct = cap > 0 ? (projectedPeriodEndSpend / cap) * 100 : 0;

  let riskLevel: BurnRateRiskLevel = "ok";
  if (
    cap > 0 &&
    (utilizationPct >= 100 ||
      projectedUtilPct >= 120 ||
      (periodElapsedPct >= 10 &&
        utilizationPct >= periodElapsedPct * 1.5 &&
        utilizationPct >= 50))
  ) {
    riskLevel = "over_pace";
  } else if (cap > 0 && (utilizationPct >= 90 || projectedUtilPct >= 100)) {
    riskLevel = "at_risk";
  } else if (
    cap > 0 &&
    (utilizationPct >= 70 ||
      projectedUtilPct >= 85 ||
      (periodElapsedPct >= 10 && utilizationPct > periodElapsedPct + 15))
  ) {
    riskLevel = "watch";
  }

  return {
    utilizationPct,
    periodElapsedPct,
    burnRatePerDay,
    projectedPeriodEndSpend,
    projectedExhaustionAt,
    riskLevel,
  };
}

/**
 * 突增异常检测（最近 1 小时消费 vs 近 7 天小时均值）。
 *
 * 必须同时满足：
 * 1. `lastHourSpend > 0` 且 `lastHourSpend >= minThreshold`（过滤低额抖动）；
 * 2. `avgHourlySpend7d === 0`（零基线突发）或 `lastHourSpend >= avgHourlySpend7d * multiplier`。
 *
 * 返回的 `ratio` 恒为有限非负数（可直接安全序列化为 JSON）。
 */
export function detectSpendSpike(input: SpendSpikeInput): SpendSpikeResult {
  const lastHourSpend = nonNegativeFinite(input.lastHourSpend);
  const avgHourlySpend7d = nonNegativeFinite(input.avgHourlySpend7d);
  const multiplier =
    Number.isFinite(input.multiplier) && input.multiplier > 0
      ? round2(input.multiplier)
      : DEFAULT_SPIKE_MULTIPLIER;
  const minThreshold =
    Number.isFinite(input.minThreshold) && input.minThreshold >= 0
      ? input.minThreshold
      : DEFAULT_MIN_SPIKE_MICRO_USD;

  if (lastHourSpend <= 0) {
    return {
      isSpike: false,
      ratio: 0,
      lastHourSpend,
      avgHourlySpend7d,
      multiplier,
      minThreshold,
    };
  }

  if (avgHourlySpend7d <= 0) {
    const meetsMin = lastHourSpend >= minThreshold;
    const baseline = minThreshold > 0 ? minThreshold : 1;
    const ratio = meetsMin
      ? round2(Math.max(multiplier, lastHourSpend / baseline))
      : round2(lastHourSpend / baseline);
    return {
      isSpike: meetsMin,
      ratio,
      lastHourSpend,
      avgHourlySpend7d,
      multiplier,
      minThreshold,
    };
  }

  const ratio = round2(lastHourSpend / avgHourlySpend7d);
  const isSpike =
    lastHourSpend >= minThreshold &&
    lastHourSpend >= avgHourlySpend7d * multiplier;

  return {
    isSpike,
    ratio,
    lastHourSpend,
    avgHourlySpend7d,
    multiplier,
    minThreshold,
  };
}

/**
 * 计算 LLM 网关预算周期边界（与 `llm-gateway-budget.service.ts` UTC+8 日界/月界同口径）。
 */
export function gatewayBudgetPeriodWindow(
  period: "day" | "month" | "total",
  now: Date = new Date(),
): GatewayPeriodWindow {
  if (period === "total") {
    return { periodStart: null, periodEnd: null, periodKey: "total" };
  }
  const shifted = new Date(now.getTime() + UTC8_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth();
  const d = shifted.getUTCDate();

  if (period === "day") {
    const startUtc = Date.UTC(y, m, d) - UTC8_OFFSET_MS;
    const endUtc = Date.UTC(y, m, d + 1) - UTC8_OFFSET_MS;
    const dateStr = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return {
      periodStart: new Date(startUtc),
      periodEnd: new Date(endUtc),
      periodKey: `day:${dateStr}`,
    };
  }

  const startUtc = Date.UTC(y, m, 1) - UTC8_OFFSET_MS;
  const endUtc = Date.UTC(y, m + 1, 1) - UTC8_OFFSET_MS;
  const monthStr = `${y}-${String(m + 1).padStart(2, "0")}`;
  return {
    periodStart: new Date(startUtc),
    periodEnd: new Date(endUtc),
    periodKey: `month:${monthStr}`,
  };
}

/** 格式化 UTC 日期 `YYYY-MM-DD`。 */
export function formatUtcDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 格式化 UTC 小时桶键 `hour:YYYY-MM-DDTHH`（用于突增告警按小时去重）。 */
export function formatUtcHourKey(date: Date): string {
  const h = String(date.getUTCHours()).padStart(2, "0");
  return `hour:${formatUtcDate(date)}T${h}`;
}

/** 格式化周期分配去重键 `cycle:YYYY-MM-DD..YYYY-MM-DD`（≤40 字符）。 */
export function formatCyclePeriodKey(start: Date, end: Date): string {
  return `cycle:${formatUtcDate(start)}..${formatUtcDate(end)}`;
}

/**
 * 构建近 `historyDays` 天（含今天，UTC 日桶零填充）历史消费序列 +
 * 未来 `forecastDays` 天预测点（基于近 7 天实际均值日燃尽率）。
 */
export function buildDailySeriesWithForecast(
  actualByDateMicroUsd: ReadonlyMap<string, bigint>,
  historyDays: number = DEFAULT_FORECAST_HISTORY_DAYS,
  forecastDays: number = DEFAULT_FORECAST_HORIZON_DAYS,
  now: Date = new Date(),
): {
  dailySeries: DailySeriesWithForecastPoint[];
  forecastPoints: DailySeriesWithForecastPoint[];
  avgDailyBurnMicroUsd: string;
} {
  const safeHistoryDays = Math.min(
    MAX_FORECAST_HISTORY_DAYS,
    Math.max(1, Math.trunc(historyDays)),
  );
  const safeForecastDays = Math.min(30, Math.max(0, Math.trunc(forecastDays)));

  const todayUtcMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );

  const dailySeries: DailySeriesWithForecastPoint[] = [];
  for (let i = safeHistoryDays - 1; i >= 0; i--) {
    const dayDate = new Date(todayUtcMidnight - i * DAY_MS);
    const key = formatUtcDate(dayDate);
    const micro = actualByDateMicroUsd.get(key) ?? 0n;
    const microNum = Number(micro);
    dailySeries.push({
      date: key,
      actualMicroUsd: micro.toString(),
      actualUsd: roundUsd(microNum),
      projectedMicroUsd: null,
      projectedUsd: null,
      isForecast: false,
    });
  }

  // 使用近 7 天（不足 7 天取全部历史点）均值作为未来日预测速率
  const trailing = dailySeries.slice(-7);
  let trailingSum = 0n;
  for (const pt of trailing) {
    trailingSum += BigInt(pt.actualMicroUsd);
  }
  const avgDailyMicro =
    trailing.length > 0 ? trailingSum / BigInt(trailing.length) : 0n;
  const avgDailyNum = Number(avgDailyMicro);

  const forecastPoints: DailySeriesWithForecastPoint[] = [];
  for (let i = 1; i <= safeForecastDays; i++) {
    const futureDate = new Date(todayUtcMidnight + i * DAY_MS);
    const key = formatUtcDate(futureDate);
    forecastPoints.push({
      date: key,
      actualMicroUsd: "0",
      actualUsd: 0,
      projectedMicroUsd: avgDailyMicro.toString(),
      projectedUsd: roundUsd(avgDailyNum),
      isForecast: true,
    });
  }

  return {
    dailySeries,
    forecastPoints,
    avgDailyBurnMicroUsd: avgDailyMicro.toString(),
  };
}

/** 校验并归一化软阈值数组（升序去重，范围 `(0, 1000]`，最多 10 级）。 */
export function normalizeThresholdsPct(raw: unknown): number[] {
  if (raw === undefined || raw === null) {
    return [...DEFAULT_ALERT_THRESHOLDS_PCT];
  }
  const parsed = typeof raw === "string" ? safeJsonParse(raw) : raw;
  if (!Array.isArray(parsed)) {
    throw new Error("thresholdsPct 必须为数字数组");
  }
  if (parsed.length > 10) {
    throw new Error("thresholdsPct 最多配置 10 级阈值");
  }
  const set = new Set<number>();
  for (const item of parsed) {
    const n = Number(item);
    if (!Number.isFinite(n) || n <= 0 || n > 1000) {
      throw new Error(`thresholdsPct 包含非法阈值：${String(item)}`);
    }
    set.add(round2(n));
  }
  return [...set].sort((a, b) => a - b);
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function isBudgetAlertScope(value: unknown): value is BudgetAlertScope {
  return (
    typeof value === "string" &&
    (BUDGET_ALERT_SCOPES as readonly string[]).includes(value)
  );
}

/**
 * 为某个预算池选取优先级最高的生效规则：
 * 1. 精确对象规则 `(scope, targetId)`
 * 2. 同域默认规则 `(scope, null)`
 * 3. 全局兜底规则 `('global', null)`
 */
export function matchAlertRuleForPool<T extends BudgetAlertRuleConfig>(
  rules: readonly T[],
  scope: Exclude<BudgetAlertScope, "global">,
  targetId: string,
): T | null {
  let scopeDefault: T | null = null;
  let globalRule: T | null = null;

  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.scope === scope && rule.targetId === targetId) {
      return rule;
    }
    if (rule.scope === scope && !rule.targetId && !scopeDefault) {
      scopeDefault = rule;
    }
    if (rule.scope === "global" && !rule.targetId && !globalRule) {
      globalRule = rule;
    }
  }
  return scopeDefault ?? globalRule;
}
