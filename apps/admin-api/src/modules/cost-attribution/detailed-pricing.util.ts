/**
 * W47-2（E3）：Prompt Cache（缓存读 / 写）与长上下文阶梯定价统一精确计价纯函数。
 *
 * 作为 `llm-gateway` 实时记账与 `cost-attribution` 事后分摊的**唯一事实源**（Single Source of Truth）：
 *  - 阶梯选档（`selectTieredPriceRates`）：按总输入 token 数匹配满足 `totalInputTokens >= tier.minInputTokens`
 *    的**最高**阶梯档位；未命中任何档位时使用基础单价；
 *  - 缓存单价回落：未配置 `cacheReadMicroUsdPer1k` / `cacheWriteMicroUsdPer1k` 时自动回落至当前生效的
 *    `inputMicroUsdPer1k`，此时 `cacheSavingsMicroUsd = 0n`，与存量两列单价和单测 100% 兼容；
 *  - 整数精度：全程 `BigInt` 整数运算，输入侧合算后单次向上取整（`ceilDiv1000`），避免浮点漂移与多重进位误差；
 *  - `reasoningTokens`：遵循 OpenAI `completion_tokens_details.reasoning_tokens` 口径（已计入 `completionTokens`
 *    并按输出单价计费，仅保留归因统计，绝不重复计费）。
 */

/** 支持数字、十进制整数串与 BigInt 的单价输入形态。 */
export type RateValue = bigint | number | string;

/** 持久化在 `model_prices.tieredPricing` JSONB 与管理面 DTO 中的阶梯档位形状。 */
export interface PricingTierConfig {
  minInputTokens: number;
  inputMicroUsdPer1k: number;
  outputMicroUsdPer1k: number;
  cacheReadMicroUsdPer1k?: number | null;
  cacheWriteMicroUsdPer1k?: number | null;
}

/** 计价入参允许的阶梯档位形态（兼容实体 number 与 PriceBook bigint）。 */
export interface PricingTierInput {
  readonly minInputTokens: number;
  readonly inputMicroUsdPer1k: RateValue;
  readonly outputMicroUsdPer1k: RateValue;
  readonly cacheReadMicroUsdPer1k?: RateValue | null;
  readonly cacheWriteMicroUsdPer1k?: RateValue | null;
}

/** 归一化后的 BigInt 阶梯档位（PriceBook 内部持有）。 */
export interface NormalizedPricingTier {
  readonly minInputTokens: number;
  readonly inputMicroUsdPer1k: bigint;
  readonly outputMicroUsdPer1k: bigint;
  readonly cacheReadMicroUsdPer1k: bigint | null;
  readonly cacheWriteMicroUsdPer1k: bigint | null;
}

/** 统一计价单价入参（兼容 `ModelPrice` 实体与 `cost-attribution.pricing` 的 `ModelPrice`）。 */
export interface DetailedPriceInput {
  readonly inputMicroUsdPer1k: RateValue;
  readonly outputMicroUsdPer1k: RateValue;
  readonly cacheReadMicroUsdPer1k?: RateValue | null;
  readonly cacheWriteMicroUsdPer1k?: RateValue | null;
  readonly tieredPricing?: readonly PricingTierInput[] | null;
}

/** 选档与回落后实际生效的 BigInt 单价集合（单位：微美元 / 1k token）。 */
export interface EffectivePriceRates {
  readonly inputMicroUsdPer1k: bigint;
  readonly outputMicroUsdPer1k: bigint;
  /** 生效缓存读单价（未配置时回落为 `inputMicroUsdPer1k`）。 */
  readonly cacheReadMicroUsdPer1k: bigint;
  /** 生效缓存写单价（未配置时回落为 `inputMicroUsdPer1k`）。 */
  readonly cacheWriteMicroUsdPer1k: bigint;
  /** 本次计价是否命中了显式配置的缓存读单价。 */
  readonly hasExplicitCacheReadRate: boolean;
  /** 本次计价是否命中了显式配置的缓存写单价。 */
  readonly hasExplicitCacheWriteRate: boolean;
}

/** 阶梯选档结果。 */
export interface TieredRateSelection {
  /** 命中的最高阶梯下界（`minInputTokens`）；使用基础单价时为 `null`。 */
  readonly appliedTierMinTokens: number | null;
  /** 本次生效单价（含阶梯覆盖与缓存单价回落）。 */
  readonly effectiveRates: EffectivePriceRates;
}

