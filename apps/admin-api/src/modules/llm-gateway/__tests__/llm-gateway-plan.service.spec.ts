import { LlmGatewayBudgetService } from "../llm-gateway-budget.service";
import { LlmGatewayPlanService } from "../llm-gateway-plan.service";
import { LlmGatewayRoutingVariantsService } from "../llm-gateway-routing-variants.service";
import { resolveAliasChain } from "../llm-gateway-alias";
import type { LlmGatewayRoutingVariant } from "../entities/llm-gateway-routing-variant.entity";
import type { GatewayCapability } from "../llm-gateway-routing.service";
import type { ModelPrice } from "../entities/model-price.entity";
import type { LlmGatewayKeyPolicy } from "../entities/llm-gateway-key-policy.entity";
import {
  CONFIG_KEY_ROUTING_STRATEGIES,
  type LlmGatewayRoutingStrategy,
} from "../llm-gateway-strategy.util";

interface HarnessOptions {
  variants?: Array<{ model: string; weight: number; enabled?: boolean }>;
  strategies?: Record<string, LlmGatewayRoutingStrategy>;
  capabilities?: Record<string, GatewayCapability>;
  prices?: Array<{
    provider: string;
    model: string;
    inputMicroUsdPer1k: number;
    outputMicroUsdPer1k: number;
  }>;
  latencyRows?: Array<{
    variant: string | null;
    modelResolved: string | null;
    calls: number;
    errors: number;
    avgOkLatencyMs: number;
    avgLatencyMs: number;
  }>;
  unavailableProviders?: string[];
  policy?: Partial<LlmGatewayKeyPolicy> | null;
  spendMicroUsd?: number;
}

const ALIAS_MAP = {
  fast: { providerId: "openai", model: "gpt-4o-mini" },
  reasoning: { providerId: "anthropic", model: "claude-sonnet" },
};

function createHarness(opts: HarnessOptions = {}) {
  const configStore = new Map<string, string>();
  if (opts.strategies) {
    configStore.set(
      CONFIG_KEY_ROUTING_STRATEGIES,
      JSON.stringify(opts.strategies),
    );
  }
  const systemConfig = {
    findOne: jest.fn(async (key: string) => {
      const value = configStore.get(key);
      if (value === undefined) throw new Error("not found");
      return { key, value };
    }),
    upsert: jest.fn(async (entry: { key: string; value: string }) => {
      configStore.set(entry.key, entry.value);
      return entry;
    }),
  };

  const now = new Date("2026-06-01T00:00:00Z");
  const variantRows: LlmGatewayRoutingVariant[] = (opts.variants ?? []).map(
    (v, i) => ({
      id: `v-${i}`,
      alias: "fast",
      model: v.model,
      weight: v.weight,
      enabled: v.enabled ?? true,
      createdAt: now,
      updatedAt: now,
    }),
  );

  const variantRepo = {
    find: jest.fn(async ({ where }: { where: { alias: string } }) =>
      variantRows.filter((r) => r.alias === where.alias),
    ),
  };

  const logRepo = {
    insert: jest.fn(async () => undefined),
    query: jest.fn(async (sql: string) => {
      if (sql.includes("SUM(")) {
        return [{ spendMicroUsd: String(opts.spendMicroUsd ?? 0) }];
      }
      return opts.latencyRows ?? [];
    }),
  };

  const aliases = {
    resolve: jest.fn(async (name: string) =>
      resolveAliasChain(ALIAS_MAP, name),
    ),
    getAliasesView: jest.fn(async () => ALIAS_MAP),
  };

  const saveBinding = jest.fn(async () => undefined);
  const routing = {
    readCapabilities: jest.fn(async () => opts.capabilities ?? {}),
    getUnavailableProviderIds: jest.fn(
      async () => new Set(opts.unavailableProviders ?? []),
    ),
    saveBinding,
  };

  const priceEntities: ModelPrice[] = (opts.prices ?? []).map((p, idx) => ({
    id: `pr-${idx}`,
    provider: p.provider,
    model: p.model,
    inputMicroUsdPer1k: p.inputMicroUsdPer1k,
    outputMicroUsdPer1k: p.outputMicroUsdPer1k,
    effectiveFrom: now,
    createdAt: now,
    updatedAt: now,
  }));

  const priceRepo = {
    find: jest.fn(async () => priceEntities),
    findOne: jest.fn(
      async ({ where }: { where: { provider?: string; model: string } }) => {
        if (where.provider) {
          return (
            priceEntities.find(
              (p) => p.provider === where.provider && p.model === where.model,
            ) ?? null
          );
        }
        return priceEntities.find((p) => p.model === where.model) ?? null;
      },
    ),
  };

  const policyEntity: LlmGatewayKeyPolicy | null = opts.policy
    ? ({
        id: "pol-1",
        apiKeyId: 7,
        allowedModels: null,
        requestsPerMinute: null,
        maxConcurrentRequests: null,
        enabled: true,
        spendCapPeriod: null,
        spendCapMicroUsd: null,
        createdAt: now,
        updatedAt: now,
        ...opts.policy,
      } as LlmGatewayKeyPolicy)
    : null;

  const policyRepo = {
    findOneBy: jest.fn(async () => policyEntity),
  };

  const audit = { log: jest.fn(async () => undefined) };

  const budget = new LlmGatewayBudgetService(
    priceRepo as never,
    policyRepo as never,
    logRepo as never,
    { find: jest.fn(async () => []) } as never,
    aliases as never,
    audit as never,
  );

  const routingVariants = new LlmGatewayRoutingVariantsService(
    variantRepo as never,
    logRepo as never,
    aliases as never,
    audit as never,
    systemConfig as never,
    routing as never,
    budget,
  );

  const policies = {
    getPolicy: jest.fn(async () => policyEntity),
    recordLog: jest.fn(async () => undefined),
    reserveCall: jest.fn(async () => true),
    claimConcurrency: jest.fn(async () => true),
  };

  const plan = new LlmGatewayPlanService(
    aliases as never,
    routingVariants,
    routing as never,
    policies as never,
    budget,
  );

  return {
    plan,
    routingVariants,
    budget,
    policies,
    routing,
    audit,
    logRepo,
    systemConfig,
    saveBinding,
  };
}

