import { Logger } from "@nestjs/common";
import {
  LlmGatewayBudgetService,
  budgetWindowStart,
} from "../llm-gateway-budget.service";
import type { MultimodalMessage } from "../../ai/ai.service";
import { LlmGatewayPolicyService } from "../llm-gateway-policy.service";
import { LlmGatewayError } from "../llm-gateway.errors";
import type { ModelPrice } from "../entities/model-price.entity";
import type { LlmGatewayKeyPolicy } from "../entities/llm-gateway-key-policy.entity";

function makeBudgetService(overrides?: {
  price?: Partial<ModelPrice> | null;
  spendMicroUsd?: string | number;
  policy?: Partial<LlmGatewayKeyPolicy> | null;
}) {
  const savedPrices: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  const logQueries: Array<{ sql: string; params: unknown[] }> = [];

  let priceRow =
    overrides?.price !== null
      ? {
          id: "pr-1",
          provider: "openai",
          model: "gpt-test",
          inputMicroUsdPer1k: 3000,
          outputMicroUsdPer1k: 15000,
          effectiveFrom: new Date("2026-12-01T00:00:00.000Z"),
          ...overrides?.price,
        }
      : null;

  const priceRepo = {
    async findOne() {
      return priceRow;
    },
    async findOneByOrFail({ id }: { id: string }) {
      return { ...priceRow, id };
    },
    create(data: Record<string, unknown>) {
      return data;
    },
    async save(row: Record<string, unknown>) {
      savedPrices.push(row);
      return {
        id: "pr-new",
        effectiveFrom: new Date("2026-12-01T00:00:00.000Z"),
        ...row,
      };
    },
    async update(_criteria: unknown, patch: Record<string, unknown>) {
      if (priceRow) priceRow = { ...priceRow, ...patch };
    },
    async find() {
      return priceRow ? [priceRow] : [];
    },
  };

  const policyRow = overrides?.policy
    ? {
        id: "p-1",
        apiKeyId: 7,
        spendCapPeriod: "day",
        spendCapMicroUsd: 100,
        ...overrides.policy,
      }
    : null;

  const policyRepo = {
    async findOneBy() {
      return policyRow;
    },
    async find() {
      return policyRow ? [policyRow] : [];
    },
  };

  const logRepo = {
    async query(sql: string, params: unknown[]) {
      logQueries.push({ sql, params });
      return [
        { spendMicroUsd: String(overrides?.spendMicroUsd ?? 0), callCount: 1 },
      ];
    },
  };

  const apiKeyRepo = {
    async find() {
      return [{ id: 7, name: "svc", keyPrefix: "acf_test" }];
    },
  };

  const audit = {
    async log(payload: Record<string, unknown>) {
      audits.push(payload);
    },
  };

  const service = new LlmGatewayBudgetService(
    priceRepo as never,
    policyRepo as never,
    logRepo as never,
    apiKeyRepo as never,
    undefined,
    audit as never,
  );

  return { service, audits, logQueries, savedPrices };
}

/**
 * 预授权闸夹具：prompt "abcd" = 4 字符 ⇒ `estimateInputTokens` 取 ceil(4/4) = 1 token；
 * 与默认单价（输入 3000 / 输出 15000 微美元 per 1k）组合，`maxTokens: 1` 得
 * 3 + 15 = 18 微美元上界，便于把边界算术钉死。
 */
const TINY_PROMPT: MultimodalMessage[] = [{ role: "user", content: "abcd" }];

function gateRequest(maxTokens?: number | null) {
  return { model: "openai/gpt-test", maxTokens, messages: TINY_PROMPT };
}

