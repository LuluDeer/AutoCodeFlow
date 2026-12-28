/**
 * W44-5：上游模型降级策略编排（按档位 / 成本 / 能力与预算终态）单测。
 *
 * 替身边界：
 *  · SystemConfigService 用内存 store（findOne/upsert）；
 *  · AiProviderHealthService / AuditService 用内存假实现；
 *  · 时钟通过可注入 `now` 回调控制，零真实定时器等待、零真实网络调用。
 */
import {
  DEFAULT_FALLBACK_POLICY,
  DEFAULT_READONLY_DEGRADE_NOTICE,
  FallbackChainExhaustedError,
  LLM_GATEWAY_CAPABILITIES_CONFIG_KEY,
  fallbackPolicyConfigKey,
  normalizeFallbackPolicy,
  orderFallbackCandidates,
  parseFallbackPolicyConfig,
  type FallbackCandidateInput,
} from "./ai-fallback-policy";
import { markNonSwitchable, parseFallbackConfig } from "./ai-fallback";
import { AiFallbackService } from "./ai-fallback.service";
import { AiFallbackController } from "./ai-fallback.controller";
import type { AiProviderEntry } from "./ai-providers";
import type { ResolvedRoute, RouteOverride } from "./ai-route";

function makeRoute(
  provider: string,
  opts: Partial<ResolvedRoute> = {},
): ResolvedRoute {
  return {
    purpose: "agent",
    provider,
    model: `${provider}-model`,
    baseUrl: "https://example.com/v1",
    apiKey: "sk-test",
    maxTokens: 4_096,
    timeoutMs: 60_000,
    transport: "openai",
    supportsVideo: false,
    notes: [],
    ...opts,
  };
}

function makeHealthFake(initialCooled: string[] = []) {
  const cooled = new Set<string>(initialCooled);
  const failures = new Map<string, number>();
  return {
    cooled,
    failures,
    async cooledDownIds(ids: readonly string[]): Promise<Set<string>> {
      return new Set(ids.filter((id) => cooled.has(id)));
    },
    async recordFailure(id: string): Promise<void> {
      failures.set(id, (failures.get(id) ?? 0) + 1);
      cooled.add(id);
    },
    async recordSuccess(id: string): Promise<void> {
      cooled.delete(id);
    },
    async snapshot() {
      return [];
    },
  };
}

function makeHarness(
  store: Record<string, string> = {},
  initialCooled: string[] = [],
) {
  const systemConfig = {
    findOne: jest.fn(async (key: string) =>
      key in store ? { value: store[key] } : null,
    ),
    upsert: jest.fn(async (dto: { key: string; value: string }) => {
      store[dto.key] = dto.value;
    }),
  };
  const health = makeHealthFake(initialCooled);
  const auditLogs: Array<Record<string, unknown>> = [];
  const audit = {
    log: jest.fn(async (payload: Record<string, unknown>) => {
      auditLogs.push(payload);
    }),
  };
  const service = new AiFallbackService(
    systemConfig as never,
    health as never,
    audit as never,
  );
  const controller = new AiFallbackController(service);
  return { service, controller, systemConfig, health, audit, auditLogs, store };
}

const axios429 = { response: { status: 429 } };
const axios503 = { response: { status: 503 } };

