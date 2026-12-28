import {
  calculateDetailedCostMicroUsd,
  parseNormalizedPricingTiers,
  selectTieredPriceRates,
  type DetailedCostResult,
  type DetailedTokenUsage,
  type NormalizedPricingTier,
} from "./detailed-pricing.util";

export {
  calculateDetailedCostMicroUsd,
  selectTieredPriceRates,
  type DetailedCostResult,
  type DetailedTokenUsage,
  type NormalizedPricingTier,
};

/**
 * 定价快照读取与整数成本计算（R6 / W41 D-3 / W47-2 口径：按调用发生时刻的点时单价估算，支持 Prompt Cache 与阶梯定价，不编造金额）。
 *
 * 与 `model_prices` 表（迁移 1790000000324 / 1790000000408，
 * `llm-gateway-budget.service.ts` 共用 `detailed-pricing.util.ts`）逐字对齐：
 *   · 单价单位 = **微美元 / 1000 token**（`inputMicroUsdPer1k` / `outputMicroUsdPer1k` / 可选缓存读/写与阶梯单价）；
 *   · 匹配顺序：`provider/model` 复合键优先（按 `/` 拆分 `modelResolved`），其次按
 *     `model` 单列；提供调用时刻 `at` 时选取 `effectiveFrom <= at` 的最新单价，若全部
 *     单价均晚于 `at` 则回落到最旧一条，缺省 `at` 时保留既有「最新单价」行为。
 *
 * 优先级：`model_prices`（不存在或读取失败即降级）→ `system_configs` JSON 单价
 * 映射 → 内置默认单价表（刻意为空：未登记单价的模型一律 `priced=false`、cost=0，
 * 由 `unpricedCalls` / `unpricedCoverage` / `amountIsLowerBound` 如实暴露，绝不编造金额）。
 */
export interface ModelPrice {
  readonly inputMicroUsdPer1k: bigint;
  readonly outputMicroUsdPer1k: bigint;
  /** W47-2 Prompt Cache 读单价（微美元 / 1k token）；缺省时计费回落 `inputMicroUsdPer1k`。 */
  readonly cacheReadMicroUsdPer1k?: bigint | null;
  /** W47-2 Prompt Cache 写单价（微美元 / 1k token）；缺省时计费回落 `inputMicroUsdPer1k`。 */
  readonly cacheWriteMicroUsdPer1k?: bigint | null;
  /** W47-2 长上下文阶梯定价数组（按 `minInputTokens` 匹配最高满足档位）。 */
  readonly tieredPricing?: readonly NormalizedPricingTier[] | null;
}

/** 带生效时间戳的单价版本，用于点时查价（`effectiveFromMs === null` 表示无版本兜底价）。 */
export interface DatedModelPrice {
  readonly price: ModelPrice;
  readonly effectiveFromMs: number | null;
}

/** 价目表快照：按 (provider, model) 与按 model 两条索引同时持有最新价与完整历史版本。 */
export interface PriceBook {
  readonly byProviderModel: Map<string, ModelPrice>;
  readonly byModel: Map<string, ModelPrice>;
  readonly historyByProviderModel?: Map<string, DatedModelPrice[]>;
  readonly historyByModel?: Map<string, DatedModelPrice[]>;
}

/** 内置默认单价表：空表是刻意的，避免为未登记模型编造金额。 */
export const DEFAULT_MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {};

export function createPriceBook(): PriceBook {
  return {
    byProviderModel: new Map<string, ModelPrice>(),
    byModel: new Map<string, ModelPrice>(),
    historyByProviderModel: new Map<string, DatedModelPrice[]>(),
    historyByModel: new Map<string, DatedModelPrice[]>(),
  };
}

const MODEL_KEYS = [
  "model",
  "modelName",
  "model_name",
  "modelResolved",
  "name",
] as const;
const INPUT_KEYS = [
  "inputMicroUsdPer1k",
  "promptMicroUsdPer1k",
  "input_price_micro_usd_per1k",
  "inputMicroUsdPer1K",
] as const;
const OUTPUT_KEYS = [
  "outputMicroUsdPer1k",
  "completionMicroUsdPer1k",
  "output_price_micro_usd_per1k",
  "outputMicroUsdPer1K",
] as const;
const CACHE_READ_KEYS = [
  "cacheReadMicroUsdPer1k",
  "cache_read_micro_usd_per1k",
  "cacheReadMicroUsdPer1K",
] as const;
const CACHE_WRITE_KEYS = [
  "cacheWriteMicroUsdPer1k",
  "cache_write_micro_usd_per1k",
  "cacheWriteMicroUsdPer1K",
] as const;
const TIERED_PRICING_KEYS = ["tieredPricing", "tiered_pricing"] as const;
const EFFECTIVE_FROM_KEYS = ["effectiveFrom", "effective_from"] as const;

/** 单价配置键（`system_configs.key`）。 */
export const MODEL_PRICES_CONFIG_KEYS = [
  "cost_attribution.model_prices",
  "cost_attribution.prices",
] as const;