describe("LlmGatewayBudgetService 花费上限 / 预算熔断冒烟", () => {
  it("无价格返回零成本与 null 版本；有价格用 BigInt 整数向上取整", async () => {
    const empty = makeBudgetService({ price: null });
    await expect(
      empty.service.estimateCostMicroUsd("gpt-test", 100, 100),
    ).resolves.toEqual({ costMicroUsd: 0, pricingVersion: null });

    const priced = makeBudgetService({});
    // input: ceil(1001 * 3000 / 1000) = 3003；output: ceil(1 * 15000 / 1000) = 15
    const r = await priced.service.estimateCostMicroUsd(
      "openai/gpt-test",
      1001,
      1,
    );
    expect(r.costMicroUsd).toBe(3018);
    expect(r.pricingVersion).toBe("2026-12-01T00:00:00.000Z");
  });

  it("UTC+8 日界 / 月界窗口起点与 minuteBucketKey 同口径", () => {
    // 2026-12-25 00:30 UTC+8 = 2026-12-24 16:30 UTC
    const now = new Date("2026-12-24T16:30:00.000Z");
    expect(budgetWindowStart("day", now)?.toISOString()).toBe(
      "2026-12-24T16:00:00.000Z",
    );
    expect(budgetWindowStart("total", now)).toBeNull();
    expect(budgetWindowStart("month", now)?.toISOString()).toBe(
      "2026-11-30T16:00:00.000Z",
    );
  });

  it("cap 为 NULL / 缺周期放行且不查汇总；账本到顶时拒绝 429 并写审计（detail 不含正文）", async () => {
    const gate = gateRequest(1);
    const noCap = makeBudgetService({
      policy: { spendCapPeriod: null, spendCapMicroUsd: null },
    });
    await expect(
      noCap.service.checkCap(7, undefined, gate),
    ).resolves.toMatchObject({
      preauthorized: false,
      estimateMicroUsd: 0,
      windowStart: null,
    });
    expect(noCap.logQueries).toHaveLength(0);

    const over = makeBudgetService({
      spendMicroUsd: 100,
      policy: { spendCapMicroUsd: 100 },
    });
    await expect(
      over.service.checkCap(7, undefined, gate),
    ).rejects.toBeInstanceOf(LlmGatewayError);
    await over.service.checkCap(7, undefined, gate).catch((err: unknown) => {
      const e = err as LlmGatewayError;
      expect(e.errorCode).toBe("LLM_BUDGET_EXCEEDED");
      expect(e.getStatus()).toBe(429);
      expect(e.openai.code).toBe("budget_exceeded");
      expect(e.params).toMatchObject({ reason: "ledger_exhausted" });
    });
    const budgetAudit = over.audits.find(
      (a) => a.action === "llm_gateway.budget_exceeded",
    );
    expect(budgetAudit).toBeDefined();
    expect(Object.keys(budgetAudit?.detail as object).sort()).toEqual([
      "apiKeyId",
      "callerRef",
      "capMicroUsd",
      "estimateMicroUsd",
      "period",
      "reason",
      "spendMicroUsd",
    ]);
  });

  it("非法单价拒绝 INVALID_PRICE；合法单价写入并留 llm_gateway.price_upsert 审计", async () => {
    const { service, audits } = makeBudgetService({});
    await expect(
      service.upsertPrice({
        provider: "openai",
        model: "gpt-test",
        inputMicroUsdPer1k: -1,
        outputMicroUsdPer1k: 10,
      }),
    ).rejects.toMatchObject({ errorCode: "LLM_BUDGET_INVALID_PRICE" });

    const saved = await service.upsertPrice({
      provider: "openai",
      model: "gpt-test",
      inputMicroUsdPer1k: 2000,
      outputMicroUsdPer1k: 8000,
    });
    expect(saved.inputMicroUsdPer1k).toBe(2000);
    expect(audits.some((a) => a.action === "llm_gateway.price_upsert")).toBe(
      true,
    );
  });

  it("PolicyService.recordLog 写入 costMicroUsd 与 pricingVersion（缺省回落 0/null）", async () => {
    const inserts: Array<Record<string, unknown>> = [];
    const logRepo = {
      async insert(entry: Record<string, unknown>) {
        inserts.push(entry);
      },
    };
    const policyService = new LlmGatewayPolicyService(
      {} as never,
      logRepo as never,
      {} as never,
      {} as never,
    );
    await policyService.recordLog({
      apiKeyId: 7,
      modelRequested: "gpt-test",
      modelResolved: "gpt-test",
      status: "ok",
      promptTokens: 10,
      completionTokens: 5,
      latencyMs: 20,
      errorCode: null,
      costMicroUsd: 42,
      pricingVersion: "2026-12-01T00:00:00.000Z",
    });
    await policyService.recordLog({
      apiKeyId: 7,
      modelRequested: "gpt-test",
      modelResolved: null,
      status: "rate_limited",
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: 3,
      errorCode: "LLM_BUDGET_EXCEEDED",
    });
    expect(inserts[0]).toMatchObject({
      costMicroUsd: 42,
      pricingVersion: "2026-12-01T00:00:00.000Z",
    });
    expect(inserts[1]).toMatchObject({
      costMicroUsd: 0,
      pricingVersion: null,
    });
  });
});