/** 详细 token 用量入参。 */
export interface DetailedTokenUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly cachedInputTokens?: number | null;
  readonly cacheWriteTokens?: number | null;
  readonly reasoningTokens?: number | null;
}

/** 精确计价产出（金额均为 BigInt 微美元整数）。 */
export interface DetailedCostResult {
  /** 本次调用总成本（微美元整数）。 */
  readonly costMicroUsd: bigint;
  /** Prompt Cache 净节省金额（微美元整数，恒 ≥ 0n；未配置缓存单价或未命中时为 0n）。 */
  readonly cacheSavingsMicroUsd: bigint;
  /** 命中的阶梯阈值（`minInputTokens`）；未命中阶梯时为 `null`。 */
  readonly appliedTierMinTokens: number | null;
  /** 本次生效单价。 */
  readonly effectiveRates: EffectivePriceRates;
}

/** 单模型允许配置的最大阶梯档位数（防异常载荷膨胀 JSONB）。 */
export const MAX_PRICING_TIERS = 32;

/** 向上取整 `n / 1000`（BigInt 非负整数运算，与既有 W16-2 / W41 口径逐字一致）。 */
export function ceilDiv1000(n: bigint): bigint {
  if (n <= 0n) return 0n;
  return (n + 999n) / 1000n;
}

/** token 计数归一为非负安全整数（非法 / 负数 → 0）。 */
export function safeNonNegativeInt(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

/** token 计数归一为非负 BigInt（非法 / 负数 → 0n）。 */
export function safeNonNegativeTokens(
  value: number | null | undefined,
): bigint {
  return BigInt(safeNonNegativeInt(value));
}

/** 将微美元单价解析为非负 BigInt；非法 / 负数 / null 返回 null。 */
export function toNonNegativeRateBigInt(value: unknown): bigint | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    return BigInt(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return BigInt(trimmed);
  }
  return null;
}

function parseTierCandidate(raw: unknown): NormalizedPricingTier | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const minRaw = rec.minInputTokens ?? rec.min_input_tokens;
  if (
    typeof minRaw !== "number" ||
    !Number.isSafeInteger(minRaw) ||
    minRaw < 0
  ) {
    return null;
  }
  const input = toNonNegativeRateBigInt(
    rec.inputMicroUsdPer1k ?? rec.input_micro_usd_per1k,
  );
  const output = toNonNegativeRateBigInt(
    rec.outputMicroUsdPer1k ?? rec.output_micro_usd_per1k,
  );
  if (input === null || output === null) return null;
  const rawCacheRead =
    rec.cacheReadMicroUsdPer1k ?? rec.cache_read_micro_usd_per1k;
  const rawCacheWrite =
    rec.cacheWriteMicroUsdPer1k ?? rec.cache_write_micro_usd_per1k;
  return {
    minInputTokens: minRaw,
    inputMicroUsdPer1k: input,
    outputMicroUsdPer1k: output,
    cacheReadMicroUsdPer1k: toNonNegativeRateBigInt(rawCacheRead),
    cacheWriteMicroUsdPer1k: toNonNegativeRateBigInt(rawCacheWrite),
  };
}

/**
 * 宽松解析数据库 / 配置中的 `tieredPricing`（支持已反序列化数组或 JSON 字符串），
 * 返回按 `minInputTokens` 升序排列的归一化 BigInt 阶梯列表；无效或空返回 `null`。
 */
export function parseNormalizedPricingTiers(
  raw: unknown,
): NormalizedPricingTier[] | null {
  if (raw === null || raw === undefined) return null;
  let list: unknown = raw;
  if (typeof list === "string") {
    const trimmed = list.trim();
    if (!trimmed) return null;
    try {
      list = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list) || list.length === 0) return null;
  const parsed: NormalizedPricingTier[] = [];
  for (const item of list) {
    const tier = parseTierCandidate(item);
    if (tier) parsed.push(tier);
  }
  if (parsed.length === 0) return null;
  parsed.sort((a, b) => a.minInputTokens - b.minInputTokens);
  return parsed;
}

/**
 * 将数据库 `tieredPricing` 归一化为 JSON 安全的 `PricingTierConfig[]`（供视图层返回）；
 * 空数组或无效值返回 `null`。
 */
