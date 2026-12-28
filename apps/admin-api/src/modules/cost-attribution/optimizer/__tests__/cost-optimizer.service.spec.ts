import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { UserRole } from "../../../users/entities/user.entity";
import { CostOptimizerController } from "../cost-optimizer.controller";
import { CostOptimizerService } from "../cost-optimizer.service";
import { CostOptimizerQueryDto } from "../dto/cost-optimizer.dto";

interface MockDbOptions {
  priceRows?: Record<string, unknown>[];
  gatewayRows?: Record<string, unknown>[];
  ledgerRows?: Record<string, unknown>[];
  failSections?: ReadonlySet<string>;
  legacyColumnsOnly?: ReadonlySet<string>;
}

function makeMockDataSource(opts: MockDbOptions = {}) {
  const failSections = opts.failSections ?? new Set<string>();
  const legacyOnly = opts.legacyColumnsOnly ?? new Set<string>();

  const query = jest.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.includes('FROM "model_prices"')) {
      if (failSections.has("model_prices")) {
        throw new Error('relation "model_prices" does not exist');
      }
      if (
        legacyOnly.has("model_prices") &&
        sql.includes('"cacheReadMicroUsdPer1k"') &&
        !sql.includes('NULL AS "cacheReadMicroUsdPer1k"')
      ) {
        const err = new Error('column "cacheReadMicroUsdPer1k" does not exist');
        (err as { code?: string }).code = "42703";
        throw err;
      }
      return opts.priceRows ?? [];
    }

    if (sql.includes('FROM "llm_gateway_call_logs"')) {
      if (failSections.has("llm_gateway_call_logs")) {
        throw new Error('relation "llm_gateway_call_logs" does not exist');
      }
      if (
        legacyOnly.has("llm_gateway_call_logs") &&
        sql.includes('"cachedInputTokens"')
      ) {
        const err = new Error('column "cachedInputTokens" does not exist');
        (err as { code?: string }).code = "42703";
        throw err;
      }
      return opts.gatewayRows ?? [];
    }

    if (sql.includes('FROM "ai_usage_ledger"')) {
      if (failSections.has("ai_usage_ledger")) {
        throw new Error('relation "ai_usage_ledger" does not exist');
      }
      if (legacyOnly.has("ai_usage_ledger") && sql.includes('"attemptCount"')) {
        const err = new Error('column "attemptCount" does not exist');
        (err as { code?: string }).code = "42703";
        throw err;
      }
      return opts.ledgerRows ?? [];
    }

    return [];
  });

  return {
    dataSource: { query } as unknown as DataSource,
    query,
  };
}

