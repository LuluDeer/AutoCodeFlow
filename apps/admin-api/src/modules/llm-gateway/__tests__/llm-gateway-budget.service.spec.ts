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
