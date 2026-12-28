// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 950 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import {
  fallbackConfigKey,
  parseFallbackConfig,
  type FallbackEntry,
} from "../../ai/ai-fallback";
import {
  AiProviderHealthService,
  type ProviderHealthView,
} from "../../ai/ai-provider-health";
import {
  AI_PURPOSES,
  isModelAllowed,
  type AiProviderEntry,
  type AiPurpose,
} from "../../ai/ai-providers";
import type { ProviderViewWithDeny } from "../../ai/ai-egress.util";
import { AiService } from "../../ai/ai.service";
import { CognitiveProfilesService } from "../../ai/cognitive-profiles/cognitive-profiles.service";
import {
  COGNITIVE_MODEL_SLOTS,
  isSafetyFlooredSlot,
  type CognitiveModelSlot,
  type CognitiveProfilesConfig,
  type CognitiveSlotPolicy,
} from "../../ai/cognitive-profiles/cognitive-profiles.types";
import { SystemConfigService } from "../../config/config.service";
import {
  BUNDLED_MODEL_CATALOG_VERSION,
  matchBundledModel,
} from "../catalog-sync/bundled-model-catalog";
import {
  resolveAliasChain,
  type LlmGatewayAliasMap,
} from "../llm-gateway-alias";
import { LlmGatewayAliasService } from "../llm-gateway-alias.service";
import {
  LlmGatewayBudgetService,
  type ModelPriceView,
} from "../llm-gateway-budget.service";
import { LlmGatewayRoutingVariantsService } from "../llm-gateway-routing-variants.service";
import type { CandidateLatencyMetric } from "../llm-gateway-strategy.util";
import type {
  FallbackSimulationResponseDto,
  ParetoAvailableProviderDto,
  ParetoFrontierResponseDto,
  ParetoQueryDto,
  RunFallbackSimulationDto,
  SimulationWorkloadInputDto,
} from "./dto/fallback-simulator.dto";
import {
  buildBundledParetoCandidates,
  buildDefaultBundledProviders,
  buildDefaultBundledWorkloads,
  computeCapabilityTierScore,
  computeModelParetoFrontier,
  estimateBlendedCostPer1M,
  estimateCatalogLatencyMs,
  inferModelVendor,
  MAX_CHAIN_HOPS,
  MAX_SIMULATION_WORKLOADS,
  simulateFailoverChaos,
  type ParetoDimensions,
  type ParetoModelInput,
  type PriceOverrideUsdPer1M,
  type SimulationChainHop,
  type SimulationProviderNode,
  type SimulationWorkloadSpec,
} from "./fallback-simulator.util";

type LiveProviderView = AiProviderEntry & ProviderViewWithDeny;

interface LiveRoutingSnapshot {
  providers: LiveProviderView[];
  hasExplicitProviders: boolean;
  routes: Partial<Record<AiPurpose, { provider: string; model: string }>>;
  globalProviderId: string;
  aliases: LlmGatewayAliasMap;
  strategies: Record<string, string>;
  variantsByAlias: Map<
    string,
    Array<{ model: string; weight: number; enabled: boolean }>
  >;
  fallbacksByPurpose: Record<AiPurpose, FallbackEntry[]>;
  cognitiveConfig: CognitiveProfilesConfig | null;
  customizedCognitiveSlots: Set<CognitiveModelSlot>;
  healthByProvider: Map<string, ProviderHealthView>;
  prices: ModelPriceView[];
  latencyByModel: Map<string, CandidateLatencyMetric>;
}

/**
 * Multi-Provider Failover Chaos Simulator & Cost/Latency Pareto Frontier service.
 *
 * Guarantees:
 * - 100% read-only: never writes to DB, `system_configs`, Redis cooldowns, or audit tables.
 * - Zero outbound LLM / network calls: completely safe in production & air-gapped environments.
 * - Fail-open: gracefully falls back to bundled catalog & reference topology when unconfigured.
 */
@Injectable()
export class FallbackSimulatorService {
  private readonly logger = new Logger(FallbackSimulatorService.name);

  constructor(
    @Optional() private readonly systemConfig?: SystemConfigService,
    @Optional() private readonly ai?: AiService,
    @Optional() private readonly providerHealth?: AiProviderHealthService,
    @Optional() private readonly cognitiveProfiles?: CognitiveProfilesService,
    @Optional() private readonly aliases?: LlmGatewayAliasService,
    @Optional()
    private readonly routingVariants?: LlmGatewayRoutingVariantsService,
    @Optional() private readonly budget?: LlmGatewayBudgetService,
  ) {}

