import "reflect-metadata";
import {
  type ExecutionContext,
  HttpStatus,
  RequestMethod,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import type { AiProviderHealthService } from "../../../ai/ai-provider-health";
import { LEGACY_DEFAULTS } from "../../../ai/ai-providers";
import type { AiService } from "../../../ai/ai.service";
import type { CognitiveProfilesService } from "../../../ai/cognitive-profiles/cognitive-profiles.service";
import { DEFAULT_COGNITIVE_PROFILES_CONFIG } from "../../../ai/cognitive-profiles/cognitive-profiles.types";
import type { SystemConfigService } from "../../../config/config.service";
import { SystemConfig } from "../../../config/entities/system-config.entity";
import { UserRole } from "../../../users/entities/user.entity";
import type { LlmGatewayAliasService } from "../../llm-gateway-alias.service";
import type {
  LlmGatewayBudgetService,
  ModelPriceView,
} from "../../llm-gateway-budget.service";
import type { LlmGatewayRoutingVariantsService } from "../../llm-gateway-routing-variants.service";
import type { CandidateLatencyMetric } from "../../llm-gateway-strategy.util";
import {
  ParetoQueryDto,
  RunFallbackSimulationDto,
} from "../dto/fallback-simulator.dto";
import { FallbackSimulatorController } from "../fallback-simulator.controller";
import { FallbackSimulatorService } from "../fallback-simulator.service";
import {
  buildBundledParetoCandidates,
  computeModelParetoFrontier,
  simulateFailoverChaos,
  strictlyDominates,
  type ParetoModelInput,
  type SimulationProviderNode,
  type SimulationWorkloadSpec,
} from "../fallback-simulator.util";

type ProviderView = Awaited<
  ReturnType<AiService["listProviderViews"]>
>["providers"][number];

function makeProvider(overrides: Partial<ProviderView>): ProviderView {
  return {
    ...LEGACY_DEFAULTS.openai,
    id: "openai",
    hasApiKey: true,
    legacy: false,
    deniedForUse: false,
    enabled: true,
    ...overrides,
  };
}

function makeParetoCandidate(
  overrides: Partial<ParetoModelInput> & {
    id: string;
    estimatedCostPer1M: number;
    estimatedLatencyMs: number;
    capabilityTierScore: number;
  },
): ParetoModelInput {
  return {
    providerId: "openai",
    model: overrides.id,
    vendor: "openai",
    family: "test",
    source: "configured",
    active: true,
    inputCostPer1M: overrides.estimatedCostPer1M,
    outputCostPer1M: overrides.estimatedCostPer1M,
    latencySource: "heuristic",
    contextWindow: 128_000,
    reasoningSupported: false,
    visionSupported: true,
    toolCallingSupported: true,
    ...overrides,
  };
}

function createHarness(opts?: {
  configs?: Record<string, string>;
  providers?: ProviderView[];
  routes?: Record<
    "analysis" | "agent" | "video",
    { provider: string; model: string; maxTokens: string; timeoutMs: string }
  >;
  aliases?: Record<string, { providerId: string; model: string }>;
  strategies?: Record<string, string>;
  variantsByAlias?: Record<
    string,
    Array<{ model: string; weight: number; enabled: boolean }>
  >;
  prices?: ModelPriceView[];
  latencyMetrics?: Record<string, CandidateLatencyMetric>;
  health?: Array<{
    providerId: string;
    inCooldown: boolean;
    cooldownUntil: string | null;
    lastErrorKind: string | null;
    consecutiveFailures: number;
    updatedAt: string | null;
  }>;
  customizedSlots?: Set<
    | "planner"
    | "executor"
    | "reasoning_coding"
    | "multimodal"
    | "verifier"
    | "compaction"
    | "session_title"
    | "timeline_summary"
    | "auto_review"
  >;
  slotOverrides?: Partial<typeof DEFAULT_COGNITIVE_PROFILES_CONFIG.slots>;
  throwOnProviders?: boolean;
}) {
  const store = new Map<string, string>(Object.entries(opts?.configs ?? {}));
  const findOne = jest.fn(async (key: string) => {
    if (!store.has(key)) {
      throw new Error(`Config not found: ${key}`);
    }
    return Object.assign(new SystemConfig(), { key, value: store.get(key) });
  });
  const upsert = jest.fn(async () => {
    throw new Error("Mutation forbidden in read-only simulator");
  });
  const systemConfig: Pick<SystemConfigService, "findOne" | "upsert"> = {
    findOne,
    upsert,
  };

  const listProviderViews = jest.fn(async () => {
    if (opts?.throwOnProviders) {
      throw new Error("provider registry unavailable");
    }
    return { providers: opts?.providers ?? [], errors: [] };
  });
  const providerAdminView = jest.fn(async () => {
    if (opts?.throwOnProviders) {
      throw new Error("provider admin view unavailable");
    }
    return {
      providers: (opts?.providers ?? []).map((p) => ({
        ...p,
        hasApiKey: p.hasApiKey,
        legacy: p.legacy,
      })),
      errors: [],
      routes: opts?.routes ?? {
        analysis: { provider: "", model: "", maxTokens: "", timeoutMs: "" },
        agent: { provider: "", model: "", maxTokens: "", timeoutMs: "" },
        video: { provider: "", model: "", maxTokens: "", timeoutMs: "" },
      },
    };
  });
  const testProvider = jest.fn(async () => {
    throw new Error("Outbound provider probes forbidden in simulator");
  });
  const chatMultimodal = jest.fn(async () => {
    throw new Error("Outbound LLM calls forbidden in simulator");
  });

  const ai = {
    listProviderViews,
    providerAdminView,
    testProvider,
    chatMultimodal,
  } as unknown as AiService;

  const snapshot = jest.fn(async () => opts?.health ?? []);
  const recordFailure = jest.fn(async () => {
    throw new Error("Health mutation forbidden in simulator");
  });
  const recordSuccess = jest.fn(async () => {
    throw new Error("Health mutation forbidden in simulator");
  });
  const providerHealth = {
    snapshot,
    recordFailure,
    recordSuccess,
  } as unknown as AiProviderHealthService;

  const readAliasMap = jest.fn(async () => opts?.aliases ?? {});
  const aliases = {
    readAliasMap,
  } as unknown as LlmGatewayAliasService;

  const getRoutingStrategies = jest.fn(async () => opts?.strategies ?? {});
  const getVariants = jest.fn(async (alias: string) => ({
    alias,
    totalWeight: (opts?.variantsByAlias?.[alias] ?? []).reduce(
      (s, v) => s + v.weight,
      0,
    ),
    variants: (opts?.variantsByAlias?.[alias] ?? []).map((v, idx) => ({
      id: `var-${idx}`,
      alias,
      model: v.model,
      weight: v.weight,
      enabled: v.enabled,
      createdAt: "2026-12-27T00:00:00.000Z",
      updatedAt: "2026-12-27T00:00:00.000Z",
    })),
  }));
  const readRecentLatencyMetrics = jest.fn(
    async () =>
      new Map<string, CandidateLatencyMetric>(
        Object.entries(opts?.latencyMetrics ?? {}),
      ),
  );
  const routingVariants = {
    getRoutingStrategies,
    getVariants,
    readRecentLatencyMetrics,
  } as unknown as LlmGatewayRoutingVariantsService;

  const listPrices = jest.fn(async () => opts?.prices ?? []);
  const budget = {
    listPrices,
  } as unknown as LlmGatewayBudgetService;

  const cognitiveConfig = {
    ...DEFAULT_COGNITIVE_PROFILES_CONFIG,
    slots: {
      ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots,
      ...(opts?.slotOverrides ?? {}),
    },
  };
  const getConfig = jest.fn(async () => ({
    config: cognitiveConfig,
    configFingerprint: "fp-test",
    customizedSlots: opts?.customizedSlots ?? new Set(),
  }));
  const cognitiveProfiles = {
    getConfig,
  } as unknown as CognitiveProfilesService;

  const service = new FallbackSimulatorService(
    systemConfig as unknown as SystemConfigService,
    ai,
    providerHealth,
    cognitiveProfiles,
    aliases,
    routingVariants,
    budget,
  );

  return {
    service,
    spies: {
      findOne,
      upsert,
      listProviderViews,
      providerAdminView,
      testProvider,
      chatMultimodal,
      snapshot,
      recordFailure,
      recordSuccess,
      readAliasMap,
      getRoutingStrategies,
      getVariants,
      readRecentLatencyMetrics,
      listPrices,
      getConfig,
    },
  };
}

describe("FallbackSimulator pure engine (fallback-simulator.util.ts)", () => {
  const sampleProviders: SimulationProviderNode[] = [
    { id: "openai", vendor: "openai", enabled: true },
    { id: "anthropic", vendor: "anthropic", enabled: true },
    { id: "google", vendor: "google", enabled: true },
    { id: "deepseek", vendor: "deepseek", enabled: true },
  ];

  const sampleWorkloads: SimulationWorkloadSpec[] = [
    {
      id: "alias:balanced",
      name: "balanced",
      kind: "alias",
      trafficWeight: 2,
      chain: [
        {
          providerId: "openai",
          model: "gpt-4o",
          estimatedCostPer1M: 4.0,
          estimatedLatencyMs: 900,
          capabilityTierScore: 84,
        },
        {
          providerId: "anthropic",
          model: "claude-sonnet-4",
          estimatedCostPer1M: 6.0,
          estimatedLatencyMs: 1300,
          capabilityTierScore: 91,
        },
        {
          providerId: "google",
          model: "gemini-2.5-flash",
          estimatedCostPer1M: 0.5,
          estimatedLatencyMs: 600,
          capabilityTierScore: 86,
        },
      ],
    },
    {
      id: "alias:prod-reasoning",
      name: "prod-reasoning",
      kind: "alias",
      trafficWeight: 1,
      critical: true,
      chain: [
        {
          providerId: "openai",
          model: "o3",
          estimatedCostPer1M: 3.5,
          estimatedLatencyMs: 1800,
          capabilityTierScore: 93,
        },
      ],
    },
    {
      id: "alias:fast",
      name: "fast",
      kind: "alias",
      trafficWeight: 1,
      chain: [
        {
          providerId: "deepseek",
          model: "deepseek-chat",
          estimatedCostPer1M: 0.5,
          estimatedLatencyMs: 750,
          capabilityTierScore: 68,
        },
        {
          providerId: "google",
          model: "gemini-2.5-flash",
          estimatedCostPer1M: 0.25,
          estimatedLatencyMs: 600,
          capabilityTierScore: 86,
        },
      ],
    },
  ];

  it("classifies healthy_primary, degraded_failover, and outage_503 accurately under provider outage", () => {
    const result = simulateFailoverChaos({
      workloads: sampleWorkloads,
      providers: sampleProviders,
      disabledProviders: ["openai"],
      budgetMode: "balanced",
    });

    const balanced = result.workloads.find((w) => w.name === "balanced")!;
    const reasoning = result.workloads.find(
      (w) => w.name === "prod-reasoning",
    )!;
    const fast = result.workloads.find((w) => w.name === "fast")!;

    expect(balanced.status).toBe("degraded_failover");
    expect(balanced.selectedTarget?.providerId).toBe("anthropic");
    expect(balanced.selectedTarget?.model).toBe("claude-sonnet-4");
    expect(balanced.latencyDeltaMs).toBe(400); // 1300 - 900
    expect(balanced.costDeltaPct).toBe(50); // (6 - 4) / 4 * 100
    expect(balanced.hops[0].available).toBe(false);
    expect(balanced.hops[0].failureReasons).toContain("provider_disabled");

    expect(reasoning.status).toBe("outage_503");
    expect(reasoning.isSpof).toBe(true);
    expect(reasoning.selectedTarget).toBeNull();
    expect(reasoning.remediationHint).toContain("prod-reasoning");
    expect(reasoning.remediationHint).toContain("cross-vendor fallback");

    expect(fast.status).toBe("healthy_primary");
    expect(fast.selectedTarget?.providerId).toBe("deepseek");
    expect(fast.latencyDeltaMs).toBe(0);
    expect(fast.costDeltaPct).toBe(0);

    expect(result.totalWorkloads).toBe(3);
    expect(result.healthyPrimaryCount).toBe(1);
    expect(result.degradedFailoverCount).toBe(1);
    expect(result.outageCount).toBe(1);
    expect(result.spofCount).toBe(1);
    expect(result.survivingCount).toBe(2);
    expect(result.survivingPct).toBe(66.67);

    // Weighted surviving latency delta: (400*2 + 0*1) / 3 = 266.67ms
    expect(result.projectedLatencyDeltaMs).toBe(266.67);
    // Weighted surviving cost delta: baseline = 4*2 + 0.5*1 = 8.5, projected = 6*2 + 0.5*1 = 12.5 => +47.06%
    expect(result.projectedCostDeltaPct).toBe(47.06);

    // Resilience score must be strictly between 0 and 100
    expect(result.resilienceScore).toBeGreaterThan(0);
    expect(result.resilienceScore).toBeLessThan(80);
    expect(
      result.remediationHints.some((h) => h.includes("prod-reasoning")),
    ).toBe(true);
  });

  it("returns 100 resilienceScore and 0 deltas when all workloads are cross-vendor and no chaos is injected", () => {
    const resilientOnly = sampleWorkloads.filter((w) => w.chain.length > 1);
    const result = simulateFailoverChaos({
      workloads: resilientOnly,
      providers: sampleProviders,
    });

    expect(result.resilienceScore).toBe(100);
    expect(result.survivingPct).toBe(100);
    expect(result.outageCount).toBe(0);
    expect(result.degradedFailoverCount).toBe(0);
    expect(result.healthyPrimaryCount).toBe(2);
    expect(result.projectedLatencyDeltaMs).toBe(0);
    expect(result.projectedCostDeltaPct).toBe(0);
    expect(result.remediationHints).toEqual([]);
  });

  it("returns 0 resilienceScore and 0 survivingPct on total outage", () => {
    const result = simulateFailoverChaos({
      workloads: sampleWorkloads,
      providers: sampleProviders,
      disabledProviders: ["openai", "anthropic", "google", "deepseek"],
    });

    expect(result.resilienceScore).toBe(0);
    expect(result.survivingPct).toBe(0);
    expect(result.outageCount).toBe(3);
    expect(result.survivingCount).toBe(0);
    expect(result.projectedLatencyDeltaMs).toBe(0);
    expect(result.projectedCostDeltaPct).toBe(0);
  });

  it("respects budgetMode when choosing among multiple surviving fallbacks", () => {
    const multiFallback: SimulationWorkloadSpec[] = [
      {
        id: "alias:multi",
        name: "multi",
        kind: "alias",
        chain: [
          {
            providerId: "openai",
            model: "gpt-4o",
            vendor: "openai",
            estimatedCostPer1M: 4.0,
            estimatedLatencyMs: 900,
            capabilityTierScore: 84,
          },
          {
            providerId: "openai-backup",
            model: "gpt-4.1",
            vendor: "openai",
            estimatedCostPer1M: 3.5,
            estimatedLatencyMs: 1200,
            capabilityTierScore: 86,
          },
          {
            providerId: "anthropic",
            model: "claude-sonnet-4",
            vendor: "anthropic",
            estimatedCostPer1M: 6.0,
            estimatedLatencyMs: 1100,
            capabilityTierScore: 93,
          },
          {
            providerId: "google",
            model: "gemini-2.5-flash",
            vendor: "google",
            estimatedCostPer1M: 0.25,
            estimatedLatencyMs: 550,
            capabilityTierScore: 86,
          },
        ],
      },
    ];

    const balanced = simulateFailoverChaos({
      workloads: multiFallback,
      rateLimitedModels: ["gpt-4o"],
      budgetMode: "balanced",
    });
    expect(balanced.workloads[0].selectedTarget?.providerId).toBe(
      "openai-backup",
    );

    const costSaver = simulateFailoverChaos({
      workloads: multiFallback,
      rateLimitedModels: ["gpt-4o"],
      budgetMode: "cost_saver",
    });
    expect(costSaver.workloads[0].selectedTarget?.providerId).toBe("google");
    expect(costSaver.projectedCostDeltaPct).toBe(-93.75); // (0.25 - 4) / 4 * 100

    const performance = simulateFailoverChaos({
      workloads: multiFallback,
      rateLimitedModels: ["gpt-4o"],
      budgetMode: "performance",
    });
    expect(performance.workloads[0].selectedTarget?.providerId).toBe("google");
    expect(performance.projectedLatencyDeltaMs).toBe(-350); // 550 - 900

    const resilienceFirst = simulateFailoverChaos({
      workloads: multiFallback,
      rateLimitedModels: ["gpt-4o"],
      budgetMode: "resilience_first",
    });
    // Cross-vendor with highest capability beats same-vendor openai-backup
    expect(resilienceFirst.workloads[0].selectedTarget?.providerId).toBe(
      "anthropic",
    );
  });

  it("handles glob rate-limited models and latency SLA failover", () => {
    const slaWorkloads: SimulationWorkloadSpec[] = [
      {
        id: "alias:interactive",
        name: "interactive",
        kind: "alias",
        maxLatencyMs: 1500,
        chain: [
          {
            providerId: "openai",
            model: "gpt-4o-mini-2026-01",
            estimatedCostPer1M: 0.25,
            estimatedLatencyMs: 450,
            capabilityTierScore: 70,
          },
          {
            providerId: "google",
            model: "gemini-2.5-flash",
            estimatedCostPer1M: 0.26,
            estimatedLatencyMs: 600,
            capabilityTierScore: 86,
          },
        ],
      },
    ];

    // Glob rate limit knocks out gpt-4o-mini-2026-01
    const globRes = simulateFailoverChaos({
      workloads: slaWorkloads,
      rateLimitedModels: ["gpt-4o*"],
    });
    expect(globRes.workloads[0].status).toBe("degraded_failover");
    expect(globRes.workloads[0].hops[0].failureReasons).toContain(
      "model_rate_limited",
    );
    expect(globRes.workloads[0].selectedTarget?.providerId).toBe("google");

    // Injected +1500ms latency pushes 450 -> 1950ms > 1500ms SLA => triggers failover
    const slaRes = simulateFailoverChaos({
      workloads: slaWorkloads,
      latencyPenaltyByProviderMs: { openai: 1500 },
    });
    expect(slaRes.workloads[0].status).toBe("degraded_failover");
    expect(slaRes.workloads[0].hops[0].failureReasons).toContain(
      "sla_latency_exceeded",
    );
    expect(slaRes.workloads[0].selectedTarget?.providerId).toBe("google");
  });

  it("computes strict 3D and 2D Pareto dominance accurately including ties", () => {
    const models: ParetoModelInput[] = [
      makeParetoCandidate({
        id: "fast-cheap",
        estimatedCostPer1M: 0.2,
        estimatedLatencyMs: 400,
        capabilityTierScore: 75,
      }),
      makeParetoCandidate({
        id: "strictly-dominated",
        estimatedCostPer1M: 1.0,
        estimatedLatencyMs: 800,
        capabilityTierScore: 70,
      }),
      makeParetoCandidate({
        id: "frontier-reasoning",
        estimatedCostPer1M: 15.0,
        estimatedLatencyMs: 2200,
        capabilityTierScore: 98,
        reasoningSupported: true,
      }),
      makeParetoCandidate({
        id: "exact-tie",
        estimatedCostPer1M: 0.2,
        estimatedLatencyMs: 400,
        capabilityTierScore: 75,
      }),
    ];

    expect(strictlyDominates(models[0], models[1], "3d")).toBe(true);
    expect(strictlyDominates(models[1], models[0], "3d")).toBe(false);
    // Exact ties do NOT strictly dominate each other
    expect(strictlyDominates(models[0], models[3], "3d")).toBe(false);
    expect(strictlyDominates(models[3], models[0], "3d")).toBe(false);

    const frontier3d = computeModelParetoFrontier(models, { dimensions: "3d" });
    expect(frontier3d.totalCount).toBe(4);
    expect(frontier3d.optimalCount).toBe(3);
    expect(frontier3d.dominatedCount).toBe(1);

    const byId3d = new Map(frontier3d.items.map((i) => [i.id, i]));
    expect(byId3d.get("fast-cheap")?.paretoOptimal).toBe(true);
    expect(byId3d.get("exact-tie")?.paretoOptimal).toBe(true);
    expect(byId3d.get("frontier-reasoning")?.paretoOptimal).toBe(true);
    expect(byId3d.get("strictly-dominated")?.paretoOptimal).toBe(false);
    expect(byId3d.get("strictly-dominated")?.dominatedBy).toEqual([
      "exact-tie",
      "fast-cheap",
    ]);

    // In 2D (cost + latency only), frontier-reasoning (cost=15, latency=2200) is dominated by all cheaper & faster models
    const frontier2d = computeModelParetoFrontier(models, { dimensions: "2d" });
    expect(frontier2d.optimalCount).toBe(2);
    expect(frontier2d.dominatedCount).toBe(2);
    const byId2d = new Map(frontier2d.items.map((i) => [i.id, i]));
    expect(byId2d.get("frontier-reasoning")?.paretoOptimal).toBe(false);
    expect(byId2d.get("frontier-reasoning")?.dominatedBy).toEqual([
      "exact-tie",
      "fast-cheap",
      "strictly-dominated",
    ]);
  });

  it("produces both Pareto-optimal and dominated models across the bundled catalog", () => {
    const bundled = buildBundledParetoCandidates();
    expect(bundled.length).toBeGreaterThanOrEqual(15);

    const frontier = computeModelParetoFrontier(bundled, { dimensions: "3d" });
    expect(frontier.totalCount).toBe(bundled.length);
    expect(frontier.optimalCount).toBeGreaterThan(0);
    expect(frontier.dominatedCount).toBeGreaterThan(0);
    expect(frontier.optimalCount + frontier.dominatedCount).toBe(
      frontier.totalCount,
    );

    for (const item of frontier.items) {
      if (item.paretoOptimal) {
        expect(item.dominatedBy).toEqual([]);
      } else {
        expect(item.dominatedBy.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("FallbackSimulatorService live integration, fail-open & zero-mutation", () => {
  it("reads live aliases, variants, AI purpose fallbacks, cognitive slots, prices, and observed latency without mutating anything", async () => {
    const { service, spies } = createHarness({
      providers: [
        makeProvider({
          id: "openai",
          label: "OpenAI Prod",
          model: "gpt-4o",
          allowedModels: ["gpt-4o", "o4-mini"],
        }),
        makeProvider({
          id: "anthropic",
          label: "Anthropic Prod",
          model: "claude-sonnet-4",
          allowedModels: ["claude-sonnet-4"],
        }),
        makeProvider({
          id: "deepseek",
          label: "DeepSeek Prod",
          model: "deepseek-chat",
        }),
      ],
      routes: {
        agent: {
          provider: "openai",
          model: "gpt-4o",
          maxTokens: "4096",
          timeoutMs: "30000",
        },
        analysis: { provider: "", model: "", maxTokens: "", timeoutMs: "" },
        video: { provider: "", model: "", maxTokens: "", timeoutMs: "" },
      },
      configs: {
        "ai.fallbacks.agent": JSON.stringify({
          fallbacks: [
            {
              provider: "anthropic",
              model: "claude-sonnet-4",
              enabled: true,
            },
          ],
        }),
      },
      aliases: {
        "prod-reasoning": { providerId: "openai", model: "o4-mini" },
        balanced: { providerId: "openai", model: "gpt-4o" },
      },
      strategies: {
        balanced: "cheapest",
      },
      variantsByAlias: {
        balanced: [
          { model: "deepseek/deepseek-chat", weight: 50, enabled: true },
        ],
      },
      prices: [
        {
          id: "price-1",
          provider: "openai",
          model: "gpt-4o",
          inputMicroUsdPer1k: 2_000, // $2 / 1M
          outputMicroUsdPer1k: 8_000, // $8 / 1M => blended $3.5 / 1M
          cacheReadMicroUsdPer1k: null,
          cacheWriteMicroUsdPer1k: null,
          tieredPricing: null,
          effectiveFrom: "2026-12-01T00:00:00.000Z",
        },
      ],
      latencyMetrics: {
        "openai/gpt-4o": {
          calls: 42,
          errors: 0,
          errorRate: 0,
          avgLatencyMs: 777,
          providerAvailable: true,
        },
      },
      customizedSlots: new Set(["auto_review"]),
    });

    const sim = await service.runChaosSimulation({
      disabledProviders: ["openai"],
      budgetMode: "balanced",
    });

    expect(sim.readOnly).toBe(true);
    expect(sim.configSource).toBe("live");

    // `balanced` fails over via routing variant to deepseek/deepseek-chat
    const balanced = sim.workloads.find((w) => w.id === "alias:balanced")!;
    expect(balanced).toBeDefined();
    expect(balanced.status).toBe("degraded_failover");
    expect(balanced.primaryTarget?.estimatedLatencyMs).toBe(777); // observed telemetry!
    expect(balanced.primaryTarget?.estimatedCostPer1M).toBe(3.5); // ModelPrice override!
    expect(balanced.selectedTarget?.providerId).toBe("deepseek");

    // `prod-reasoning` has no variants => 503 SPOF!
    const prodReasoning = sim.workloads.find(
      (w) => w.id === "alias:prod-reasoning",
    )!;
    expect(prodReasoning).toBeDefined();
    expect(prodReasoning.status).toBe("outage_503");
    expect(prodReasoning.isSpof).toBe(true);

    // `purpose:agent` fails over to anthropic via ai.fallbacks.agent
    const agentPurpose = sim.workloads.find((w) => w.id === "purpose:agent")!;
    expect(agentPurpose).toBeDefined();
    expect(agentPurpose.status).toBe("degraded_failover");
    expect(agentPurpose.selectedTarget?.providerId).toBe("anthropic");

    // `cognitive_slot:auto_review` inherits primary agent chain under safety floor
    const autoReview = sim.workloads.find(
      (w) => w.id === "cognitive_slot:auto_review",
    )!;
    expect(autoReview).toBeDefined();
    expect(autoReview.critical).toBe(true);
    expect(autoReview.status).toBe("degraded_failover");
    expect(autoReview.selectedTarget?.providerId).toBe("anthropic");

    // Pareto endpoint includes configured models with observed latency & custom price
    const pareto = await service.getParetoFrontier({ dimensions: "3d" });
    const gpt4o = pareto.items.find((i) => i.id === "openai/gpt-4o");
    expect(gpt4o).toBeDefined();
    expect(gpt4o?.source).toBe("configured");
    expect(gpt4o?.active).toBe(true);
    expect(gpt4o?.latencySource).toBe("observed");
    expect(gpt4o?.estimatedLatencyMs).toBe(777);
    expect(gpt4o?.estimatedCostPer1M).toBe(3.5);
    expect(pareto.optimalCount + pareto.dominatedCount).toBe(pareto.totalCount);

    // Strict zero-mutation & zero-LLM-call guarantees
    expect(spies.upsert).not.toHaveBeenCalled();
    expect(spies.testProvider).not.toHaveBeenCalled();
    expect(spies.chatMultimodal).not.toHaveBeenCalled();
    expect(spies.recordFailure).not.toHaveBeenCalled();
    expect(spies.recordSuccess).not.toHaveBeenCalled();
  });

  it("fails open to bundled defaults when live config is empty or dependencies throw", async () => {
    const { service } = createHarness({
      throwOnProviders: true,
    });

    const sim = await service.runChaosSimulation({
      disabledProviders: ["openai"],
    });

    expect(sim.readOnly).toBe(true);
    expect(sim.configSource).toBe("bundled_defaults");
    expect(sim.totalWorkloads).toBeGreaterThanOrEqual(3);
    expect(sim.providers.length).toBeGreaterThanOrEqual(3);
    expect(sim.outageCount).toBe(0); // bundled defaults are multi-vendor resilient
    expect(sim.degradedFailoverCount).toBeGreaterThanOrEqual(1);

    const pareto = await service.getParetoFrontier({
      vendor: "openai",
      reasoningOnly: true,
    });
    expect(pareto.items.length).toBeGreaterThan(0);
    expect(pareto.items.every((i) => i.vendor === "openai")).toBe(true);
    expect(pareto.items.every((i) => i.reasoningSupported)).toBe(true);
  });

  it("supports custom-only what-if workloads when includeLiveWorkloads=false", async () => {
    const { service } = createHarness();
    const sim = await service.runChaosSimulation({
      includeLiveWorkloads: false,
      disabledProviders: ["vendor-a"],
      workloads: [
        {
          name: "what-if-spof",
          kind: "custom",
          chain: [{ providerId: "vendor-a", model: "gpt-4o" }],
        },
      ],
    });

    expect(sim.configSource).toBe("custom_only");
    expect(sim.totalWorkloads).toBe(1);
    expect(sim.outageCount).toBe(1);
    expect(sim.workloads[0].status).toBe("outage_503");
    expect(sim.workloads[0].isSpof).toBe(true);
  });
});

describe("FallbackSimulatorController authz metadata & DTO validation", () => {
  function makeRoleContext(
    handler: (...args: unknown[]) => unknown,
    role: UserRole,
  ): ExecutionContext {
    return {
      getHandler: () => handler,
      getClass: () => FallbackSimulatorController,
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: 1, role } }),
      }),
    } as unknown as ExecutionContext;
  }

  it("enforces JwtAuthGuard + ADMIN-only @Roles (denies USER with 403), no @WriteGuard, no @Public, and HTTP 200 on POST /run", () => {
    const controllerPath = Reflect.getMetadata(
      PATH_METADATA,
      FallbackSimulatorController,
    );
    expect(controllerPath).toBe("admin/llm-gateway/fallback-simulator");

    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      FallbackSimulatorController,
    ) as unknown[];
    expect(guards).toContain(JwtAuthGuard);

    const classRoles = Reflect.getMetadata(
      ROLES_KEY,
      FallbackSimulatorController,
    ) as UserRole[];
    expect(classRoles).toEqual([UserRole.ADMIN]);

    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, FallbackSimulatorController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, FallbackSimulatorController),
    ).toBeUndefined();

    // POST /run
    const runHandler = FallbackSimulatorController.prototype.runChaosSimulation;
    expect(Reflect.getMetadata(PATH_METADATA, runHandler)).toBe("run");
    expect(Reflect.getMetadata(METHOD_METADATA, runHandler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, runHandler)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(ROLES_KEY, runHandler)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, runHandler)).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, runHandler)).toBeUndefined();

    // GET /pareto
    const paretoHandler =
      FallbackSimulatorController.prototype.getParetoFrontier;
    expect(Reflect.getMetadata(PATH_METADATA, paretoHandler)).toBe("pareto");
    expect(Reflect.getMetadata(METHOD_METADATA, paretoHandler)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(ROLES_KEY, paretoHandler)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, paretoHandler)).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, paretoHandler)).toBeUndefined();

    // RolesGuard denies regular USER (HTTP 403) and allows ADMIN on both routes
    const rolesGuard = new RolesGuard(new Reflector());
    expect(
      rolesGuard.canActivate(makeRoleContext(runHandler, UserRole.USER)),
    ).toBe(false);
    expect(
      rolesGuard.canActivate(makeRoleContext(paretoHandler, UserRole.USER)),
    ).toBe(false);
    expect(
      rolesGuard.canActivate(makeRoleContext(runHandler, UserRole.ADMIN)),
    ).toBe(true);
    expect(
      rolesGuard.canActivate(makeRoleContext(paretoHandler, UserRole.ADMIN)),
    ).toBe(true);
  });

  it("validates RunFallbackSimulationDto and ParetoQueryDto cleanly", async () => {
    const validRun = plainToInstance(RunFallbackSimulationDto, {
      disabledProviders: ["openai"],
      rateLimitedModels: ["gpt-4o*"],
      latencyPenaltyByProviderMs: { anthropic: 1500 },
      budgetMode: "cost_saver",
      includeLiveWorkloads: true,
      workloads: [
        {
          name: "custom-check",
          chain: [{ providerId: "openai", model: "gpt-4o-mini" }],
        },
      ],
    });
    expect(await validate(validRun)).toEqual([]);

    const invalidRun = plainToInstance(RunFallbackSimulationDto, {
      budgetMode: "invalid_mode",
    });
    expect((await validate(invalidRun)).length).toBeGreaterThan(0);

    const validPareto = plainToInstance(ParetoQueryDto, {
      dimensions: "2d",
      includeBundled: "false",
      reasoningOnly: "true",
      vendor: "openai",
    });
    expect(await validate(validPareto)).toEqual([]);
    expect(validPareto.includeBundled).toBe(false);
    expect(validPareto.reasoningOnly).toBe(true);
  });
});