describe("LlmGatewayBudgetService 预授权闸（X-14）：金额边界", () => {
  it("spend 恰等 cap ⇒ 拒（账本已到顶，旧口径不放松）", async () => {
    const svc = makeBudgetService({
      spendMicroUsd: 100,
      policy: { spendCapMicroUsd: 100 },
    });
    await expect(
      svc.service.checkCap(7, undefined, gateRequest(1)),
    ).rejects.toMatchObject({
      errorCode: "LLM_BUDGET_EXCEEDED",
      params: { reason: "ledger_exhausted", spendMicroUsd: 100 },
    });
  });

  it("spend + est 恰好等于 cap ⇒ 放行（上界刚好装下）", async () => {
    const svc = makeBudgetService({
      spendMicroUsd: 82,
      policy: { spendCapMicroUsd: 100 },
    });
    const result = await svc.service.checkCap(7, undefined, gateRequest(1));
    expect(result.preauthorized).toBe(true);
    expect(result.estimateMicroUsd).toBe(18);
    expect(result.callerRef).toBe("openai/gpt-test");
    expect(result.pricingMissing).toBe(false);
    expect(result.windowStart).toEqual(expect.any(String));
  });

  it("spend + est 刚越界 1 微美元 ⇒ 拒，审计与错误参数都带上界（挡正在发生的那一笔）", async () => {
    const svc = makeBudgetService({
      spendMicroUsd: 83,
      policy: { spendCapMicroUsd: 100 },
    });
    await expect(
      svc.service.checkCap(7, undefined, gateRequest(1)),
    ).rejects.toMatchObject({
      errorCode: "LLM_BUDGET_EXCEEDED",
      params: {
        period: "day",
        capMicroUsd: 100,
        spendMicroUsd: 83,
        estimateMicroUsd: 18,
        reason: "projected_over_cap",
      },
    });
    const audit = svc.audits.find(
      (a) => a.action === "llm_gateway.budget_exceeded",
    );
    expect(audit?.detail).toMatchObject({
      estimateMicroUsd: 18,
      callerRef: "openai/gpt-test",
      reason: "projected_over_cap",
    });
  });

  it("单价配成 0（合法零价）⇒ est=0 且不算缺价，也不放宽账本口径", async () => {
    const zeroPrice = { inputMicroUsdPer1k: 0, outputMicroUsdPer1k: 0 };

    const roomy = makeBudgetService({
      price: zeroPrice,
      spendMicroUsd: 99,
      policy: { spendCapMicroUsd: 100 },
    });
    const ok = await roomy.service.checkCap(7, undefined, gateRequest(1));
    expect(ok.estimateMicroUsd).toBe(0);
    expect(ok.pricingMissing).toBe(false);

    const tight = makeBudgetService({
      price: zeroPrice,
      spendMicroUsd: 100,
      policy: { spendCapMicroUsd: 100 },
    });
    await expect(
      tight.service.checkCap(7, undefined, gateRequest(1)),
    ).rejects.toMatchObject({ params: { reason: "ledger_exhausted" } });
  });

  it("max_tokens 缺失 ⇒ 按 4096 输出上界估（口径钉死：3 + 61440 = 61443）", async () => {
    const roomy = makeBudgetService({
      spendMicroUsd: 0,
      policy: { spendCapMicroUsd: 1_000_000 },
    });
    const ok = await roomy.service.checkCap(7, undefined, gateRequest());
    expect(ok.estimateMicroUsd).toBe(61443);

    const tight = makeBudgetService({
      spendMicroUsd: 0,
      policy: { spendCapMicroUsd: 1_000 },
    });
    await expect(
      tight.service.checkCap(7, undefined, gateRequest()),
    ).rejects.toMatchObject({ params: { reason: "projected_over_cap" } });
  });

  it("单价缺失 ⇒ 放行但 pricingMissing=true，warn 带 apiKeyId / windowStart / callerRef / 原因", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      const svc = makeBudgetService({
        price: null,
        spendMicroUsd: 0,
        policy: { spendCapMicroUsd: 100 },
      });
      const result = await svc.service.checkCap(7, undefined, gateRequest(1));
      expect(result.pricingMissing).toBe(true);
      expect(result.estimateMicroUsd).toBe(0);
      expect(result.windowStart).toEqual(expect.any(String));

      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain("apiKeyId=7");
      expect(line).toContain("windowStart=");
      expect(line).toContain("callerRef=openai/gpt-test");
      expect(line).toContain("reason=pricing_missing");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("LlmGatewayBudgetService Prompt Cache 与阶梯定价（W47-2）", () => {
  it("upsertPrice 支持读写缓存读/写单价与阶梯数组，并拒绝非法缓存/阶梯单价", async () => {
    const { service } = makeBudgetService({ price: null });

    await expect(
      service.upsertPrice({
        provider: "anthropic",
        model: "claude-sonnet",
        inputMicroUsdPer1k: 3_000,
        outputMicroUsdPer1k: 15_000,
        cacheReadMicroUsdPer1k: -10,
      }),
    ).rejects.toMatchObject({ errorCode: "LLM_BUDGET_INVALID_PRICE" });

    await expect(
      service.upsertPrice({
        provider: "anthropic",
        model: "claude-sonnet",
        inputMicroUsdPer1k: 3_000,
        outputMicroUsdPer1k: 15_000,
        tieredPricing: [
          {
            minInputTokens: 128_000,
            inputMicroUsdPer1k: 6_000,
            outputMicroUsdPer1k: 22_500,
          },
          {
            minInputTokens: 128_000,
            inputMicroUsdPer1k: 7_000,
            outputMicroUsdPer1k: 24_000,
          },
        ],
      }),
    ).rejects.toMatchObject({ errorCode: "LLM_BUDGET_INVALID_PRICE" });

    const created = await service.upsertPrice({
      provider: "anthropic",
      model: "claude-sonnet",
      inputMicroUsdPer1k: 3_000,
      outputMicroUsdPer1k: 15_000,
      cacheReadMicroUsdPer1k: 300,
      cacheWriteMicroUsdPer1k: 3_750,
      tieredPricing: [
        {
          minInputTokens: 128_000,
          inputMicroUsdPer1k: 6_000,
          outputMicroUsdPer1k: 22_500,
          cacheReadMicroUsdPer1k: 600,
        },
      ],
    });
    expect(created.cacheReadMicroUsdPer1k).toBe(300);
    expect(created.cacheWriteMicroUsdPer1k).toBe(3_750);
    expect(created.tieredPricing).toEqual([
      {
        minInputTokens: 128_000,
        inputMicroUsdPer1k: 6_000,
        outputMicroUsdPer1k: 22_500,
        cacheReadMicroUsdPer1k: 600,
      },
    ]);
  });

  it("estimateCostMicroUsd 精确计算 Prompt Cache 读/写与 >128k 阶梯，并写入 PolicyService 台账缓存字段", async () => {
    const priced = makeBudgetService({
      price: {
        provider: "anthropic",
        model: "claude-sonnet",
        inputMicroUsdPer1k: 3_000,
        outputMicroUsdPer1k: 15_000,
        cacheReadMicroUsdPer1k: 300,
        cacheWriteMicroUsdPer1k: 3_750,
        tieredPricing: [
          {
            minInputTokens: 128_000,
            inputMicroUsdPer1k: 6_000,
            outputMicroUsdPer1k: 22_500,
            cacheReadMicroUsdPer1k: 600,
            cacheWriteMicroUsdPer1k: 7_500,
          },
        ],
      },
    });

    // 150k 输入（120k 缓存命中 + 30k 非缓存）+ 2k 输出 -> 命中 128k 阶梯
    // 30k*6000/1k (=180_000) + 120k*600/1k (=72_000) + 2k*22500/1k (=45_000) = 297_000
    // cacheSavings = 150k*6000/1k (=900_000) - 252_000 = 648_000
    const est = await priced.service.estimateCostMicroUsd(
      "anthropic/claude-sonnet",
      150_000,
      2_000,
      { cachedInputTokens: 120_000, reasoningTokens: 400 },
    );
    expect(est.costMicroUsd).toBe(297_000);
    expect(est.cacheSavingsMicroUsd).toBe(648_000);
    expect(est.appliedTierMinTokens).toBe(128_000);

    const inserts: Array<Record<string, unknown>> = [];
    const policyService = new LlmGatewayPolicyService(
      {} as never,
      {
        async insert(entry: Record<string, unknown>) {
          inserts.push(entry);
        },
      } as never,
      {} as never,
      {} as never,
    );
    await policyService.recordLog({
      apiKeyId: 7,
      modelRequested: "claude-sonnet",
      modelResolved: "claude-sonnet",
      status: "ok",
      promptTokens: 150_000,
      completionTokens: 2_000,
      cachedInputTokens: 120_000,
      cacheWriteTokens: 0,
      reasoningTokens: 400,
      latencyMs: 320,
      errorCode: null,
      costMicroUsd: est.costMicroUsd,
      cacheSavingsMicroUsd: est.cacheSavingsMicroUsd,
      pricingVersion: est.pricingVersion,
    });
    expect(inserts[0]).toMatchObject({
      cachedInputTokens: 120_000,
      cacheWriteTokens: 0,
      reasoningTokens: 400,
      costMicroUsd: 297_000,
      cacheSavingsMicroUsd: 648_000,
    });
  });
});

describe("LlmGatewayBudgetService 热路径优化（PERF-04）", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("模型价格查询 60s TTL 缓存 + 合流；upsertPrice 立即清空缓存", async () => {
    let now = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);

    let priceRow = {
      id: "pr-1",
      provider: "openai",
      model: "gpt-test",
      inputMicroUsdPer1k: 3_000,
      outputMicroUsdPer1k: 15_000,
      effectiveFrom: new Date("2026-12-01T00:00:00.000Z"),
    };
    const findOne = jest.fn(async () => priceRow);
    const find = jest.fn(async () => [priceRow]);
    const priceRepo = {
      findOne,
      find,
      findOneByOrFail: jest.fn(async () => priceRow),
      create: (d: Record<string, unknown>) => d,
      save: jest.fn(async (d: Record<string, unknown>) => ({
        ...priceRow,
        ...d,
      })),
      update: jest.fn(async (_c: unknown, patch: Partial<typeof priceRow>) => {
        priceRow = { ...priceRow, ...patch };
      }),
    };
    const service = new LlmGatewayBudgetService(
      priceRepo as never,
      { findOneBy: jest.fn(), find: jest.fn(async () => []) } as never,
      { query: jest.fn(async () => []) } as never,
      { find: jest.fn(async () => []) } as never,
    );

    // 1. 并发 estimateCostMicroUsd 仅打 1 次 priceRepo.findOne，60s 内重复调用命中缓存
    const [a, b] = await Promise.all([
      service.estimateCostMicroUsd("openai/gpt-test", 1_000, 1_000),
      service.estimateCostMicroUsd("openai/gpt-test", 1_000, 1_000),
    ]);
    expect(a.costMicroUsd).toBe(18_000);
    expect(b.costMicroUsd).toBe(18_000);
    expect(findOne).toHaveBeenCalledTimes(1);

    await service.estimateCostMicroUsd("openai/gpt-test", 1_000, 1_000);
    expect(findOne).toHaveBeenCalledTimes(1);

    // 2. listPrices 同样 60s 内命中缓存
    await service.listPrices();
    await service.listPrices();
    expect(find).toHaveBeenCalledTimes(1);

    // 3. upsertPrice 立即清空价格缓存，新单价立即可见
    await service.upsertPrice({
      provider: "openai",
      model: "gpt-test",
      inputMicroUsdPer1k: 5_000,
      outputMicroUsdPer1k: 20_000,
    });
    const afterUpsert = await service.estimateCostMicroUsd(
      "openai/gpt-test",
      1_000,
      1_000,
    );
    expect(afterUpsert.costMicroUsd).toBe(25_000);
    const listAfterUpsert = await service.listPrices();
    expect(listAfterUpsert[0].inputMicroUsdPer1k).toBe(5_000);
    expect(find).toHaveBeenCalledTimes(2);

    // 4. 超过 60s TTL 后自动过期重查
    const findOneCallsBeforeExpiry = findOne.mock.calls.length;
    now += 60_001;
    await service.estimateCostMicroUsd("openai/gpt-test", 1_000, 1_000);
    expect(findOne.mock.calls.length).toBe(findOneCallsBeforeExpiry + 1);
  });

  it("getSpendSummary 合并 day / month / total 三周期为单次 SQL 聚合查询", async () => {
    const queryCalls: Array<{ sql: string; params: unknown[] }> = [];
    const logRepo = {
      query: jest.fn(async (sql: string, params: unknown[]) => {
        queryCalls.push({ sql, params });
        return [
          {
            apiKeyId: 1,
            daySpendMicroUsd: "100",
            dayCallCount: 2,
            monthSpendMicroUsd: "500",
            monthCallCount: 10,
            totalSpendMicroUsd: "1200",
            totalCallCount: 25,
          },
          {
            apiKeyId: 2,
            daySpendMicroUsd: "50",
            dayCallCount: 1,
            monthSpendMicroUsd: "900",
            monthCallCount: 9,
            totalSpendMicroUsd: "1500",
            totalCallCount: 15,
          },
          {
            apiKeyId: 3,
            daySpendMicroUsd: "0",
            dayCallCount: 0,
            monthSpendMicroUsd: "0",
            monthCallCount: 0,
            totalSpendMicroUsd: "3000",
            totalCallCount: 40,
          },
        ];
      }),
    };
    const service = new LlmGatewayBudgetService(
      {} as never,
      {
        find: jest.fn(async () => [
          { apiKeyId: 1, spendCapPeriod: "day", spendCapMicroUsd: 1000 },
          { apiKeyId: 2, spendCapPeriod: "month", spendCapMicroUsd: 5000 },
          { apiKeyId: 3, spendCapPeriod: "total", spendCapMicroUsd: 10000 },
        ]),
      } as never,
      logRepo as never,
      {
        find: jest.fn(async () => [
          { id: 1, name: "day-key", keyPrefix: "acf_1" },
          { id: 2, name: "month-key", keyPrefix: "acf_2" },
          { id: 3, name: "total-key", keyPrefix: "acf_3" },
        ]),
      } as never,
    );

    const summary = await service.getSpendSummary();
    // 3 个周期合并为精确 1 次 SQL 聚合扫描，且 Date 参数直接绑定
    expect(queryCalls).toHaveLength(1);
    expect(queryCalls[0].sql).toContain('FILTER (WHERE l."createdAt" >= $1)');
    expect(queryCalls[0].sql).toContain('FILTER (WHERE l."createdAt" >= $2)');
    expect(queryCalls[0].params).toHaveLength(2);
    expect(queryCalls[0].params[0]).toBeInstanceOf(Date);
    expect(queryCalls[0].params[1]).toBeInstanceOf(Date);

    expect(summary).toEqual([
      {
        apiKeyId: 3,
        name: "total-key",
        keyPrefix: "acf_3",
        period: "total",
        capMicroUsd: 10000,
        spendMicroUsd: 3000,
        callCount: 40,
      },
      {
        apiKeyId: 2,
        name: "month-key",
        keyPrefix: "acf_2",
        period: "month",
        capMicroUsd: 5000,
        spendMicroUsd: 900,
        callCount: 9,
      },
      {
        apiKeyId: 1,
        name: "day-key",
        keyPrefix: "acf_1",
        period: "day",
        capMicroUsd: 1000,
        spendMicroUsd: 100,
        callCount: 2,
      },
    ]);
  });

  it("getSpendSummary 遇不支持 FILTER 的旧 mock 时优雅回落按窗口查询", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      const logRepo = {
        query: jest.fn(async (sql: string) => {
          if (sql.includes("FILTER")) {
            throw new Error("FILTER not supported by legacy mock");
          }
          return [{ apiKeyId: 1, spendMicroUsd: "250", callCount: 3 }];
        }),
      };
      const service = new LlmGatewayBudgetService(
        {} as never,
        {
          find: jest.fn(async () => [
            { apiKeyId: 1, spendCapPeriod: "day", spendCapMicroUsd: 1000 },
            { apiKeyId: 2, spendCapPeriod: "total", spendCapMicroUsd: 5000 },
          ]),
        } as never,
        logRepo as never,
        {
          find: jest.fn(async () => [
            { id: 1, name: "k1", keyPrefix: "acf_1" },
            { id: 2, name: "k2", keyPrefix: "acf_2" },
          ]),
        } as never,
      );

      const summary = await service.getSpendSummary();
      expect(summary.find((r) => r.apiKeyId === 1)).toMatchObject({
        spendMicroUsd: 250,
        callCount: 3,
      });
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
