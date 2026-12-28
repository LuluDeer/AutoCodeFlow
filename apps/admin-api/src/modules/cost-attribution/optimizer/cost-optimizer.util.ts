// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1080 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  DEFAULT_OPTIMIZER_WINDOW_DAYS,
  MAX_OPTIMIZER_WINDOW_DAYS,
  MIN_OPTIMIZER_WINDOW_DAYS,
  type CostOptimizationCategory,
  type CostOptimizationImpact,
  type CostOptimizationRecommendationDto,
  type CostOptimizationReportDto,
} from "./dto/cost-optimizer.dto";

/** 短输出/低复杂度判定阈值（与 SQL 聚合过滤保持唯一事实源）。 */
export const SHORT_OUTPUT_MAX_COMPLETION_TOKENS = 300;
export const SHORT_OUTPUT_MAX_PROMPT_TOKENS = 3_000;
export const SHORT_OUTPUT_MAX_REASONING_TOKENS = 128;

/** 大输入 Prompt Cache 候选阈值（与 SQL 聚合过滤保持唯一事实源）。 */
export const LARGE_PROMPT_MIN_TOKENS = 2_000;

/** 规则触发下界与测算参数。 */
export const MIN_RIGHT_SIZING_CALLS = 20;
export const MIN_SHORT_OUTPUT_CALLS = 10;
export const MIN_SHORT_OUTPUT_RATIO = 0.5;
export const MIN_RIGHT_SIZING_UNIT_SAVINGS_RATIO = 0.45;
export const FALLBACK_TIER_BENCHMARK_SAVINGS_RATIO = 0.7;

export const MIN_CACHE_OPPORTUNITY_CALLS = 10;
export const MAX_CACHE_HIT_RATE_FOR_OPPORTUNITY = 0.15;
export const TARGET_CACHE_HIT_RATE = 0.6;
export const STANDARD_CACHE_READ_DISCOUNT_RATIO = 0.75;

export const MIN_RETRY_WASTE_TOTAL_CALLS = 10;
export const MIN_RETRY_WASTE_PROBLEMATIC_CALLS = 5;
export const MIN_RETRY_FAILURE_RATE = 0.08;
export const MIN_RETRY_PROBLEMATIC_RATE = 0.12;
export const RETRY_EXTRA_ATTEMPT_PROMPT_COST_RATIO = 0.35;
export const FALLBACK_HOP_OVERHEAD_RATIO = 0.25;
export const RETRY_RECOVERABLE_RATIO = 0.7;

export const MIN_SAVINGS_MICRO_USD = 100_000; // $0.10 / month
export const MIN_RETRY_SAVINGS_MICRO_USD = 50_000; // $0.05 / month
export const MAX_RECOMMENDATIONS = 20;

const ACTION_ROUTE_AI_SETTINGS = "/settings?tab=ai";

const NON_CHAT_MODEL_RE =
  /(embed|embedding|rerank|whisper|tts|speech|audio|dall-e|imagen|moderation|transcribe|ocr|flux)/i;

const ECONOMY_MODEL_RE =
  /(^|[-_/.])(mini|nano|flash|haiku|lite|small|fast|turbo|air|economy|instant|8b|7b|4b|3b|1\.5b)($|[-_/.])/i;

const PREMIUM_OR_REASONING_MODEL_RE =
  /(^|[-_/.])(opus|o1|o3|o4|r1|reasoner|reasoning|pro|max|ultra|gpt-5|gpt-4\.5|gpt-4o|gpt-4|sonnet|qwq)($|[-_/.])/i;

const IMPACT_RANK: Readonly<Record<CostOptimizationImpact, number>> = {
  high: 0,
  medium: 1,
  low: 2,
};

export interface ModelPriceEntry {
  readonly provider: string;
  readonly model: string;
  readonly inputMicroUsdPer1k: number;
  readonly outputMicroUsdPer1k: number;
  readonly cacheReadMicroUsdPer1k: number | null;
  readonly cacheWriteMicroUsdPer1k: number | null;
}

export interface GatewayModelAggregateRow {
  readonly providerId: string;
  readonly model: string;
  readonly totalCalls: number;
  readonly okCalls: number;
  readonly errorCalls: number;
  readonly rateLimitedCalls: number;
  readonly fallbackCalls: number;
  readonly problematicCalls: number;
  readonly okPromptTokens: number;
  readonly okCompletionTokens: number;
  readonly okCachedInputTokens: number;
  readonly okReasoningTokens: number;
  readonly okCostMicroUsd: number;
  readonly cacheSavingsMicroUsd: number;
  readonly shortOutputCalls: number;
  readonly shortOutputPromptTokens: number;
  readonly shortOutputCompletionTokens: number;
  readonly shortOutputCostMicroUsd: number;
  readonly largePromptCalls: number;
  readonly largePromptTokens: number;
  readonly largePromptCachedTokens: number;
  readonly largePromptCostMicroUsd: number;
  readonly errorPromptTokens: number;
  readonly errorCompletionTokens: number;
  readonly errorCostMicroUsd: number;
  readonly fallbackCostMicroUsd: number;
}

export interface LedgerModelAggregateRow {
  readonly providerId: string;
  readonly model: string;
  readonly totalCalls: number;
  readonly succeededCalls: number;
  readonly failedCalls: number;
  readonly retriedCalls: number;
  readonly extraAttempts: number;
  readonly fallbackCalls: number;
  readonly totalFallbackHops: number;
  readonly problematicCalls: number;
  readonly okPromptTokens: number;
  readonly okCompletionTokens: number;
  readonly okCachedInputTokens: number;
  readonly shortOutputCalls: number;
  readonly shortOutputPromptTokens: number;
  readonly shortOutputCompletionTokens: number;
  readonly largePromptCalls: number;
  readonly largePromptTokens: number;
  readonly largePromptCachedTokens: number;
  readonly failedPromptTokens: number;
  readonly failedCompletionTokens: number;
  readonly fallbackPromptTokens: number;
  readonly fallbackCompletionTokens: number;
}