export function normalizeTieredPricing(
  raw: unknown,
): PricingTierConfig[] | null {
  const tiers = parseNormalizedPricingTiers(raw);
  if (!tiers || tiers.length === 0) return null;
  return tiers.map((t) => {
    const entry: PricingTierConfig = {
      minInputTokens: t.minInputTokens,
      inputMicroUsdPer1k: Number(t.inputMicroUsdPer1k),
      outputMicroUsdPer1k: Number(t.outputMicroUsdPer1k),
    };
    if (t.cacheReadMicroUsdPer1k !== null) {
      entry.cacheReadMicroUsdPer1k = Number(t.cacheReadMicroUsdPer1k);
    }
    if (t.cacheWriteMicroUsdPer1k !== null) {
      entry.cacheWriteMicroUsdPer1k = Number(t.cacheWriteMicroUsdPer1k);
    }
    return entry;
  });
}

/**
 * 严格校验管理面写入的 `tieredPricing` 载荷。
 * 返回 `{ ok: true, value }` 或 `{ ok: false, reason }`（由调用方转为业务错误码）。
 */
export function validateTieredPricingInput(
  raw: unknown,
):
  | { ok: true; value: PricingTierConfig[] | null }
  | { ok: false; reason: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, reason: "tieredPricing 须为阶梯数组或 null" };
  }
  if (raw.length === 0) {
    return { ok: true, value: null };
  }
  if (raw.length > MAX_PRICING_TIERS) {
    return {
      ok: false,
      reason: `tieredPricing 最多允许 ${MAX_PRICING_TIERS} 个阶梯档位`,
    };
  }
  const seenThresholds = new Set<number>();
  const normalized: PricingTierConfig[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, reason: `tieredPricing[${i}] 须为对象` };
    }
    const rec = item as Record<string, unknown>;
    const minInputTokens = rec.minInputTokens;
    const inputMicroUsdPer1k = rec.inputMicroUsdPer1k;
    const outputMicroUsdPer1k = rec.outputMicroUsdPer1k;
    if (
      typeof minInputTokens !== "number" ||
      !Number.isSafeInteger(minInputTokens) ||
      minInputTokens < 0
    ) {
      return {
        ok: false,
        reason: `tieredPricing[${i}].minInputTokens 须为非负安全整数`,
      };
    }
    if (seenThresholds.has(minInputTokens)) {
      return {
        ok: false,
        reason: `tieredPricing 存在重复的 minInputTokens=${minInputTokens}`,
      };
    }
    seenThresholds.add(minInputTokens);
    if (
      typeof inputMicroUsdPer1k !== "number" ||
      !Number.isSafeInteger(inputMicroUsdPer1k) ||
      inputMicroUsdPer1k < 0 ||
      typeof outputMicroUsdPer1k !== "number" ||
      !Number.isSafeInteger(outputMicroUsdPer1k) ||
      outputMicroUsdPer1k < 0
    ) {
      return {
        ok: false,
        reason: `tieredPricing[${i}] 的输入 / 输出单价须为非负安全整数`,
      };
    }
    const entry: PricingTierConfig = {
      minInputTokens,
      inputMicroUsdPer1k,
      outputMicroUsdPer1k,
    };
    if (
      rec.cacheReadMicroUsdPer1k !== undefined &&
      rec.cacheReadMicroUsdPer1k !== null
    ) {
      if (
        typeof rec.cacheReadMicroUsdPer1k !== "number" ||
        !Number.isSafeInteger(rec.cacheReadMicroUsdPer1k) ||
        rec.cacheReadMicroUsdPer1k < 0
      ) {
        return {
          ok: false,
          reason: `tieredPricing[${i}].cacheReadMicroUsdPer1k 须为非负安全整数或 null`,
        };
      }
      entry.cacheReadMicroUsdPer1k = rec.cacheReadMicroUsdPer1k;
    }
    if (
      rec.cacheWriteMicroUsdPer1k !== undefined &&
      rec.cacheWriteMicroUsdPer1k !== null
    ) {
      if (
        typeof rec.cacheWriteMicroUsdPer1k !== "number" ||
        !Number.isSafeInteger(rec.cacheWriteMicroUsdPer1k) ||
        rec.cacheWriteMicroUsdPer1k < 0
      ) {
        return {
          ok: false,
          reason: `tieredPricing[${i}].cacheWriteMicroUsdPer1k 须为非负安全整数或 null`,
        };
      }
      entry.cacheWriteMicroUsdPer1k = rec.cacheWriteMicroUsdPer1k;
    }
    normalized.push(entry);
  }
  normalized.sort((a, b) => a.minInputTokens - b.minInputTokens);
  return { ok: true, value: normalized };
}

