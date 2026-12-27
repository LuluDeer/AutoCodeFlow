import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  createPriceBook,
  loadModelPriceRows,
  mergeConfigPrices,
  MODEL_PRICES_CONFIG_KEYS,
  type PriceBook,
} from "../../cost-attribution/cost-attribution.pricing";
import type {
  AnalyzePromptPrefixRequestDto,
  AnalyzePromptPrefixResponseDto,
  PromptCachePricingSource,
  PromptCacheReportResponseDto,
} from "./dto/prompt-cache-advisor.dto";
import {
  analyzePromptPrefixStability,
  buildEmptyPromptCacheReport,
  buildPromptCacheReport,
  clampWindowDays,
  DEFAULT_BENCHMARK_CACHE_READ_MICRO_USD_PER_1K,
  DEFAULT_BENCHMARK_INPUT_MICRO_USD_PER_1K,
  resolveModelCachePricing,
  toNonNegativeInt,
  type AnalyzePromptPrefixPricingInput,
  type LedgerCacheAggregateRow,
} from "./prompt-cache-advisor.util";

const DAY_MS = 24 * 60 * 60 * 1000;

type RawRow = Record<string, unknown>;

const SQL_LEDGER_CACHE_AGG = `
  SELECT
    COALESCE(NULLIF(TRIM("providerId"), ''), 'unknown') AS "providerId",
    COALESCE(NULLIF(TRIM("model"), ''), 'unknown') AS "model",
    COALESCE(SUM(GREATEST(COALESCE("callCount", 1), 1)), 0)::bigint AS "totalCalls",
    COALESCE(SUM(GREATEST("tokensIn"::bigint, 0)), 0)::bigint AS "totalInputTokens",
    COALESCE(SUM(GREATEST("tokensOut"::bigint, 0)), 0)::bigint AS "totalOutputTokens",
    COALESCE(
      SUM(
        LEAST(
          GREATEST("cachedTokens"::bigint, 0),
          GREATEST("tokensIn"::bigint, 0)
        )
      ),
      0
    )::bigint AS "cacheReadTokens"
  FROM "ai_usage_ledger"
  WHERE "createdAt" >= $1
    AND "createdAt" <= $2
    AND "status" = 'succeeded'
  GROUP BY 1, 2
  ORDER BY "totalInputTokens" DESC, "providerId" ASC, "model" ASC
  LIMIT 1000
`;

const SQL_LEDGER_CACHE_AGG_LEGACY = `
  SELECT
    COALESCE(NULLIF(TRIM("providerId"), ''), 'unknown') AS "providerId",
    COALESCE(NULLIF(TRIM("model"), ''), 'unknown') AS "model",
    COUNT(*)::bigint AS "totalCalls",
    COALESCE(SUM(GREATEST("tokensIn"::bigint, 0)), 0)::bigint AS "totalInputTokens",
    COALESCE(SUM(GREATEST("tokensOut"::bigint, 0)), 0)::bigint AS "totalOutputTokens",
    0::bigint AS "cacheReadTokens"
  FROM "ai_usage_ledger"
  WHERE "createdAt" >= $1
    AND "createdAt" <= $2
    AND "status" = 'succeeded'
  GROUP BY 1, 2
  ORDER BY "totalInputTokens" DESC, "providerId" ASC, "model" ASC
  LIMIT 1000
`;

const SQL_MODEL_PRICES_FULL = `
  SELECT
    "provider",
    "model",
    "inputMicroUsdPer1k",
    "outputMicroUsdPer1k",
    "cacheReadMicroUsdPer1k",
    "cacheWriteMicroUsdPer1k",
    "tieredPricing",
    "effectiveFrom"
  FROM "model_prices"
  ORDER BY "effectiveFrom" DESC
  LIMIT 5000
`;

const SQL_MODEL_PRICES_LEGACY = `
  SELECT
    "provider",
    "model",
    "inputMicroUsdPer1k",
    "outputMicroUsdPer1k",
    "effectiveFrom"
  FROM "model_prices"
  ORDER BY "effectiveFrom" DESC
  LIMIT 5000
`;

const SQL_CONFIG_PRICES = `
  SELECT "key", "value"
  FROM "system_configs"
  WHERE "key" = ANY($1::text[])
`;

interface LoadedPriceBook {
  readonly book: PriceBook;
  readonly sourceByComposite: Map<string, PromptCachePricingSource>;
  readonly sourceByModel: Map<string, PromptCachePricingSource>;
}

function isUndefinedColumnError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  if (code === "42703") return true;
  const driverErr = (err as { driverError?: { code?: unknown } }).driverError;
  if (driverErr?.code === "42703") return true;
  const message =
    err instanceof Error
      ? err.message
      : String((err as { message?: unknown }).message ?? "");
  return /column .* does not exist/i.test(message);
}