export interface OptimizerAnalysisInput {
  readonly generatedAt: string;
  readonly windowDays: number;
  readonly prices: readonly ModelPriceEntry[];
  readonly gatewayRows: readonly GatewayModelAggregateRow[];
  readonly ledgerRows: readonly LedgerModelAggregateRow[];
  readonly degradedSections: readonly string[];
}

export interface OptimizerPriceCatalog {
  readonly byProviderModel: ReadonlyMap<string, ModelPriceEntry>;
  readonly byModel: ReadonlyMap<string, ModelPriceEntry>;
  readonly entries: readonly ModelPriceEntry[];
}

export interface MergedModelUsage {
  readonly key: string;
  readonly providerId: string;
  readonly model: string;
  readonly targetLabel: string;
  readonly totalCalls: number;
  readonly okCalls: number;
  readonly failedCalls: number;
  readonly rateLimitedCalls: number;
  readonly retriedCalls: number;
  readonly extraAttempts: number;
  readonly fallbackCalls: number;
  readonly totalFallbackHops: number;
  readonly problematicCalls: number;
  readonly okPromptTokens: number;
  readonly okCompletionTokens: number;
  readonly okCachedInputTokens: number;
  readonly okSpendMicroUsd: number;
  readonly shortOutputCalls: number;
  readonly shortOutputPromptTokens: number;
  readonly shortOutputCompletionTokens: number;
  readonly shortOutputSpendMicroUsd: number;
  readonly largePromptCalls: number;
  readonly largePromptTokens: number;
  readonly largePromptCachedTokens: number;
  readonly largePromptSpendMicroUsd: number;
  readonly failedSpendMicroUsd: number;
  readonly fallbackSpendMicroUsd: number;
  readonly totalSpendMicroUsd: number;
}

export function clampWindowDays(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_OPTIMIZER_WINDOW_DAYS;
  }
  const truncated = Math.trunc(raw);
  if (truncated < MIN_OPTIMIZER_WINDOW_DAYS) return MIN_OPTIMIZER_WINDOW_DAYS;
  if (truncated > MAX_OPTIMIZER_WINDOW_DAYS) return MAX_OPTIMIZER_WINDOW_DAYS;
  return truncated;
}

export function toNonNegativeInt(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  }
  if (typeof value === "bigint") {
    if (value <= 0n) return 0;
    const asNum = Number(value);
    return Number.isFinite(asNum) ? Math.trunc(asNum) : 0;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
  }
  return 0;
}

export function toOptionalNonNegativeInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
  }
  if (typeof value === "bigint") {
    if (value < 0n) return null;
    const asNum = Number(value);
    return Number.isFinite(asNum) ? Math.trunc(asNum) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : null;
  }
  return null;
}

function normalizeProvider(raw: string): string {
  return raw.trim().toLowerCase();
}

function normalizeModel(raw: string): string {
  return raw.trim();
}

function splitProviderAndModel(
  rawProvider: string,
  rawModel: string,
): { providerId: string; model: string; targetLabel: string; key: string } {
  let providerId = normalizeProvider(rawProvider);
  let model = normalizeModel(rawModel);

  if (!providerId && model.includes("/")) {
    const slashIdx = model.indexOf("/");
    const prefix = model.slice(0, slashIdx).trim().toLowerCase();
    const rest = model.slice(slashIdx + 1).trim();
    if (prefix && rest) {
      providerId = prefix;
      model = rest;
    }
  } else if (providerId && model.toLowerCase().startsWith(`${providerId}/`)) {
    const rest = model.slice(providerId.length + 1).trim();
    if (rest) model = rest;
  }

  if (!model) model = "unknown";
  const targetLabel = providerId ? `${providerId}/${model}` : model;
  const key = `${providerId}::${model.toLowerCase()}`;
  return { providerId, model, targetLabel, key };
}

function makeSlug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function formatUsd(microUsd: number): string {
  const usd = microUsd / 1_000_000;
  if (usd >= 100) return `$${usd.toFixed(0)}`;
  if (usd >= 10) return `$${usd.toFixed(1)}`;
  return `$${usd.toFixed(2)}`;
}

function roundPct(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  return Number(Math.min(100, ratio * 100).toFixed(1));
}

export function isNonChatModel(model: string): boolean {
  return NON_CHAT_MODEL_RE.test(model);
}

export function isEconomyModelName(model: string): boolean {
  return ECONOMY_MODEL_RE.test(model);
}

export function isPremiumOrReasoningModelName(model: string): boolean {
  return (
    !isEconomyModelName(model) && PREMIUM_OR_REASONING_MODEL_RE.test(model)
  );
}

export function buildPriceCatalog(
  rows: readonly ModelPriceEntry[],
): OptimizerPriceCatalog {
  const byProviderModel = new Map<string, ModelPriceEntry>();
  const byModel = new Map<string, ModelPriceEntry>();
  const entries: ModelPriceEntry[] = [];

  for (const row of rows) {
    const provider = normalizeProvider(row.provider);
    const model = normalizeModel(row.model);
    if (!model) continue;

    const entry: ModelPriceEntry = {
      provider,
      model,
      inputMicroUsdPer1k: Math.max(0, Math.trunc(row.inputMicroUsdPer1k)),
      outputMicroUsdPer1k: Math.max(0, Math.trunc(row.outputMicroUsdPer1k)),
      cacheReadMicroUsdPer1k:
        row.cacheReadMicroUsdPer1k == null
          ? null
          : Math.max(0, Math.trunc(row.cacheReadMicroUsdPer1k)),
      cacheWriteMicroUsdPer1k:
        row.cacheWriteMicroUsdPer1k == null
          ? null
          : Math.max(0, Math.trunc(row.cacheWriteMicroUsdPer1k)),
    };

    const pmKey = `${provider}::${model.toLowerCase()}`;
    if (!byProviderModel.has(pmKey)) {
      byProviderModel.set(pmKey, entry);
      entries.push(entry);
    }
    const modelKey = model.toLowerCase();
    if (!byModel.has(modelKey)) {
      byModel.set(modelKey, entry);
    }
  }

  return { byProviderModel, byModel, entries };
}