/**
 * 按总输入 token 数选取长上下文阶梯单价。
 *
 * 规则：
 *  1. 在 `price.tieredPricing` 中找出所有满足 `totalInputTokens >= tier.minInputTokens` 的合法档位，
 *     取 `minInputTokens` 最高的一档（不依赖输入数组是否预排序）；
 *  2. 命中阶梯时，输入/输出单价使用该档单价；该档未单独指定缓存读/写单价时依次继承基础缓存读/写单价，
 *     仍未配置则回落到当前档位的 `inputMicroUsdPer1k`；
 *  3. 未命中任何阶梯时使用基础单价，未配置的缓存读/写单价回落到基础 `inputMicroUsdPer1k`。
 */
export function selectTieredPriceRates(
  totalInputTokens: number,
  price: DetailedPriceInput,
): TieredRateSelection {
  const safeTotalInput = safeNonNegativeInt(totalInputTokens);
  const baseInput = toNonNegativeRateBigInt(price.inputMicroUsdPer1k) ?? 0n;
  const baseOutput = toNonNegativeRateBigInt(price.outputMicroUsdPer1k) ?? 0n;
  const baseCacheRead = toNonNegativeRateBigInt(price.cacheReadMicroUsdPer1k);
  const baseCacheWrite = toNonNegativeRateBigInt(price.cacheWriteMicroUsdPer1k);

  let matchedTier: NormalizedPricingTier | null = null;
  if (Array.isArray(price.tieredPricing) && price.tieredPricing.length > 0) {
    for (const rawTier of price.tieredPricing) {
      const tier = parseTierCandidate(rawTier);
      if (!tier) continue;
      if (safeTotalInput >= tier.minInputTokens) {
        if (
          matchedTier === null ||
          tier.minInputTokens >= matchedTier.minInputTokens
        ) {
          matchedTier = tier;
        }
      }
    }
  }

  const inputMicroUsdPer1k = matchedTier
    ? matchedTier.inputMicroUsdPer1k
    : baseInput;
  const outputMicroUsdPer1k = matchedTier
    ? matchedTier.outputMicroUsdPer1k
    : baseOutput;
  const resolvedCacheRead = matchedTier
    ? (matchedTier.cacheReadMicroUsdPer1k ?? baseCacheRead)
    : baseCacheRead;
  const resolvedCacheWrite = matchedTier
    ? (matchedTier.cacheWriteMicroUsdPer1k ?? baseCacheWrite)
    : baseCacheWrite;

  return {
    appliedTierMinTokens: matchedTier ? matchedTier.minInputTokens : null,
    effectiveRates: {
      inputMicroUsdPer1k,
      outputMicroUsdPer1k,
      cacheReadMicroUsdPer1k: resolvedCacheRead ?? inputMicroUsdPer1k,
      cacheWriteMicroUsdPer1k: resolvedCacheWrite ?? inputMicroUsdPer1k,
      hasExplicitCacheReadRate: resolvedCacheRead !== null,
      hasExplicitCacheWriteRate: resolvedCacheWrite !== null,
    },
  };
}

/**
 * 统一精确计价纯函数（Prompt Cache 读/写 + 长上下文阶梯 + BigInt 整数精度）。
 *
 * 口径：
 *  - `uncachedInput = Math.max(0, promptTokens - cachedInputTokens - cacheWriteTokens)`；
 *  - 阶梯按总输入 token（`max(promptTokens, cachedInputTokens + cacheWriteTokens)`）选档；
 *  - 输入成本 = `ceil((uncachedInput * inputRate + cachedInput * cacheReadRate + cacheWrite * cacheWriteRate) / 1000)`；
 *    当未配置缓存单价时 `cacheReadRate = cacheWriteRate = inputRate`，合并分子严格等于 `promptTokens * inputRate`，
 *    与既有单列向上取整结果逐比特一致；
 *  - 输出成本 = `ceil(completionTokens * outputRate / 1000)`（`reasoningTokens` 已计入 `completionTokens`，不重复计费）；
 *  - `cacheSavingsMicroUsd` = 若全部输入按无缓存 `inputRate` 计费的基准输入成本减去实际输入成本（下限钳位为 `0n`）；
 *    未配置 `cacheReadMicroUsdPer1k` 且无缓存写折让时恒为 `0n`。
 */
