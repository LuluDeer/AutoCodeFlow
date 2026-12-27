import "reflect-metadata";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { LEGACY_DEFAULTS } from "../../../ai/ai-providers";
import type { AiService } from "../../../ai/ai.service";
import type { ApiKey } from "../../../api-keys/entities/api-key.entity";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import type { SystemConfigService } from "../../../config/config.service";
import { SystemConfig } from "../../../config/entities/system-config.entity";
import { UserRole } from "../../../users/entities/user.entity";
import type { LlmGatewayAliasService } from "../../llm-gateway-alias.service";
import type {
  LlmGatewayBudgetService,
  ModelPriceView,
} from "../../llm-gateway-budget.service";
import type { LlmGatewayPolicyService } from "../../llm-gateway-policy.service";
import { LlmGatewayRoutingService } from "../../llm-gateway-routing.service";
import {
  BUNDLED_MODEL_CATALOG,
  matchBundledModel,
} from "../bundled-model-catalog";
import { CatalogSyncController } from "../catalog-sync.controller";
import { CatalogSyncService } from "../catalog-sync.service";
import {
  computeTariffCostPreview,
  evaluateOffPeakMultiplier,
  type OffPeakTariffWindow,
} from "../offpeak-tariff.util";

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

function createHarness(opts?: {
  initialConfigs?: Record<string, string>;
  providers?: ProviderView[];
  aliases?: Record<string, { providerId: string; model: string }>;
  prices?: ModelPriceView[];
  apiKeys?: Partial<ApiKey>[];
  policies?: Awaited<ReturnType<LlmGatewayPolicyService["listPolicies"]>>;
  spendSummary?: Awaited<
    ReturnType<LlmGatewayBudgetService["getSpendSummary"]>
  >;
  testProviderImpl?: AiService["testProvider"];
}) {
  const store = new Map<string, string>(
    Object.entries(opts?.initialConfigs ?? {}),
  );
  const findOne = jest.fn(async (key: string) => {
    if (!store.has(key)) {
      throw new Error(`Config not found: ${key}`);
    }
    return Object.assign(new SystemConfig(), { key, value: store.get(key) });
  });
  const upsert = jest.fn(async (dto: { key: string; value?: string }) => {
    store.set(dto.key, dto.value ?? "");
    return Object.assign(new SystemConfig(), dto);
  });
  const systemConfig: Pick<SystemConfigService, "findOne" | "upsert"> = {
    findOne,
    upsert,
  };

  const listProviderViews = jest.fn(async () => ({
    providers: opts?.providers ?? [],
    errors: [],
  }));
  const testProvider = jest.fn(
    opts?.testProviderImpl ??
      (async ({ providerId }) => ({
        ok: true,
        provider: providerId ?? null,
        model: null,
        purpose: "agent" as const,
        latencyMs: 42,
        message: "ok",
        errorCode: null,
        preview: "ok",
      })),
  );
  const ai: Pick<AiService, "listProviderViews" | "testProvider"> = {
    listProviderViews,
    testProvider,
  };

  const aliasMap = opts?.aliases ?? {};
  const aliases: Pick<LlmGatewayAliasService, "readAliasMap" | "resolve"> = {
    readAliasMap: jest.fn(async () => aliasMap),
    resolve: jest.fn(async (requested: string) => {
      const hit = aliasMap[requested];
      if (hit) {
        return {
          providerId: hit.providerId,
          model: hit.model,
          aliasKey: requested,
        };
      }
      return { providerId: null, model: requested, aliasKey: null };
    }),
  };

  const priceList = [...(opts?.prices ?? [])];
  const upsertPrice = jest.fn(
    async (dto: {
      provider: string;
      model: string;
      inputMicroUsdPer1k: number;
      outputMicroUsdPer1k: number;
      cacheReadMicroUsdPer1k?: number | null;
    }) => {
      const view: ModelPriceView = {
        id: `price-${dto.provider}-${dto.model}`,
        provider: dto.provider,
        model: dto.model,
        inputMicroUsdPer1k: dto.inputMicroUsdPer1k,
        outputMicroUsdPer1k: dto.outputMicroUsdPer1k,
        cacheReadMicroUsdPer1k: dto.cacheReadMicroUsdPer1k ?? null,
        cacheWriteMicroUsdPer1k: null,
        tieredPricing: null,
        effectiveFrom: new Date().toISOString(),
      };
      priceList.push(view);
      return view;
    },
  );
  const budget: Pick<
    LlmGatewayBudgetService,
    "listPrices" | "upsertPrice" | "getSpendSummary"
  > = {
    listPrices: jest.fn(async () => [...priceList]),
    upsertPrice,
    getSpendSummary: jest.fn(async () => opts?.spendSummary ?? []),
  };

  const policies: Pick<LlmGatewayPolicyService, "listPolicies"> = {
    listPolicies: jest.fn(async () => opts?.policies ?? []),
  };

  const apiKeyRepo = {
    find: jest.fn(async ({ where }: { where: { userId: number } }) =>
      (opts?.apiKeys ?? []).filter((k) => k.userId === where.userId),
    ),
  };

  const auditLogs: AuditLogPayload[] = [];
  const audit: Pick<AuditService, "log"> = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  };

  const service = new CatalogSyncService(
    systemConfig as SystemConfigService,
    ai as AiService,
    aliases as LlmGatewayAliasService,
    budget as LlmGatewayBudgetService,
    policies as LlmGatewayPolicyService,
    apiKeyRepo as unknown as never,
    audit as AuditService,
  );

  const routingService = new LlmGatewayRoutingService(
    systemConfig as SystemConfigService,
    ai as AiService,
  );

  return {
    service,
    routingService,
    store,
    findOne,
    upsert,
    listProviderViews,
    testProvider,
    upsertPrice,
    auditLogs,
    audit,
  };
}

