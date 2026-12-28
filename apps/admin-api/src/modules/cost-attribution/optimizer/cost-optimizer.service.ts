import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import {
  buildCostOptimizationReport,
  clampWindowDays,
  LARGE_PROMPT_MIN_TOKENS,
  SHORT_OUTPUT_MAX_COMPLETION_TOKENS,
  SHORT_OUTPUT_MAX_PROMPT_TOKENS,
  SHORT_OUTPUT_MAX_REASONING_TOKENS,
  toNonNegativeInt,
  toOptionalNonNegativeInt,
  type GatewayModelAggregateRow,
  type LedgerModelAggregateRow,
  type ModelPriceEntry,
} from "./cost-optimizer.util";
import type { CostOptimizationReportDto } from "./dto/cost-optimizer.dto";

const DAY_MS = 24 * 60 * 60 * 1000;
const SECTION_MODEL_PRICES = "model_prices";
const SECTION_GATEWAY_LOGS = "llm_gateway_call_logs";
const SECTION_USAGE_LEDGER = "ai_usage_ledger";

const SQL_MODEL_PRICES_FULL = `
  SELECT
    "provider",
    "model",
    "inputMicroUsdPer1k",
    "outputMicroUsdPer1k",
    "cacheReadMicroUsdPer1k",
    "cacheWriteMicroUsdPer1k"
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
    NULL AS "cacheReadMicroUsdPer1k",
    NULL AS "cacheWriteMicroUsdPer1k"
  FROM "model_prices"
  ORDER BY "effectiveFrom" DESC
  LIMIT 5000
`;

const SQL_GATEWAY_AGG_FULL = `
  SELECT
    COALESCE(NULLIF(TRIM("providerId"), ''), '') AS "providerId",
    COALESCE(
      NULLIF(TRIM("modelResolved"), ''),
      NULLIF(TRIM("modelRequested"), ''),
      'unknown'
    ) AS "model",
    COUNT(*)::bigint AS "totalCalls",
    COUNT(*) FILTER (WHERE "status" = 'ok')::bigint AS "okCalls",
    COUNT(*) FILTER (WHERE "status" = 'error')::bigint AS "errorCalls",
    COUNT(*) FILTER (WHERE "status" = 'rate_limited')::bigint AS "rateLimitedCalls",
    COUNT(*) FILTER (WHERE "routingReason" = 'fallback')::bigint AS "fallbackCalls",
    COUNT(*) FILTER (
      WHERE "status" = 'error' OR "routingReason" = 'fallback'
    )::bigint AS "problematicCalls",
    COALESCE(SUM("promptTokens") FILTER (WHERE "status" = 'ok'), 0)::bigint AS "okPromptTokens",
    COALESCE(SUM("completionTokens") FILTER (WHERE "status" = 'ok'), 0)::bigint AS "okCompletionTokens",
    COALESCE(SUM("cachedInputTokens") FILTER (WHERE "status" = 'ok'), 0)::bigint AS "okCachedInputTokens",
    COALESCE(SUM("reasoningTokens") FILTER (WHERE "status" = 'ok'), 0)::bigint AS "okReasoningTokens",
    COALESCE(SUM("costMicroUsd") FILTER (WHERE "status" = 'ok'), 0)::bigint AS "okCostMicroUsd",
    COALESCE(SUM("cacheSavingsMicroUsd") FILTER (WHERE "status" = 'ok'), 0)::bigint AS "cacheSavingsMicroUsd",
    COUNT(*) FILTER (
      WHERE "status" = 'ok'
        AND "completionTokens" <= $2
        AND "promptTokens" <= $3
        AND COALESCE("reasoningTokens", 0) <= $4
    )::bigint AS "shortOutputCalls",
    COALESCE(SUM("promptTokens") FILTER (
      WHERE "status" = 'ok'
        AND "completionTokens" <= $2
        AND "promptTokens" <= $3
        AND COALESCE("reasoningTokens", 0) <= $4
    ), 0)::bigint AS "shortOutputPromptTokens",
    COALESCE(SUM("completionTokens") FILTER (
      WHERE "status" = 'ok'
        AND "completionTokens" <= $2
        AND "promptTokens" <= $3
        AND COALESCE("reasoningTokens", 0) <= $4
    ), 0)::bigint AS "shortOutputCompletionTokens",
    COALESCE(SUM("costMicroUsd") FILTER (
      WHERE "status" = 'ok'
        AND "completionTokens" <= $2
        AND "promptTokens" <= $3
        AND COALESCE("reasoningTokens", 0) <= $4
    ), 0)::bigint AS "shortOutputCostMicroUsd",
    COUNT(*) FILTER (
      WHERE "status" = 'ok' AND "promptTokens" >= $5
    )::bigint AS "largePromptCalls",
    COALESCE(SUM("promptTokens") FILTER (
      WHERE "status" = 'ok' AND "promptTokens" >= $5
    ), 0)::bigint AS "largePromptTokens",
    COALESCE(SUM("cachedInputTokens") FILTER (
      WHERE "status" = 'ok' AND "promptTokens" >= $5
    ), 0)::bigint AS "largePromptCachedTokens",
    COALESCE(SUM("costMicroUsd") FILTER (
      WHERE "status" = 'ok' AND "promptTokens" >= $5
    ), 0)::bigint AS "largePromptCostMicroUsd",
    COALESCE(SUM("promptTokens") FILTER (WHERE "status" = 'error'), 0)::bigint AS "errorPromptTokens",
    COALESCE(SUM("completionTokens") FILTER (WHERE "status" = 'error'), 0)::bigint AS "errorCompletionTokens",
    COALESCE(SUM("costMicroUsd") FILTER (WHERE "status" = 'error'), 0)::bigint AS "errorCostMicroUsd",
    COALESCE(
      SUM("costMicroUsd") FILTER (WHERE "status" = 'ok' AND "routingReason" = 'fallback'),
      0
    )::bigint AS "fallbackCostMicroUsd"
  FROM "llm_gateway_call_logs"
  WHERE "createdAt" >= $1
  GROUP BY 1, 2
  ORDER BY COALESCE(SUM("costMicroUsd"), 0) DESC, COUNT(*) DESC
  LIMIT 200
`;

