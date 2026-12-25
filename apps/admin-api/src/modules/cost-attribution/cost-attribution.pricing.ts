/**
 * 定价快照读取与整数成本计算（R6 口径：查询时按可用价目表估算，不编造金额）。
 *
 * 与并行切片 W16-2 的 `model_prices` 表（迁移 1790000000324，
 * `llm-gateway-budget.service.ts` 的 `estimateCostMicroUsd`）逐字对齐：
 *   · 单价单位 = **微美元 / 1000 token**（`inputMicroUsdPer1k` / `outputMicroUsdPer1k`）；
 *   · 成本 = `ceil(promptTokens * inputPer1k / 1000)` + `ceil(completionTokens * outputPer1k / 1000)`；
 *   · 匹配顺序：`provider/model` 复合键优先（按 `/` 拆分 `modelResolved`），其次按
 *     `model` 单列（多 provider 同名模型时取 `effectiveFrom` 最新的一条）。
 *
 * 优先级：`model_prices`（不存在或读取失败即降级）→ `system_configs` JSON 单价
 * 映射 → 内置默认单价表（刻意为空：未登记单价的模型一律 `priced=false`、cost=0，
 * 由 `unpricedCalls` / `unpricedCoverage` 如实暴露，绝不编造金额）。
 */
export interface ModelPrice {
  readonly inputMicroUsdPer1k: bigint;
  readonly outputMicroUsdPer1k: bigint;
}

/** 价目表快照：按 (provider, model) 与按 model 两条索引同时持有。 */
export interface PriceBook {
  readonly byProviderModel: Map<string, ModelPrice>;
  readonly byModel: Map<string, ModelPrice>;
}

/** 内置默认单价表：空表是刻意的，避免为未登记模型编造金额。 */
export const DEFAULT_MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {};

export function createPriceBook(): PriceBook {
  return {
    byProviderModel: new Map<string, ModelPrice>(),
    byModel: new Map<string, ModelPrice>(),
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

export function priceRowToModelPrice(
  row: Record<string, unknown>,
): { provider: string; model: string; price: ModelPrice } | null {
  const model = firstString(row, MODEL_KEYS);
  const input = firstBigInt(row, INPUT_KEYS);
  const output = firstBigInt(row, OUTPUT_KEYS);
  if (!model || input === null || output === null) return null;
  return {
    provider: typeof row["provider"] === "string" ? row["provider"].trim() : "",
    model,
    price: { inputMicroUsdPer1k: input, outputMicroUsdPer1k: output },
  };
}

function putIntoBook(
  book: PriceBook,
  provider: string,
  model: string,
  price: ModelPrice,
  overwrite: boolean,
): void {
  if (provider) {
    const composite = `${provider}\u0000${model}`;
    if (overwrite || !book.byProviderModel.has(composite)) {
      book.byProviderModel.set(composite, price);
    }
  }
  if (overwrite || !book.byModel.has(model)) {
    book.byModel.set(model, price);
  }
}

/**
 * 从 `model_prices` 行构建价目表。调用方需已按 `effectiveFrom DESC` 排序，
 * 因此 `byModel` 只保留首次出现的模型名 = 最新生效价（与 W16-2 查价一致）。
 */
export function loadModelPriceRows(
  rows: readonly unknown[],
  into?: PriceBook,
): PriceBook {
  const book = into ?? createPriceBook();
  for (const raw of rows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const parsed = priceRowToModelPrice(raw as Record<string, unknown>);
    if (parsed) {
      putIntoBook(book, parsed.provider, parsed.model, parsed.price, false);
    }
  }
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
        putIntoBook(book, entry.provider, entry.model, entry.price, false);
      }
    }
  }
  return book;
}

/** 按 W16-2 同序查价：`provider/model` → 按 `model` 单列。 */
export function lookupModelPrice(
  book: PriceBook,
  rawModel: string | null | undefined,
): ModelPrice | undefined {
  const raw = (rawModel ?? "").trim();
  if (!raw) return undefined;
  const slash = raw.indexOf("/");
  const provider = slash > 0 ? raw.slice(0, slash) : null;
  const modelName = slash > 0 ? raw.slice(slash + 1) : raw;
  if (provider) {
    const exact = book.byProviderModel.get(`${provider}\u0000${modelName}`);
    if (exact) return exact;
  }
  return book.byModel.get(modelName);
}

function ceilDiv1000(n: bigint): bigint {
  return (n + 999n) / 1000n;
}

function safeTokens(value: number): bigint {
  if (!Number.isFinite(value) || value <= 0) return 0n;
  return BigInt(Math.floor(value));
}

/** 单次调用成本（微美元，与 W16-2 一致向上取整）；无价格返回 null。 */
export function computeCallCostMicroUsd(
  promptTokens: number,
  completionTokens: number,
  price: ModelPrice | undefined,
): bigint | null {
  if (!price) return null;
  const input = ceilDiv1000(
    safeTokens(promptTokens) * price.inputMicroUsdPer1k,
  );
  const output = ceilDiv1000(
    safeTokens(completionTokens) * price.outputMicroUsdPer1k,
  );
  return input + output;
}