describe("Bundled Model Catalog pattern matching", () => {
  it.each([
    ["gpt-4o", "gpt-4o*"],
    ["openai/gpt-4o-2024-11-20", "gpt-4o*"],
    ["gpt-4o-mini-2024-07-18", "gpt-4o-mini*"],
    ["gpt-4.1-2025-04-14", "gpt-4.1*"],
    ["gpt-4.1-mini", "gpt-4.1-mini*"],
    ["o3-2025-04-16", "o3*"],
    ["o3-mini-high", "o3-mini*"],
    ["o4-mini", "o4-mini"],
    ["openai/o4-mini-2025-04-16", "o4-mini"],
    ["claude-3-5-sonnet-20241022", "claude-3-5*"],
    ["claude-3-5-haiku-20241022", "claude-3-5-haiku*"],
    ["claude-3-7-sonnet-20250219", "claude-3-7*"],
    ["anthropic/claude-sonnet-4-20250514", "claude-sonnet-4*"],
    ["claude-opus-4-20250514", "claude-opus-4*"],
    ["gemini-2.5-pro-preview-05-06", "gemini-2.5-pro*"],
    ["gemini-2.5-flash-preview", "gemini-2.5-flash*"],
    ["deepseek-chat", "deepseek-chat"],
    ["deepseek/deepseek-reasoner", "deepseek-reasoner"],
    ["qwen-max-latest", "qwen-max*"],
    ["qwen-vl-max", "qwen-vl*"],
    ["qwen2.5:14b", "qwen*"],
    ["qwen3-235b-a22b", "qwen3*"],
    ["glm-4-plus", "glm-4*"],
    ["glm-4-flash", "glm-4-flash*"],
    ["glm-4v-plus", "glm-4v*"],
    ["meta-llama/llama-3.3-70b-instruct", "llama-3*"],
    ["Meta-Llama-3.1-8B-Instruct", "llama-3*"],
  ])("matches %s -> %s", (modelId, expectedPattern) => {
    const matched = matchBundledModel(modelId);
    expect(matched).not.toBeNull();
    expect(matched?.modelPattern).toBe(expectedPattern);
  });

  it("returns null for unmatched custom models", () => {
    expect(matchBundledModel("custom-internal-v1")).toBeNull();
    expect(matchBundledModel("provider/unknown-llm")).toBeNull();
    expect(matchBundledModel("   ")).toBeNull();
  });

  it("exposes complete required metadata fields on every bundled entry", () => {
    expect(BUNDLED_MODEL_CATALOG.length).toBeGreaterThanOrEqual(14);
    for (const entry of BUNDLED_MODEL_CATALOG) {
      expect(entry.modelPattern.length).toBeGreaterThan(0);
      expect(entry.contextWindow).toBeGreaterThan(0);
      expect(entry.maxOutputTokens).toBeGreaterThan(0);
      expect(typeof entry.visionSupported).toBe("boolean");
      expect(typeof entry.toolCallingSupported).toBe("boolean");
      expect(typeof entry.reasoningSupported).toBe("boolean");
      expect(typeof entry.promptCacheSupported).toBe("boolean");
      expect(Array.isArray(entry.effortLevels)).toBe(true);
      expect(entry.defaultInputMicroUsdPer1M).toBeGreaterThan(0);
      expect(entry.defaultOutputMicroUsdPer1M).toBeGreaterThan(0);
    }
  });
});