export function lookupCatalogPrice(
  catalog: OptimizerPriceCatalog,
  providerId: string,
  model: string,
): ModelPriceEntry | null {
  const provider = normalizeProvider(providerId);
  const modelLower = normalizeModel(model).toLowerCase();
  if (!modelLower) return null;

  if (provider) {
    const exact = catalog.byProviderModel.get(`${provider}::${modelLower}`);
    if (exact) return exact;
  }

  const byBareModel = catalog.byModel.get(modelLower);
  if (byBareModel) return byBareModel;

  const slashIdx = modelLower.indexOf("/");
  if (slashIdx > 0) {
    const stripped = modelLower.slice(slashIdx + 1);
    const prefix = modelLower.slice(0, slashIdx);
    const bySplit = catalog.byProviderModel.get(`${prefix}::${stripped}`);
    if (bySplit) return bySplit;
    const byStripped = catalog.byModel.get(stripped);
    if (byStripped) return byStripped;
  }

  return null;
}

export function computeTokensSpendMicroUsd(
  promptTokens: number,
  completionTokens: number,
  price: ModelPriceEntry | null,
  cachedInputTokens = 0,
): number {
  if (!price) return 0;
  const safePrompt = Math.max(0, Math.trunc(promptTokens));
  const safeCompletion = Math.max(0, Math.trunc(completionTokens));
  const safeCached = Math.min(
    safePrompt,
    Math.max(0, Math.trunc(cachedInputTokens)),
  );
  const nonCachedPrompt = safePrompt - safeCached;
  const cacheReadRate =
    price.cacheReadMicroUsdPer1k != null
      ? price.cacheReadMicroUsdPer1k
      : price.inputMicroUsdPer1k;

  const numerator =
    BigInt(nonCachedPrompt) * BigInt(price.inputMicroUsdPer1k) +
    BigInt(safeCached) * BigInt(cacheReadRate) +
    BigInt(safeCompletion) * BigInt(price.outputMicroUsdPer1k);

  if (numerator <= 0n) return 0;
  const microUsd = (numerator + 999n) / 1000n;
  const asNum = Number(microUsd);
  return Number.isSafeInteger(asNum) ? asNum : Number.MAX_SAFE_INTEGER;
}

function resolveSpendOrPrice(
  recordedCostMicroUsd: number,
  promptTokens: number,
  completionTokens: number,
  price: ModelPriceEntry | null,
  cachedInputTokens = 0,
): number {
  if (recordedCostMicroUsd > 0) return Math.trunc(recordedCostMicroUsd);
  return computeTokensSpendMicroUsd(
    promptTokens,
    completionTokens,
    price,
    cachedInputTokens,
  );
}

interface MutableUsageAccumulator {
  key: string;
  providerId: string;
  model: string;
  targetLabel: string;
  totalCalls: number;
  okCalls: number;
  failedCalls: number;
  rateLimitedCalls: number;
  retriedCalls: number;
  extraAttempts: number;
  fallbackCalls: number;
  totalFallbackHops: number;
  problematicCalls: number;
  okPromptTokens: number;
  okCompletionTokens: number;
  okCachedInputTokens: number;
  okSpendMicroUsd: number;
  shortOutputCalls: number;
  shortOutputPromptTokens: number;
  shortOutputCompletionTokens: number;
  shortOutputSpendMicroUsd: number;
  largePromptCalls: number;
  largePromptTokens: number;
  largePromptCachedTokens: number;
  largePromptSpendMicroUsd: number;
  failedSpendMicroUsd: number;
  fallbackSpendMicroUsd: number;
}

function getOrCreateAccumulator(
  map: Map<string, MutableUsageAccumulator>,
  providerId: string,
  model: string,
  targetLabel: string,
  key: string,
): MutableUsageAccumulator {
  const existing = map.get(key);
  if (existing) return existing;
  const created: MutableUsageAccumulator = {
    key,
    providerId,
    model,
    targetLabel,
    totalCalls: 0,
    okCalls: 0,
    failedCalls: 0,
    rateLimitedCalls: 0,
    retriedCalls: 0,
    extraAttempts: 0,
    fallbackCalls: 0,
    totalFallbackHops: 0,
    problematicCalls: 0,
    okPromptTokens: 0,
    okCompletionTokens: 0,
    okCachedInputTokens: 0,
    okSpendMicroUsd: 0,
    shortOutputCalls: 0,
    shortOutputPromptTokens: 0,
    shortOutputCompletionTokens: 0,
    shortOutputSpendMicroUsd: 0,
    largePromptCalls: 0,
    largePromptTokens: 0,
    largePromptCachedTokens: 0,
    largePromptSpendMicroUsd: 0,
    failedSpendMicroUsd: 0,
    fallbackSpendMicroUsd: 0,
  };
  map.set(key, created);
  return created;
}