export function calculateDetailedCostMicroUsd(
  usage: DetailedTokenUsage,
  price: DetailedPriceInput,
): DetailedCostResult {
  const promptInt = safeNonNegativeInt(usage.promptTokens);
  const completionInt = safeNonNegativeInt(usage.completionTokens);
  const cachedInputInt = safeNonNegativeInt(usage.cachedInputTokens);
  const cacheWriteInt = safeNonNegativeInt(usage.cacheWriteTokens);

  const uncachedInputInt = Math.max(
    0,
    promptInt - cachedInputInt - cacheWriteInt,
  );
  const totalInputForTier = Math.max(promptInt, cachedInputInt + cacheWriteInt);

  const { appliedTierMinTokens, effectiveRates } = selectTieredPriceRates(
    totalInputForTier,
    price,
  );

  const uncachedInput = BigInt(uncachedInputInt);
  const cachedInput = BigInt(cachedInputInt);
  const cacheWrite = BigInt(cacheWriteInt);
  const completion = BigInt(completionInt);

  const actualInputNumerator =
    uncachedInput * effectiveRates.inputMicroUsdPer1k +
    cachedInput * effectiveRates.cacheReadMicroUsdPer1k +
    cacheWrite * effectiveRates.cacheWriteMicroUsdPer1k;
  const actualInputCost = ceilDiv1000(actualInputNumerator);

  const billableInputTokens = uncachedInput + cachedInput + cacheWrite;
  const baselineInputCost = ceilDiv1000(
    billableInputTokens * effectiveRates.inputMicroUsdPer1k,
  );
  const cacheSavingsMicroUsd =
    baselineInputCost > actualInputCost
      ? baselineInputCost - actualInputCost
      : 0n;

  const outputCost = ceilDiv1000(
    completion * effectiveRates.outputMicroUsdPer1k,
  );

  return {
    costMicroUsd: actualInputCost + outputCost,
    cacheSavingsMicroUsd,
    appliedTierMinTokens,
    effectiveRates,
  };
}

/** 计算 Prompt Cache 命中率（0..1，保留 6 位小数；与 `unpricedCoverage` 同口径）。 */
export function calcCacheHitRate(
  cachedInputTokens: number,
  promptTokens: number,
): number {
  const safePrompt = safeNonNegativeInt(promptTokens);
  const safeCached = safeNonNegativeInt(cachedInputTokens);
  if (safePrompt <= 0 || safeCached <= 0) return 0;
  const clamped = Math.min(safeCached, safePrompt);
  return Math.round((clamped / safePrompt) * 1_000_000) / 1_000_000;
}

/**
 * 从上游 LLM 响应的 `usage` 对象安全提取完整 token 拆分（兼容不同 Provider 命名习惯，绝不抛错）。
 */
export function extractDetailedUsageFromResponse(usage: unknown): {
  promptTokens: number;
  completionTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
} {
  if (!usage || typeof usage !== "object") {
    return {
      promptTokens: 0,
      completionTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    };
  }
  const u = usage as Record<string, unknown>;
  const promptDetails =
    u.prompt_tokens_details && typeof u.prompt_tokens_details === "object"
      ? (u.prompt_tokens_details as Record<string, unknown>)
      : null;
  const completionDetails =
    u.completion_tokens_details &&
    typeof u.completion_tokens_details === "object"
      ? (u.completion_tokens_details as Record<string, unknown>)
      : null;

  const pick = (...candidates: unknown[]): number => {
    for (const c of candidates) {
      const n = Number(c);
      if (Number.isFinite(n) && n > 0) return Math.floor(n);
    }
    return 0;
  };

  return {
    promptTokens: pick(u.tokensIn, u.promptTokens, u.prompt_tokens),
    completionTokens: pick(
      u.tokensOut,
      u.completionTokens,
      u.completion_tokens,
    ),
    cachedInputTokens: pick(
      u.cachedTokens,
      u.cachedInputTokens,
      u.cached_tokens,
      u.cache_read_input_tokens,
      promptDetails?.cached_tokens,
    ),
    cacheWriteTokens: pick(
      u.cacheWriteTokens,
      u.cacheCreationInputTokens,
      u.cache_write_tokens,
      u.cache_creation_input_tokens,
    ),
    reasoningTokens: pick(
      u.reasoningTokens,
      u.reasoning_tokens,
      completionDetails?.reasoning_tokens,
    ),
  };
}
