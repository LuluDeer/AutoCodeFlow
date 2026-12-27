import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import type { LlmShadowRule } from "./entities/llm-shadow-rule.entity";
import type { LlmShadowSample } from "./entities/llm-shadow-sample.entity";

/** 差异预览入库最大字符长度（先脱敏后截断，防止跨越边界截断泄露半截密钥）。 */
export const MAX_MASKED_DIFF_PREVIEW_LENGTH = 2000;

/** 单条规则在对比报告中返回的最近样本数上限。 */
export const MAX_RECENT_SAMPLES_PER_RULE = 20;

/** 对比报告查询时间窗口径（小时）。 */
export const DEFAULT_REPORT_WINDOW_HOURS = 24;
export const MIN_REPORT_WINDOW_HOURS = 1;
export const MAX_REPORT_WINDOW_HOURS = 168;

/** `shouldSampleShadowRule` 接受的规则最小子集，便于网关热路径与单测解耦调用。 */
export interface ShadowRuleSamplingInput {
  enabled: boolean;
  sampleRatePct: number;
  maxDailyCostMicroUsd: number;
  spentTodayMicroUsd: number;
  spentDayKey?: string | null;
  expiresAt?: Date | string | null;
}

/** 随机数来源：支持确定性数值（`[0, 1)`）或回调 `() => number`。 */
export type ShadowRandomSource = number | (() => number);

export type ShadowSamplingRejectReason =
  "disabled" | "expired" | "budget_exhausted" | "not_sampled";

export interface ShadowSamplingDecision {
  shouldSample: boolean;
  reason: "sampled" | ShadowSamplingRejectReason;
}