export function mergeUsageAggregates(
  gatewayRows: readonly GatewayModelAggregateRow[],
  ledgerRows: readonly LedgerModelAggregateRow[],
  catalog: OptimizerPriceCatalog,
): MergedModelUsage[] {
  const map = new Map<string, MutableUsageAccumulator>();

  for (const row of gatewayRows) {
    const target = splitProviderAndModel(row.providerId, row.model);
    const price = lookupCatalogPrice(catalog, target.providerId, target.model);
    const acc = getOrCreateAccumulator(
      map,
      target.providerId,
      target.model,
      target.targetLabel,
      target.key,
    );

    const okSpend = resolveSpendOrPrice(
      row.okCostMicroUsd,
      row.okPromptTokens,
      row.okCompletionTokens,
      price,
      row.okCachedInputTokens,
    );
    const shortSpend = resolveSpendOrPrice(
      row.shortOutputCostMicroUsd,
      row.shortOutputPromptTokens,
      row.shortOutputCompletionTokens,
      price,
    );
    const largeSpend = resolveSpendOrPrice(
      row.largePromptCostMicroUsd,
      row.largePromptTokens,
      0,
      price,
      row.largePromptCachedTokens,
    );
    const failedSpend = resolveSpendOrPrice(
      row.errorCostMicroUsd,
      row.errorPromptTokens,
      row.errorCompletionTokens,
      price,
    );

    acc.totalCalls += row.totalCalls;
    acc.okCalls += row.okCalls;
    acc.failedCalls += row.errorCalls;
    acc.rateLimitedCalls += row.rateLimitedCalls;
    acc.fallbackCalls += row.fallbackCalls;
    acc.totalFallbackHops += row.fallbackCalls;
    acc.problematicCalls += row.problematicCalls;
    acc.okPromptTokens += row.okPromptTokens;
    acc.okCompletionTokens += row.okCompletionTokens;
    acc.okCachedInputTokens += row.okCachedInputTokens;
    acc.okSpendMicroUsd += okSpend;
    acc.shortOutputCalls += row.shortOutputCalls;
    acc.shortOutputPromptTokens += row.shortOutputPromptTokens;
    acc.shortOutputCompletionTokens += row.shortOutputCompletionTokens;
    acc.shortOutputSpendMicroUsd += shortSpend;
    acc.largePromptCalls += row.largePromptCalls;
    acc.largePromptTokens += row.largePromptTokens;
    acc.largePromptCachedTokens += row.largePromptCachedTokens;
    acc.largePromptSpendMicroUsd += largeSpend;
    acc.failedSpendMicroUsd += failedSpend;
    acc.fallbackSpendMicroUsd += row.fallbackCostMicroUsd;
  }

  for (const row of ledgerRows) {
    const target = splitProviderAndModel(row.providerId, row.model);
    const price = lookupCatalogPrice(catalog, target.providerId, target.model);
    const acc = getOrCreateAccumulator(
      map,
      target.providerId,
      target.model,
      target.targetLabel,
      target.key,
    );

    const okSpend = computeTokensSpendMicroUsd(
      row.okPromptTokens,
      row.okCompletionTokens,
      price,
      row.okCachedInputTokens,
    );
    const shortSpend = computeTokensSpendMicroUsd(
      row.shortOutputPromptTokens,
      row.shortOutputCompletionTokens,
      price,
    );
    const largeSpend = computeTokensSpendMicroUsd(
      row.largePromptTokens,
      0,
      price,
      row.largePromptCachedTokens,
    );
    const failedSpend = computeTokensSpendMicroUsd(
      row.failedPromptTokens,
      row.failedCompletionTokens,
      price,
    );
    const fallbackSpend = computeTokensSpendMicroUsd(
      row.fallbackPromptTokens,
      row.fallbackCompletionTokens,
      price,
    );

    acc.totalCalls += row.totalCalls;
    acc.okCalls += row.succeededCalls;
    acc.failedCalls += row.failedCalls;
    acc.retriedCalls += row.retriedCalls;
    acc.extraAttempts += row.extraAttempts;
    acc.fallbackCalls += row.fallbackCalls;
    acc.totalFallbackHops += row.totalFallbackHops;
    acc.problematicCalls += row.problematicCalls;
    acc.okPromptTokens += row.okPromptTokens;
    acc.okCompletionTokens += row.okCompletionTokens;
    acc.okCachedInputTokens += row.okCachedInputTokens;
    acc.okSpendMicroUsd += okSpend;
    acc.shortOutputCalls += row.shortOutputCalls;
    acc.shortOutputPromptTokens += row.shortOutputPromptTokens;
    acc.shortOutputCompletionTokens += row.shortOutputCompletionTokens;
    acc.shortOutputSpendMicroUsd += shortSpend;
    acc.largePromptCalls += row.largePromptCalls;
    acc.largePromptTokens += row.largePromptTokens;
    acc.largePromptCachedTokens += row.largePromptCachedTokens;
    acc.largePromptSpendMicroUsd += largeSpend;
    acc.failedSpendMicroUsd += failedSpend;
    acc.fallbackSpendMicroUsd += fallbackSpend;
  }

  return Array.from(map.values()).map((acc) => ({
    ...acc,
    totalSpendMicroUsd: acc.okSpendMicroUsd + acc.failedSpendMicroUsd,
  }));
}

interface EconomyCandidateMatch {
  readonly modelLabel: string;
  readonly candidateCostMicroUsd: number;
  readonly source: "catalog" | "tier_benchmark";
}