function mapLedgerRow(raw: RawRow): LedgerCacheAggregateRow {
  const providerId =
    typeof raw.providerId === "string" && raw.providerId.trim()
      ? raw.providerId.trim()
      : "unknown";
  const model =
    typeof raw.model === "string" && raw.model.trim()
      ? raw.model.trim()
      : "unknown";
  return {
    providerId,
    model,
    totalCalls: toNonNegativeInt(raw.totalCalls),
    totalInputTokens: toNonNegativeInt(raw.totalInputTokens),
    totalOutputTokens: toNonNegativeInt(raw.totalOutputTokens),
    cacheReadTokens: toNonNegativeInt(raw.cacheReadTokens),
  };
}

/**
 * Prompt-Cache Prefix Stability & KV-Cache Hit-Rate Optimizer Service (zero DB migration).
 *
 * - Aggregates real `ai_usage_ledger` KV-cache hit ratios, realized savings, and missed
 *   savings grouped by provider and model (fail-open to an empty summary if unavailable).
 * - Audits caller-supplied system prompts, tool ordering, messages, and inter-turn intervals
 *   for 6 KV-cache-busting anti-patterns, scrubbing all echoed snippets via `sanitizeSecrets`.
 */
@Injectable()
export class PromptCacheAdvisorService {
  private readonly logger = new Logger(PromptCacheAdvisorService.name);

  constructor(
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
  ) {}

  async getReport(
    windowDaysRaw?: number,
    options?: { nowMs?: number },
  ): Promise<PromptCacheReportResponseDto> {
    const windowDays = clampWindowDays(windowDaysRaw);
    const nowDate = new Date(options?.nowMs ?? Date.now());
    const windowStart = new Date(nowDate.getTime() - windowDays * DAY_MS);

    if (!this.dataSource) {
      return buildEmptyPromptCacheReport({
        windowDays,
        windowStart,
        windowEnd: nowDate,
        generatedAt: nowDate,
        degraded: true,
        degradedReason: "Database connection unavailable",
      });
    }

    const [ledgerRes, priceBookRes] = await Promise.allSettled([
      this.queryLedgerAggregates(windowStart, nowDate),
      this.loadPriceBook(),
    ]);

    if (ledgerRes.status === "rejected") {
      const reason = sanitizeSecrets(
        ledgerRes.reason instanceof Error
          ? ledgerRes.reason.message
          : String(ledgerRes.reason),
        { maxLength: 240 },
      );
      this.logger.warn(
        `[prompt-cache-advisor] ai_usage_ledger aggregation failed (fail-open empty): ${reason}`,
      );
      return buildEmptyPromptCacheReport({
        windowDays,
        windowStart,
        windowEnd: nowDate,
        generatedAt: nowDate,
        degraded: true,
        degradedReason: reason,
      });
    }

    const loadedPrices: LoadedPriceBook =
      priceBookRes.status === "fulfilled"
        ? priceBookRes.value
        : {
            book: createPriceBook(),
            sourceByComposite: new Map(),
            sourceByModel: new Map(),
          };

    return buildPromptCacheReport({
      windowDays,
      windowStart,
      windowEnd: nowDate,
      generatedAt: nowDate,
      rows: ledgerRes.value,
      priceBook: loadedPrices.book,
      priceSourceByComposite: loadedPrices.sourceByComposite,
      priceSourceByModel: loadedPrices.sourceByModel,
      degraded: false,
      degradedReason: null,
    });
  }

  async analyzePrefix(
    dto: AnalyzePromptPrefixRequestDto,
    options?: { nowMs?: number; isAdmin?: boolean },
  ): Promise<AnalyzePromptPrefixResponseDto> {
    const nowDate = new Date(options?.nowMs ?? Date.now());
    const pricing = await this.resolvePricingForAnalysis(
      dto.providerId,
      dto.model,
      options?.isAdmin === true,
    );

    return analyzePromptPrefixStability({
      systemPrompt: dto.systemPrompt ?? "",
      toolNames: dto.toolNames,
      messages: dto.messages,
      requestIntervalSec: dto.requestIntervalSec,
      monthlyRequests: dto.monthlyRequests,
      pricing,
      now: nowDate,
    });
  }