  /**
   * Run a read-only failover chaos simulation against live configured providers,
   * aliases, AI purpose fallback chains, cognitive slots, and/or custom inline workloads.
   */
  async runChaosSimulation(
    dto: RunFallbackSimulationDto = {},
    now: Date = new Date(),
  ): Promise<FallbackSimulationResponseDto> {
    const includeLive = dto.includeLiveWorkloads !== false;
    const customWorkloads = this.normalizeCustomWorkloads(dto.workloads ?? []);

    const snapshot = await this.loadLiveSnapshot();
    const priceIndex = this.buildPriceIndex(snapshot.prices);

    let providers: SimulationProviderNode[] = this.buildLiveProviderNodes(
      snapshot.providers,
      snapshot.healthByProvider,
    );
    let workloads: SimulationWorkloadSpec[] = [];
    let configSource: "live" | "bundled_defaults" | "custom_only" = "live";

    if (includeLive) {
      const liveWorkloads = this.buildLiveWorkloads(snapshot, priceIndex);
      if (liveWorkloads.length > 0) {
        workloads = [...liveWorkloads, ...customWorkloads];
        configSource = "live";
      } else if (customWorkloads.length > 0) {
        workloads = customWorkloads;
        configSource = "custom_only";
      } else {
        // Fail-open to realistic bundled multi-provider reference topology
        workloads = buildDefaultBundledWorkloads();
        if (providers.length === 0) {
          providers = buildDefaultBundledProviders();
        }
        configSource = "bundled_defaults";
      }
    } else {
      workloads = customWorkloads;
      configSource = "custom_only";
    }

    // Enrich any custom workload hops with live price / observed latency if caller omitted them
    const enrichedWorkloads = workloads
      .slice(0, MAX_SIMULATION_WORKLOADS)
      .map((w) => ({
        ...w,
        chain: w.chain
          .slice(0, MAX_CHAIN_HOPS)
          .map((hop) =>
            this.enrichHopWithLiveTelemetry(
              hop,
              priceIndex,
              snapshot.latencyByModel,
            ),
          ),
      }));

    const result = simulateFailoverChaos({
      workloads: enrichedWorkloads,
      providers,
      disabledProviders: dto.disabledProviders,
      rateLimitedModels: dto.rateLimitedModels,
      latencyPenaltyByProviderMs: dto.latencyPenaltyByProviderMs,
      budgetMode: dto.budgetMode,
    });

    return {
      readOnly: true,
      configSource,
      ...result,
      simulatedAt: now.toISOString(),
    };
  }