describe("Off-peak tariff evaluator & cost preview", () => {
  const shanghaiOffPeak: OffPeakTariffWindow = {
    name: "cn-offpeak-50",
    timezone: "Asia/Shanghai",
    startTime: "00:30",
    endTime: "08:30",
    multiplier: 0.5,
  };

  it("evaluates Asia/Shanghai 00:30-08:30 boundary inclusively at start and exclusively at end", () => {
    // 16:29 UTC = 00:29 Asia/Shanghai (peak)
    expect(
      evaluateOffPeakMultiplier("2026-12-26T16:29:00.000Z", [shanghaiOffPeak])
        .isOffPeak,
    ).toBe(false);

    // 16:30 UTC = 00:30 Asia/Shanghai (off-peak start, inclusive)
    const atStart = evaluateOffPeakMultiplier("2026-12-26T16:30:00.000Z", [
      shanghaiOffPeak,
    ]);
    expect(atStart.isOffPeak).toBe(true);
    expect(atStart.multiplier).toBe(0.5);
    expect(atStart.discountPercent).toBe(50);
    expect(atStart.evaluatedLocalTime).toBe("00:30 (Asia/Shanghai)");

    // 00:29 UTC = 08:29 Asia/Shanghai (still off-peak)
    expect(
      evaluateOffPeakMultiplier("2026-12-27T00:29:00.000Z", [shanghaiOffPeak])
        .isOffPeak,
    ).toBe(true);

    // 00:30 UTC = 08:30 Asia/Shanghai (end, exclusive -> peak)
    const atEnd = evaluateOffPeakMultiplier("2026-12-27T00:30:00.000Z", [
      shanghaiOffPeak,
    ]);
    expect(atEnd.isOffPeak).toBe(false);
    expect(atEnd.multiplier).toBe(1);
  });

  it("supports overnight wrap windows (startTime > endTime) across midnight and daysOfWeek", () => {
    const overnightNy: OffPeakTariffWindow = {
      name: "ny-friday-overnight",
      timezone: "America/New_York",
      startTime: "22:00",
      endTime: "06:00",
      multiplier: 0.25,
      daysOfWeek: [5], // Friday night into Saturday 06:00 EST (UTC-5 in Dec)
    };

    // Friday 2026-12-25 23:00 EST = 2026-12-26T04:00:00Z -> active
    const fridayNight = evaluateOffPeakMultiplier("2026-12-26T04:00:00.000Z", [
      overnightNy,
    ]);
    expect(fridayNight.isOffPeak).toBe(true);
    expect(fridayNight.multiplier).toBe(0.25);

    // Saturday 2026-12-26 02:30 EST = 2026-12-26T07:30:00Z -> active (belongs to Friday shift)
    const earlySaturday = evaluateOffPeakMultiplier(
      "2026-12-26T07:30:00.000Z",
      [overnightNy],
    );
    expect(earlySaturday.isOffPeak).toBe(true);
    expect(earlySaturday.multiplier).toBe(0.25);

    // Saturday 2026-12-26 23:00 EST = 2026-12-27T04:00:00Z -> NOT Friday -> peak
    expect(
      evaluateOffPeakMultiplier("2026-12-27T04:00:00.000Z", [overnightNy])
        .isOffPeak,
    ).toBe(false);

    // Friday 2026-12-25 02:00 EST = 2026-12-25T07:00:00Z -> belongs to Thursday -> peak
    expect(
      evaluateOffPeakMultiplier("2026-12-25T07:00:00.000Z", [overnightNy])
        .isOffPeak,
    ).toBe(false);
  });

  it("picks the steepest discount when multiple off-peak windows overlap", () => {
    const result = evaluateOffPeakMultiplier("2026-12-26T18:00:00.000Z", [
      shanghaiOffPeak,
      {
        name: "deep-offpeak-25",
        timezone: "Asia/Shanghai",
        startTime: "01:00",
        endTime: "05:00",
        multiplier: 0.25,
      },
    ]);
    expect(result.multiplier).toBe(0.25);
    expect(result.discountPercent).toBe(75);
    expect(result.matchedWindow?.name).toBe("deep-offpeak-25");
    expect(result.matchedWindows).toHaveLength(2);
  });

  it("computes exact integer micro-USD cost with prompt cache & off-peak discount", () => {
    // 1M total input (400k cached @ 70k/1M, 600k uncached @ 270k/1M) + 200k output @ 1.1M/1M
    // baseInput = 600k*270k/1M + 400k*70k/1M = 162_000 + 28_000 = 190_000
    // baselineAllInput = 270_000 -> cacheSavings = 80_000
    // baseOutput = 200k*1_100k/1M = 220_000
    // baseTotal = 410_000
    // at 0.5x -> discountedTotal = 205_000, offPeakSavings = 205_000, totalSavings = 285_000
    const cost = computeTariffCostPreview({
      inputTokens: 1_000_000,
      cachedInputTokens: 400_000,
      outputTokens: 200_000,
      inputMicroUsdPer1M: 270_000,
      outputMicroUsdPer1M: 1_100_000,
      cacheReadMicroUsdPer1M: 70_000,
      multiplier: 0.5,
    });
    expect(cost.tokens).toEqual({
      inputTokens: 1_000_000,
      uncachedInputTokens: 600_000,
      cachedInputTokens: 400_000,
      outputTokens: 200_000,
    });
    expect(cost.baseCost.inputMicroUsd).toBe(190_000);
    expect(cost.baseCost.outputMicroUsd).toBe(220_000);
    expect(cost.baseCost.totalMicroUsd).toBe(410_000);
    expect(cost.baseCost.cacheSavingsMicroUsd).toBe(80_000);
    expect(cost.discountedCost.totalMicroUsd).toBe(205_000);
    expect(
      cost.discountedCost.inputMicroUsd + cost.discountedCost.outputMicroUsd,
    ).toBe(cost.discountedCost.totalMicroUsd);
    expect(cost.discountedCost.offPeakSavingsMicroUsd).toBe(205_000);
    expect(cost.discountedCost.totalSavingsMicroUsd).toBe(285_000);
  });
});