function findEconomyCandidate(
  usage: MergedModelUsage,
  currentPrice: ModelPriceEntry | null,
  catalog: OptimizerPriceCatalog,
  eligiblePromptTokens: number,
  eligibleCompletionTokens: number,
  currentEligibleCostMicroUsd: number,
): EconomyCandidateMatch | null {
  if (currentEligibleCostMicroUsd <= 0) return null;

  const currentProvider = usage.providerId || currentPrice?.provider || "";
  const currentModelLower = usage.model.toLowerCase();

  let bestSameProviderEconomy: EconomyCandidateMatch | null = null;
  let bestSameProviderCheap: EconomyCandidateMatch | null = null;
  let bestCrossProviderEconomy: EconomyCandidateMatch | null = null;

  for (const entry of catalog.entries) {
    if (entry.model.toLowerCase() === currentModelLower) continue;
    if (isNonChatModel(entry.model)) continue;
    if (entry.inputMicroUsdPer1k <= 0 && entry.outputMicroUsdPer1k <= 0) {
      continue;
    }

    const candidateCost = computeTokensSpendMicroUsd(
      eligiblePromptTokens,
      eligibleCompletionTokens,
      entry,
    );
    const savingsRatio =
      (currentEligibleCostMicroUsd - candidateCost) /
      currentEligibleCostMicroUsd;
    if (savingsRatio < MIN_RIGHT_SIZING_UNIT_SAVINGS_RATIO) continue;

    const sameProvider =
      Boolean(currentProvider) && entry.provider === currentProvider;
    const isEconomy = isEconomyModelName(entry.model);
    const label =
      entry.provider && entry.provider !== currentProvider
        ? `${entry.provider}/${entry.model}`
        : entry.model;

    const match: EconomyCandidateMatch = {
      modelLabel: label,
      candidateCostMicroUsd: candidateCost,
      source: "catalog",
    };

    if (sameProvider && isEconomy) {
      if (
        !bestSameProviderEconomy ||
        candidateCost < bestSameProviderEconomy.candidateCostMicroUsd
      ) {
        bestSameProviderEconomy = match;
      }
    } else if (sameProvider && savingsRatio >= 0.5) {
      if (
        !bestSameProviderCheap ||
        candidateCost < bestSameProviderCheap.candidateCostMicroUsd
      ) {
        bestSameProviderCheap = match;
      }
    } else if (isEconomy && savingsRatio >= 0.55) {
      if (
        !bestCrossProviderEconomy ||
        candidateCost < bestCrossProviderEconomy.candidateCostMicroUsd
      ) {
        bestCrossProviderEconomy = match;
      }
    }
  }

  if (bestSameProviderEconomy) return bestSameProviderEconomy;
  if (bestSameProviderCheap) return bestSameProviderCheap;
  if (bestCrossProviderEconomy) return bestCrossProviderEconomy;

  if (isPremiumOrReasoningModelName(usage.model)) {
    const benchmarkCost = Math.round(
      currentEligibleCostMicroUsd * (1 - FALLBACK_TIER_BENCHMARK_SAVINGS_RATIO),
    );
    return {
      modelLabel: "economy-tier (mini/flash/haiku)",
      candidateCostMicroUsd: benchmarkCost,
      source: "tier_benchmark",
    };
  }

  return null;
}

function classifyImpact(
  estimatedMonthlySavingsMicroUsd: number,
  totalMonthlySpendMicroUsd: number,
  category: CostOptimizationCategory,
  severityRatio = 0,
): CostOptimizationImpact {
  const share =
    totalMonthlySpendMicroUsd > 0
      ? estimatedMonthlySavingsMicroUsd / totalMonthlySpendMicroUsd
      : 0;

  if (
    estimatedMonthlySavingsMicroUsd >= 50_000_000 ||
    (share >= 0.15 && estimatedMonthlySavingsMicroUsd >= 5_000_000) ||
    (category === "retry_waste" &&
      severityRatio >= 0.25 &&
      estimatedMonthlySavingsMicroUsd >= 5_000_000)
  ) {
    return "high";
  }

  if (
    estimatedMonthlySavingsMicroUsd >= 10_000_000 ||
    (share >= 0.05 && estimatedMonthlySavingsMicroUsd >= 1_000_000)
  ) {
    return "medium";
  }

  return "low";
}

function evaluateRightSizing(
  usage: MergedModelUsage,
  catalog: OptimizerPriceCatalog,
  windowDays: number,
  totalMonthlySpendMicroUsd: number,
): CostOptimizationRecommendationDto | null {
  if (usage.okCalls < MIN_RIGHT_SIZING_CALLS) return null;
  if (isNonChatModel(usage.model) || isEconomyModelName(usage.model)) {
    return null;
  }

  const shortOutputRatio = usage.shortOutputCalls / usage.okCalls;
  const avgCompletionTokens = Math.round(
    usage.okCompletionTokens / usage.okCalls,
  );
  const avgPromptTokens = Math.round(usage.okPromptTokens / usage.okCalls);

  const triggeredByShortSlice =
    shortOutputRatio >= MIN_SHORT_OUTPUT_RATIO &&
    usage.shortOutputCalls >= MIN_SHORT_OUTPUT_CALLS;
  const triggeredByLowAverages =
    avgCompletionTokens <= SHORT_OUTPUT_MAX_COMPLETION_TOKENS &&
    avgPromptTokens <= SHORT_OUTPUT_MAX_PROMPT_TOKENS + 500;

  if (!triggeredByShortSlice && !triggeredByLowAverages) return null;

  const useShortSlice = usage.shortOutputCalls >= MIN_SHORT_OUTPUT_CALLS;
  const eligibleCalls = useShortSlice ? usage.shortOutputCalls : usage.okCalls;
  const eligiblePromptTokens = useShortSlice
    ? usage.shortOutputPromptTokens
    : usage.okPromptTokens;
  const eligibleCompletionTokens = useShortSlice
    ? usage.shortOutputCompletionTokens
    : usage.okCompletionTokens;
  const currentEligibleCost = useShortSlice
    ? usage.shortOutputSpendMicroUsd
    : usage.okSpendMicroUsd;

  if (currentEligibleCost <= 0) return null;

  const currentPrice = lookupCatalogPrice(
    catalog,
    usage.providerId,
    usage.model,
  );
  const candidate = findEconomyCandidate(
    usage,
    currentPrice,
    catalog,
    eligiblePromptTokens,
    eligibleCompletionTokens,
    currentEligibleCost,
  );
  if (!candidate) return null;

  const windowSavings = Math.max(
    0,
    currentEligibleCost - candidate.candidateCostMicroUsd,
  );
  const monthlyFactor = 30 / windowDays;
  const targetMonthlySpend = Math.round(
    usage.totalSpendMicroUsd * monthlyFactor,
  );
  const estimatedMonthlySavingsMicroUsd = Math.min(
    targetMonthlySpend,
    Math.round(windowSavings * monthlyFactor),
  );

  if (estimatedMonthlySavingsMicroUsd < MIN_SAVINGS_MICRO_USD) return null;

  const unitSavingsPct = roundPct(windowSavings / currentEligibleCost);
  const shortOutputPct = roundPct(shortOutputRatio);
  const impact = classifyImpact(
    estimatedMonthlySavingsMicroUsd,
    totalMonthlySpendMicroUsd,
    "model_right_sizing",
  );

  return {
    id: `model_right_sizing:${makeSlug(usage.targetLabel)}`,
    category: "model_right_sizing",
    impact,
    targetLabel: usage.targetLabel,
    currentSpendMicroUsd: usage.totalSpendMicroUsd,
    estimatedMonthlySavingsMicroUsd,
    titleZh: `将 ${usage.targetLabel} 的高频短输出流量降级至 ${candidate.modelLabel}`,
    titleEn: `Right-size short-output traffic from ${usage.targetLabel} to ${candidate.modelLabel}`,
    detailZh: `近 ${windowDays} 天 ${usage.targetLabel} 共有 ${usage.okCalls} 次成功调用，其中 ${eligibleCalls} 次（${shortOutputPct}%）属于低复杂短输出请求（均输出 ${avgCompletionTokens} token）。通过网关别名或场景路由将这部分流量切换至 ${candidate.modelLabel}，单次可降本约 ${unitSavingsPct}%，预计月省 ${formatUsd(estimatedMonthlySavingsMicroUsd)}。`,
    detailEn: `Over the last ${windowDays} days, ${eligibleCalls} of ${usage.okCalls} successful calls (${shortOutputPct}%) on ${usage.targetLabel} were low-complexity short outputs (avg ${avgCompletionTokens} completion tokens). Routing this slice to ${candidate.modelLabel} cuts unit cost by ~${unitSavingsPct}%, saving an estimated ${formatUsd(estimatedMonthlySavingsMicroUsd)}/month.`,
    actionRoute: ACTION_ROUTE_AI_SETTINGS,
    metrics: {
      okCalls: usage.okCalls,
      eligibleCalls,
      shortOutputPct,
      avgPromptTokens,
      avgCompletionTokens,
      recommendedModel: candidate.modelLabel,
      candidateSource: candidate.source,
      unitSavingsPct,
      windowDays,
    },
  };
}