  /**
   * Compute 2D or 3D Cost/Latency/Capability Pareto frontier over active configured
   * models merged with the air-gap-safe bundled model catalog.
   */
  async getParetoFrontier(
    query: ParetoQueryDto = {},
    now: Date = new Date(),
  ): Promise<ParetoFrontierResponseDto> {
    const dimensions: ParetoDimensions =
      query.dimensions === "2d" ? "2d" : "3d";
    const includeBundled = query.includeBundled !== false;
    const vendorFilter = (query.vendor ?? "").trim().toLowerCase();
    const reasoningOnly = query.reasoningOnly === true;

    const snapshot = await this.loadLiveSnapshot();
    const priceIndex = this.buildPriceIndex(snapshot.prices);

    const candidates: ParetoModelInput[] = [];
    const seenIds = new Set<string>();
    const configuredVendorModelKeys = new Set<string>();

    const providerById = new Map<string, LiveProviderView>(
      snapshot.providers.map((p) => [p.id.trim().toLowerCase(), p]),
    );

    const addConfiguredCandidate = (
      providerId: string,
      model: string,
      active: boolean,
    ) => {
      const cleanPid = providerId.trim();
      const cleanModel = model.trim();
      if (!cleanPid || !cleanModel) return;
      const id = `${cleanPid}/${cleanModel}`;
      const idKey = id.toLowerCase();
      if (seenIds.has(idKey)) return;
      seenIds.add(idKey);

      const catalogEntry = matchBundledModel(cleanModel);
      const vendor = inferModelVendor(cleanPid, cleanModel, catalogEntry);
      const priceOverride = this.lookupPriceOverride(
        priceIndex,
        cleanPid,
        cleanModel,
      );
      const pricing = estimateBlendedCostPer1M(
        cleanModel,
        cleanPid,
        catalogEntry,
        priceOverride,
      );
      const observedLatency = this.lookupObservedLatencyMs(
        snapshot.latencyByModel,
        cleanPid,
        cleanModel,
      );
      const estimatedLatencyMs =
        observedLatency ??
        estimateCatalogLatencyMs(cleanModel, catalogEntry, cleanPid);
      const capabilityTierScore = computeCapabilityTierScore(
        cleanModel,
        catalogEntry,
      );

      configuredVendorModelKeys.add(`${vendor}/${cleanModel}`.toLowerCase());

      candidates.push({
        id,
        providerId: cleanPid,
        model: cleanModel,
        vendor,
        family: catalogEntry?.family ?? vendor,
        source: "configured",
        active,
        estimatedCostPer1M: pricing.blendedUsdPer1M,
        inputCostPer1M: pricing.inputUsdPer1M,
        outputCostPer1M: pricing.outputUsdPer1M,
        estimatedLatencyMs,
        latencySource: observedLatency !== null ? "observed" : "heuristic",
        capabilityTierScore,
        contextWindow: catalogEntry?.contextWindow ?? 128_000,
        reasoningSupported: catalogEntry?.reasoningSupported ?? false,
        visionSupported: catalogEntry?.visionSupported ?? false,
        toolCallingSupported: catalogEntry?.toolCallingSupported ?? true,
      });
    };

    // 1. Models from configured providers
    for (const provider of snapshot.providers) {
      if (provider.deniedForUse) continue;
      const active = provider.enabled !== false && !provider.deniedForUse;
      for (const model of this.extractProviderModels(provider)) {
        addConfiguredCandidate(provider.id, model, active);
      }
    }

    // 2. Models referenced by configured gateway aliases
    for (const target of Object.values(snapshot.aliases)) {
      const p = providerById.get(target.providerId.trim().toLowerCase());
      const active = p ? p.enabled !== false && !p.deniedForUse : true;
      addConfiguredCandidate(target.providerId, target.model, active);
    }

    // 3. Models with explicit price entries
    for (const price of snapshot.prices) {
      const p = providerById.get(price.provider.trim().toLowerCase());
      const active = p ? p.enabled !== false && !p.deniedForUse : false;
      addConfiguredCandidate(price.provider, price.model, active);
    }

    // 4. Air-gap-safe bundled catalog candidates (deduplicated against configured)
    if (includeBundled) {
      for (const entry of buildBundledParetoCandidates()) {
        const vmKey = `${entry.vendor}/${entry.model}`.toLowerCase();
        if (configuredVendorModelKeys.has(vmKey)) continue;
        if (seenIds.has(entry.id.toLowerCase())) continue;
        seenIds.add(entry.id.toLowerCase());
        candidates.push(entry);
      }
    }

    const filtered = candidates.filter((item) => {
      if (vendorFilter && item.vendor.toLowerCase() !== vendorFilter) {
        return false;
      }
      if (reasoningOnly && !item.reasoningSupported) {
        return false;
      }
      return true;
    });

    const frontier = computeModelParetoFrontier(filtered, { dimensions });

    const availableProviders: ParetoAvailableProviderDto[] =
      snapshot.providers.length > 0
        ? snapshot.providers
            .filter((p) => !p.deniedForUse)
            .map((p) => ({
              id: p.id,
              label: p.label?.trim() || p.id,
              vendor: inferModelVendor(
                p.id,
                p.model,
                matchBundledModel(p.model),
              ),
              enabled: p.enabled !== false,
            }))
            .sort((a, b) => a.id.localeCompare(b.id))
        : buildDefaultBundledProviders().map((p) => ({
            id: p.id,
            label: p.label ?? p.id,
            vendor: p.vendor ?? p.id,
            enabled: p.enabled !== false,
          }));

    return {
      dimensions: frontier.dimensions,
      catalogVersion: BUNDLED_MODEL_CATALOG_VERSION,
      items: frontier.items,
      optimalCount: frontier.optimalCount,
      dominatedCount: frontier.dominatedCount,
      totalCount: frontier.totalCount,
      availableProviders,
      generatedAt: now.toISOString(),
    };
  }

  // ── Read-only live configuration discovery helpers ────────────────────────