  private async resolvePricingForAnalysis(
    rawProviderId?: string,
    rawModel?: string,
    allowOrgPriceBook = false,
  ): Promise<AnalyzePromptPrefixPricingInput> {
    const model = (rawModel ?? "").trim();
    const providerId = (rawProviderId ?? "").trim();

    if (!model) {
      return {
        pricingSource: "default_benchmark",
        model: null,
        inputMicroUsdPer1k: DEFAULT_BENCHMARK_INPUT_MICRO_USD_PER_1K,
        cacheReadMicroUsdPer1k: DEFAULT_BENCHMARK_CACHE_READ_MICRO_USD_PER_1K,
      };
    }

    const emptyPriceBook: LoadedPriceBook = {
      book: createPriceBook(),
      sourceByComposite: new Map(),
      sourceByModel: new Map(),
    };
    const loaded = allowOrgPriceBook
      ? await this.loadPriceBook().catch((): LoadedPriceBook => emptyPriceBook)
      : emptyPriceBook;

    const resolved = resolveModelCachePricing({
      providerId,
      model,
      priceBook: loaded.book,
      priceSourceByComposite: loaded.sourceByComposite,
      priceSourceByModel: loaded.sourceByModel,
    });

    if (
      resolved.pricingSource !== "unpriced" &&
      resolved.inputMicroUsdPer1k > 0n
    ) {
      return {
        pricingSource: resolved.pricingSource,
        model: providerId ? `${providerId}/${model}` : model,
        inputMicroUsdPer1k: resolved.inputMicroUsdPer1k,
        cacheReadMicroUsdPer1k: resolved.cacheReadMicroUsdPer1k,
      };
    }

    return {
      pricingSource: "default_benchmark",
      model: providerId ? `${providerId}/${model}` : model,
      inputMicroUsdPer1k: DEFAULT_BENCHMARK_INPUT_MICRO_USD_PER_1K,
      cacheReadMicroUsdPer1k: DEFAULT_BENCHMARK_CACHE_READ_MICRO_USD_PER_1K,
    };
  }

  private async queryLedgerAggregates(
    windowStart: Date,
    windowEnd: Date,
  ): Promise<LedgerCacheAggregateRow[]> {
    if (!this.dataSource) return [];
    const params = [windowStart.toISOString(), windowEnd.toISOString()];
    try {
      const rows = (await this.dataSource.query(
        SQL_LEDGER_CACHE_AGG,
        params,
      )) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapLedgerRow) : [];
    } catch (err) {
      if (!isUndefinedColumnError(err)) throw err;
      const rows = (await this.dataSource.query(
        SQL_LEDGER_CACHE_AGG_LEGACY,
        params,
      )) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapLedgerRow) : [];
    }
  }

  private async loadPriceBook(): Promise<LoadedPriceBook> {
    const book = createPriceBook();
    const sourceByComposite = new Map<string, PromptCachePricingSource>();
    const sourceByModel = new Map<string, PromptCachePricingSource>();

    if (!this.dataSource) {
      return { book, sourceByComposite, sourceByModel };
    }

    // 1. Primary source: model_prices table (fail-open if absent).
    try {
      let rows: unknown[];
      try {
        rows = (await this.dataSource.query(
          SQL_MODEL_PRICES_FULL,
        )) as unknown[];
      } catch (err) {
        if (!isUndefinedColumnError(err)) throw err;
        rows = (await this.dataSource.query(
          SQL_MODEL_PRICES_LEGACY,
        )) as unknown[];
      }
      if (Array.isArray(rows) && rows.length > 0) {
        loadModelPriceRows(rows, book);
        for (const key of book.byProviderModel.keys()) {
          sourceByComposite.set(key, "model_price_table");
        }
        for (const key of book.byModel.keys()) {
          sourceByModel.set(key, "model_price_table");
        }
      }
    } catch (err) {
      const reason = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 160 },
      );
      this.logger.warn(
        `[prompt-cache-advisor] model_prices lookup skipped (fail-open): ${reason}`,
      );
    }

    // 2. Secondary source: system_configs JSON price overrides (fail-open if absent).
    try {
      const cfgRows = (await this.dataSource.query(SQL_CONFIG_PRICES, [
        [...MODEL_PRICES_CONFIG_KEYS],
      ])) as Array<{ key?: unknown; value?: unknown }>;

      const validCfgRows: Array<{ key: string; value: string }> = [];
      if (Array.isArray(cfgRows)) {
        for (const row of cfgRows) {
          if (typeof row?.key === "string" && typeof row?.value === "string") {
            validCfgRows.push({ key: row.key, value: row.value });
          }
        }
      }

      if (validCfgRows.length > 0) {
        mergeConfigPrices(book, validCfgRows);
        for (const key of book.byProviderModel.keys()) {
          if (!sourceByComposite.has(key)) {
            sourceByComposite.set(key, "system_config");
          }
        }
        for (const key of book.byModel.keys()) {
          if (!sourceByModel.has(key)) {
            sourceByModel.set(key, "system_config");
          }
        }
      }
    } catch {
      // Fail-open when system_configs table or keys are absent.
    }

    return { book, sourceByComposite, sourceByModel };
  }
}
