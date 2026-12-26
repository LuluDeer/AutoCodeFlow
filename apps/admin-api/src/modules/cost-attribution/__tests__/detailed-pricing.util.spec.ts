import { AddCacheAndTieredPricing1790000000408 } from "../../../migrations/1790000000408-AddCacheAndTieredPricing";
import {
  calcCacheHitRate,
  calculateDetailedCostMicroUsd,
  selectTieredPriceRates,
  validateTieredPricingInput,
} from "../detailed-pricing.util";
import {
  computeCallCostMicroUsd,
  loadModelPriceRows,
  lookupModelPrice,
} from "../cost-attribution.pricing";
import { CostAttributionService } from "../cost-attribution.service";

describe("W47-2 detailed-pricing.util（Prompt Cache 与长上下文阶梯定价）", () => {
  const TIERED_CACHE_PRICE = {
    inputMicroUsdPer1k: 3_000,
    outputMicroUsdPer1k: 15_000,
    cacheReadMicroUsdPer1k: 300,
    cacheWriteMicroUsdPer1k: 3_750,
    tieredPricing: [
      // 刻意乱序传入，验证选档不依赖输入顺序
      {
        minInputTokens: 200_000,
        inputMicroUsdPer1k: 10_000,
        outputMicroUsdPer1k: 30_000,
        cacheReadMicroUsdPer1k: 1_000,
        cacheWriteMicroUsdPer1k: 12_500,
      },
      {
        minInputTokens: 128_000,
        inputMicroUsdPer1k: 6_000,
        outputMicroUsdPer1k: 22_500,
        cacheReadMicroUsdPer1k: 600,
        cacheWriteMicroUsdPer1k: 7_500,
      },
    ],
  };

  it("selectTieredPriceRates：按总输入 token 匹配最高满足档位，未命中回落基础价", () => {
    const base = selectTieredPriceRates(127_999, TIERED_CACHE_PRICE);
    expect(base.appliedTierMinTokens).toBeNull();
    expect(base.effectiveRates.inputMicroUsdPer1k).toBe(3_000n);
    expect(base.effectiveRates.outputMicroUsdPer1k).toBe(15_000n);
    expect(base.effectiveRates.cacheReadMicroUsdPer1k).toBe(300n);
    expect(base.effectiveRates.cacheWriteMicroUsdPer1k).toBe(3_750n);

    const tier128k = selectTieredPriceRates(128_000, TIERED_CACHE_PRICE);
    expect(tier128k.appliedTierMinTokens).toBe(128_000);
    expect(tier128k.effectiveRates.inputMicroUsdPer1k).toBe(6_000n);
    expect(tier128k.effectiveRates.outputMicroUsdPer1k).toBe(22_500n);
    expect(tier128k.effectiveRates.cacheReadMicroUsdPer1k).toBe(600n);
    expect(tier128k.effectiveRates.cacheWriteMicroUsdPer1k).toBe(7_500n);

    const tier200k = selectTieredPriceRates(250_000, TIERED_CACHE_PRICE);
    expect(tier200k.appliedTierMinTokens).toBe(200_000);
    expect(tier200k.effectiveRates.inputMicroUsdPer1k).toBe(10_000n);
    expect(tier200k.effectiveRates.outputMicroUsdPer1k).toBe(30_000n);
    expect(tier200k.effectiveRates.cacheReadMicroUsdPer1k).toBe(1_000n);
  });

  it("未配置 cacheReadMicroUsdPer1k 时回落 inputMicroUsdPer1k，cacheSavingsMicroUsd = 0n（零破坏存量单价）", () => {
    const legacyPrice = {
      inputMicroUsdPer1k: 1_500,
      outputMicroUsdPer1k: 4_500,
    };
    // 即使携带 cachedInputTokens，单次合算进位与旧口径逐比特一致
    const res = calculateDetailedCostMicroUsd(
      { promptTokens: 2, completionTokens: 1, cachedInputTokens: 1 },
      legacyPrice,
    );
    expect(res.effectiveRates.hasExplicitCacheReadRate).toBe(false);
    expect(res.effectiveRates.cacheReadMicroUsdPer1k).toBe(1_500n);
    expect(res.costMicroUsd).toBe(3n + 5n);
    expect(res.cacheSavingsMicroUsd).toBe(0n);
    expect(res.appliedTierMinTokens).toBeNull();
  });

  it("80% Prompt Cache 命中 + 缓存写溢价 + reasoningTokens 不重复计费", () => {
    // 100k 输入（80k 缓存读 + 5k 缓存写 + 15k 非缓存），2k 输出（含 1.2k reasoningTokens）
    const res = calculateDetailedCostMicroUsd(
      {
        promptTokens: 100_000,
        completionTokens: 2_000,
        cachedInputTokens: 80_000,
        cacheWriteTokens: 5_000,
        reasoningTokens: 1_200,
      },
      TIERED_CACHE_PRICE,
    );
    // 输入：15k*3000/1k (=45_000) + 80k*300/1k (=24_000) + 5k*3750/1k (=18_750) = 87_750
    // 无缓存输入基准：100k*3000/1k = 300_000 -> 净节省 300_000 - 87_750 = 212_250
    // 输出：2k*15000/1k = 30_000（reasoningTokens 不叠加）
    expect(res.appliedTierMinTokens).toBeNull();
    expect(res.costMicroUsd).toBe(87_750n + 30_000n);
    expect(res.cacheSavingsMicroUsd).toBe(212_250n);

    // 纯缓存写溢价场景：实际输入高于无缓存基准，cacheSavingsMicroUsd 钳位为 0n
    const writeOnly = calculateDetailedCostMicroUsd(
      {
        promptTokens: 10_000,
        completionTokens: 0,
        cacheWriteTokens: 10_000,
      },
      TIERED_CACHE_PRICE,
    );
    expect(writeOnly.costMicroUsd).toBe(37_500n);
    expect(writeOnly.cacheSavingsMicroUsd).toBe(0n);
  });

  it(">128k 长上下文叠加 75% Prompt Cache 命中按阶梯单价精确计费", () => {
    // 160k 输入（120k 缓存命中 + 40k 非缓存）+ 4k 输出 -> 命中 128k 档位（6000 / 22500 / 600）
    const res = calculateDetailedCostMicroUsd(
      {
        promptTokens: 160_000,
        completionTokens: 4_000,
        cachedInputTokens: 120_000,
      },
      TIERED_CACHE_PRICE,
    );
    // 40k*6000/1k (=240_000) + 120k*600/1k (=72_000) = 312_000；基准 160k*6000/1k = 960_000 -> 节省 648_000
    // 输出 4k*22500/1k = 90_000
    expect(res.appliedTierMinTokens).toBe(128_000);
    expect(res.costMicroUsd).toBe(312_000n + 90_000n);
    expect(res.cacheSavingsMicroUsd).toBe(648_000n);
  });

  it("BigInt 大数精度无浮点丢失，且异常 cached+write > prompt 时 uncached 钳位为 0", () => {
    const huge = calculateDetailedCostMicroUsd(
      { promptTokens: 1_000, completionTokens: 0, cachedInputTokens: 0 },
      {
        inputMicroUsdPer1k: 9_200_000_000_000_000_000n,
        outputMicroUsdPer1k: 0n,
      },
    );
    expect(huge.costMicroUsd).toBe(9_200_000_000_000_000_000n);

    const overflowCache = calculateDetailedCostMicroUsd(
      {
        promptTokens: 1_000,
        completionTokens: 0,
        cachedInputTokens: 800,
        cacheWriteTokens: 500,
      },
      {
        inputMicroUsdPer1k: 3_000,
        outputMicroUsdPer1k: 15_000,
        cacheReadMicroUsdPer1k: 300,
        cacheWriteMicroUsdPer1k: 3_750,
      },
    );
    // uncached = 0 -> 800*300/1k (=240) + 500*3750/1k (=1875) = 2115
    expect(overflowCache.costMicroUsd).toBe(2_115n);
  });

  it("validateTieredPricingInput 校验重复阈值与非法单价并按阈值升序归一", () => {
    expect(
      validateTieredPricingInput([
        {
          minInputTokens: 128_000,
          inputMicroUsdPer1k: 6_000,
          outputMicroUsdPer1k: 20_000,
        },
        {
          minInputTokens: 128_000,
          inputMicroUsdPer1k: 7_000,
          outputMicroUsdPer1k: 22_000,
        },
      ]),
    ).toMatchObject({ ok: false });

    const valid = validateTieredPricingInput([
      {
        minInputTokens: 200_000,
        inputMicroUsdPer1k: 10_000,
        outputMicroUsdPer1k: 30_000,
      },
      {
        minInputTokens: 128_000,
        inputMicroUsdPer1k: 6_000,
        outputMicroUsdPer1k: 22_500,
        cacheReadMicroUsdPer1k: 600,
      },
    ]);
    expect(valid).toEqual({
      ok: true,
      value: [
        {
          minInputTokens: 128_000,
          inputMicroUsdPer1k: 6_000,
          outputMicroUsdPer1k: 22_500,
          cacheReadMicroUsdPer1k: 600,
        },
        {
          minInputTokens: 200_000,
          inputMicroUsdPer1k: 10_000,
          outputMicroUsdPer1k: 30_000,
        },
      ],
    });
  });

  it("loadModelPriceRows 解析缓存与阶梯列并通过 CostAttributionService 透出缓存命中率与节省金额（含多项目等分守恒）", async () => {
    const book = loadModelPriceRows([
      {
        provider: "anthropic",
        model: "claude-sonnet",
        inputMicroUsdPer1k: "3000",
        outputMicroUsdPer1k: "15000",
        cacheReadMicroUsdPer1k: "300",
        cacheWriteMicroUsdPer1k: "3750",
        tieredPricing: JSON.stringify([
          {
            minInputTokens: 128_000,
            inputMicroUsdPer1k: 6_000,
            outputMicroUsdPer1k: 22_500,
            cacheReadMicroUsdPer1k: 600,
          },
        ]),
        effectiveFrom: "2026-12-01T00:00:00Z",
      },
    ]);
    const price = lookupModelPrice(book, "anthropic/claude-sonnet");
    expect(price?.cacheReadMicroUsdPer1k).toBe(300n);
    expect(price?.tieredPricing).toHaveLength(1);
    expect(
      computeCallCostMicroUsd(10_000, 1_000, price, {
        cachedInputTokens: 8_000,
      }),
    ).toBe(23_400n);

    const ds = {
      query: jest.fn(async (sql: string): Promise<unknown> => {
        if (sql.includes('FROM "llm_gateway_call_logs"')) {
          return [
            {
              apiKeyId: 1,
              modelResolved: "anthropic/claude-sonnet",
              promptTokens: 100_000,
              completionTokens: 2_000,
              cachedInputTokens: 80_000,
              cacheWriteTokens: 0,
              reasoningTokens: 500,
              createdAt: "2026-12-15T10:00:00Z",
            },
          ];
        }
        if (sql.includes('FROM "api_keys"')) return [{ id: 1, userId: 7 }];
        if (sql.includes('FROM "users"'))
          return [{ id: 7, username: "alice", department: "AI平台" }];
        if (sql.includes('FROM "projects"'))
          return [
            { id: "p-1", name: "Atlas" },
            { id: "p-2", name: "Beacon" },
          ];
        if (sql.includes('FROM "project_members"'))
          return [
            { projectId: "p-1", userId: 7 },
            { projectId: "p-2", userId: 7 },
          ];
        if (sql.includes('FROM "model_prices"')) {
          return [
            {
              provider: "anthropic",
              model: "claude-sonnet",
              inputMicroUsdPer1k: 3_000,
              outputMicroUsdPer1k: 15_000,
              cacheReadMicroUsdPer1k: 300,
              cacheWriteMicroUsdPer1k: 3_750,
              effectiveFrom: "2026-12-01T00:00:00Z",
            },
          ];
        }
        return [];
      }),
    } as unknown as import("typeorm").DataSource;

    const svc = new CostAttributionService(ds);
    const res = await svc.aggregate({ groupBy: "project" });
    // 20k*3000/1k (=60_000) + 80k*300/1k (=24_000) + 2k*15000/1k (=30_000) = 114_000
    // cacheSavings = 300_000 - 84_000 = 216_000；两个项目严格等分 57_000 / 108_000 / 40_000 cachedTokens
    expect(res.summary).toEqual({
      totalCostMicroUsd: "114000",
      totalCalls: 1,
      unpricedCalls: 0,
      unpricedCoverage: 0,
      amountIsLowerBound: false,
      cachedInputTokens: 80_000,
      cacheHitRate: 0.8,
      cacheSavingsMicroUsd: "216000",
    });
    expect(res.items).toHaveLength(2);
    for (const item of res.items) {
      expect(item.costMicroUsd).toBe("57000");
      expect(item.cachedInputTokens).toBe(40_000);
      expect(item.cacheHitRate).toBe(0.8);
      expect(item.cacheSavingsMicroUsd).toBe("108000");
    }
    expect(calcCacheHitRate(80_000, 100_000)).toBe(0.8);
  });

  it("迁移 AddCacheAndTieredPricing1790000000408 up/down 幂等且列名 camelCase 一致", async () => {
    const queries: string[] = [];
    const runner = {
      query: jest.fn(async (sql: string) => {
        queries.push(sql);
      }),
    } as unknown as import("typeorm").QueryRunner;

    const migration = new AddCacheAndTieredPricing1790000000408();
    expect(migration.name).toBe("AddCacheAndTieredPricing1790000000408");

    await migration.up(runner);
    const upSql = queries.join("\n");
    expect(upSql).toContain(
      'ADD COLUMN IF NOT EXISTS "cacheReadMicroUsdPer1k"',
    );
    expect(upSql).toContain(
      'ADD COLUMN IF NOT EXISTS "cacheWriteMicroUsdPer1k"',
    );
    expect(upSql).toContain('ADD COLUMN IF NOT EXISTS "tieredPricing"');
    expect(upSql).toContain('ADD COLUMN IF NOT EXISTS "cachedInputTokens"');
    expect(upSql).toContain('ADD COLUMN IF NOT EXISTS "cacheWriteTokens"');
    expect(upSql).toContain('ADD COLUMN IF NOT EXISTS "reasoningTokens"');
    expect(upSql).toContain('ADD COLUMN IF NOT EXISTS "cacheSavingsMicroUsd"');

    queries.length = 0;
    await migration.down(runner);
    const downSql = queries.join("\n");
    expect(downSql).toContain('DROP COLUMN IF EXISTS "cacheSavingsMicroUsd"');
    expect(downSql).toContain('DROP COLUMN IF EXISTS "reasoningTokens"');
    expect(downSql).toContain('DROP COLUMN IF EXISTS "cacheWriteTokens"');
    expect(downSql).toContain('DROP COLUMN IF EXISTS "cachedInputTokens"');
    expect(downSql).toContain('DROP COLUMN IF EXISTS "tieredPricing"');
    expect(downSql).toContain(
      'DROP COLUMN IF EXISTS "cacheWriteMicroUsdPer1k"',
    );
    expect(downSql).toContain('DROP COLUMN IF EXISTS "cacheReadMicroUsdPer1k"');
  });
});