  private async loadLiveSnapshot(): Promise<LiveRoutingSnapshot> {
    const [
      providerInfo,
      healthList,
      aliases,
      strategies,
      fallbacksByPurpose,
      cognitiveState,
      prices,
      latencyByModel,
      globalProviderId,
    ] = await Promise.all([
      this.loadProvidersAndRoutesSafe(),
      this.loadHealthSafe(),
      this.loadAliasesSafe(),
      this.loadStrategiesSafe(),
      this.loadPurposeFallbacksSafe(),
      this.loadCognitiveProfilesSafe(),
      this.loadPricesSafe(),
      this.loadLatencyMetricsSafe(),
      this.readConfigValueSafe("ai.provider"),
    ]);

    const variantsByAlias = await this.loadVariantsForAliasesSafe(
      Object.keys(aliases),
    );

    const healthByProvider = new Map<string, ProviderHealthView>(
      healthList.map((h) => [h.providerId.trim().toLowerCase(), h]),
    );

    return {
      providers: providerInfo.providers,
      hasExplicitProviders: providerInfo.hasExplicitProviders,
      routes: providerInfo.routes,
      globalProviderId: (globalProviderId ?? "").trim(),
      aliases,
      strategies,
      variantsByAlias,
      fallbacksByPurpose,
      cognitiveConfig: cognitiveState.config,
      customizedCognitiveSlots: cognitiveState.customizedSlots,
      healthByProvider,
      prices,
      latencyByModel,
    };
  }