const SQL_GATEWAY_AGG_LEGACY = `
  SELECT
    '' AS "providerId",
    COALESCE(
      NULLIF(TRIM("modelResolved"), ''),
      NULLIF(TRIM("modelRequested"), ''),
      'unknown'
    ) AS "model",
    COUNT(*)::bigint AS "totalCalls",
    COUNT(*) FILTER (WHERE "status" = 'ok')::bigint AS "okCalls",
    COUNT(*) FILTER (WHERE "status" = 'error')::bigint AS "errorCalls",
    COUNT(*) FILTER (WHERE "status" = 'rate_limited')::bigint AS "rateLimitedCalls",
    0::bigint AS "fallbackCalls",
    COUNT(*) FILTER (WHERE "status" = 'error')::bigint AS "problematicCalls",
    COALESCE(SUM("promptTokens") FILTER (WHERE "status" = 'ok'), 0)::bigint AS "okPromptTokens",
    COALESCE(SUM("completionTokens") FILTER (WHERE "status" = 'ok'), 0)::bigint AS "okCompletionTokens",
    0::bigint AS "okCachedInputTokens",
    0::bigint AS "okReasoningTokens",
    COALESCE(SUM("costMicroUsd") FILTER (WHERE "status" = 'ok'), 0)::bigint AS "okCostMicroUsd",
    0::bigint AS "cacheSavingsMicroUsd",
    COUNT(*) FILTER (
      WHERE "status" = 'ok'
        AND "completionTokens" <= $2
        AND "promptTokens" <= $3
    )::bigint AS "shortOutputCalls",
    COALESCE(SUM("promptTokens") FILTER (
      WHERE "status" = 'ok'
        AND "completionTokens" <= $2
        AND "promptTokens" <= $3
    ), 0)::bigint AS "shortOutputPromptTokens",
    COALESCE(SUM("completionTokens") FILTER (
      WHERE "status" = 'ok'
        AND "completionTokens" <= $2
        AND "promptTokens" <= $3
    ), 0)::bigint AS "shortOutputCompletionTokens",
    COALESCE(SUM("costMicroUsd") FILTER (
      WHERE "status" = 'ok'
        AND "completionTokens" <= $2
        AND "promptTokens" <= $3
    ), 0)::bigint AS "shortOutputCostMicroUsd",
    COUNT(*) FILTER (
      WHERE "status" = 'ok' AND "promptTokens" >= $4
    )::bigint AS "largePromptCalls",
    COALESCE(SUM("promptTokens") FILTER (
      WHERE "status" = 'ok' AND "promptTokens" >= $4
    ), 0)::bigint AS "largePromptTokens",
    0::bigint AS "largePromptCachedTokens",
    COALESCE(SUM("costMicroUsd") FILTER (
      WHERE "status" = 'ok' AND "promptTokens" >= $4
    ), 0)::bigint AS "largePromptCostMicroUsd",
    COALESCE(SUM("promptTokens") FILTER (WHERE "status" = 'error'), 0)::bigint AS "errorPromptTokens",
    COALESCE(SUM("completionTokens") FILTER (WHERE "status" = 'error'), 0)::bigint AS "errorCompletionTokens",
    COALESCE(SUM("costMicroUsd") FILTER (WHERE "status" = 'error'), 0)::bigint AS "errorCostMicroUsd",
    0::bigint AS "fallbackCostMicroUsd"
  FROM "llm_gateway_call_logs"
  WHERE "createdAt" >= $1
  GROUP BY 1, 2
  ORDER BY COALESCE(SUM("costMicroUsd"), 0) DESC, COUNT(*) DESC
  LIMIT 200
`;