function evaluatePromptCacheOpportunity(
  usage: MergedModelUsage,
  catalog: OptimizerPriceCatalog,
  windowDays: number,
  totalMonthlySpendMicroUsd: number,
): CostOptimizationRecommendationDto | null {
  if (isNonChatModel(usage.model)) return null;
  if (usage.largePromptCalls < MIN_CACHE_OPPORTUNITY_CALLS) return null;
  if (usage.largePromptTokens <= 0) return null;

  const avgLargePromptTokens = Math.round(
    usage.largePromptTokens / usage.largePromptCalls,
  );
  if (avgLargePromptTokens < LARGE_PROMPT_MIN_TOKENS) return null;

  const cacheHitRate = Math.min(
    1,
    Math.max(0, usage.largePromptCachedTokens / usage.largePromptTokens),
  );
  if (cacheHitRate >= MAX_CACHE_HIT_RATE_FOR_OPPORTUNITY) return null;

  const price = lookupCatalogPrice(catalog, usage.providerId, usage.model);
  let discountPer1kMicroUsd = 0;
  let cacheDiscountPct = Math.round(STANDARD_CACHE_READ_DISCOUNT_RATIO * 100);
  let pricingBasis:
    | "catalog_cache_rate"
    | "standard_75pct_discount"
    | "inferred_75pct_discount" = "standard_75pct_discount";

  if (
    price &&
    price.cacheReadMicroUsdPer1k != null &&
    price.inputMicroUsdPer1k > 0 &&
    price.cacheReadMicroUsdPer1k < price.inputMicroUsdPer1k
  ) {
    discountPer1kMicroUsd =
      price.inputMicroUsdPer1k - price.cacheReadMicroUsdPer1k;
    cacheDiscountPct = Math.round(
      (discountPer1kMicroUsd / price.inputMicroUsdPer1k) * 100,
    );
    pricingBasis = "catalog_cache_rate";
  } else if (price && price.inputMicroUsdPer1k > 0) {
    discountPer1kMicroUsd = Math.round(
      price.inputMicroUsdPer1k * STANDARD_CACHE_READ_DISCOUNT_RATIO,
    );
    pricingBasis = "standard_75pct_discount";
  } else if (usage.largePromptSpendMicroUsd > 0) {
    const inferredInputRatePer1k =
      (usage.largePromptSpendMicroUsd * 0.7 * 1000) / usage.largePromptTokens;
    discountPer1kMicroUsd = Math.round(
      inferredInputRatePer1k * STANDARD_CACHE_READ_DISCOUNT_RATIO,
    );
    pricingBasis = "inferred_75pct_discount";
  }

  if (discountPer1kMicroUsd <= 0) return null;

  const incrementalHitRate = Math.max(0, TARGET_CACHE_HIT_RATE - cacheHitRate);
  const incrementalCacheableTokens = Math.round(
    usage.largePromptTokens * incrementalHitRate,
  );
  const rawWindowSavings = Math.round(
    (incrementalCacheableTokens * discountPer1kMicroUsd) / 1000,
  );
  const maxCappedWindowSavings =
    usage.largePromptSpendMicroUsd > 0
      ? Math.round(usage.largePromptSpendMicroUsd * 0.75)
      : rawWindowSavings;
  const windowSavings = Math.min(rawWindowSavings, maxCappedWindowSavings);

  const monthlyFactor = 30 / windowDays;
  const targetMonthlySpend = Math.round(
    usage.totalSpendMicroUsd * monthlyFactor,
  );
  const estimatedMonthlySavingsMicroUsd = Math.min(
    targetMonthlySpend > 0
      ? targetMonthlySpend
      : Math.round(windowSavings * monthlyFactor),
    Math.round(windowSavings * monthlyFactor),
  );

  if (estimatedMonthlySavingsMicroUsd < MIN_SAVINGS_MICRO_USD) return null;

  const cacheHitPct = roundPct(cacheHitRate);
  const targetCacheHitPct = Math.round(TARGET_CACHE_HIT_RATE * 100);
  const impact = classifyImpact(
    estimatedMonthlySavingsMicroUsd,
    totalMonthlySpendMicroUsd,
    "prompt_cache_opportunity",
  );

  const basisZh =
    pricingBasis === "catalog_cache_rate"
      ? `按价目表缓存读折扣（${cacheDiscountPct}%）`
      : `按标准 ${cacheDiscountPct}% 缓存读折扣`;
  const basisEn =
    pricingBasis === "catalog_cache_rate"
      ? `using catalog cache-read pricing (${cacheDiscountPct}% discount)`
      : `using the standard ${cacheDiscountPct}% cache-read discount`;

  return {
    id: `prompt_cache_opportunity:${makeSlug(usage.targetLabel)}`,
    category: "prompt_cache_opportunity",
    impact,
    targetLabel: usage.targetLabel,
    currentSpendMicroUsd: usage.totalSpendMicroUsd,
    estimatedMonthlySavingsMicroUsd,
    titleZh: `为 ${usage.targetLabel} 的大上下文请求开启 Prompt Cache`,
    titleEn: `Enable Prompt Caching for large-context requests on ${usage.targetLabel}`,
    detailZh: `近 ${windowDays} 天 ${usage.targetLabel} 产生 ${usage.largePromptCalls} 次大输入请求（均输入 ${avgLargePromptTokens} token），当前缓存命中率仅 ${cacheHitPct}%（低于 15%）。固化系统提示词与工具定义前缀以将命中率提升至 ${targetCacheHitPct}%，${basisZh}测算预计月省 ${formatUsd(estimatedMonthlySavingsMicroUsd)}。`,
    detailEn: `Over the last ${windowDays} days, ${usage.targetLabel} served ${usage.largePromptCalls} large-prompt calls (avg ${avgLargePromptTokens} input tokens) with only ${cacheHitPct}% cache hit rate (< 15%). Stabilizing system/tool prompt prefixes toward a ${targetCacheHitPct}% hit rate saves an estimated ${formatUsd(estimatedMonthlySavingsMicroUsd)}/month ${basisEn}.`,
    actionRoute: ACTION_ROUTE_AI_SETTINGS,
    metrics: {
      largePromptCalls: usage.largePromptCalls,
      largePromptTokens: usage.largePromptTokens,
      avgLargePromptTokens,
      cacheHitPct,
      targetCacheHitPct,
      cacheDiscountPct,
      pricingBasis,
      windowDays,
    },
  };
}