describe("ai-fallback-policy 纯函数层", () => {
  it("parseFallbackPolicyConfig 容错缺键/脏 JSON 并钳位边界值", () => {
    expect(parseFallbackPolicyConfig(undefined)).toEqual(
      DEFAULT_FALLBACK_POLICY,
    );
    expect(parseFallbackPolicyConfig("{bad-json")).toEqual(
      DEFAULT_FALLBACK_POLICY,
    );

    expect(
      normalizeFallbackPolicy({
        strategy: "cost_optimized",
        maxRetries: 99,
        maxChainLatencyMs: 100,
        onExhausted: "degrade_readonly_notice",
        primaryTier: "REASONING",
        primaryCapabilities: ["Vision", "tools", "vision"],
      }),
    ).toEqual({
      strategy: "cost_optimized",
      maxRetries: 10,
      maxChainLatencyMs: 500,
      onExhausted: "degrade_readonly_notice",
      primaryTier: "reasoning",
      primaryCapabilities: ["vision", "tools"],
    });
  });

  it("parseFallbackConfig 保留可选 tier/relativeCost/capabilities/priority 且不污染旧条目", () => {
    const parsed = parseFallbackConfig(
      JSON.stringify({
        fallbacks: [
          {
            provider: "b1",
            model: "m1",
            tier: "reasoning",
            relativeCost: 35,
            capabilities: ["Vision", "tools"],
            priority: 5,
          },
          { provider: "b2" },
        ],
      }),
    );
    expect(parsed).toEqual([
      {
        provider: "b1",
        model: "m1",
        enabled: true,
        tier: "reasoning",
        relativeCost: 35,
        capabilities: ["vision", "tools"],
        priority: 5,
      },
      { provider: "b2", enabled: true },
    ]);
  });

  it("same_tier_first：优先同档健康候选，再平滑降级到次档位，冷却主用退到末尾", () => {
    const candidates: FallbackCandidateInput[] = [
      {
        source: "primary",
        provider: "main",
        tier: "reasoning",
        inCooldown: true,
      },
      {
        source: "fallback",
        provider: "fast-1",
        tier: "fast",
        fallbackIndex: 0,
      },
      {
        source: "fallback",
        provider: "bal-1",
        tier: "balanced",
        fallbackIndex: 1,
      },
      {
        source: "fallback",
        provider: "reas-slow",
        tier: "reasoning",
        priority: 20,
        fallbackIndex: 2,
      },
      {
        source: "fallback",
        provider: "reas-fast",
        tier: "reasoning",
        priority: 5,
        fallbackIndex: 3,
      },
      {
        source: "fallback",
        provider: "cooled-reas",
        tier: "reasoning",
        inCooldown: true,
        fallbackIndex: 4,
      },
    ];

    const res = orderFallbackCandidates(candidates, {
      strategy: "same_tier_first",
    });

    expect(res.ordered.map((c) => c.provider)).toEqual([
      "reas-fast",
      "reas-slow",
      "bal-1",
      "fast-1",
      "main",
    ]);
    expect(res.ordered[0].tierMatch).toBe("exact");
    expect(res.ordered[2].tierMatch).toBe("downgrade");
    expect(res.ordered[4].selectionReason).toBe("primary_cooldown_last_resort");
    expect(res.skipped).toEqual([
      expect.objectContaining({
        provider: "cooled-reas",
        reason: "cooldown",
      }),
    ]);
  });

  it("cost_optimized：过滤缺失能力的候选后按 relativeCost 升序排列", () => {
    const candidates: FallbackCandidateInput[] = [
      {
        source: "primary",
        provider: "main",
        capabilities: ["vision", "tools"],
        relativeCost: 90,
      },
      {
        source: "fallback",
        provider: "cheap-no-vision",
        capabilities: ["tools"],
        relativeCost: 5,
        fallbackIndex: 0,
      },
      {
        source: "fallback",
        provider: "mid-vision",
        capabilities: ["vision", "tools"],
        relativeCost: 45,
        fallbackIndex: 1,
      },
      {
        source: "fallback",
        provider: "cheap-vision",
        capabilities: ["vision", "tools"],
        relativeCost: 15,
        fallbackIndex: 2,
      },
      {
        source: "fallback",
        provider: "unpriced-vision",
        capabilities: ["vision", "tools"],
        fallbackIndex: 3,
      },
    ];

    const res = orderFallbackCandidates(
      candidates,
      { strategy: "cost_optimized" },
      { requiredCapabilities: ["vision", "tools"] },
    );

    expect(res.ordered.map((c) => c.provider)).toEqual([
      "main",
      "cheap-vision",
      "mid-vision",
      "unpriced-vision",
    ]);
    expect(res.skipped).toEqual([
      expect.objectContaining({
        provider: "cheap-no-vision",
        reason: "capability_mismatch",
        missingCapabilities: ["vision"],
      }),
    ]);
  });

  it("capability_strict：严格剔除缺能力候选并记录 capability_mismatch", () => {
    const candidates: FallbackCandidateInput[] = [
      {
        source: "primary",
        provider: "main",
        capabilities: ["tools"],
      },
      {
        source: "fallback",
        provider: "vision-ok",
        capabilities: ["tools", "vision"],
        fallbackIndex: 0,
      },
      {
        source: "fallback",
        provider: "unannotated",
        fallbackIndex: 1,
      },
    ];

    const res = orderFallbackCandidates(
      candidates,
      { strategy: "capability_strict" },
      { requiredCapabilities: ["vision", "tools"] },
    );

    expect(res.ordered.map((c) => c.provider)).toEqual(["vision-ok"]);
    expect(res.skipped).toEqual([
      expect.objectContaining({
        provider: "main",
        reason: "capability_mismatch",
        missingCapabilities: ["vision"],
      }),
      expect.objectContaining({
        provider: "unannotated",
        reason: "capability_mismatch",
        missingCapabilities: ["vision", "tools"],
      }),
    ]);
  });
});