const SQL_LEDGER_AGG_FULL = `
  SELECT
    COALESCE(NULLIF(TRIM("providerId"), ''), '') AS "providerId",
    COALESCE(NULLIF(TRIM("model"), ''), 'unknown') AS "model",
    COUNT(*)::bigint AS "totalCalls",
    COUNT(*) FILTER (WHERE "status" = 'succeeded')::bigint AS "succeededCalls",
    COUNT(*) FILTER (WHERE "status" = 'failed')::bigint AS "failedCalls",
    COUNT(*) FILTER (WHERE COALESCE("attemptCount", 1) > 1)::bigint AS "retriedCalls",
    COALESCE(SUM(GREATEST(COALESCE("attemptCount", 1) - 1, 0)), 0)::bigint AS "extraAttempts",
    COUNT(*) FILTER (WHERE COALESCE("fallbackHops", 0) > 0)::bigint AS "fallbackCalls",
    COALESCE(SUM(GREATEST(COALESCE("fallbackHops", 0), 0)), 0)::bigint AS "totalFallbackHops",
    COUNT(*) FILTER (
      WHERE "status" = 'failed'
        OR COALESCE("attemptCount", 1) > 1
        OR COALESCE("fallbackHops", 0) > 0
    )::bigint AS "problematicCalls",
    COALESCE(SUM("tokensIn") FILTER (WHERE "status" = 'succeeded'), 0)::bigint AS "okPromptTokens",
    COALESCE(SUM("tokensOut") FILTER (WHERE "status" = 'succeeded'), 0)::bigint AS "okCompletionTokens",
    COALESCE(SUM("cachedTokens") FILTER (WHERE "status" = 'succeeded'), 0)::bigint AS "okCachedInputTokens",
    COUNT(*) FILTER (
      WHERE "status" = 'succeeded'
        AND "tokensOut" <= $2
        AND "tokensIn" <= $3
    )::bigint AS "shortOutputCalls",
    COALESCE(SUM("tokensIn") FILTER (
      WHERE "status" = 'succeeded'
        AND "tokensOut" <= $2
        AND "tokensIn" <= $3
    ), 0)::bigint AS "shortOutputPromptTokens",
    COALESCE(SUM("tokensOut") FILTER (
      WHERE "status" = 'succeeded'
        AND "tokensOut" <= $2
        AND "tokensIn" <= $3
    ), 0)::bigint AS "shortOutputCompletionTokens",
    COUNT(*) FILTER (
      WHERE "status" = 'succeeded' AND "tokensIn" >= $4
    )::bigint AS "largePromptCalls",
    COALESCE(SUM("tokensIn") FILTER (
      WHERE "status" = 'succeeded' AND "tokensIn" >= $4
    ), 0)::bigint AS "largePromptTokens",
    COALESCE(SUM("cachedTokens") FILTER (
      WHERE "status" = 'succeeded' AND "tokensIn" >= $4
    ), 0)::bigint AS "largePromptCachedTokens",
    COALESCE(SUM("tokensIn") FILTER (WHERE "status" = 'failed'), 0)::bigint AS "failedPromptTokens",
    COALESCE(SUM("tokensOut") FILTER (WHERE "status" = 'failed'), 0)::bigint AS "failedCompletionTokens",
    COALESCE(
      SUM("tokensIn") FILTER (WHERE "status" = 'succeeded' AND COALESCE("fallbackHops", 0) > 0),
      0
    )::bigint AS "fallbackPromptTokens",
    COALESCE(
      SUM("tokensOut") FILTER (WHERE "status" = 'succeeded' AND COALESCE("fallbackHops", 0) > 0),
      0
    )::bigint AS "fallbackCompletionTokens"
  FROM "ai_usage_ledger"
  WHERE "createdAt" >= $1
  GROUP BY 1, 2
  ORDER BY COALESCE(SUM("tokensIn" + "tokensOut"), 0) DESC, COUNT(*) DESC
  LIMIT 200
`;