describe("CatalogSyncService", () => {
  it("defaults to dryRun=true without writing system_configs or audit logs", async () => {
    const h = createHarness({
      providers: [
        makeProvider({
          id: "openai",
          model: "gpt-4o",
          allowedModels: ["gpt-4o", "o4-mini", "internal-custom-llm"],
        }),
      ],
      initialConfigs: {
        [CatalogSyncService.CONFIG_KEY_CAPABILITIES]: JSON.stringify({
          "openai/gpt-4o": {
            contextWindow: 64_000,
            visionSupported: false,
            lockedByAdmin: false,
          },
          "openai/o4-mini": {
            contextWindow: 99_999,
            visionSupported: false,
            lockedByAdmin: true,
          },
        }),
      },
    });

    const result = await h.service.syncCatalog({});
    expect(result.dryRun).toBe(true);
    expect(result.added).toHaveLength(0);
    expect(result.updated).toHaveLength(1);
    expect(result.updated[0].capabilityKey).toBe("openai/gpt-4o");
    expect(result.updated[0].before?.contextWindow).toBe(64_000);
    expect(result.updated[0].after.contextWindow).toBe(128_000);
    expect(result.updated[0].changedFields).toContain("contextWindow");
    expect(result.updated[0].changedFields).toContain("visionSupported");

    expect(result.skippedLocked).toHaveLength(1);
    expect(result.skippedLocked[0].capabilityKey).toBe("openai/o4-mini");
    expect(result.skippedLocked[0].reason).toBe("locked_by_admin");
    expect(result.skippedLocked[0].current.contextWindow).toBe(99_999);

    expect(result.unmatchedModels).toEqual([
      {
        capabilityKey: "openai/internal-custom-llm",
        providerId: "openai",
        model: "internal-custom-llm",
        reason: "no_bundled_pattern_match",
      },
    ]);

    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.auditLogs).toHaveLength(0);
  });

  it("persists changes, NEVER overwrites lockedByAdmin rows (even when overwriteUnlockedOnly=false), stays routing-compatible, and writes AuditService.log", async () => {
    const h = createHarness({
      providers: [
        makeProvider({
          id: "openai",
          model: "gpt-4o",
          allowedModels: ["gpt-4o", "o4-mini"],
        }),
        makeProvider({
          id: "deepseek",
          model: "deepseek-reasoner",
        }),
      ],
      initialConfigs: {
        [CatalogSyncService.CONFIG_KEY_CAPABILITIES]: JSON.stringify({
          "openai/gpt-4o": {
            contextWindow: 32_000,
            visionSupported: false,
          },
          "openai/o4-mini": {
            contextWindow: 50_000,
            visionSupported: false,
            lockedByAdmin: true,
          },
          "custom/preserved": {
            contextWindow: 8_192,
            visionSupported: false,
          },
        }),
      },
    });

    const live = await h.service.syncCatalog(
      { dryRun: false, overwriteUnlockedOnly: false },
      { userId: 7, username: "admin", ip: "10.0.0.1" },
    );

    expect(live.dryRun).toBe(false);
    expect(live.added.map((a) => a.capabilityKey)).toEqual([
      "deepseek/deepseek-reasoner",
    ]);
    expect(live.updated.map((u) => u.capabilityKey)).toEqual(["openai/gpt-4o"]);
    expect(live.skippedLocked.map((s) => s.capabilityKey)).toEqual([
      "openai/o4-mini",
    ]);

    // Verify locked entry & unrelated entry preserved verbatim in persisted JSON
    const persistedCaps = JSON.parse(
      h.store.get(CatalogSyncService.CONFIG_KEY_CAPABILITIES)!,
    );
    expect(persistedCaps["openai/o4-mini"]).toEqual({
      contextWindow: 50_000,
      visionSupported: false,
      lockedByAdmin: true,
    });
    expect(persistedCaps["custom/preserved"]).toEqual({
      contextWindow: 8_192,
      visionSupported: false,
    });
    expect(persistedCaps["openai/gpt-4o"].contextWindow).toBe(128_000);
    expect(persistedCaps["deepseek/deepseek-reasoner"].reasoningSupported).toBe(
      true,
    );

    // Verify backward compatibility with LlmGatewayRoutingService.readCapabilities()
    const routingCaps = await h.routingService.readCapabilities();
    expect(routingCaps["openai/gpt-4o"]).toEqual({
      contextWindow: 128_000,
      visionSupported: true,
    });
    expect(routingCaps["openai/o4-mini"]).toEqual({
      contextWindow: 50_000,
      visionSupported: false,
    });
    expect(routingCaps["deepseek/deepseek-reasoner"]).toEqual({
      contextWindow: 128_000,
      visionSupported: false,
    });

    // Verify audit log written with action llm_gateway.catalog.sync
    expect(h.auditLogs).toHaveLength(1);
    expect(h.auditLogs[0]).toMatchObject({
      userId: 7,
      username: "admin",
      ip: "10.0.0.1",
      action: "llm_gateway.catalog.sync",
      resource: "llm_gateway_catalog",
      result: "success",
      detail: expect.objectContaining({
        addedCount: 1,
        updatedCount: 1,
        skippedLockedCount: 1,
        lockedProtectionEnforced: true,
      }),
    });

    // Idempotent second sync produces 0 added/updated and 2 unchanged
    const second = await h.service.syncCatalog({ dryRun: true });
    expect(second.added).toHaveLength(0);
    expect(second.updated).toHaveLength(0);
    expect(second.skippedLocked).toHaveLength(1);
    expect(second.unchangedCount).toBe(2);
  });

  it("respects lockedByAdmin persisted in catalogMeta even if capabilities row stripped extra keys", async () => {
    const h = createHarness({
      providers: [makeProvider({ id: "anthropic", model: "claude-sonnet-4" })],
      initialConfigs: {
        [CatalogSyncService.CONFIG_KEY_CAPABILITIES]: JSON.stringify({
          "anthropic/claude-sonnet-4": {
            contextWindow: 100_000,
            visionSupported: false,
          },
        }),
        [CatalogSyncService.CONFIG_KEY_CATALOG_META]: JSON.stringify({
          "anthropic/claude-sonnet-4": {
            contextWindow: 100_000,
            visionSupported: false,
            lockedByAdmin: true,
          },
        }),
      },
    });

    const res = await h.service.syncCatalog({ dryRun: false });
    expect(res.updated).toHaveLength(0);
    expect(res.skippedLocked).toHaveLength(1);
    expect(res.skippedLocked[0].capabilityKey).toBe(
      "anthropic/claude-sonnet-4",
    );
  });

  it("probes providers safely when includeProviderProbe=true and seeds missing prices only when requested", async () => {
    const h = createHarness({
      providers: [
        makeProvider({ id: "openai", model: "gpt-4o" }),
        makeProvider({ id: "broken", model: "qwen-max" }),
      ],
      prices: [
        {
          id: "existing-openai",
          provider: "openai",
          model: "gpt-4o",
          inputMicroUsdPer1k: 2_500,
          outputMicroUsdPer1k: 10_000,
          cacheReadMicroUsdPer1k: 1_250,
          cacheWriteMicroUsdPer1k: null,
          tieredPricing: null,
          effectiveFrom: "2026-01-01T00:00:00.000Z",
        },
      ],
      testProviderImpl: async ({ providerId }) => {
        if (providerId === "broken") {
          throw new Error("ECONNREFUSED");
        }
        return {
          ok: true,
          provider: "openai",
          model: "gpt-4.1-mini",
          purpose: "agent",
          latencyMs: 18,
          message: "ok",
          errorCode: null,
          preview: "ok",
        };
      },
    });

    const res = await h.service.syncCatalog({
      dryRun: false,
      includeProviderProbe: true,
      seedMissingPrices: true,
    });

    expect(res.probeResults).toHaveLength(2);
    expect(res.probeResults?.find((p) => p.providerId === "openai")).toEqual(
      expect.objectContaining({ ok: true, discoveredModel: "gpt-4.1-mini" }),
    );
    expect(res.probeResults?.find((p) => p.providerId === "broken")).toEqual(
      expect.objectContaining({ ok: false, errorCode: "PROBE_ERROR" }),
    );

    // Discovered gpt-4.1-mini added alongside gpt-4o and qwen-max
    expect(res.added.map((a) => a.capabilityKey)).toEqual([
      "broken/qwen-max",
      "openai/gpt-4.1-mini",
      "openai/gpt-4o",
    ]);

    // Existing price openai/gpt-4o was NOT overwritten; only missing ones seeded
    expect(h.upsertPrice).toHaveBeenCalledTimes(2);
    expect(h.upsertPrice).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "openai", model: "gpt-4.1-mini" }),
    );
    expect(h.upsertPrice).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "broken", model: "qwen-max" }),
    );
  });

  it("previews tariff using bundled catalog + off-peak templates and prefers DB ModelPrice when present", async () => {
    const h = createHarness({
      prices: [
        {
          id: "p1",
          provider: "openai",
          model: "gpt-4o",
          inputMicroUsdPer1k: 2_000, // custom negotiated $2/1M instead of $2.50/1M
          outputMicroUsdPer1k: 8_000,
          cacheReadMicroUsdPer1k: 500,
          cacheWriteMicroUsdPer1k: null,
          tieredPricing: null,
          effectiveFrom: "2026-01-01T00:00:00.000Z",
        },
      ],
    });

    // 1. DeepSeek reasoner falls back to bundled catalog & hits 0.25x template at 02:00 Asia/Shanghai
    const deepseek = await h.service.previewTariff({
      modelId: "deepseek-reasoner",
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      at: "2026-12-26T18:00:00.000Z", // 02:00 Asia/Shanghai
    });
    expect(deepseek.pricingSource).toBe("bundled_catalog");
    expect(deepseek.matchedPattern).toBe("deepseek-reasoner");
    expect(deepseek.offPeak.isOffPeak).toBe(true);
    expect(deepseek.offPeak.multiplier).toBe(0.25);
    expect(deepseek.baseCost.totalMicroUsd).toBe(550_000 + 2_190_000);
    expect(deepseek.discountedCost.totalMicroUsd).toBe(
      Math.ceil((550_000 + 2_190_000) * 0.25),
    );

    // 2. OpenAI gpt-4o uses configured ModelPrice table
    const customPriced = await h.service.previewTariff({
      modelId: "openai/gpt-4o",
      inputTokens: 1_000_000,
      cachedInputTokens: 500_000,
      outputTokens: 500_000,
      at: "2026-12-26T12:00:00.000Z",
      offPeakWindows: [], // explicitly disable off-peak
    });
    expect(customPriced.pricingSource).toBe("model_price_table");
    expect(customPriced.offPeak.isOffPeak).toBe(false);
    // 500k*2M/1M + 500k*500k/1M + 500k*8M/1M = 1_000_000 + 250_000 + 4_000_000 = 5_250_000
    expect(customPriced.baseCost.totalMicroUsd).toBe(5_250_000);
    expect(customPriced.discountedCost.totalMicroUsd).toBe(5_250_000);

    // 3. Unknown model rejects cleanly
    await expect(
      h.service.previewTariff({
        modelId: "nonexistent-model-xyz",
        inputTokens: 100,
        outputTokens: 100,
      }),
    ).rejects.toMatchObject({ errorCode: "LLM_GATEWAY_TARGET_UNKNOWN" });

    // 4. Invalid timezone rejects cleanly
    await expect(
      h.service.previewTariff({
        modelId: "gpt-4o",
        inputTokens: 100,
        outputTokens: 100,
        offPeakWindows: [
          {
            timezone: "Mars/Olympus_Mons",
            startTime: "00:00",
            endTime: "06:00",
            multiplier: 0.5,
          },
        ],
      }),
    ).rejects.toMatchObject({ errorCode: "LLM_GATEWAY_REQUEST_INVALID" });
  });

  it("returns strictly user-scoped non-revoked API key limits in getMyLimits", async () => {
    const h = createHarness({
      apiKeys: [
        {
          id: 10,
          userId: 42,
          name: "my-prod-key",
          keyPrefix: "acf_10aa",
          scope: "manage",
          expiresAt: null,
          revokedAt: null,
        },
        {
          id: 11,
          userId: 42,
          name: "revoked-key",
          keyPrefix: "acf_11bb",
          scope: "readonly",
          expiresAt: null,
          revokedAt: new Date("2026-01-01T00:00:00.000Z"),
        },
        {
          id: 12,
          userId: 99,
          name: "other-user-key",
          keyPrefix: "acf_12cc",
          scope: "manage",
          expiresAt: null,
          revokedAt: null,
        },
      ],
      policies: [
        {
          apiKeyId: 10,
          name: "my-prod-key",
          keyPrefix: "acf_10aa",
          scope: "manage",
          allowedModels: ["gpt-4o", "deepseek-chat"],
          requestsPerMinute: 60,
          maxConcurrentRequests: 4,
          enabled: true,
          expiresAt: null,
          spendCapPeriod: "month",
          spendCapMicroUsd: 10_000_000,
        },
      ],
      spendSummary: [
        {
          apiKeyId: 10,
          name: "my-prod-key",
          keyPrefix: "acf_10aa",
          period: "month",
          spendMicroUsd: 2_500_000,
          capMicroUsd: 10_000_000,
          callCount: 125,
        },
      ],
    });

    const limits = await h.service.getMyLimits(42);
    expect(limits.userId).toBe(42);
    expect(limits.totalKeys).toBe(1);
    expect(limits.activeKeys).toBe(1);
    expect(limits.totalSpendMicroUsd).toBe(2_500_000);
    expect(limits.keys[0]).toMatchObject({
      apiKeyId: 10,
      name: "my-prod-key",
      requestsPerMinute: 60,
      maxConcurrentRequests: 4,
      spendCapMicroUsd: 10_000_000,
      spendMicroUsd: 2_500_000,
      remainingMicroUsd: 7_500_000,
      utilizationRatio: 0.25,
      callCount: 125,
    });
  });

  it("enforces strict @Roles and zero @WriteGuard decorators on CatalogSyncController", () => {
    const proto = CatalogSyncController.prototype;
    expect(Reflect.getMetadata(ROLES_KEY, proto.getBundledCatalog)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.syncCatalog)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.previewTariff)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.getMyLimits)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);

    // No @WriteGuard on controller or any handler
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, CatalogSyncController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, proto.getBundledCatalog),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, proto.syncCatalog),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, proto.previewTariff),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, proto.getMyLimits),
    ).toBeUndefined();
  });

  it("extractClientIp honors Express req.ip and ignores spoofable X-Forwarded-For headers", async () => {
    const syncSpy = jest.fn(async () => ({
      dryRun: true,
      syncedAt: new Date().toISOString(),
      added: [],
      updated: [],
      skippedLocked: [],
      unmatchedModels: [],
      unchangedCount: 0,
      seededPricesCount: 0,
    }));
    const controller = new CatalogSyncController({
      syncCatalog: syncSpy,
    } as unknown as CatalogSyncService);

    await controller.syncCatalog(
      { dryRun: true },
      {
        id: 1,
        username: "admin",
        email: "admin@test.local",
        role: UserRole.ADMIN,
        isActive: true,
      },
      {
        ip: "  198.51.100.10  ",
        headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" },
      },
    );
    expect(syncSpy).toHaveBeenLastCalledWith(
      { dryRun: true },
      expect.objectContaining({ ip: "198.51.100.10" }),
    );

    await controller.syncCatalog({ dryRun: true }, undefined, {
      ip: "   ",
      headers: { "x-forwarded-for": "1.2.3.4" },
    });
    expect(syncSpy).toHaveBeenLastCalledWith(
      { dryRun: true },
      expect.objectContaining({ ip: undefined }),
    );
  });
});