function toNonNegativeBigInt(value: unknown): bigint | null {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  if (typeof value === "bigint" && value >= 0n) return value;
  return null;
}

function firstString(
  row: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function firstBigInt(
  row: Record<string, unknown>,
  keys: readonly string[],
): bigint | null {
  for (const key of keys) {
    const parsed = toNonNegativeBigInt(row[key]);
    if (parsed !== null) return parsed;
  }
  return null;
}

function parseTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value.trim());
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function firstTimestampMs(
  row: Record<string, unknown>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const ms = parseTimestampMs(row[key]);
    if (ms !== null) return ms;
  }
  return null;
}

export function priceRowToModelPrice(row: Record<string, unknown>): {
  provider: string;
  model: string;
  price: ModelPrice;
  effectiveFromMs: number | null;
} | null {
  const model = firstString(row, MODEL_KEYS);
  const input = firstBigInt(row, INPUT_KEYS);
  const output = firstBigInt(row, OUTPUT_KEYS);
  if (!model || input === null || output === null) return null;
  const cacheRead = firstBigInt(row, CACHE_READ_KEYS);
  const cacheWrite = firstBigInt(row, CACHE_WRITE_KEYS);
  let tieredPricing: NormalizedPricingTier[] | null = null;
  for (const key of TIERED_PRICING_KEYS) {
    if (row[key] !== undefined && row[key] !== null) {
      tieredPricing = parseNormalizedPricingTiers(row[key]);
      if (tieredPricing) break;
    }
  }
  const price: ModelPrice = {
    inputMicroUsdPer1k: input,
    outputMicroUsdPer1k: output,
    ...(cacheRead !== null ? { cacheReadMicroUsdPer1k: cacheRead } : {}),
    ...(cacheWrite !== null ? { cacheWriteMicroUsdPer1k: cacheWrite } : {}),
    ...(tieredPricing !== null ? { tieredPricing } : {}),
  };
  return {
    provider: typeof row["provider"] === "string" ? row["provider"].trim() : "",
    model,
    price,
    effectiveFromMs: firstTimestampMs(row, EFFECTIVE_FROM_KEYS),
  };
}

function compareDatedPriceDesc(a: DatedModelPrice, b: DatedModelPrice): number {
  if (a.effectiveFromMs === b.effectiveFromMs) return 0;
  if (a.effectiveFromMs === null) return 1;
  if (b.effectiveFromMs === null) return -1;
  return b.effectiveFromMs - a.effectiveFromMs;
}

function appendHistory(
  map: Map<string, DatedModelPrice[]> | undefined,
  key: string,
  entry: DatedModelPrice,
): void {
  if (!map) return;
  const list = map.get(key);
  if (list) list.push(entry);
  else map.set(key, [entry]);
}

function sortHistoryAndSyncLatest(
  historyMap: Map<string, DatedModelPrice[]> | undefined,
  latestMap: Map<string, ModelPrice>,
): void {
  if (!historyMap) return;
  for (const [key, list] of historyMap.entries()) {
    list.sort(compareDatedPriceDesc);
    if (list.length > 0) {
      latestMap.set(key, list[0].price);
    }
  }
}

function putConfigIntoBook(
  book: PriceBook,
  provider: string,
  model: string,
  price: ModelPrice,
): void {
  const dated: DatedModelPrice = { price, effectiveFromMs: null };
  if (provider) {
    const composite = `${provider}\u0000${model}`;
    if (!book.byProviderModel.has(composite)) {
      book.byProviderModel.set(composite, price);
      appendHistory(book.historyByProviderModel, composite, dated);
    }
  }
  if (!book.byModel.has(model)) {
    book.byModel.set(model, price);
    appendHistory(book.historyByModel, model, dated);
  }
}

/**
 * 从 `model_prices` 行构建价目表（含全部历史版本）。
 * 按 `effectiveFrom DESC` 排序：无 `at` 查询时取最新价，传 `at` 时按点时单价匹配。
 */
export function loadModelPriceRows(
  rows: readonly unknown[],
  into?: PriceBook,
): PriceBook {
  const book = into ?? createPriceBook();
  for (const raw of rows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const parsed = priceRowToModelPrice(raw as Record<string, unknown>);
    if (!parsed) continue;
    const dated: DatedModelPrice = {
      price: parsed.price,
      effectiveFromMs: parsed.effectiveFromMs,
    };
    if (parsed.provider) {
      const composite = `${parsed.provider}\u0000${parsed.model}`;
      if (!book.byProviderModel.has(composite)) {
        book.byProviderModel.set(composite, parsed.price);
      }
      appendHistory(book.historyByProviderModel, composite, dated);
    }
    if (!book.byModel.has(parsed.model)) {
      book.byModel.set(parsed.model, parsed.price);
    }
    appendHistory(book.historyByModel, parsed.model, dated);
  }
  sortHistoryAndSyncLatest(book.historyByProviderModel, book.byProviderModel);
  sortHistoryAndSyncLatest(book.historyByModel, book.byModel);
  return book;
}