const SQL_LEDGER_AGG_LEGACY = `
  SELECT
    COALESCE(NULLIF(TRIM("providerId"), ''), '') AS "providerId",
    COALESCE(NULLIF(TRIM("model"), ''), 'unknown') AS "model",
    COUNT(*)::bigint AS "totalCalls",
    COUNT(*) FILTER (WHERE "status" = 'succeeded')::bigint AS "succeededCalls",
    COUNT(*) FILTER (WHERE "status" = 'failed')::bigint AS "failedCalls",
    0::bigint AS "retriedCalls",
    0::bigint AS "extraAttempts",
    0::bigint AS "fallbackCalls",
    0::bigint AS "totalFallbackHops",
    COUNT(*) FILTER (WHERE "status" = 'failed')::bigint AS "problematicCalls",
    COALESCE(SUM("tokensIn") FILTER (WHERE "status" = 'succeeded'), 0)::bigint AS "okPromptTokens",
    COALESCE(SUM("tokensOut") FILTER (WHERE "status" = 'succeeded'), 0)::bigint AS "okCompletionTokens",
    COALESCE(SUM("cachedTokens") FILTER (WHERE "status" = 'succeeded'), 0)::bigint AS "okCachedInputTokens",
    COUNT(*) FILTER (
      WHERE "status" = 'succeeded'
        AND "tokensOut" <= $2
        AND "tokensIn" <= $3
    )::bigint AS "shortOutputCalls",
    COALESCE(SUM("tokensIn") FILTER (
      WHERE "status" = 'succeeded'
        AND "tokensOut" <= $2
        AND "tokensIn" <= $3
    ), 0)::bigint AS "shortOutputPromptTokens",
    COALESCE(SUM("tokensOut") FILTER (
      WHERE "status" = 'succeeded'
        AND "tokensOut" <= $2
        AND "tokensIn" <= $3
    ), 0)::bigint AS "shortOutputCompletionTokens",
    COUNT(*) FILTER (
      WHERE "status" = 'succeeded' AND "tokensIn" >= $4
    )::bigint AS "largePromptCalls",
    COALESCE(SUM("tokensIn") FILTER (
      WHERE "status" = 'succeeded' AND "tokensIn" >= $4
    ), 0)::bigint AS "largePromptTokens",
    COALESCE(SUM("cachedTokens") FILTER (
      WHERE "status" = 'succeeded' AND "tokensIn" >= $4
    ), 0)::bigint AS "largePromptCachedTokens",
    COALESCE(SUM("tokensIn") FILTER (WHERE "status" = 'failed'), 0)::bigint AS "failedPromptTokens",
    COALESCE(SUM("tokensOut") FILTER (WHERE "status" = 'failed'), 0)::bigint AS "failedCompletionTokens",
    0::bigint AS "fallbackPromptTokens",
    0::bigint AS "fallbackCompletionTokens"
  FROM "ai_usage_ledger"
  WHERE "createdAt" >= $1
  GROUP BY 1, 2
  ORDER BY COALESCE(SUM("tokensIn" + "tokensOut"), 0) DESC, COUNT(*) DESC
  LIMIT 200
`;

type RawRow = Record<string, unknown>;