describe("AiFallbackService 策略执行与预算闸", () => {
  it("maxRetries 预算闸：达到最大切换次数后立即停链并抛 retry_budget_exhausted", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({
        fallbacks: [{ provider: "b1" }, { provider: "b2" }, { provider: "b3" }],
      }),
      [fallbackPolicyConfigKey("agent")]: JSON.stringify({
        strategy: "sequential",
        maxRetries: 1,
        maxChainLatencyMs: 45_000,
        onExhausted: "error",
      }),
    };
    const { service, auditLogs } = makeHarness(store);
    const routes: Record<string, ResolvedRoute> = {
      main: makeRoute("main"),
      b1: makeRoute("b1"),
      b2: makeRoute("b2"),
      b3: makeRoute("b3"),
    };
    const invoke = jest
      .fn()
      .mockRejectedValueOnce(axios429)
      .mockRejectedValueOnce(axios503)
      .mockResolvedValueOnce({ content: "should not reach b2" });

    let caught: unknown;
    try {
      await service.chainNonFallback({
        purpose: "agent",
        primaryRoute: routes.main,
        resolve: async (o: RouteOverride) => routes[o.provider ?? ""] ?? null,
        invoke,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(FallbackChainExhaustedError);
    const err = caught as FallbackChainExhaustedError;
    expect(err.reason).toBe("retry_budget_exhausted");
    expect(err.retriesUsed).toBe(1);
    expect(err.maxRetries).toBe(1);
    expect(err.attempts.map((a) => a.provider)).toEqual(["main", "b1"]);
    expect(err.response).toEqual({ status: 503 });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(
      auditLogs.some(
        (l) =>
          l.action === "ai.fallback.exhausted" &&
          (l.detail as Record<string, unknown>)?.terminalReason ===
            "retry_budget_exhausted",
      ),
    ).toBe(true);
  });

  it("maxChainLatencyMs 预算闸：累计耗时超限时抛 latency_budget_exhausted 且不再切下一家", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({
        fallbacks: [{ provider: "b1" }, { provider: "b2" }],
      }),
      [fallbackPolicyConfigKey("agent")]: JSON.stringify({
        strategy: "sequential",
        maxRetries: 3,
        maxChainLatencyMs: 5_000,
        onExhausted: "degrade_readonly_notice",
      }),
    };
    const { service } = makeHarness(store);
    const routes: Record<string, ResolvedRoute> = {
      main: makeRoute("main"),
      b1: makeRoute("b1"),
      b2: makeRoute("b2"),
    };

    let fakeNow = 1_000;
    const invoke = jest.fn(async () => {
      fakeNow += 5_500;
      throw axios503;
    });

    let caught: unknown;
    try {
      await service.chainNonFallback({
        purpose: "agent",
        primaryRoute: routes.main,
        resolve: async (o: RouteOverride) => routes[o.provider ?? ""] ?? null,
        invoke,
        now: () => fakeNow,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(FallbackChainExhaustedError);
    const err = caught as FallbackChainExhaustedError;
    expect(err.reason).toBe("latency_budget_exhausted");
    expect(err.onExhausted).toBe("degrade_readonly_notice");
    expect(err.readonlyDegraded).toBe(true);
    expect(err.degradeNotice).toBe(DEFAULT_READONLY_DEGRADE_NOTICE);
    expect(err.elapsedMs).toBeGreaterThanOrEqual(5_500);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("capability_strict 结合 llmGateway.capabilities 跳过不支持视觉的候选并命中支持视觉的备选", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({
        fallbacks: [
          { provider: "text-only", model: "text-m1" },
          { provider: "vl-ok", model: "vl-m1" },
        ],
      }),
      [fallbackPolicyConfigKey("agent")]: JSON.stringify({
        strategy: "capability_strict",
        maxRetries: 3,
        maxChainLatencyMs: 45_000,
        onExhausted: "error",
      }),
      [LLM_GATEWAY_CAPABILITIES_CONFIG_KEY]: JSON.stringify({
        "main/main-model": { contextWindow: 64_000, visionSupported: true },
        "text-only/text-m1": { contextWindow: 64_000, visionSupported: false },
        "vl-ok/vl-m1": { contextWindow: 64_000, visionSupported: true },
      }),
    };
    const { service, auditLogs } = makeHarness(store);
    const routes: Record<string, ResolvedRoute> = {
      main: makeRoute("main", { model: "main-model" }),
      "text-only": makeRoute("text-only", { model: "text-m1" }),
      "vl-ok": makeRoute("vl-ok", { model: "vl-m1" }),
    };

    const invoke = jest
      .fn()
      .mockRejectedValueOnce(axios429)
      .mockResolvedValueOnce({ content: "vision ok" });

    const res = await service.chainNonFallback({
      purpose: "agent",
      primaryRoute: routes.main,
      resolve: async (o: RouteOverride) => routes[o.provider ?? ""] ?? null,
      invoke,
      requirements: { requiredCapabilities: ["vision"] },
    });

    expect(res).toEqual({ content: "vision ok" });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1][0].provider).toBe("vl-ok");
    expect(auditLogs.some((l) => l.action === "ai.fallback.routed")).toBe(true);
  });

  it("chainStream：首块前受 maxRetries 预算约束，首块后 nonSwitchable 仍原样上抛", async () => {
    const store: Record<string, string> = {
      "ai.fallbacks.agent": JSON.stringify({
        fallbacks: [{ provider: "b1" }, { provider: "b2" }],
      }),
      [fallbackPolicyConfigKey("agent")]: JSON.stringify({
        strategy: "sequential",
        maxRetries: 0,
        maxChainLatencyMs: 45_000,
        onExhausted: "error",
      }),
    };
    const { service } = makeHarness(store);
    const routes = {
      main: makeRoute("main"),
      b1: makeRoute("b1"),
      b2: makeRoute("b2"),
    };

    // maxRetries=0 时首块前失败不再切换 b1，抛 retry_budget_exhausted
    await expect(
      service.chainStream(
        {
          purpose: "agent",
          primaryRoute: routes.main,
          resolve: async (o) =>
            routes[o.provider as keyof typeof routes] ?? null,
        },
        jest.fn().mockRejectedValueOnce(axios429),
      ),
    ).rejects.toMatchObject({ reason: "retry_budget_exhausted" });

    // 首块后失败仍原样上抛，绝不包装吞掉原异常引用
    const midErr = markNonSwitchable(new Error("mid-stream broken"));
    await expect(
      service.chainStream(
        {
          purpose: "agent",
          primaryRoute: routes.main,
          resolve: async (o) =>
            routes[o.provider as keyof typeof routes] ?? null,
        },
        jest.fn().mockRejectedValueOnce(midErr),
      ),
    ).rejects.toBe(midErr);
  });
});