describe("CostOptimizerService (INNOV-7)", () => {
  const fixedNow = new Date("2026-12-26T12:00:00.000Z");

  it("identifies all three high-ROI categories (right-sizing, prompt cache, retry waste) with exact savings math", async () => {
    const { dataSource, query } = makeMockDataSource({
      priceRows: [
        {
          provider: "openai",
          model: "gpt-4o",
          inputMicroUsdPer1k: "2500",
          outputMicroUsdPer1k: "10000",
          cacheReadMicroUsdPer1k: "1250",
          cacheWriteMicroUsdPer1k: null,
        },
        {
          provider: "openai",
          model: "gpt-4o-mini",
          inputMicroUsdPer1k: "150",
          outputMicroUsdPer1k: "600",
          cacheReadMicroUsdPer1k: "75",
          cacheWriteMicroUsdPer1k: null,
        },
        // Non-chat embedding model is even cheaper — must NEVER be recommended for chat right-sizing
        {
          provider: "openai",
          model: "text-embedding-3-small",
          inputMicroUsdPer1k: "20",
          outputMicroUsdPer1k: "20",
          cacheReadMicroUsdPer1k: null,
          cacheWriteMicroUsdPer1k: null,
        },
        {
          provider: "anthropic",
          model: "claude-3-5-sonnet",
          inputMicroUsdPer1k: "3000",
          outputMicroUsdPer1k: "15000",
          cacheReadMicroUsdPer1k: "300",
          cacheWriteMicroUsdPer1k: "3750",
        },
        {
          provider: "anthropic",
          model: "claude-3-5-haiku",
          inputMicroUsdPer1k: "800",
          outputMicroUsdPer1k: "4000",
          cacheReadMicroUsdPer1k: "80",
          cacheWriteMicroUsdPer1k: "1000",
        },
      ],
      gatewayRows: [
        // 1) High-frequency short-output traffic on expensive gpt-4o
        {
          providerId: "openai",
          model: "gpt-4o",
          totalCalls: "1000",
          okCalls: "990",
          errorCalls: "10",
          rateLimitedCalls: "0",
          fallbackCalls: "0",
          problematicCalls: "10",
          okPromptTokens: "1200000",
          okCompletionTokens: "150000",
          okCachedInputTokens: "0",
          okReasoningTokens: "0",
          okCostMicroUsd: "4500000",
          cacheSavingsMicroUsd: "0",
          shortOutputCalls: "850",
          shortOutputPromptTokens: "900000",
          shortOutputCompletionTokens: "110000",
          shortOutputCostMicroUsd: "3350000",
          largePromptCalls: "5",
          largePromptTokens: "12000",
          largePromptCachedTokens: "0",
          largePromptCostMicroUsd: "30000",
          errorPromptTokens: "0",
          errorCompletionTokens: "0",
          errorCostMicroUsd: "0",
          fallbackCostMicroUsd: "0",
        },
        // 2) Large-prompt workload on claude-3-5-sonnet with only 4% cache hit rate (< 15%)
        {
          providerId: "anthropic",
          model: "claude-3-5-sonnet",
          totalCalls: "120",
          okCalls: "120",
          errorCalls: "0",
          rateLimitedCalls: "0",
          fallbackCalls: "0",
          problematicCalls: "0",
          okPromptTokens: "10000000",
          okCompletionTokens: "400000",
          okCachedInputTokens: "400000",
          okReasoningTokens: "0",
          okCostMicroUsd: "34920000",
          cacheSavingsMicroUsd: "1080000",
          shortOutputCalls: "5",
          shortOutputPromptTokens: "5000",
          shortOutputCompletionTokens: "800",
          shortOutputCostMicroUsd: "27000",
          largePromptCalls: "110",
          largePromptTokens: "9800000",
          largePromptCachedTokens: "392000",
          largePromptCostMicroUsd: "28341600",
          errorPromptTokens: "0",
          errorCompletionTokens: "0",
          errorCostMicroUsd: "0",
          fallbackCostMicroUsd: "0",
        },
      ],
      ledgerRows: [
        // 3) High retry / failure / multi-hop fallback waste on openai/o3
        {
          providerId: "openai",
          model: "o3",
          totalCalls: "100",
          succeededCalls: "75",
          failedCalls: "25",
          retriedCalls: "35",
          extraAttempts: "60",
          fallbackCalls: "20",
          totalFallbackHops: "30",
          problematicCalls: "45",
          okPromptTokens: "300000",
          okCompletionTokens: "120000",
          okCachedInputTokens: "0",
          shortOutputCalls: "0",
          shortOutputPromptTokens: "0",
          shortOutputCompletionTokens: "0",
          largePromptCalls: "80",
          largePromptTokens: "300000",
          largePromptCachedTokens: "100000", // 33% hit rate -> no prompt_cache alert
          failedPromptTokens: "150000",
          failedCompletionTokens: "50000",
          fallbackPromptTokens: "80000",
          fallbackCompletionTokens: "30000",
        },
      ],
    });

    // Add o3 price via custom query fixture override? Better: add o3 into priceRows in a separate test or verify unpriced operational alert here.
    const service = new CostOptimizerService(dataSource);
    const report = await service.getRecommendations(30, fixedNow);

    expect(query).toHaveBeenCalledTimes(3);
    expect(report.generatedAt).toBe(fixedNow.toISOString());
    expect(report.windowDays).toBe(30);
    expect(report.analyzedCalls).toBe(1220);
    expect(report.degradedSections).toEqual([]);
    expect(report.totalSpendMicroUsd).toBe(39_420_000);
    expect(report.estimatedMonthlySavingsMicroUsd).toBeGreaterThan(0);
    expect(report.savingsPct).toBeGreaterThan(0);
    expect(report.savingsPct).toBeLessThanOrEqual(100);

    const rightSizing = report.recommendations.find(
      (r) => r.category === "model_right_sizing",
    );
    expect(rightSizing).toBeDefined();
    expect(rightSizing?.targetLabel).toBe("openai/gpt-4o");
    expect(rightSizing?.metrics.recommendedModel).toBe("gpt-4o-mini");
    expect(rightSizing?.metrics.candidateSource).toBe("catalog");
    // 900k * 150/1k + 110k * 600/1k = 135_000 + 66_000 = 201_000; 3_350_000 - 201_000 = 3_149_000
    expect(rightSizing?.estimatedMonthlySavingsMicroUsd).toBe(3_149_000);
    expect(rightSizing?.actionRoute).toBe("/settings?tab=ai");
    expect(rightSizing?.titleZh).toContain("gpt-4o-mini");
    expect(rightSizing?.titleEn).toContain("gpt-4o-mini");

    const promptCache = report.recommendations.find(
      (r) => r.category === "prompt_cache_opportunity",
    );
    expect(promptCache).toBeDefined();
    expect(promptCache?.targetLabel).toBe("anthropic/claude-3-5-sonnet");
    expect(promptCache?.metrics.pricingBasis).toBe("catalog_cache_rate");
    expect(promptCache?.metrics.cacheDiscountPct).toBe(90);
    expect(promptCache?.metrics.cacheHitPct).toBe(4);
    // 9_800_000 * (0.60 - 0.04) = 5_488_000 * (3000 - 300)/1000 = 14_817_600
    expect(promptCache?.estimatedMonthlySavingsMicroUsd).toBe(14_817_600);

    const retryWaste = report.recommendations.find(
      (r) => r.category === "retry_waste",
    );
    expect(retryWaste).toBeDefined();
    expect(retryWaste?.targetLabel).toBe("openai/o3");
    expect(retryWaste?.metrics.failureRatePct).toBe(25);
    expect(retryWaste?.metrics.extraAttempts).toBe(60);
    expect(retryWaste?.metrics.totalFallbackHops).toBe(30);
  });

  it("uses standard 75% cache discount when cacheReadMicroUsdPer1k is NULL, skips >= 15% hit rate, and scales savings for shorter windows", async () => {
    const { dataSource } = makeMockDataSource({
      priceRows: [
        {
          provider: "deepseek",
          model: "deepseek-chat",
          inputMicroUsdPer1k: "2000",
          outputMicroUsdPer1k: "4000",
          cacheReadMicroUsdPer1k: null,
          cacheWriteMicroUsdPer1k: null,
        },
        {
          provider: "openai",
          model: "gpt-4o",
          inputMicroUsdPer1k: "2500",
          outputMicroUsdPer1k: "10000",
          cacheReadMicroUsdPer1k: "1250",
          cacheWriteMicroUsdPer1k: null,
        },
      ],
      gatewayRows: [
        // Cache hit = 0% (< 15%), no cacheRead rate configured -> 75% standard discount
        {
          providerId: "deepseek",
          model: "deepseek-chat",
          totalCalls: "50",
          okCalls: "50",
          errorCalls: "0",
          rateLimitedCalls: "0",
          fallbackCalls: "0",
          problematicCalls: "0",
          okPromptTokens: "2000000",
          okCompletionTokens: "200000",
          okCachedInputTokens: "0",
          okReasoningTokens: "0",
          okCostMicroUsd: "4800000",
          cacheSavingsMicroUsd: "0",
          shortOutputCalls: "0",
          shortOutputPromptTokens: "0",
          shortOutputCompletionTokens: "0",
          shortOutputCostMicroUsd: "0",
          largePromptCalls: "50",
          largePromptTokens: "2000000",
          largePromptCachedTokens: "0",
          largePromptCostMicroUsd: "4800000",
          errorPromptTokens: "0",
          errorCompletionTokens: "0",
          errorCostMicroUsd: "0",
          fallbackCostMicroUsd: "0",
        },
        // Cache hit = 25% (>= 15%) -> must NOT trigger prompt_cache_opportunity
        {
          providerId: "openai",
          model: "gpt-4o",
          totalCalls: "50",
          okCalls: "50",
          errorCalls: "0",
          rateLimitedCalls: "0",
          fallbackCalls: "0",
          problematicCalls: "0",
          okPromptTokens: "2000000",
          okCompletionTokens: "200000",
          okCachedInputTokens: "500000",
          okReasoningTokens: "0",
          okCostMicroUsd: "6375000",
          cacheSavingsMicroUsd: "625000",
          shortOutputCalls: "0",
          shortOutputPromptTokens: "0",
          shortOutputCompletionTokens: "0",
          shortOutputCostMicroUsd: "0",
          largePromptCalls: "50",
          largePromptTokens: "2000000",
          largePromptCachedTokens: "500000",
          largePromptCostMicroUsd: "6375000",
          errorPromptTokens: "0",
          errorCompletionTokens: "0",
          errorCostMicroUsd: "0",
          fallbackCostMicroUsd: "0",
        },
      ],
      ledgerRows: [
        // Priced retry waste in 15-day window -> scaled x2 for 30-day monthly run rate
        {
          providerId: "openai",
          model: "gpt-4o",
          totalCalls: "40",
          succeededCalls: "30",
          failedCalls: "10",
          retriedCalls: "12",
          extraAttempts: "20",
          fallbackCalls: "5",
          totalFallbackHops: "8",
          problematicCalls: "18",
          okPromptTokens: "600000",
          okCompletionTokens: "120000",
          okCachedInputTokens: "0",
          shortOutputCalls: "0",
          shortOutputPromptTokens: "0",
          shortOutputCompletionTokens: "0",
          largePromptCalls: "0",
          largePromptTokens: "0",
          largePromptCachedTokens: "0",
          failedPromptTokens: "400000",
          failedCompletionTokens: "100000",
          fallbackPromptTokens: "100000",
          fallbackCompletionTokens: "20000",
        },
      ],
    });

    const service = new CostOptimizerService(dataSource);
    const report = await service.getRecommendations(15, fixedNow);

    expect(report.windowDays).toBe(15);

    const cacheRecs = report.recommendations.filter(
      (r) => r.category === "prompt_cache_opportunity",
    );
    expect(cacheRecs).toHaveLength(1);
    expect(cacheRecs[0].targetLabel).toBe("deepseek/deepseek-chat");
    expect(cacheRecs[0].metrics.pricingBasis).toBe("standard_75pct_discount");
    expect(cacheRecs[0].metrics.cacheDiscountPct).toBe(75);
    // 15d window: 2_000_000 * 0.60 * (2000 * 0.75) / 1000 = 1_800_000 -> 30d monthly = 3_600_000
    expect(cacheRecs[0].estimatedMonthlySavingsMicroUsd).toBe(3_600_000);

    const retryRec = report.recommendations.find(
      (r) => r.category === "retry_waste",
    );
    expect(retryRec).toBeDefined();
    expect(retryRec?.targetLabel).toBe("openai/gpt-4o");
    expect(retryRec?.estimatedMonthlySavingsMicroUsd).toBeGreaterThan(
      2_000_000,
    );
  });

  it("degrades fail-open via Promise.allSettled when one or all tables fail and retries legacy SQL on PG 42703", async () => {
    const { dataSource } = makeMockDataSource({
      failSections: new Set(["ai_usage_ledger"]),
      legacyColumnsOnly: new Set(["model_prices", "llm_gateway_call_logs"]),
      priceRows: [
        {
          provider: "openai",
          model: "gpt-4o",
          inputMicroUsdPer1k: "2500",
          outputMicroUsdPer1k: "10000",
          cacheReadMicroUsdPer1k: null,
          cacheWriteMicroUsdPer1k: null,
        },
        {
          provider: "openai",
          model: "gpt-4o-mini",
          inputMicroUsdPer1k: "150",
          outputMicroUsdPer1k: "600",
          cacheReadMicroUsdPer1k: null,
          cacheWriteMicroUsdPer1k: null,
        },
      ],
      gatewayRows: [
        {
          providerId: "",
          model: "gpt-4o",
          totalCalls: "100",
          okCalls: "100",
          errorCalls: "0",
          rateLimitedCalls: "0",
          fallbackCalls: "0",
          problematicCalls: "0",
          okPromptTokens: "120000",
          okCompletionTokens: "15000",
          okCachedInputTokens: "0",
          okReasoningTokens: "0",
          okCostMicroUsd: "450000",
          cacheSavingsMicroUsd: "0",
          shortOutputCalls: "90",
          shortOutputPromptTokens: "100000",
          shortOutputCompletionTokens: "12000",
          shortOutputCostMicroUsd: "370000",
          largePromptCalls: "0",
          largePromptTokens: "0",
          largePromptCachedTokens: "0",
          largePromptCostMicroUsd: "0",
          errorPromptTokens: "0",
          errorCompletionTokens: "0",
          errorCostMicroUsd: "0",
          fallbackCostMicroUsd: "0",
        },
      ],
    });

    const service = new CostOptimizerService(dataSource);
    const report = await service.getRecommendations(30, fixedNow);

    expect(report.degradedSections).toEqual(["ai_usage_ledger"]);
    expect(report.analyzedCalls).toBe(100);
    expect(report.recommendations).toHaveLength(1);
    expect(report.recommendations[0].category).toBe("model_right_sizing");
    expect(report.recommendations[0].metrics.recommendedModel).toBe(
      "gpt-4o-mini",
    );

    // Total outage case still fails open cleanly
    const { dataSource: allDownDs } = makeMockDataSource({
      failSections: new Set([
        "model_prices",
        "llm_gateway_call_logs",
        "ai_usage_ledger",
      ]),
    });
    const downReport = await new CostOptimizerService(
      allDownDs,
    ).getRecommendations(undefined, fixedNow);
    expect(downReport.analyzedCalls).toBe(0);
    expect(downReport.totalSpendMicroUsd).toBe(0);
    expect(downReport.estimatedMonthlySavingsMicroUsd).toBe(0);
    expect(downReport.savingsPct).toBe(0);
    expect(downReport.recommendations).toEqual([]);
    expect(downReport.degradedSections).toEqual([
      "model_prices",
      "llm_gateway_call_logs",
      "ai_usage_ledger",
    ]);
  });

  it("enforces ADMIN @Roles metadata on CostOptimizerController and validates days in 1..90", async () => {
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      CostOptimizerController.prototype.getRecommendations,
    ) as UserRole[] | undefined;
    expect(roles).toEqual([UserRole.ADMIN]);

    const validDto = plainToInstance(CostOptimizerQueryDto, { days: "30" });
    expect(await validate(validDto)).toHaveLength(0);
    expect(validDto.days).toBe(30);

    const tooSmall = plainToInstance(CostOptimizerQueryDto, { days: "0" });
    expect((await validate(tooSmall)).length).toBeGreaterThan(0);

    const tooLarge = plainToInstance(CostOptimizerQueryDto, { days: "91" });
    expect((await validate(tooLarge)).length).toBeGreaterThan(0);
  });
});