function evaluateRetryWaste(
  usage: MergedModelUsage,
  windowDays: number,
  totalMonthlySpendMicroUsd: number,
): CostOptimizationRecommendationDto | null {
  if (usage.totalCalls < MIN_RETRY_WASTE_TOTAL_CALLS) return null;
  if (usage.problematicCalls < MIN_RETRY_WASTE_PROBLEMATIC_CALLS) return null;

  const failureRate = usage.failedCalls / usage.totalCalls;
  const problematicRate = Math.min(
    1,
    usage.problematicCalls / usage.totalCalls,
  );

  const triggered =
    failureRate >= MIN_RETRY_FAILURE_RATE ||
    problematicRate >= MIN_RETRY_PROBLEMATIC_RATE ||
    usage.extraAttempts >= 10 ||
    usage.totalFallbackHops >= 10 ||
    usage.rateLimitedCalls >= 10;

  if (!triggered) return null;

  const avgOkPromptCostPerCall =
    usage.okCalls > 0
      ? Math.round((usage.okSpendMicroUsd * 0.65) / usage.okCalls)
      : 0;
  const extraRetryWasteMicroUsd = Math.round(
    usage.extraAttempts *
      avgOkPromptCostPerCall *
      RETRY_EXTRA_ATTEMPT_PROMPT_COST_RATIO,
  );
  const fallbackHopWasteMicroUsd = Math.round(
    usage.fallbackSpendMicroUsd * FALLBACK_HOP_OVERHEAD_RATIO,
  );
  const rawWindowWaste =
    usage.failedSpendMicroUsd +
    extraRetryWasteMicroUsd +
    fallbackHopWasteMicroUsd;
  const wasteCap =
    usage.totalSpendMicroUsd > 0
      ? Math.max(
          usage.failedSpendMicroUsd,
          Math.round(usage.totalSpendMicroUsd * 0.85),
        )
      : rawWindowWaste;
  const windowWasteMicroUsd = Math.min(rawWindowWaste, wasteCap);

  const monthlyFactor = 30 / windowDays;
  const estimatedMonthlySavingsMicroUsd = Math.round(
    windowWasteMicroUsd * RETRY_RECOVERABLE_RATIO * monthlyFactor,
  );

  const severeUnpricedOperationalWaste =
    estimatedMonthlySavingsMicroUsd < MIN_RETRY_SAVINGS_MICRO_USD &&
    usage.problematicCalls >= 10 &&
    problematicRate >= 0.15;

  if (
    estimatedMonthlySavingsMicroUsd < MIN_RETRY_SAVINGS_MICRO_USD &&
    !severeUnpricedOperationalWaste
  ) {
    return null;
  }

  const failureRatePct = roundPct(failureRate);
  const problematicRatePct = roundPct(problematicRate);
  const impact = classifyImpact(
    estimatedMonthlySavingsMicroUsd,
    totalMonthlySpendMicroUsd,
    "retry_waste",
    Math.max(failureRate, problematicRate),
  );

  const savingsNoteZh =
    estimatedMonthlySavingsMicroUsd > 0
      ? `治理异常 Key 池、调整回退链路顺序与熔断阈值后，预计月省 ${formatUsd(estimatedMonthlySavingsMicroUsd)}。`
      : "当前模型尚未登记完整单价，建议先排查故障 Key 池与回退策略以消除无效 Token 消耗。";
  const savingsNoteEn =
    estimatedMonthlySavingsMicroUsd > 0
      ? `Cleaning unhealthy keys, tuning timeout/circuit-breaker thresholds, and reordering fallback chains can recover an estimated ${formatUsd(estimatedMonthlySavingsMicroUsd)}/month.`
      : "Model pricing is not yet registered; inspect unhealthy keys and fallback order to eliminate wasted tokens.";

  return {
    id: `retry_waste:${makeSlug(usage.targetLabel)}`,
    category: "retry_waste",
    impact,
    targetLabel: usage.targetLabel,
    currentSpendMicroUsd: usage.totalSpendMicroUsd,
    estimatedMonthlySavingsMicroUsd,
    titleZh: `治理 ${usage.targetLabel} 的高频重试与回退损耗（异常占比 ${problematicRatePct}%）`,
    titleEn: `Eliminate retry and fallback waste on ${usage.targetLabel} (${problematicRatePct}% affected)`,
    detailZh: `近 ${windowDays} 天 ${usage.targetLabel} 共 ${usage.totalCalls} 次调用中发生 ${usage.failedCalls} 次失败（${failureRatePct}%）、${usage.extraAttempts} 次额外重试及 ${usage.totalFallbackHops} 次回退跳数，造成无效 Token 消耗。${savingsNoteZh}`,
    detailEn: `Over the last ${windowDays} days, ${usage.targetLabel} recorded ${usage.failedCalls} failures (${failureRatePct}%), ${usage.extraAttempts} extra retry attempts, and ${usage.totalFallbackHops} fallback hops across ${usage.totalCalls} calls. ${savingsNoteEn}`,
    actionRoute: ACTION_ROUTE_AI_SETTINGS,
    metrics: {
      totalCalls: usage.totalCalls,
      failedCalls: usage.failedCalls,
      failureRatePct,
      retriedCalls: usage.retriedCalls,
      extraAttempts: usage.extraAttempts,
      fallbackCalls: usage.fallbackCalls,
      totalFallbackHops: usage.totalFallbackHops,
      rateLimitedCalls: usage.rateLimitedCalls,
      problematicRatePct,
      windowDays,
    },
  };
}