describe("AiFallbackController 策略读写与 Dry-run 模拟", () => {
  const registry: AiProviderEntry[] = [
    {
      id: "main",
      label: "Main",
      transport: "openai",
      baseUrl: "https://main.example/v1",
      model: "main-r1",
      maxTokens: 8192,
      timeoutMs: 60_000,
      supportsVideo: true,
      enabled: true,
    },
    {
      id: "cheap-a",
      label: "Cheap A",
      transport: "openai",
      baseUrl: "https://a.example/v1",
      model: "a-v1",
      maxTokens: 4096,
      timeoutMs: 60_000,
      supportsVideo: false,
      enabled: true,
    },
    {
      id: "vision-b",
      label: "Vision B",
      transport: "openai",
      baseUrl: "https://b.example/v1",
      model: "b-vl",
      maxTokens: 4096,
      timeoutMs: 60_000,
      supportsVideo: true,
      enabled: true,
    },
    {
      id: "vision-c",
      label: "Vision C",
      transport: "openai",
      baseUrl: "https://c.example/v1",
      model: "c-vl",
      maxTokens: 4096,
      timeoutMs: 60_000,
      supportsVideo: true,
      enabled: true,
    },
  ];

  it("GET/PUT /policy 与 POST /simulate 端到端契约（零副作用预演）", async () => {
    const store: Record<string, string> = {
      "ai.providers": JSON.stringify(registry),
      "ai.routes.agent.provider": "main",
    };
    const { controller, systemConfig } = makeHarness(store);

    // 1. 保存含档位/成本/能力元数据的备选链
    await controller.save({
      purpose: "agent",
      fallbacks: [
        {
          provider: "cheap-a",
          tier: "fast",
          relativeCost: 10,
          capabilities: ["tools"],
        },
        {
          provider: "vision-b",
          tier: "balanced",
          relativeCost: 40,
          capabilities: ["tools", "vision"],
        },
        {
          provider: "vision-c",
          tier: "reasoning",
          relativeCost: 20,
          capabilities: ["tools", "vision"],
        },
      ],
    });

    // 2. 保存策略并回读
    const savedView = await controller.savePolicy({
      purpose: "agent",
      strategy: "cost_optimized",
      maxRetries: 1,
      maxChainLatencyMs: 30_000,
      onExhausted: "degrade_readonly_notice",
      primaryTier: "reasoning",
    });
    expect(savedView.purpose).toBe("agent");
    expect(savedView.policy).toEqual({
      strategy: "cost_optimized",
      maxRetries: 1,
      maxChainLatencyMs: 30_000,
      onExhausted: "degrade_readonly_notice",
      primaryTier: "reasoning",
    });

    const fetched = await controller.getPolicy({ purpose: "agent" });
    expect(fetched.policy).toEqual(savedView.policy);

    // 3. Dry-run 模拟：主用 main 不可用 + 需要 vision 能力
    const upsertCallsBeforeSim = systemConfig.upsert.mock.calls.length;
    const sim = await controller.simulate({
      purpose: "agent",
      requiredCapabilities: ["vision"],
      unavailableProviders: ["main"],
      simulatedAttemptLatencyMs: 12_000,
    });

    // simulate 必须零写库副作用
    expect(systemConfig.upsert).toHaveBeenCalledTimes(upsertCallsBeforeSim);
    // cost_optimized 下：cheap-a 缺 vision 被剔除；vision-c(cost 20) 排在 vision-b(cost 40) 前；冷却主用 main 退到末尾
    expect(sim.candidates.map((c) => c.provider)).toEqual([
      "vision-c",
      "vision-b",
      "main",
    ]);
    expect(sim.skipped).toEqual([
      expect.objectContaining({
        provider: "cheap-a",
        reason: "capability_mismatch",
        missingCapabilities: ["vision"],
      }),
    ]);
    // maxRetries=1 → 仅前 2 个在切换预算内，第 3 个被 retry 预算截断
    expect(sim.candidates.map((c) => c.withinRetryBudget)).toEqual([
      true,
      true,
      false,
    ]);
    expect(sim.terminalPrediction.executableCount).toBe(2);
    expect(sim.terminalPrediction.truncatedByRetryBudget).toBe(1);
    expect(sim.terminalPrediction.ifAllFailReason).toBe(
      "retry_budget_exhausted",
    );
    expect(sim.terminalPrediction.onExhausted).toBe("degrade_readonly_notice");
    expect(sim.terminalPrediction.degradeNotice).toBe(
      DEFAULT_READONLY_DEGRADE_NOTICE,
    );
  });
});