function isUndefinedColumnError(err: unknown): boolean {
  const candidate = err as
    { code?: unknown; driverError?: { code?: unknown } } | null | undefined;
  return (candidate?.code ?? candidate?.driverError?.code) === "42703";
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function mapPriceRow(row: RawRow): ModelPriceEntry {
  return {
    provider: readString(row.provider),
    model: readString(row.model),
    inputMicroUsdPer1k: toNonNegativeInt(row.inputMicroUsdPer1k),
    outputMicroUsdPer1k: toNonNegativeInt(row.outputMicroUsdPer1k),
    cacheReadMicroUsdPer1k: toOptionalNonNegativeInt(
      row.cacheReadMicroUsdPer1k,
    ),
    cacheWriteMicroUsdPer1k: toOptionalNonNegativeInt(
      row.cacheWriteMicroUsdPer1k,
    ),
  };
}

function mapGatewayAggregateRow(row: RawRow): GatewayModelAggregateRow {
  return {
    providerId: readString(row.providerId),
    model: readString(row.model) || "unknown",
    totalCalls: toNonNegativeInt(row.totalCalls),
    okCalls: toNonNegativeInt(row.okCalls),
    errorCalls: toNonNegativeInt(row.errorCalls),
    rateLimitedCalls: toNonNegativeInt(row.rateLimitedCalls),
    fallbackCalls: toNonNegativeInt(row.fallbackCalls),
    problematicCalls: toNonNegativeInt(row.problematicCalls),
    okPromptTokens: toNonNegativeInt(row.okPromptTokens),
    okCompletionTokens: toNonNegativeInt(row.okCompletionTokens),
    okCachedInputTokens: toNonNegativeInt(row.okCachedInputTokens),
    okReasoningTokens: toNonNegativeInt(row.okReasoningTokens),
    okCostMicroUsd: toNonNegativeInt(row.okCostMicroUsd),
    cacheSavingsMicroUsd: toNonNegativeInt(row.cacheSavingsMicroUsd),
    shortOutputCalls: toNonNegativeInt(row.shortOutputCalls),
    shortOutputPromptTokens: toNonNegativeInt(row.shortOutputPromptTokens),
    shortOutputCompletionTokens: toNonNegativeInt(
      row.shortOutputCompletionTokens,
    ),
    shortOutputCostMicroUsd: toNonNegativeInt(row.shortOutputCostMicroUsd),
    largePromptCalls: toNonNegativeInt(row.largePromptCalls),
    largePromptTokens: toNonNegativeInt(row.largePromptTokens),
    largePromptCachedTokens: toNonNegativeInt(row.largePromptCachedTokens),
    largePromptCostMicroUsd: toNonNegativeInt(row.largePromptCostMicroUsd),
    errorPromptTokens: toNonNegativeInt(row.errorPromptTokens),
    errorCompletionTokens: toNonNegativeInt(row.errorCompletionTokens),
    errorCostMicroUsd: toNonNegativeInt(row.errorCostMicroUsd),
    fallbackCostMicroUsd: toNonNegativeInt(row.fallbackCostMicroUsd),
  };
}

function mapLedgerAggregateRow(row: RawRow): LedgerModelAggregateRow {
  return {
    providerId: readString(row.providerId),
    model: readString(row.model) || "unknown",
    totalCalls: toNonNegativeInt(row.totalCalls),
    succeededCalls: toNonNegativeInt(row.succeededCalls),
    failedCalls: toNonNegativeInt(row.failedCalls),
    retriedCalls: toNonNegativeInt(row.retriedCalls),
    extraAttempts: toNonNegativeInt(row.extraAttempts),
    fallbackCalls: toNonNegativeInt(row.fallbackCalls),
    totalFallbackHops: toNonNegativeInt(row.totalFallbackHops),
    problematicCalls: toNonNegativeInt(row.problematicCalls),
    okPromptTokens: toNonNegativeInt(row.okPromptTokens),
    okCompletionTokens: toNonNegativeInt(row.okCompletionTokens),
    okCachedInputTokens: toNonNegativeInt(row.okCachedInputTokens),
    shortOutputCalls: toNonNegativeInt(row.shortOutputCalls),
    shortOutputPromptTokens: toNonNegativeInt(row.shortOutputPromptTokens),
    shortOutputCompletionTokens: toNonNegativeInt(
      row.shortOutputCompletionTokens,
    ),
    largePromptCalls: toNonNegativeInt(row.largePromptCalls),
    largePromptTokens: toNonNegativeInt(row.largePromptTokens),
    largePromptCachedTokens: toNonNegativeInt(row.largePromptCachedTokens),
    failedPromptTokens: toNonNegativeInt(row.failedPromptTokens),
    failedCompletionTokens: toNonNegativeInt(row.failedCompletionTokens),
    fallbackPromptTokens: toNonNegativeInt(row.fallbackPromptTokens),
    fallbackCompletionTokens: toNonNegativeInt(row.fallbackCompletionTokens),
  };
}

/**
 * INNOV-7：企业 AI 成本智能优化与省钱顾问服务（零迁移、纯只读聚合 SQL、fail-open）。
 *
 * 并发聚合 `model_prices`、`llm_gateway_call_logs` 与 `ai_usage_ledger`，
 * 识别模型降级（Right-Sizing）、Prompt Cache 机会与重试/回退损耗三类高 ROI 省钱机会。
 */
@Injectable()
export class CostOptimizerService {
  private readonly logger = new Logger(CostOptimizerService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async getRecommendations(
    days?: number,
    now: Date = new Date(),
  ): Promise<CostOptimizationReportDto> {
    const windowDays = clampWindowDays(days);
    const sinceDate = new Date(now.getTime() - windowDays * DAY_MS);

    const [pricesRes, gatewayRes, ledgerRes] = await Promise.allSettled([
      this.queryModelPrices(),
      this.queryGatewayAggregates(sinceDate),
      this.queryLedgerAggregates(sinceDate),
    ]);

    const degradedSections: string[] = [];

    const prices = this.unwrapSection(
      pricesRes,
      SECTION_MODEL_PRICES,
      degradedSections,
    );
    const gatewayRows = this.unwrapSection(
      gatewayRes,
      SECTION_GATEWAY_LOGS,
      degradedSections,
    );
    const ledgerRows = this.unwrapSection(
      ledgerRes,
      SECTION_USAGE_LEDGER,
      degradedSections,
    );

    return buildCostOptimizationReport({
      generatedAt: now.toISOString(),
      windowDays,
      prices,
      gatewayRows,
      ledgerRows,
      degradedSections,
    });
  }

  private unwrapSection<T>(
    result: PromiseSettledResult<T[]>,
    sectionName: string,
    degradedSections: string[],
  ): T[] {
    if (result.status === "fulfilled") {
      return result.value;
    }
    degradedSections.push(sectionName);
    const reason =
      result.reason instanceof Error
        ? result.reason.message
        : String(result.reason);
    this.logger.warn(
      `[cost-optimizer] section "${sectionName}" degraded (fail-open): ${reason}`,
    );
    return [];
  }

  private async queryModelPrices(): Promise<ModelPriceEntry[]> {
    try {
      const rows = (await this.dataSource.query(
        SQL_MODEL_PRICES_FULL,
      )) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapPriceRow) : [];
    } catch (err) {
      if (!isUndefinedColumnError(err)) throw err;
      const rows = (await this.dataSource.query(
        SQL_MODEL_PRICES_LEGACY,
      )) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapPriceRow) : [];
    }
  }

  private async queryGatewayAggregates(
    sinceDate: Date,
  ): Promise<GatewayModelAggregateRow[]> {
    try {
      const rows = (await this.dataSource.query(SQL_GATEWAY_AGG_FULL, [
        sinceDate,
        SHORT_OUTPUT_MAX_COMPLETION_TOKENS,
        SHORT_OUTPUT_MAX_PROMPT_TOKENS,
        SHORT_OUTPUT_MAX_REASONING_TOKENS,
        LARGE_PROMPT_MIN_TOKENS,
      ])) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapGatewayAggregateRow) : [];
    } catch (err) {
      if (!isUndefinedColumnError(err)) throw err;
      const rows = (await this.dataSource.query(SQL_GATEWAY_AGG_LEGACY, [
        sinceDate,
        SHORT_OUTPUT_MAX_COMPLETION_TOKENS,
        SHORT_OUTPUT_MAX_PROMPT_TOKENS,
        LARGE_PROMPT_MIN_TOKENS,
      ])) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapGatewayAggregateRow) : [];
    }
  }

  private async queryLedgerAggregates(
    sinceDate: Date,
  ): Promise<LedgerModelAggregateRow[]> {
    try {
      const rows = (await this.dataSource.query(SQL_LEDGER_AGG_FULL, [
        sinceDate,
        SHORT_OUTPUT_MAX_COMPLETION_TOKENS,
        SHORT_OUTPUT_MAX_PROMPT_TOKENS,
        LARGE_PROMPT_MIN_TOKENS,
      ])) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapLedgerAggregateRow) : [];
    } catch (err) {
      if (!isUndefinedColumnError(err)) throw err;
      const rows = (await this.dataSource.query(SQL_LEDGER_AGG_LEGACY, [
        sinceDate,
        SHORT_OUTPUT_MAX_COMPLETION_TOKENS,
        SHORT_OUTPUT_MAX_PROMPT_TOKENS,
        LARGE_PROMPT_MIN_TOKENS,
      ])) as RawRow[];
      return Array.isArray(rows) ? rows.map(mapLedgerAggregateRow) : [];
    }
  }
}