describe("W46-2 智能选路策略与零消耗 Dry-Run 模拟器", () => {
  it("策略配置读写：合法保存落 system_configs，非法别名或策略返回 400", async () => {
    const { routingVariants, systemConfig } = createHarness();
    expect(await routingVariants.getRoutingStrategies()).toEqual({});

    const saved = await routingVariants.saveRoutingStrategies({
      fast: "cheapest",
      reasoning: "context_fit",
    });
    expect(saved).toEqual({ fast: "cheapest", reasoning: "context_fit" });
    expect(systemConfig.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ key: CONFIG_KEY_ROUTING_STRATEGIES }),
    );
    expect(await routingVariants.getRoutingStrategies()).toEqual(saved);

    await expect(
      routingVariants.saveRoutingStrategies({ unknownAlias: "cheapest" }),
    ).rejects.toMatchObject({ errorCode: "LLM_GATEWAY_REQUEST_INVALID" });

    await expect(
      routingVariants.saveRoutingStrategies({ fast: "magic" }),
    ).rejects.toMatchObject({ errorCode: "LLM_GATEWAY_REQUEST_INVALID" });
  });

  it("cheapest 策略：过滤不满足视觉能力的模型后选综合单价最低者（缺价不按 0 元误选）", async () => {
    const { routingVariants, plan } = createHarness({
      strategies: { fast: "cheapest" },
      variants: [
        { model: "deepseek/deepseek-chat", weight: 0, enabled: true },
        { model: "openai/gpt-4o-mini", weight: 0, enabled: true },
        { model: "openai/gpt-4o", weight: 0, enabled: true },
        { model: "unpriced/mystery", weight: 100, enabled: true },
      ],
      capabilities: {
        "deepseek/deepseek-chat": {
          contextWindow: 64_000,
          visionSupported: false,
        },
        "openai/gpt-4o-mini": { contextWindow: 128_000, visionSupported: true },
        "openai/gpt-4o": { contextWindow: 128_000, visionSupported: true },
      },
      prices: [
        {
          provider: "deepseek",
          model: "deepseek-chat",
          inputMicroUsdPer1k: 140,
          outputMicroUsdPer1k: 280,
        },
        {
          provider: "openai",
          model: "gpt-4o-mini",
          inputMicroUsdPer1k: 150,
          outputMicroUsdPer1k: 600,
        },
        {
          provider: "openai",
          model: "gpt-4o",
          inputMicroUsdPer1k: 2500,
          outputMicroUsdPer1k: 10000,
        },
      ],
    });

    // 无视觉需求：deepseek 最便宜
    const plain = await routingVariants.resolveRequest("fast", 7, null, {
      estimatedPromptTokens: 1000,
      hasVision: false,
    });
    expect(plain).toMatchObject({
      providerId: "deepseek",
      model: "deepseek-chat",
      routingReason: "cheapest",
    });

    // 带视觉需求：deepseek 被淘汰，unpriced 排后，选中 openai/gpt-4o-mini
    const visionDryRun = await plan.simulateDryRun({
      model: "fast",
      estimatedPromptTokens: 1000,
      maxTokens: 1000,
      hasVision: true,
    });
    expect(visionDryRun.allowed).toBe(true);
    expect(visionDryRun.selectedModel).toBe("openai/gpt-4o-mini");
    expect(visionDryRun.selectedAlias).toBe("fast");
    expect(visionDryRun.strategyUsed).toBe("cheapest");
    expect(visionDryRun.estimatedCostMicroUsd).toBe(750);
    expect(visionDryRun.pricingMissing).toBe(false);
    expect(visionDryRun.candidatesEvaluated).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          target: "deepseek/deepseek-chat",
          kept: false,
          reason: "vision-unsupported",
        }),
        expect.objectContaining({
          target: "openai/gpt-4o-mini",
          kept: true,
        }),
      ]),
    );
  });

  it("fastest 策略：优先健康且延迟最优者，高错误率或不可用 provider 自动降级", async () => {
    const { plan } = createHarness({
      strategies: { fast: "fastest" },
      variants: [
        { model: "broken/fast-fail", weight: 50, enabled: true },
        { model: "slow/steady", weight: 30, enabled: true },
        { model: "swift/healthy", weight: 20, enabled: true },
      ],
      latencyRows: [
        {
          variant: "broken/fast-fail",
          modelResolved: "fast-fail",
          calls: 10,
          errors: 8,
          avgOkLatencyMs: 50,
          avgLatencyMs: 50,
        },
        {
          variant: "slow/steady",
          modelResolved: "steady",
          calls: 10,
          errors: 0,
          avgOkLatencyMs: 900,
          avgLatencyMs: 900,
        },
        {
          variant: "swift/healthy",
          modelResolved: "healthy",
          calls: 10,
          errors: 0,
          avgOkLatencyMs: 260,
          avgLatencyMs: 260,
        },
      ],
    });

    const result = await plan.simulateDryRun({ model: "fast" });
    expect(result.allowed).toBe(true);
    expect(result.selectedModel).toBe("swift/healthy");
    expect(result.strategyUsed).toBe("fastest");
    expect(result.pricingMissing).toBe(true);
    expect(result.steps.map((s) => s.stage)).toEqual([
      "alias_resolve",
      "strategy_variant_pick",
      "capability_filter",
      "allowlist_check",
      "pricing_and_budget_preflight",
    ]);
  });

  it("context_fit 策略：短请求选小窗模型、长请求自动升级到大窗模型", async () => {
    const { plan } = createHarness({
      strategies: { fast: "context_fit" },
      variants: [
        { model: "openai/small-8k", weight: 0, enabled: true },
        { model: "openai/mid-32k", weight: 0, enabled: true },
        { model: "openai/large-128k", weight: 0, enabled: true },
      ],
      capabilities: {
        "openai/small-8k": { contextWindow: 8_192, visionSupported: false },
        "openai/mid-32k": { contextWindow: 32_768, visionSupported: false },
        "openai/large-128k": { contextWindow: 128_000, visionSupported: true },
      },
    });

    const shortReq = await plan.simulateDryRun({
      model: "fast",
      estimatedPromptTokens: 2_000,
    });
    expect(shortReq.allowed).toBe(true);
    expect(shortReq.selectedModel).toBe("openai/small-8k");

    const mediumReq = await plan.simulateDryRun({
      model: "fast",
      estimatedPromptTokens: 16_000,
    });
    expect(mediumReq.allowed).toBe(true);
    expect(mediumReq.selectedModel).toBe("openai/mid-32k");

    const longReq = await plan.simulateDryRun({
      model: "fast",
      estimatedPromptTokens: 60_000,
    });
    expect(longReq.allowed).toBe(true);
    expect(longReq.selectedModel).toBe("openai/large-128k");
  });

  it("Dry-Run 拒绝链路（白名单拒绝 / 预算超限）严格零副作用（不落库、不扣限流、不写审计）", async () => {
    // 1. 白名单拒绝
    const allowlistHarness = createHarness({
      policy: { allowedModels: ["claude-sonnet"], enabled: true },
    });
    const deniedModel = await allowlistHarness.plan.simulateDryRun({
      apiKeyId: 7,
      model: "fast",
    });
    expect(deniedModel.allowed).toBe(false);
    expect(deniedModel.denialReason).toContain("LLM_GATEWAY_MODEL_DENIED");
    expect(deniedModel.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stage: "allowlist_check",
          outcome: "denied",
        }),
      ]),
    );

    // 2. 预算超限拒绝
    const budgetHarness = createHarness({
      policy: {
        allowedModels: ["gpt-4o-mini"],
        enabled: true,
        spendCapPeriod: "day",
        spendCapMicroUsd: 1_000,
      },
      prices: [
        {
          provider: "openai",
          model: "gpt-4o-mini",
          inputMicroUsdPer1k: 500,
          outputMicroUsdPer1k: 1000,
        },
      ],
      spendMicroUsd: 600,
    });
    const deniedBudget = await budgetHarness.plan.simulateDryRun({
      apiKeyId: 7,
      model: "fast",
      estimatedPromptTokens: 1_000,
      maxTokens: 1_000,
    });
    expect(deniedBudget.allowed).toBe(false);
    expect(deniedBudget.denialReason).toContain("LLM_BUDGET_EXCEEDED");
    expect(deniedBudget.estimatedCostMicroUsd).toBe(1_500);
    expect(deniedBudget.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stage: "pricing_and_budget_preflight",
          outcome: "denied",
        }),
      ]),
    );

    // 严格零副作用断言
    for (const h of [allowlistHarness, budgetHarness]) {
      expect(h.policies.recordLog).not.toHaveBeenCalled();
      expect(h.policies.reserveCall).not.toHaveBeenCalled();
      expect(h.policies.claimConcurrency).not.toHaveBeenCalled();
      expect(h.saveBinding).not.toHaveBeenCalled();
      expect(h.audit.log).not.toHaveBeenCalled();
      expect(h.logRepo.insert).not.toHaveBeenCalled();
    }
  });
});