  private async loadProvidersAndRoutesSafe(): Promise<{
    providers: LiveProviderView[];
    hasExplicitProviders: boolean;
    routes: Partial<Record<AiPurpose, { provider: string; model: string }>>;
  }> {
    if (!this.ai) {
      return { providers: [], hasExplicitProviders: false, routes: {} };
    }

    let providers: LiveProviderView[] = [];
    const routes: Partial<
      Record<AiPurpose, { provider: string; model: string }>
    > = {};

    try {
      const view = await this.ai.listProviderViews();
      providers = view.providers ?? [];
    } catch (err) {
      this.logger.warn(
        `fallback-simulator listProviderViews failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    if (typeof this.ai.providerAdminView === "function") {
      try {
        const adminView = await this.ai.providerAdminView();
        if (providers.length === 0 && Array.isArray(adminView.providers)) {
          providers = adminView.providers.map((p) => ({
            ...p,
            deniedForUse: false,
          }));
        }
        for (const purpose of AI_PURPOSES) {
          const r = adminView.routes?.[purpose];
          if (r && (r.provider?.trim() || r.model?.trim())) {
            routes[purpose] = {
              provider: (r.provider ?? "").trim(),
              model: (r.model ?? "").trim(),
            };
          }
        }
      } catch (err) {
        this.logger.warn(
          `fallback-simulator providerAdminView failed (fail-open): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    const hasExplicitProviders = providers.some(
      (p) => !p.legacy || p.hasApiKey,
    );
    return { providers, hasExplicitProviders, routes };
  }

  private async loadHealthSafe(): Promise<ProviderHealthView[]> {
    if (!this.providerHealth) return [];
    try {
      return (await this.providerHealth.snapshot()) ?? [];
    } catch (err) {
      this.logger.warn(
        `fallback-simulator health snapshot failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async loadAliasesSafe(): Promise<LlmGatewayAliasMap> {
    if (!this.aliases) return {};
    try {
      return (await this.aliases.readAliasMap()) ?? {};
    } catch (err) {
      this.logger.warn(
        `fallback-simulator readAliasMap failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {};
    }
  }

  private async loadStrategiesSafe(): Promise<Record<string, string>> {
    if (!this.routingVariants) return {};
    try {
      return (await this.routingVariants.getRoutingStrategies()) ?? {};
    } catch (err) {
      this.logger.warn(
        `fallback-simulator getRoutingStrategies failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {};
    }
  }

  private async loadVariantsForAliasesSafe(
    aliasKeys: string[],
  ): Promise<
    Map<string, Array<{ model: string; weight: number; enabled: boolean }>>
  > {
    const out = new Map<
      string,
      Array<{ model: string; weight: number; enabled: boolean }>
    >();
    if (!this.routingVariants || aliasKeys.length === 0) return out;

    await Promise.all(
      aliasKeys.map(async (alias) => {
        try {
          const group = await this.routingVariants!.getVariants(alias);
          out.set(
            alias,
            (group.variants ?? []).map((v) => ({
              model: v.model,
              weight: v.weight,
              enabled: v.enabled,
            })),
          );
        } catch {
          // Alias without variant rows or transient read failure -> fail-open empty
        }
      }),
    );

    return out;
  }

  private async loadPurposeFallbacksSafe(): Promise<
    Record<AiPurpose, FallbackEntry[]>
  > {
    const entries = await Promise.all(
      AI_PURPOSES.map(async (purpose) => {
        const raw = await this.readConfigValueSafe(fallbackConfigKey(purpose));
        return [purpose, parseFallbackConfig(raw)] as const;
      }),
    );
    return Object.fromEntries(entries) as Record<AiPurpose, FallbackEntry[]>;
  }

  private async loadCognitiveProfilesSafe(): Promise<{
    config: CognitiveProfilesConfig | null;
    customizedSlots: Set<CognitiveModelSlot>;
  }> {
    if (!this.cognitiveProfiles) {
      return { config: null, customizedSlots: new Set() };
    }
    try {
      const state = await this.cognitiveProfiles.getConfig();
      return {
        config: state.config,
        customizedSlots: state.customizedSlots ?? new Set(),
      };
    } catch (err) {
      this.logger.warn(
        `fallback-simulator cognitiveProfiles.getConfig failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { config: null, customizedSlots: new Set() };
    }
  }

  private async loadPricesSafe(): Promise<ModelPriceView[]> {
    if (!this.budget) return [];
    try {
      return (await this.budget.listPrices()) ?? [];
    } catch (err) {
      this.logger.warn(
        `fallback-simulator listPrices failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async loadLatencyMetricsSafe(): Promise<
    Map<string, CandidateLatencyMetric>
  > {
    if (!this.routingVariants) return new Map();
    try {
      return (
        (await this.routingVariants.readRecentLatencyMetrics()) ?? new Map()
      );
    } catch (err) {
      this.logger.warn(
        `fallback-simulator readRecentLatencyMetrics failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return new Map();
    }
  }

  private async readConfigValueSafe(key: string): Promise<string | undefined> {
    if (!this.systemConfig) return undefined;
    try {
      return (await this.systemConfig.findOne(key))?.value;
    } catch {
      return undefined;
    }
  }

  // ── Live topology -> SimulationWorkloadSpec conversion ────────────────────

  private buildLiveProviderNodes(
    providers: readonly LiveProviderView[],
    healthByProvider: ReadonlyMap<string, ProviderHealthView>,
  ): SimulationProviderNode[] {
    return providers.map((entry) => {
      const health = healthByProvider.get(entry.id.trim().toLowerCase());
      const models = this.extractProviderModels(entry);
      return {
        id: entry.id,
        label: entry.label?.trim() || entry.id,
        vendor: inferModelVendor(
          entry.id,
          entry.model,
          matchBundledModel(entry.model),
        ),
        enabled: entry.enabled !== false,
        deniedForUse: Boolean(entry.deniedForUse),
        circuitOpen: false,
        inCooldown: Boolean(health?.inCooldown),
        models,
      };
    });
  }

  private buildLiveWorkloads(
    snapshot: LiveRoutingSnapshot,
    priceIndex: ReadonlyMap<string, PriceOverrideUsdPer1M>,
  ): SimulationWorkloadSpec[] {
    const out: SimulationWorkloadSpec[] = [];
    const providerById = new Map<string, LiveProviderView>(
      snapshot.providers.map((p) => [p.id.trim().toLowerCase(), p]),
    );

    const resolveProviderDefaultModel = (providerId: string): string => {
      const p = providerById.get(providerId.trim().toLowerCase());
      return p?.model?.trim() || "default";
    };

    const appendUniqueHop = (
      chain: SimulationChainHop[],
      seen: Set<string>,
      providerId: string,
      model: string,
      weight?: number,
    ) => {
      const cleanPid = providerId.trim();
      const cleanModel = model.trim();
      if (!cleanPid || !cleanModel) return;
      const key = `${cleanPid.toLowerCase()}::${cleanModel.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      chain.push(
        this.enrichHopWithLiveTelemetry(
          { providerId: cleanPid, model: cleanModel, weight },
          priceIndex,
          snapshot.latencyByModel,
        ),
      );
    };

    // 1. Configured Gateway Aliases + their Routing Variants
    const aliasChainByKey = new Map<string, SimulationChainHop[]>();
    const aliasKeys = Object.keys(snapshot.aliases).sort((a, b) =>
      a.localeCompare(b),
    );
    for (const aliasKey of aliasKeys) {
      let resolvedPrimary: { providerId: string | null; model: string };
      try {
        resolvedPrimary = resolveAliasChain(snapshot.aliases, aliasKey);
      } catch {
        const direct = snapshot.aliases[aliasKey];
        resolvedPrimary = {
          providerId: direct?.providerId ?? null,
          model: direct?.model ?? aliasKey,
        };
      }
      if (!resolvedPrimary.providerId) continue;

      const chain: SimulationChainHop[] = [];
      const seen = new Set<string>();
      appendUniqueHop(
        chain,
        seen,
        resolvedPrimary.providerId,
        resolvedPrimary.model,
      );

      const variants = snapshot.variantsByAlias.get(aliasKey) ?? [];
      for (const variant of variants) {
        if (!variant.enabled || variant.weight <= 0) continue;
        const parsed = this.parseTargetRef(
          variant.model,
          resolvedPrimary.providerId,
        );
        if (parsed) {
          appendUniqueHop(
            chain,
            seen,
            parsed.providerId,
            parsed.model,
            variant.weight,
          );
        }
      }

      aliasChainByKey.set(aliasKey, chain);
      out.push({
        id: `alias:${aliasKey}`,
        name: aliasKey,
        kind: "alias",
        chain,
        strategy: snapshot.strategies[aliasKey] ?? "weighted",
        critical: aliasKey === "reasoning",
        trafficWeight:
          aliasKey === "balanced" ? 3 : aliasKey === "fast" ? 2 : 1,
      });
    }

    // 2. AI Purpose Fallback Chains (`analysis`, `agent`, `video`)
    const defaultPrimaryProvider =
      snapshot.globalProviderId ||
      snapshot.providers.find((p) => p.enabled && !p.deniedForUse)?.id ||
      snapshot.providers[0]?.id ||
      "";

    const purposeChainByName = new Map<AiPurpose, SimulationChainHop[]>();
    for (const purpose of AI_PURPOSES) {
      const configuredFallbacks = (
        snapshot.fallbacksByPurpose[purpose] ?? []
      ).filter((fb) => fb.enabled);
      const route = snapshot.routes[purpose];
      const hasRouteConfig = Boolean(route?.provider || route?.model);
      const shouldIncludePurpose =
        configuredFallbacks.length > 0 ||
        hasRouteConfig ||
        (snapshot.hasExplicitProviders && purpose === "agent");

      if (!shouldIncludePurpose) continue;

      const primaryPid = route?.provider || defaultPrimaryProvider;
      if (!primaryPid) continue;
      const primaryModel =
        route?.model || resolveProviderDefaultModel(primaryPid);

      const chain: SimulationChainHop[] = [];
      const seen = new Set<string>();
      appendUniqueHop(chain, seen, primaryPid, primaryModel);

      for (const fb of configuredFallbacks) {
        const fbModel =
          fb.model?.trim() || resolveProviderDefaultModel(fb.provider);
        appendUniqueHop(chain, seen, fb.provider, fbModel);
      }

      if (chain.length > 0) {
        purposeChainByName.set(purpose, chain);
        out.push({
          id: `purpose:${purpose}`,
          name: purpose,
          kind: "purpose",
          chain,
          strategy: "sequential",
          critical: purpose === "agent",
          trafficWeight: purpose === "agent" ? 3 : 1,
        });
      }
    }

    // 3. Customized or explicitly mapped Cognitive Slots
    if (snapshot.cognitiveConfig) {
      const agentChain = purposeChainByName.get("agent") ?? [];
      for (const slot of COGNITIVE_MODEL_SLOTS) {
        const policy = snapshot.cognitiveConfig.slots[slot];
        if (!policy) continue;
        const isCustomized = snapshot.customizedCognitiveSlots.has(slot);
        const isExplicitlyRouted =
          policy.strategy === "alias" || policy.strategy === "explicit";
        if (!isCustomized && !isExplicitlyRouted) continue;

        const chain = this.resolveCognitiveSlotChain(
          slot,
          policy,
          snapshot.cognitiveConfig,
          aliasChainByKey,
          agentChain,
          priceIndex,
          snapshot.latencyByModel,
        );
        if (chain.length === 0) continue;

        out.push({
          id: `cognitive_slot:${slot}`,
          name: slot,
          kind: "cognitive_slot",
          chain,
          strategy: isSafetyFlooredSlot(slot)
            ? "safety_floor"
            : policy.strategy,
          critical:
            isSafetyFlooredSlot(slot) ||
            slot === "planner" ||
            slot === "verifier",
          trafficWeight: 1,
        });
      }
    }

    return out;
  }

  private resolveCognitiveSlotChain(
    slot: CognitiveModelSlot,
    policy: CognitiveSlotPolicy,
    config: CognitiveProfilesConfig,
    aliasChainByKey: ReadonlyMap<string, SimulationChainHop[]>,
    agentChain: readonly SimulationChainHop[],
    priceIndex: ReadonlyMap<string, PriceOverrideUsdPer1M>,
    latencyByModel: ReadonlyMap<string, CandidateLatencyMetric>,
  ): SimulationChainHop[] {
    const chain: SimulationChainHop[] = [];
    const seen = new Set<string>();

    const pushHop = (hop: SimulationChainHop) => {
      const key = `${hop.providerId.toLowerCase()}::${hop.model.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      chain.push(hop);
    };

    const effectiveStrategy =
      isSafetyFlooredSlot(slot) && !policy.allowDowngrade
        ? "primary"
        : policy.strategy;

    if (effectiveStrategy === "alias" && policy.aliasKey) {
      const aliasChain = aliasChainByKey.get(policy.aliasKey);
      if (aliasChain) {
        for (const hop of aliasChain) pushHop(hop);
      }
    } else if (
      effectiveStrategy === "explicit" &&
      policy.providerId &&
      policy.model
    ) {
      pushHop(
        this.enrichHopWithLiveTelemetry(
          { providerId: policy.providerId, model: policy.model },
          priceIndex,
          latencyByModel,
        ),
      );
    } else if (effectiveStrategy === "default_auxiliary") {
      const aux = config.defaultAuxiliary;
      if (aux.strategy === "alias" && aux.aliasKey) {
        const aliasChain = aliasChainByKey.get(aux.aliasKey);
        if (aliasChain) {
          for (const hop of aliasChain) pushHop(hop);
        }
      } else if (aux.strategy === "explicit" && aux.providerId && aux.model) {
        pushHop(
          this.enrichHopWithLiveTelemetry(
            { providerId: aux.providerId, model: aux.model },
            priceIndex,
            latencyByModel,
          ),
        );
      }
    }

    // Safety-floor slots and primary strategy fall back along the primary agent chain
    if (
      effectiveStrategy === "primary" ||
      (chain.length === 0 && agentChain.length > 0)
    ) {
      for (const hop of agentChain) pushHop(hop);
    }

    return chain;
  }

  private normalizeCustomWorkloads(
    raw: readonly SimulationWorkloadInputDto[],
  ): SimulationWorkloadSpec[] {
    return raw.slice(0, MAX_SIMULATION_WORKLOADS).map((w, idx) => ({
      id: (w.id ?? "").trim() || `custom:${w.name.trim() || idx + 1}`,
      name: w.name.trim() || `custom-${idx + 1}`,
      kind: w.kind ?? "custom",
      chain: (w.chain ?? []).slice(0, MAX_CHAIN_HOPS).map((hop) => ({
        providerId: hop.providerId.trim(),
        model: hop.model.trim(),
        vendor: hop.vendor?.trim(),
        estimatedCostPer1M: hop.estimatedCostPer1M,
        estimatedLatencyMs: hop.estimatedLatencyMs,
        capabilityTierScore: hop.capabilityTierScore,
        enabled: hop.enabled,
      })),
      trafficWeight: w.trafficWeight,
      maxLatencyMs: w.maxLatencyMs,
      critical: w.critical,
      strategy: w.strategy,
    }));
  }

  private enrichHopWithLiveTelemetry(
    hop: SimulationChainHop,
    priceIndex: ReadonlyMap<string, PriceOverrideUsdPer1M>,
    latencyByModel: ReadonlyMap<string, CandidateLatencyMetric>,
  ): SimulationChainHop {
    const catalogEntry = matchBundledModel(hop.model);
    const vendor =
      hop.vendor?.trim().toLowerCase() ||
      inferModelVendor(hop.providerId, hop.model, catalogEntry);

    let estimatedCostPer1M = hop.estimatedCostPer1M;
    if (estimatedCostPer1M === undefined) {
      const priceOverride = this.lookupPriceOverride(
        priceIndex,
        hop.providerId,
        hop.model,
      );
      estimatedCostPer1M = estimateBlendedCostPer1M(
        hop.model,
        hop.providerId,
        catalogEntry,
        priceOverride,
      ).blendedUsdPer1M;
    }

    let estimatedLatencyMs = hop.estimatedLatencyMs;
    if (estimatedLatencyMs === undefined) {
      const observed = this.lookupObservedLatencyMs(
        latencyByModel,
        hop.providerId,
        hop.model,
      );
      estimatedLatencyMs =
        observed ??
        estimateCatalogLatencyMs(hop.model, catalogEntry, hop.providerId);
    }

    const capabilityTierScore =
      hop.capabilityTierScore ??
      computeCapabilityTierScore(hop.model, catalogEntry);

    return {
      ...hop,
      vendor,
      estimatedCostPer1M,
      estimatedLatencyMs,
      capabilityTierScore,
    };
  }

  private buildPriceIndex(
    prices: readonly ModelPriceView[],
  ): Map<string, PriceOverrideUsdPer1M> {
    const map = new Map<string, PriceOverrideUsdPer1M>();
    for (const p of prices) {
      // ModelPrice stores micro-USD per 1k tokens => USD per 1M = value / 1_000
      const entry: PriceOverrideUsdPer1M = {
        inputUsdPer1M: p.inputMicroUsdPer1k / 1_000,
        outputUsdPer1M: p.outputMicroUsdPer1k / 1_000,
      };
      const qualified = `${p.provider.trim()}/${p.model.trim()}`.toLowerCase();
      map.set(qualified, entry);
      const bare = p.model.trim().toLowerCase();
      if (!map.has(bare)) {
        map.set(bare, entry);
      }
    }
    return map;
  }

  private lookupPriceOverride(
    priceIndex: ReadonlyMap<string, PriceOverrideUsdPer1M>,
    providerId: string,
    model: string,
  ): PriceOverrideUsdPer1M | null {
    const qualified = `${providerId.trim()}/${model.trim()}`.toLowerCase();
    return (
      priceIndex.get(qualified) ??
      priceIndex.get(model.trim().toLowerCase()) ??
      null
    );
  }

  private lookupObservedLatencyMs(
    latencyByModel: ReadonlyMap<string, CandidateLatencyMetric>,
    providerId: string,
    model: string,
  ): number | null {
    const qualified = `${providerId.trim()}/${model.trim()}`;
    const candidates = [
      qualified,
      qualified.toLowerCase(),
      model.trim(),
      model.trim().toLowerCase(),
    ];
    for (const key of candidates) {
      const metric = latencyByModel.get(key);
      if (
        metric &&
        metric.calls > 0 &&
        Number.isFinite(metric.avgLatencyMs) &&
        metric.avgLatencyMs > 0
      ) {
        return Math.round(metric.avgLatencyMs);
      }
    }
    return null;
  }

  private extractProviderModels(entry: AiProviderEntry): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (raw?: string) => {
      const trimmed = (raw ?? "").trim();
      if (!trimmed) return;
      if (!isModelAllowed(entry, trimmed)) return;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(trimmed);
      }
    };

    add(entry.model);
    if (Array.isArray(entry.allowedModels)) {
      for (const m of entry.allowedModels) add(m);
    }
    if (entry.modelEnabled && typeof entry.modelEnabled === "object") {
      for (const [m, enabled] of Object.entries(entry.modelEnabled)) {
        if (enabled !== false) add(m);
      }
    }
    return out;
  }

  private parseTargetRef(
    raw: string,
    fallbackProviderId: string,
  ): { providerId: string; model: string } | null {
    const trimmed = (raw ?? "").trim();
    if (!trimmed) return null;
    const slash = trimmed.indexOf("/");
    if (slash > 0 && slash < trimmed.length - 1) {
      return {
        providerId: trimmed.slice(0, slash).trim(),
        model: trimmed.slice(slash + 1).trim(),
      };
    }
    if (!fallbackProviderId) return null;
    return {
      providerId: fallbackProviderId,
      model: trimmed,
    };
  }
}