/** 按规则聚合后的并排对照统计结果（纯计算层输出）。 */
export interface AggregatedShadowRuleMetrics {
  sampleCount: number;
  primaryP50Ms: number;
  primaryP95Ms: number;
  shadowP50Ms: number;
  shadowP95Ms: number;
  estimatedSavingsPct: number;
  primaryTotalCostMicroUsd: number;
  shadowTotalCostMicroUsd: number;
  schemaPassRatePct: number;
  finishParityPct: number;
  errorRatePct: number;
  recentSamples: LlmShadowSample[];
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function toNonNegativeInt(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.trunc(num);
}

/**
 * 计算 UTC 自然日键（`YYYY-MM-DD`），用于每日影子预算滚动归零。
 */
export function getShadowDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * 解析规则在给定时刻的「当日有效消耗（微美元）」。
 *
 * 规则：
 *  - 若 `spentDayKey` 已落库且不等于当日 UTC 键，说明跨日重置，有效消耗归 0；
 *  - 若 `spentDayKey` 为空，按当前 `spentTodayMicroUsd` 处理（新规则默认为 0，
 *    也兼容未填 `spentDayKey` 的调用方对象做预算门槛判定）。
 */
export function resolveEffectiveSpentTodayMicroUsd(
  rule: Pick<ShadowRuleSamplingInput, "spentTodayMicroUsd" | "spentDayKey">,
  now: Date = new Date(),
): number {
  const todayKey = getShadowDayKey(now);
  if (
    typeof rule.spentDayKey === "string" &&
    rule.spentDayKey.trim().length > 0 &&
    rule.spentDayKey !== todayKey
  ) {
    return 0;
  }
  return toNonNegativeInt(rule.spentTodayMicroUsd);
}

/**
 * 判断影子规则在给定时刻是否已过期（`expiresAt <= now` 视为已过期）。
 */
export function isShadowRuleExpired(
  rule: Pick<ShadowRuleSamplingInput, "expiresAt">,
  now: Date = new Date(),
): boolean {
  if (rule.expiresAt === null || rule.expiresAt === undefined) {
    return false;
  }
  const expiresAt =
    rule.expiresAt instanceof Date ? rule.expiresAt : new Date(rule.expiresAt);
  if (Number.isNaN(expiresAt.getTime())) {
    return true;
  }
  return expiresAt.getTime() <= now.getTime();
}

/**
 * 评估单次网关请求是否应对该影子规则触发镜像采样，并返回明确决策原因。
 */
export function evaluateShadowRuleEligibility(
  rule: ShadowRuleSamplingInput | null | undefined,
  now: Date = new Date(),
  rand: ShadowRandomSource = Math.random,
): ShadowSamplingDecision {
  if (!rule || !rule.enabled) {
    return { shouldSample: false, reason: "disabled" };
  }

  if (isShadowRuleExpired(rule, now)) {
    return { shouldSample: false, reason: "expired" };
  }

  const maxDaily = Number(rule.maxDailyCostMicroUsd);
  if (!Number.isFinite(maxDaily) || maxDaily <= 0) {
    return { shouldSample: false, reason: "budget_exhausted" };
  }

  const effectiveSpent = resolveEffectiveSpentTodayMicroUsd(rule, now);
  if (effectiveSpent >= maxDaily) {
    return { shouldSample: false, reason: "budget_exhausted" };
  }

  const rate = Number(rule.sampleRatePct);
  if (!Number.isFinite(rate) || rate <= 0) {
    return { shouldSample: false, reason: "not_sampled" };
  }
  if (rate >= 100) {
    return { shouldSample: true, reason: "sampled" };
  }

  const draw = typeof rand === "function" ? rand() : rand;
  if (typeof draw !== "number" || !Number.isFinite(draw) || draw < 0) {
    return { shouldSample: false, reason: "not_sampled" };
  }

  return draw * 100 < rate
    ? { shouldSample: true, reason: "sampled" }
    : { shouldSample: false, reason: "not_sampled" };
}

/**
 * 网关热路径采样判定钩子：综合检查规则启停、过期时间、每日成本预算上限与采样率。
 *
 * @param rule 影子规则（完整实体或最小子集）
 * @param now 当前时刻（默认 `new Date()`）
 * @param rand 随机数 `[0, 1)` 或 RNG 回调（默认 `Math.random`）
 */
export function shouldSampleShadowRule(
  rule: ShadowRuleSamplingInput | null | undefined,
  now: Date = new Date(),
  rand: ShadowRandomSource = Math.random,
): boolean {
  return evaluateShadowRuleEligibility(rule, now, rand).shouldSample;
}

/**
 * 对影子样本差异预览执行严格脱敏与定长截断。
 *
 * 复用全仓唯一 `sanitizeSecrets()`，且坚持「先全量擦除、后截断」：
 * 即使密钥横跨截断边界也不会残留明文碎片。
 */
export function scrubShadowDiffPreview(
  raw: string | null | undefined,
  maxLength: number = MAX_MASKED_DIFF_PREVIEW_LENGTH,
): string | null {
  if (typeof raw !== "string") return null;
  // 剔除 NUL 字节，避免 PostgreSQL UTF-8 text 列报错
  const cleaned = raw.replace(/\u0000/g, "").trim();
  if (!cleaned) return null;
  const effectiveMax = Math.max(1, Math.trunc(maxLength));
  return sanitizeSecrets(cleaned, { maxLength: effectiveMax });
}

/**
 * 计算非负延迟序列的最近秩分位数（Nearest-Rank，适用于 P50 / P95）。
 * 空数组返回 0。
 */
export function computePercentile(
  values: readonly number[],
  percentile: number,
): number {
  if (values.length === 0) return 0;
  const clampedPct = Math.min(100, Math.max(0, percentile));
  const sorted = values
    .map((v) => (Number.isFinite(v) && v >= 0 ? v : 0))
    .sort((a, b) => a - b);
  if (clampedPct === 0) return Math.round(sorted[0]);
  const rank = Math.ceil((clampedPct / 100) * sorted.length);
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return Math.round(sorted[idx]);
}

/**
 * 计算候选影子模型相对主模型的预估节省百分比。
 *
 * - 正值：影子模型更便宜（例如主 10000 / 影子 4000 → `+60`）；
 * - 负值：影子模型更贵（例如主 10000 / 影子 12500 → `-25`）；
 * - 主模型总成本 ≤ 0 时安全返回 `0`（避免除零与 NaN）。
 */
export function computeEstimatedSavingsPct(
  primaryTotalCostMicroUsd: number,
  shadowTotalCostMicroUsd: number,
): number {
  const primary = toNonNegativeInt(primaryTotalCostMicroUsd);
  const shadow = toNonNegativeInt(shadowTotalCostMicroUsd);
  if (primary <= 0) return 0;
  return round2(((primary - shadow) / primary) * 100);
}

/**
 * 将单条影子规则在统计窗口内的样本聚合为并排对照指标与最新样本列表。
 */
export function aggregateShadowRuleSamples(
  samples: readonly LlmShadowSample[],
  maxRecentSamples: number = MAX_RECENT_SAMPLES_PER_RULE,
): AggregatedShadowRuleMetrics {
  const sampleCount = samples.length;
  if (sampleCount === 0) {
    return {
      sampleCount: 0,
      primaryP50Ms: 0,
      primaryP95Ms: 0,
      shadowP50Ms: 0,
      shadowP95Ms: 0,
      estimatedSavingsPct: 0,
      primaryTotalCostMicroUsd: 0,
      shadowTotalCostMicroUsd: 0,
      schemaPassRatePct: 0,
      finishParityPct: 0,
      errorRatePct: 0,
      recentSamples: [],
    };
  }

  const primaryLatencies: number[] = [];
  const shadowLatencies: number[] = [];
  let primaryTotalCostMicroUsd = 0;
  let shadowTotalCostMicroUsd = 0;
  let schemaValidCount = 0;
  let finishMatchCount = 0;
  let errorCount = 0;

  for (const sample of samples) {
    primaryLatencies.push(toNonNegativeInt(sample.primaryLatencyMs));
    shadowLatencies.push(toNonNegativeInt(sample.shadowLatencyMs));
    primaryTotalCostMicroUsd += toNonNegativeInt(sample.primaryCostMicroUsd);
    shadowTotalCostMicroUsd += toNonNegativeInt(sample.shadowCostMicroUsd);
    if (sample.schemaValid) schemaValidCount += 1;
    if (sample.finishReasonMatch) finishMatchCount += 1;
    if (sample.status !== "ok") errorCount += 1;
  }

  const recentSamples = [...samples]
    .sort((a, b) => {
      const ta =
        a.createdAt instanceof Date
          ? a.createdAt.getTime()
          : new Date(a.createdAt).getTime();
      const tb =
        b.createdAt instanceof Date
          ? b.createdAt.getTime()
          : new Date(b.createdAt).getTime();
      return tb - ta;
    })
    .slice(0, Math.max(0, Math.trunc(maxRecentSamples)));

  return {
    sampleCount,
    primaryP50Ms: computePercentile(primaryLatencies, 50),
    primaryP95Ms: computePercentile(primaryLatencies, 95),
    shadowP50Ms: computePercentile(shadowLatencies, 50),
    shadowP95Ms: computePercentile(shadowLatencies, 95),
    estimatedSavingsPct: computeEstimatedSavingsPct(
      primaryTotalCostMicroUsd,
      shadowTotalCostMicroUsd,
    ),
    primaryTotalCostMicroUsd,
    shadowTotalCostMicroUsd,
    schemaPassRatePct: round2((schemaValidCount / sampleCount) * 100),
    finishParityPct: round2((finishMatchCount / sampleCount) * 100),
    errorRatePct: round2((errorCount / sampleCount) * 100),
    recentSamples,
  };
}

/** 类型守卫导出，方便外部消费方引用完整规则类型。 */
export type LlmShadowRuleBudgetState = Pick<
  LlmShadowRule,
  | "maxDailyCostMicroUsd"
  | "spentTodayMicroUsd"
  | "spentDayKey"
  | "enabled"
  | "expiresAt"
>;