/**
 * 从 `system_configs` 的 JSON 值合并价目表（不覆盖 `model_prices` 已有项）。
 * 支持 `{ "provider/model" 或 "model": { inputMicroUsdPer1k, outputMicroUsdPer1k } }`。
 */
export function mergeConfigPrices(
  book: PriceBook,
  rows: readonly { key?: unknown; value?: unknown }[],
): PriceBook {
  for (const row of rows) {
    if (typeof row?.value !== "string" || !row.value.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      continue;
    const record = parsed as Record<string, unknown>;
    const nested = record["prices"];
    const map =
      nested && typeof nested === "object" && !Array.isArray(nested)
        ? (nested as Record<string, unknown>)
        : record;
    for (const [rawKey, rawPrice] of Object.entries(map)) {
      const key = rawKey.trim();
      if (
        !key ||
        !rawPrice ||
        typeof rawPrice !== "object" ||
        Array.isArray(rawPrice)
      )
        continue;
      const slash = key.indexOf("/");
      const provider = slash > 0 ? key.slice(0, slash) : "";
      const model = slash > 0 ? key.slice(slash + 1) : key;
      const entry = priceRowToModelPrice({
        model,
        provider,
        ...(rawPrice as Record<string, unknown>),
      });
      if (entry) {
        putConfigIntoBook(book, entry.provider, entry.model, entry.price);
      }
    }
  }
  return book;
}

/**
 * 在按 `effectiveFromMs DESC` 排好序的历史版本中做点时查价：
 *   · `atMs === null`（未传 `at`）：取最新一条（保持既有行为）；
 *   · 否则选取最新一条满足 `effectiveFromMs <= atMs` 的版本（`effectiveFromMs === null` 视作始终生效）；
 *   · 若所有版本均晚于 `atMs`，回落到最旧一条（列表末尾）。
 */
function selectDatedPrice(
  entries: readonly DatedModelPrice[] | undefined,
  atMs: number | null,
): ModelPrice | undefined {
  if (!entries || entries.length === 0) return undefined;
  if (atMs === null) return entries[0].price;
  for (const entry of entries) {
    if (entry.effectiveFromMs === null || entry.effectiveFromMs <= atMs) {
      return entry.price;
    }
  }
  return entries[entries.length - 1].price;
}

/** 按 W16-2 同序查价：`provider/model` → 按 `model` 单列；支持可选 `at` 点时选价。 */
export function lookupModelPrice(
  book: PriceBook,
  rawModel: string | null | undefined,
  at?: Date | string | number | null,
): ModelPrice | undefined {
  const raw = (rawModel ?? "").trim();
  if (!raw) return undefined;
  const slash = raw.indexOf("/");
  const provider = slash > 0 ? raw.slice(0, slash) : null;
  const modelName = slash > 0 ? raw.slice(slash + 1) : raw;
  const atMs = parseTimestampMs(at);

  if (provider) {
    const composite = `${provider}\u0000${modelName}`;
    const datedExact = selectDatedPrice(
      book.historyByProviderModel?.get(composite),
      atMs,
    );
    if (datedExact) return datedExact;
    const exact = book.byProviderModel.get(composite);
    if (exact) return exact;
  }

  const datedByModel = selectDatedPrice(
    book.historyByModel?.get(modelName),
    atMs,
  );
  if (datedByModel) return datedByModel;
  return book.byModel.get(modelName);
}

/** 单次调用精确成本与 Prompt Cache 节省（统一委托 `calculateDetailedCostMicroUsd`）；无价格返回 null。 */
export function computeDetailedCallCostMicroUsd(
  usage: DetailedTokenUsage,
  price: ModelPrice | undefined,
): DetailedCostResult | null {
  if (!price) return null;
  return calculateDetailedCostMicroUsd(usage, price);
}

/** 单次调用成本（微美元，支持阶梯与可选缓存 token；与 W16-2 一致向上取整）；无价格返回 null。 */
export function computeCallCostMicroUsd(
  promptTokens: number,
  completionTokens: number,
  price: ModelPrice | undefined,
  extraUsage?: {
    cachedInputTokens?: number | null;
    cacheWriteTokens?: number | null;
    reasoningTokens?: number | null;
  },
): bigint | null {
  if (!price) return null;
  return calculateDetailedCostMicroUsd(
    {
      promptTokens,
      completionTokens,
      cachedInputTokens: extraUsage?.cachedInputTokens,
      cacheWriteTokens: extraUsage?.cacheWriteTokens,
      reasoningTokens: extraUsage?.reasoningTokens,
    },
    price,
  ).costMicroUsd;
}

/** 微美元整数 → USD 数值（保留 6 位小数，用于对账视图展示；精确账务仍以 `*MicroUsd` 字符串为准）。 */
export function microUsdToUsd(microUsd: bigint): number {
  const negative = microUsd < 0n;
  const abs = negative ? -microUsd : microUsd;
  const whole = abs / 1_000_000n;
  const frac = abs % 1_000_000n;
  const num = Number(whole) + Number(frac) / 1_000_000;
  return negative ? -num : num;
}