function computeCappedTotalMonthlySavings(
  recommendations: readonly CostOptimizationRecommendationDto[],
  usages: readonly MergedModelUsage[],
  windowDays: number,
  totalMonthlySpendMicroUsd: number,
): number {
  const monthlyFactor = 30 / windowDays;
  const targetMonthlyCap = new Map<string, number>();
  for (const usage of usages) {
    targetMonthlyCap.set(
      usage.targetLabel,
      Math.round(usage.totalSpendMicroUsd * monthlyFactor * 0.85),
    );
  }

  const savingsByTarget = new Map<string, number>();
  for (const rec of recommendations) {
    const prev = savingsByTarget.get(rec.targetLabel) ?? 0;
    savingsByTarget.set(
      rec.targetLabel,
      prev + rec.estimatedMonthlySavingsMicroUsd,
    );
  }

  let total = 0;
  for (const [targetLabel, rawSum] of savingsByTarget.entries()) {
    const cap = targetMonthlyCap.get(targetLabel);
    total += cap != null && cap > 0 ? Math.min(rawSum, cap) : rawSum;
  }

  if (totalMonthlySpendMicroUsd > 0) {
    return Math.min(total, totalMonthlySpendMicroUsd);
  }
  return total;
}

/**
 * 纯分析引擎：基于已聚合的网关调用、内部 AI 台账与价目表生成高 ROI 省钱建议。
 */
export function buildCostOptimizationReport(
  input: OptimizerAnalysisInput,
): CostOptimizationReportDto {
  const windowDays = clampWindowDays(input.windowDays);
  const catalog = buildPriceCatalog(input.prices);
  const usages = mergeUsageAggregates(
    input.gatewayRows,
    input.ledgerRows,
    catalog,
  );

  let analyzedCalls = 0;
  let totalSpendMicroUsd = 0;
  for (const usage of usages) {
    analyzedCalls += usage.totalCalls;
    totalSpendMicroUsd += usage.totalSpendMicroUsd;
  }

  const totalMonthlySpendMicroUsd =
    totalSpendMicroUsd > 0
      ? Math.round(totalSpendMicroUsd * (30 / windowDays))
      : 0;

  const allRecommendations: CostOptimizationRecommendationDto[] = [];
  for (const usage of usages) {
    const rightSizing = evaluateRightSizing(
      usage,
      catalog,
      windowDays,
      totalMonthlySpendMicroUsd,
    );
    if (rightSizing) allRecommendations.push(rightSizing);

    const cacheOpp = evaluatePromptCacheOpportunity(
      usage,
      catalog,
      windowDays,
      totalMonthlySpendMicroUsd,
    );
    if (cacheOpp) allRecommendations.push(cacheOpp);

    const retryWaste = evaluateRetryWaste(
      usage,
      windowDays,
      totalMonthlySpendMicroUsd,
    );
    if (retryWaste) allRecommendations.push(retryWaste);
  }

  allRecommendations.sort((a, b) => {
    if (
      b.estimatedMonthlySavingsMicroUsd !== a.estimatedMonthlySavingsMicroUsd
    ) {
      return (
        b.estimatedMonthlySavingsMicroUsd - a.estimatedMonthlySavingsMicroUsd
      );
    }
    if (IMPACT_RANK[a.impact] !== IMPACT_RANK[b.impact]) {
      return IMPACT_RANK[a.impact] - IMPACT_RANK[b.impact];
    }
    if (b.currentSpendMicroUsd !== a.currentSpendMicroUsd) {
      return b.currentSpendMicroUsd - a.currentSpendMicroUsd;
    }
    return a.id.localeCompare(b.id);
  });

  const recommendations = allRecommendations.slice(0, MAX_RECOMMENDATIONS);
  const estimatedMonthlySavingsMicroUsd = computeCappedTotalMonthlySavings(
    recommendations,
    usages,
    windowDays,
    totalMonthlySpendMicroUsd,
  );
  const savingsPct =
    totalMonthlySpendMicroUsd > 0
      ? roundPct(estimatedMonthlySavingsMicroUsd / totalMonthlySpendMicroUsd)
      : 0;

  return {
    generatedAt: input.generatedAt,
    windowDays,
    analyzedCalls,
    totalSpendMicroUsd,
    estimatedMonthlySavingsMicroUsd,
    savingsPct,
    recommendations,
    degradedSections: [...input.degradedSections],
  };
}
