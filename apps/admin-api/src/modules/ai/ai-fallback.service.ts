// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 907 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * R40-S12 + W44-5：用途级 Provider 备选链——配置持久化、策略编排与预算终态控制。
 *
 * 分层：
 *  · 纯函数 / 归一：`ai-fallback.ts`；
 *  · 策略编排 / 预算终态错误 / 模拟预测：`ai-fallback-policy.ts`；
 *  · 冷却记账：`ai-provider-health.ts`；
 *  · 本服务：读配置与策略、保存校验、按策略编排候选顺序串联调用、预算闸与结构化审计。
 *
 * 调用链语义：
 *  · 主用成功 → 直接返回；
 *  · 抛 **retryable** 错误（429/5xx/网络/超时，判据复用 `isRetryableLlmError`）
 *    → 记冷却，检查 `maxRetries` 与 `maxChainLatencyMs` 预算闸后按编排序切换；
 *  · 抛 **确定性** 错误（400/401/403/404/422 等）或流式首块后错误（`nonSwitchable`）
 *    → 不换端点，原样上抛；
 *  · 预算耗尽或全部候选失败 → 抛出带明确终态原因（`retry_budget_exhausted` /
 *    `latency_budget_exhausted` / `all_candidates_exhausted`）的 `FallbackChainExhaustedError`
 *    （透传末次上游 HTTP 响应形态，100% 兼容存量上层断言）并写结构化日志与审计。
 */
import { Injectable, Logger, Optional } from "@nestjs/common";
import { SystemConfigService } from "../config/config.service";
import { AuditService } from "../audit/audit.service";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  AI_PURPOSES,
  isModelAllowed,
  LEGACY_DEFAULTS,
  legacyProviders,
  parseProvidersJson,
  type AiProviderEntry,
  type AiPurpose,
} from "./ai-providers";
import {
  describeErrorKind,
  fallbackConfigKey,
  isNonSwitchable,
  MAX_FALLBACKS,
  normalizeCapabilities,
  normalizeFallbackEntryRecord,
  normalizeFallbackTier,
  parseFallbackConfig,
  type FallbackEntry,
  type FallbackTier,
} from "./ai-fallback";
import {
  FallbackChainExhaustedError,
  fallbackPolicyConfigKey,
  LLM_GATEWAY_CAPABILITIES_CONFIG_KEY,
  normalizeFallbackPolicy,
  orderFallbackCandidates,
  parseFallbackPolicyConfig,
  parseGatewayCapabilitiesJson,
  predictFallbackTerminal,
  resolveCandidateCapabilities,
  type FallbackAttemptTrace,
  type FallbackCandidateInput,
  type FallbackPolicy,
  type FallbackRequirements,
  type FallbackTerminalPrediction,
  type FallbackTerminalReason,
  type FallbackTierMatch,
  type GatewayCapabilityMeta,
  type SkippedCandidate,
} from "./ai-fallback-policy";
import type { ResolvedRoute, RouteOverride } from "./ai-route";
import {
  AiProviderHealthService,
  type ProviderHealthView,
} from "./ai-provider-health";
import { isRetryableLlmError } from "../agent/runtime/agent-llm-retry";

/** 候选编排入参：回调由 AiService 提供（复用其注册表加载与 axios 调用）。 */
export interface FallbackChainOptions<T> {
  purpose: AiPurpose;
  /** 已解析的主用路由。 */
  primaryRoute: ResolvedRoute;
  /** 把一个覆盖解析成路由；非法（禁用/deny/能力闸/模型名单/缺密钥）返回 null。 */
  resolve: (override: RouteOverride) => Promise<ResolvedRoute | null>;
  /** 实际调用一个路由并返回归一化响应。 */
  invoke: (route: ResolvedRoute) => Promise<T>;
  /** 可选：本次请求的能力 / 主档位要求（供策略编排使用）。 */
  requirements?: FallbackRequirements;
  /** 可选：可注入时钟（单测确定性验证延迟预算，默认 Date.now）。 */
  now?: () => number;
}

/** 流式编排入参：与非流式相同，但调用回调由 chainStream 第二参单独传入。 */
export type StreamChainOptions<T> = Omit<FallbackChainOptions<T>, "invoke">;

/** 单条保存备选的输入形态（向后兼容旧最小形态 + 支持扩展策略元数据）。 */
export interface SaveFallbackEntryInput {
  provider: string;
  model?: string;
  enabled?: boolean;
  tier?: FallbackTier;
  relativeCost?: number;
  capabilities?: string[];
  priority?: number;
}

/** Dry-run 策略模拟入参。 */
export interface SimulateFallbackInput {
  purpose: AiPurpose;
  requiredCapabilities?: string[];
  unavailableProviders?: string[];
  ignoreLiveCooldown?: boolean;
  primaryProvider?: string;
  primaryModel?: string;
  primaryTier?: FallbackTier;
  policyOverride?: Partial<FallbackPolicy>;
  fallbacksOverride?: SaveFallbackEntryInput[];
  simulatedAttemptLatencyMs?: number;
}

/** Dry-run 策略模拟输出。 */
export interface SimulateFallbackResult {
  purpose: AiPurpose;
  policy: FallbackPolicy;
  primary: {
    provider: string;
    model?: string;
    tier?: FallbackTier;
    capabilities: string[];
    inCooldown: boolean;
  };
  requiredCapabilities: string[];
  simulatedUnavailableProviders: string[];
  candidates: Array<{
    order: number;
    source: "primary" | "fallback";
    provider: string;
    model?: string;
    fallbackIndex: number;
    tier?: FallbackTier;
    tierMatch?: FallbackTierMatch;
    relativeCost?: number;
    capabilities: string[];
    priority?: number;
    inCooldown: boolean;
    selectionReason: string;
    withinRetryBudget: boolean;
    withinLatencyBudget: boolean;
  }>;
  skipped: SkippedCandidate[];
  terminalPrediction: FallbackTerminalPrediction;
}

interface ResolvedCandidate {
  route: ResolvedRoute;
  source: "primary" | "fallback";
  fallbackIndex: number;
  tier?: FallbackTier;
  tierMatch?: FallbackTierMatch;
  relativeCost?: number;
  selectionReason: string;
}

interface ResolvedCandidatesBundle {
  policy: FallbackPolicy;
  candidates: ResolvedCandidate[];
  skipped: SkippedCandidate[];
}

@Injectable()
export class AiFallbackService {
  private readonly logger = new Logger(AiFallbackService.name);

  constructor(
    private readonly systemConfig: SystemConfigService,
    private readonly health: AiProviderHealthService,
    @Optional() private readonly audit?: AuditService | null,
  ) {}

  /** 容错读配置值（缺键 / 空库返回 undefined，不抛 404）。 */
  private async readConfigValue(key: string): Promise<string | undefined> {
    try {
      return (await this.systemConfig.findOne(key))?.value;
    } catch {
      return undefined;
    }
  }

  /** 读取某用途的已归一备选（空数组 = 无备选，现状行为不变）。 */
  async getFallbacks(purpose: AiPurpose): Promise<FallbackEntry[]> {
    // 空库/未配置用途视为「无备选链」而不是 404：全新迁移库缺键不应阻断读面。
    const raw = await this.readConfigValue(fallbackConfigKey(purpose));
    return parseFallbackConfig(raw);
  }

  /** 管理面读：三个用途的备选配置 + provider 健康快照。 */
  async listAdminView(): Promise<{
    fallbacks: Record<AiPurpose, FallbackEntry[]>;
    health: ProviderHealthView[];
  }> {
    const purposes: AiPurpose[] = [...AI_PURPOSES];
    const [entries, health] = await Promise.all([
      Promise.all(
        purposes.map(
          async (purpose) =>
            [purpose, await this.getFallbacks(purpose)] as const,
        ),
      ),
      this.health.snapshot(),
    ]);
    return {
      fallbacks: Object.fromEntries(entries) as Record<
        AiPurpose,
        FallbackEntry[]
      >,
      health,
    };
  }

  /** 读取某用途的降级编排策略（未配置时返回缺省 sequential 策略）。 */
  async getPolicy(purpose: AiPurpose): Promise<FallbackPolicy> {
    const raw = await this.readConfigValue(fallbackPolicyConfigKey(purpose));
    return parseFallbackPolicyConfig(raw);
  }

  /** 管理面读：全部用途生效降级策略（可选指定单个 purpose 透出顶层 policy）。 */
  async listPolicies(purpose?: AiPurpose): Promise<{
    purpose?: AiPurpose;
    policy?: FallbackPolicy;
    policies: Record<AiPurpose, FallbackPolicy>;
  }> {
    if (purpose !== undefined && !AI_PURPOSES.includes(purpose)) {
      throw new AppError(ErrorCode.AI_FALLBACK_INVALID_PURPOSE, { purpose });
    }
    const entries = await Promise.all(
      AI_PURPOSES.map(async (p) => [p, await this.getPolicy(p)] as const),
    );
    const policies = Object.fromEntries(entries) as Record<
      AiPurpose,
      FallbackPolicy
    >;
    return {
      ...(purpose ? { purpose, policy: policies[purpose] } : {}),
      policies,
    };
  }

  /** 保存某用途的降级编排策略（落 `system_configs`，零迁移）。 */
  async savePolicy(
    purpose: AiPurpose,
    input: Partial<FallbackPolicy>,
  ): Promise<FallbackPolicy> {
    if (!AI_PURPOSES.includes(purpose)) {
      throw new AppError(ErrorCode.AI_FALLBACK_INVALID_PURPOSE, { purpose });
    }
    const normalized = normalizeFallbackPolicy(input);
    await this.systemConfig.upsert({
      key: fallbackPolicyConfigKey(purpose),
      value: JSON.stringify(normalized),
      description: `${purpose} 用途的上游模型降级编排策略（策略 / 重试与延迟预算 / 耗尽姿态）`,
      valueType: "json",
    });

    this.recordAudit({
      action: "ai.fallback.policy.saved",
      resource: "ai_fallback_policy",
      resourceId: purpose,
      detail: {
        purpose,
        strategy: normalized.strategy,
        maxRetries: normalized.maxRetries,
        maxChainLatencyMs: normalized.maxChainLatencyMs,
        onExhausted: normalized.onExhausted,
        ...(normalized.primaryTier
          ? { primaryTier: normalized.primaryTier }
          : {}),
      },
      result: "success",
    });

    return normalized;
  }

  /** 读取注册表条目与是否显式配置过 `ai.providers`。 */
  private async loadProviderCatalog(): Promise<{
    configured: boolean;
    entries: AiProviderEntry[];
  }> {
    const raw = await this.readConfigValue("ai.providers");
    const parsed = parseProvidersJson(raw);
    const entries =
      parsed.configured && parsed.entries.length > 0
        ? parsed.entries
        : legacyProviders({});
    return { configured: parsed.configured, entries };
  }

  /** 注册表内已知 provider id（配置条目 + 内置旧键合成条目）。 */
  private async knownProviderIds(): Promise<Set<string>> {
    const raw = await this.readConfigValue("ai.providers");
    const parsed = parseProvidersJson(raw);
    const ids = new Set<string>(parsed.entries.map((e) => e.id));
    for (const id of Object.keys(LEGACY_DEFAULTS)) ids.add(id);
    return ids;
  }

  /** 容错读取 `llmGateway.capabilities` 网关模型能力元数据。 */
  private async loadGatewayCapabilities(): Promise<
    Record<string, GatewayCapabilityMeta>
  > {
    const raw = await this.readConfigValue(LLM_GATEWAY_CAPABILITIES_CONFIG_KEY);
    return parseGatewayCapabilitiesJson(raw);
  }

  /** 容错读取中台出域 deny 名单。 */
  private async loadDeniedProviderIds(): Promise<Set<string>> {
    const raw = await this.readConfigValue("ai.provider.use.denied");
    if (!raw) return new Set();
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(
          parsed
            .filter((v): v is string => typeof v === "string")
            .map((v) => v.trim().toLowerCase())
            .filter(Boolean),
        );
      }
    } catch {
      // ignore malformed JSON (fail-open)
    }
    return new Set();
  }

  /**
   * 保存某用途的备选链。
   *
   * 校验：purpose 合法；条数 ≤ 上限；每个 provider 在注册表内存在；支持可选档位/成本/能力/优先级元数据。
   * 空数组 = 一键清空恢复单主用行为。
   */
  async saveFallbacks(
    purpose: AiPurpose,
    entries: ReadonlyArray<SaveFallbackEntryInput>,
  ): Promise<FallbackEntry[]> {
    if (!AI_PURPOSES.includes(purpose)) {
      throw new AppError(ErrorCode.AI_FALLBACK_INVALID_PURPOSE, { purpose });
    }
    if (entries.length > MAX_FALLBACKS) {
      throw new AppError(ErrorCode.AI_FALLBACK_TOO_MANY, {
        max: MAX_FALLBACKS,
        count: entries.length,
      });
    }

    const known = await this.knownProviderIds();
    const normalized: FallbackEntry[] = [];
    const seen = new Set<string>();
    entries.forEach((raw) => {
      const provider = (raw.provider ?? "").trim().toLowerCase();
      if (!known.has(provider)) {
        throw new AppError(ErrorCode.AI_FALLBACK_INVALID_PROVIDER, {
          provider,
        });
      }
      if (seen.has(provider)) return; // 同 id 去重，保留首次出现
      seen.add(provider);
      const entry = normalizeFallbackEntryRecord(
        raw as unknown as Record<string, unknown>,
      );
      if (entry) normalized.push(entry);
    });

    await this.systemConfig.upsert({
      key: fallbackConfigKey(purpose),
      value: JSON.stringify({ fallbacks: normalized }),
      description: `${purpose} 用途的备选 provider 链（有序，最多 ${MAX_FALLBACKS} 条）`,
    });

    this.recordAudit({
      action: "ai.fallback.saved",
      resource: "ai_fallback",
      resourceId: purpose,
      detail: { purpose, count: normalized.length },
      result: "success",
    });

    return normalized;
  }

  /**
   * Dry-run 策略模拟：不落库、不改写冷却状态、不发起真实上游调用。
   * 返回编排后的候选顺序、被剔除原因与预算终态预测，供管理员配置后一键验效。
   */
  async simulate(
    input: SimulateFallbackInput,
  ): Promise<SimulateFallbackResult> {
    const { purpose } = input;
    if (!AI_PURPOSES.includes(purpose)) {
      throw new AppError(ErrorCode.AI_FALLBACK_INVALID_PURPOSE, { purpose });
    }

    const [
      savedFallbacks,
      savedPolicy,
      catalog,
      gatewayCaps,
      deniedIds,
      configuredRouteProvider,
      configuredRouteModel,
      globalProvider,
    ] = await Promise.all([
      this.getFallbacks(purpose),
      this.getPolicy(purpose),
      this.loadProviderCatalog(),
      this.loadGatewayCapabilities(),
      this.loadDeniedProviderIds(),
      this.readConfigValue(`ai.routes.${purpose}.provider`),
      this.readConfigValue(`ai.routes.${purpose}.model`),
      this.readConfigValue("ai.provider"),
    ]);

    const policy = input.policyOverride
      ? normalizeFallbackPolicy({ ...savedPolicy, ...input.policyOverride })
      : savedPolicy;

    const fallbacks: FallbackEntry[] = input.fallbacksOverride
      ? this.normalizeInlineFallbacks(input.fallbacksOverride)
      : savedFallbacks;

    const providerMap = new Map(catalog.entries.map((e) => [e.id, e]));

    const primaryProvider = (
      input.primaryProvider ??
      configuredRouteProvider ??
      globalProvider ??
      ""
    )
      .trim()
      .toLowerCase();
    const primaryMeta = primaryProvider
      ? providerMap.get(primaryProvider)
      : undefined;
    const primaryModel =
      (
        input.primaryModel ??
        configuredRouteModel ??
        primaryMeta?.model ??
        ""
      ).trim() || undefined;
    const primaryTier =
      normalizeFallbackTier(input.primaryTier) ?? policy.primaryTier;

    const simulatedUnavailable = [
      ...new Set(
        (input.unavailableProviders ?? [])
          .map((p) => (p ?? "").trim().toLowerCase())
          .filter(Boolean),
      ),
    ];

    const allIds = [
      ...(primaryProvider ? [primaryProvider] : []),
      ...fallbacks.map((f) => f.provider),
    ];
    const liveCooled = input.ignoreLiveCooldown
      ? new Set<string>()
      : await this.health.cooledDownIds(allIds);
    const effectiveCooled = new Set<string>([
      ...liveCooled,
      ...simulatedUnavailable,
    ]);

    const primaryCapabilities = primaryProvider
      ? resolveCandidateCapabilities({
          provider: primaryProvider,
          model: primaryModel,
          explicitCapabilities: policy.primaryCapabilities,
          transport: primaryMeta?.transport,
          supportsVideo: primaryMeta?.supportsVideo,
          gatewayCapabilities: gatewayCaps,
        })
      : [];

    const preSkipped: SkippedCandidate[] = [];
    const candidateInputs: FallbackCandidateInput[] = [];

    if (primaryProvider && primaryProvider !== "disabled") {
      candidateInputs.push({
        source: "primary",
        provider: primaryProvider,
        ...(primaryModel ? { model: primaryModel } : {}),
        fallbackIndex: -1,
        enabled: true,
        inCooldown: effectiveCooled.has(primaryProvider),
        ...(primaryTier ? { tier: primaryTier } : {}),
        capabilities: primaryCapabilities,
      });
    }

    fallbacks.forEach((entry, index) => {
      if (!entry.enabled) {
        candidateInputs.push({
          source: "fallback",
          provider: entry.provider,
          ...(entry.model ? { model: entry.model } : {}),
          fallbackIndex: index,
          enabled: false,
        });
        return;
      }

      const unresolvedDetail = this.diagnoseFallbackResolution(
        entry,
        providerMap,
        catalog.configured,
        deniedIds,
      );
      if (unresolvedDetail) {
        preSkipped.push({
          source: "fallback",
          provider: entry.provider,
          ...(entry.model ? { model: entry.model } : {}),
          fallbackIndex: index,
          reason: "unresolved",
          detail: unresolvedDetail,
        });
        return;
      }

      const meta = providerMap.get(entry.provider);
      const effectiveModel = entry.model ?? meta?.model;
      const caps = resolveCandidateCapabilities({
        provider: entry.provider,
        model: effectiveModel,
        explicitCapabilities: entry.capabilities,
        transport: meta?.transport,
        supportsVideo: meta?.supportsVideo,
        gatewayCapabilities: gatewayCaps,
      });

      candidateInputs.push({
        source: "fallback",
        provider: entry.provider,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        fallbackIndex: index,
        enabled: true,
        inCooldown: effectiveCooled.has(entry.provider),
        ...(entry.tier ? { tier: entry.tier } : {}),
        ...(entry.relativeCost !== undefined
          ? { relativeCost: entry.relativeCost }
          : {}),
        capabilities: caps,
        ...(entry.priority !== undefined ? { priority: entry.priority } : {}),
      });
    });

    const requiredCapabilities =
      normalizeCapabilities(input.requiredCapabilities) ?? [];
    const orchestrated = orderFallbackCandidates(candidateInputs, policy, {
      requiredCapabilities,
      ...(primaryTier ? { primaryTier } : {}),
    });

    const allSkipped = [...preSkipped, ...orchestrated.skipped];
    const { budgets, prediction } = predictFallbackTerminal(
      orchestrated.ordered,
      policy,
      allSkipped.length,
      input.simulatedAttemptLatencyMs,
    );

    const candidates = orchestrated.ordered.map((c, idx) => ({
      order: c.order,
      source: c.source,
      provider: c.provider,
      ...(c.model ? { model: c.model } : {}),
      fallbackIndex: c.fallbackIndex,
      ...(c.tier ? { tier: c.tier } : {}),
      ...(c.tierMatch ? { tierMatch: c.tierMatch } : {}),
      ...(c.relativeCost !== undefined ? { relativeCost: c.relativeCost } : {}),
      capabilities: c.capabilities ?? [],
      ...(c.priority !== undefined ? { priority: c.priority } : {}),
      inCooldown: c.inCooldown,
      selectionReason: c.selectionReason,
      withinRetryBudget: budgets[idx].withinRetryBudget,
      withinLatencyBudget: budgets[idx].withinLatencyBudget,
    }));

    return {
      purpose,
      policy,
      primary: {
        provider: primaryProvider,
        ...(primaryModel ? { model: primaryModel } : {}),
        ...(primaryTier ? { tier: primaryTier } : {}),
        capabilities: primaryCapabilities,
        inCooldown: primaryProvider
          ? effectiveCooled.has(primaryProvider)
          : false,
      },
      requiredCapabilities,
      simulatedUnavailableProviders: simulatedUnavailable,
      candidates,
      skipped: allSkipped,
      terminalPrediction: prediction,
    };
  }

  /**
   * 规划候选顺序并解析为可用路由（非流式 / 流式共用）。
   * 接入 `orderFallbackCandidates` 策略编排与网关能力元数据合流。
   */
  private async resolveCandidates<T>(
    opts: StreamChainOptions<T>,
  ): Promise<ResolvedCandidatesBundle> {
    const [fallbacks, policy, gatewayCaps, catalog] = await Promise.all([
      this.getFallbacks(opts.purpose),
      this.getPolicy(opts.purpose),
      this.loadGatewayCapabilities(),
      this.loadProviderCatalog(),
    ]);

    const candidateIds = [
      opts.primaryRoute.provider,
      ...fallbacks.map((f) => f.provider),
    ];
    const cooled = await this.health.cooledDownIds(candidateIds);
    const providerMap = new Map(catalog.entries.map((e) => [e.id, e]));

    const requiredCaps =
      normalizeCapabilities(opts.requirements?.requiredCapabilities) ?? [];
    const needsCapLookup =
      requiredCaps.length > 0 &&
      (policy.strategy === "capability_strict" ||
        policy.strategy === "cost_optimized");

    // 对缺失显式能力且未登记在 ai.providers 中的健康备选，按需预解析一次以获取真实 transport/supportsVideo
    const preResolved = new Map<number, ResolvedRoute | null>();
    if (needsCapLookup) {
      await Promise.all(
        fallbacks.map(async (entry, idx) => {
          if (!entry.enabled || cooled.has(entry.provider)) return;
          if (entry.capabilities || providerMap.has(entry.provider)) return;
          const override: RouteOverride = {
            provider: entry.provider,
            ...(entry.model ? { model: entry.model } : {}),
          };
          preResolved.set(idx, await opts.resolve(override));
        }),
      );
    }

    const primaryOverride: RouteOverride = {
      provider: opts.primaryRoute.provider,
      model: opts.primaryRoute.model,
    };
    const primaryTier =
      normalizeFallbackTier(opts.requirements?.primaryTier) ??
      policy.primaryTier;

    const candidateInputs: FallbackCandidateInput[] = [
      {
        source: "primary",
        provider: opts.primaryRoute.provider,
        model: opts.primaryRoute.model,
        fallbackIndex: -1,
        enabled: true,
        inCooldown: cooled.has(opts.primaryRoute.provider),
        ...(primaryTier ? { tier: primaryTier } : {}),
        capabilities: resolveCandidateCapabilities({
          provider: opts.primaryRoute.provider,
          model: opts.primaryRoute.model,
          explicitCapabilities: policy.primaryCapabilities,
          transport: opts.primaryRoute.transport,
          supportsVideo: opts.primaryRoute.supportsVideo,
          gatewayCapabilities: gatewayCaps,
        }),
        override: primaryOverride,
      },
    ];

    fallbacks.forEach((entry, index) => {
      const meta = providerMap.get(entry.provider);
      const cachedRoute = preResolved.get(index) ?? undefined;
      const effectiveModel = entry.model ?? cachedRoute?.model ?? meta?.model;
      const caps = resolveCandidateCapabilities({
        provider: entry.provider,
        model: effectiveModel,
        explicitCapabilities: entry.capabilities,
        transport: cachedRoute?.transport ?? meta?.transport,
        supportsVideo: cachedRoute?.supportsVideo ?? meta?.supportsVideo,
        gatewayCapabilities: gatewayCaps,
      });

      candidateInputs.push({
        source: "fallback",
        provider: entry.provider,
        ...(entry.model ? { model: entry.model } : {}),
        fallbackIndex: index,
        enabled: entry.enabled,
        inCooldown: cooled.has(entry.provider),
        ...(entry.tier ? { tier: entry.tier } : {}),
        ...(entry.relativeCost !== undefined
          ? { relativeCost: entry.relativeCost }
          : {}),
        capabilities: caps,
        ...(entry.priority !== undefined ? { priority: entry.priority } : {}),
        override: {
          provider: entry.provider,
          ...(entry.model ? { model: entry.model } : {}),
        },
      });
    });

    const orchestrated = orderFallbackCandidates(
      candidateInputs,
      policy,
      opts.requirements,
    );

    const skipped: SkippedCandidate[] = [...orchestrated.skipped];
    const candidates: ResolvedCandidate[] = [];

    for (const plan of orchestrated.ordered) {
      let route: ResolvedRoute | null;
      if (plan.source === "primary") {
        route = opts.primaryRoute;
      } else if (preResolved.has(plan.fallbackIndex)) {
        route = preResolved.get(plan.fallbackIndex) ?? null;
      } else {
        route = await opts.resolve(plan.override);
      }

      if (route) {
        candidates.push({
          route,
          source: plan.source,
          fallbackIndex: plan.fallbackIndex,
          ...(plan.tier ? { tier: plan.tier } : {}),
          ...(plan.tierMatch ? { tierMatch: plan.tierMatch } : {}),
          ...(plan.relativeCost !== undefined
            ? { relativeCost: plan.relativeCost }
            : {}),
          selectionReason: plan.selectionReason,
        });
      } else {
        skipped.push({
          source: plan.source,
          provider: plan.provider,
          ...(plan.model ? { model: plan.model } : {}),
          fallbackIndex: plan.fallbackIndex,
          reason: "unresolved",
          detail: "路由解析被拒绝或缺少凭据",
        });
      }
    }

    return { policy, candidates, skipped };
  }

  /**
   * 非流式候选链编排（详见文件头语义）。
   *
   * 确定性错误原样上抛；retryable 错误才切候选并记冷却；强制执行重试与延迟预算闸。
   */
  async chainNonFallback<T>(opts: FallbackChainOptions<T>): Promise<T> {
    return this.executeChain(
      opts,
      "non_stream",
      (route) => opts.invoke(route),
      (err) => !isRetryableLlmError(err),
    );
  }

  /**
   * 流式候选链编排（`chatMultimodalStream`）。
   *
   * 与非流式的唯一语义差异：首块之前失败（可重试）才切候选；一旦已产出 chunk，
   * 后续流中错误只记冷却并上抛——严禁换 provider 重发导致重复 token / 错乱工具调用。
   * 调用方通过 `markNonSwitchable` 标记首块后失败的错误。
   */
  async chainStream<T>(
    opts: StreamChainOptions<T>,
    invoke: (route: ResolvedRoute) => Promise<StreamChainInvocation<T>>,
  ): Promise<T> {
    return this.executeChain(
      opts,
      "stream",
      async (route) => (await invoke(route)).result,
      (err) => isNonSwitchable(err) || !isRetryableLlmError(err),
    );
  }

  /** 非流式与流式共用的预算闸执行引擎 + 结构化日志与审计。 */
  private async executeChain<T>(
    opts: StreamChainOptions<T>,
    mode: "non_stream" | "stream",
    invokeRoute: (route: ResolvedRoute) => Promise<T>,
    shouldRethrowDirectly: (err: unknown) => boolean,
  ): Promise<T> {
    const clock = opts.now ?? Date.now;
    const startedAt = clock();
    const { policy, candidates, skipped } = await this.resolveCandidates(opts);

    if (skipped.length > 0 || policy.strategy !== "sequential") {
      this.logger.debug(
        JSON.stringify({
          event: "ai_fallback_plan",
          mode,
          purpose: opts.purpose,
          strategy: policy.strategy,
          ordered: candidates.map((c) => ({
            provider: c.route.provider,
            model: c.route.model,
            source: c.source,
            tier: c.tier ?? null,
            tierMatch: c.tierMatch ?? null,
            selectionReason: c.selectionReason,
          })),
          skipped: skipped.map((s) => ({
            provider: s.provider,
            reason: s.reason,
            missingCapabilities: s.missingCapabilities,
          })),
        }),
      );
    }

    const attempts: FallbackAttemptTrace[] = [];
    let lastError: unknown = null;
    let retriesUsed = 0;
    let terminalReason: FallbackTerminalReason = "all_candidates_exhausted";

    for (let i = 0; i < candidates.length; i++) {
      if (i > 0) {
        if (i > policy.maxRetries) {
          terminalReason = "retry_budget_exhausted";
          break;
        }
        const elapsedBefore = Math.max(0, clock() - startedAt);
        if (elapsedBefore >= policy.maxChainLatencyMs) {
          terminalReason = "latency_budget_exhausted";
          break;
        }
        retriesUsed = i;
      }

      const candidate = candidates[i];
      const attemptStartedAt = clock();

      try {
        const result = await invokeRoute(candidate.route);
        await this.health.recordSuccess(candidate.route.provider);

        if (i > 0 || candidate.source === "fallback") {
          const elapsedMs = Math.max(0, clock() - startedAt);
          this.logger.log(
            JSON.stringify({
              event: "ai_fallback_routed",
              mode,
              purpose: opts.purpose,
              strategy: policy.strategy,
              hitProvider: candidate.route.provider,
              hitModel: candidate.route.model,
              hitTier: candidate.tier ?? null,
              tierMatch: candidate.tierMatch ?? null,
              selectionReason: candidate.selectionReason,
              retriesUsed,
              elapsedMs,
              skippedCount: skipped.length,
            }),
          );
          this.recordAudit({
            action: "ai.fallback.routed",
            resource: "ai_fallback",
            resourceId: opts.purpose,
            detail: {
              mode,
              purpose: opts.purpose,
              strategy: policy.strategy,
              hitProvider: candidate.route.provider,
              hitModel: candidate.route.model,
              hitTier: candidate.tier ?? null,
              tierMatch: candidate.tierMatch ?? null,
              selectionReason: candidate.selectionReason,
              retriesUsed,
              elapsedMs,
              failedAttempts: attempts,
              skipped,
            },
            result: "success",
          });
        }

        return result;
      } catch (err) {
        lastError = err;
        // 确定性业务错误或流式已产出 chunk 后错误：不换端点，原样上抛。
        if (shouldRethrowDirectly(err)) throw err;

        const kind = describeErrorKind(err);
        const durationMs = Math.max(0, clock() - attemptStartedAt);
        attempts.push({
          source: candidate.source,
          provider: candidate.route.provider,
          model: candidate.route.model,
          ...(candidate.tier ? { tier: candidate.tier } : {}),
          ...(candidate.tierMatch ? { tierMatch: candidate.tierMatch } : {}),
          selectionReason: candidate.selectionReason,
          errorKind: kind,
          durationMs,
        });

        await this.health.recordFailure(candidate.route.provider, kind);
        const elapsedAfter = Math.max(0, clock() - startedAt);
        const nextCandidate = candidates[i + 1];
        this.logger.warn(
          JSON.stringify({
            event: "ai_fallback_attempt_failed",
            mode,
            purpose: opts.purpose,
            strategy: policy.strategy,
            provider: candidate.route.provider,
            model: candidate.route.model,
            tier: candidate.tier ?? null,
            tierMatch: candidate.tierMatch ?? null,
            selectionReason: candidate.selectionReason,
            errorKind: kind,
            retriesUsed,
            maxRetries: policy.maxRetries,
            elapsedMs: elapsedAfter,
            maxChainLatencyMs: policy.maxChainLatencyMs,
            nextProvider: nextCandidate?.route.provider ?? null,
          }),
        );

        if (
          i === candidates.length - 1 &&
          elapsedAfter >= policy.maxChainLatencyMs
        ) {
          terminalReason = "latency_budget_exhausted";
        }
      }
    }

    const elapsedMs = Math.max(0, clock() - startedAt);
    const exhaustedError = new FallbackChainExhaustedError({
      reason: terminalReason,
      purpose: opts.purpose,
      strategy: policy.strategy,
      onExhausted: policy.onExhausted,
      retriesUsed,
      maxRetries: policy.maxRetries,
      elapsedMs,
      maxChainLatencyMs: policy.maxChainLatencyMs,
      attempts,
      skipped,
      lastError,
    });

    this.logger.warn(
      JSON.stringify({
        event: "ai_fallback_exhausted",
        mode,
        purpose: opts.purpose,
        strategy: policy.strategy,
        terminalReason,
        onExhausted: policy.onExhausted,
        retriesUsed,
        maxRetries: policy.maxRetries,
        elapsedMs,
        maxChainLatencyMs: policy.maxChainLatencyMs,
        attempts,
        skipped,
      }),
    );

    this.recordAudit({
      action: "ai.fallback.exhausted",
      resource: "ai_fallback",
      resourceId: opts.purpose,
      detail: {
        mode,
        purpose: opts.purpose,
        strategy: policy.strategy,
        terminalReason,
        onExhausted: policy.onExhausted,
        retriesUsed,
        maxRetries: policy.maxRetries,
        elapsedMs,
        maxChainLatencyMs: policy.maxChainLatencyMs,
        attempts,
        skipped,
      },
      result: "failure",
    });

    throw exhaustedError;
  }

  private normalizeInlineFallbacks(
    rawList: ReadonlyArray<SaveFallbackEntryInput>,
  ): FallbackEntry[] {
    const out: FallbackEntry[] = [];
    const seen = new Set<string>();
    for (const raw of rawList) {
      if (out.length >= MAX_FALLBACKS) break;
      const entry = normalizeFallbackEntryRecord(
        raw as unknown as Record<string, unknown>,
      );
      if (!entry || seen.has(entry.provider)) continue;
      seen.add(entry.provider);
      out.push(entry);
    }
    return out;
  }

  /** Dry-run 时诊断备选条目是否会因注册表禁用 / 出域拒绝 / 模型名单而无法解析。 */
  private diagnoseFallbackResolution(
    entry: FallbackEntry,
    providerMap: ReadonlyMap<string, AiProviderEntry>,
    registryConfigured: boolean,
    deniedIds: ReadonlySet<string>,
  ): string | null {
    if (deniedIds.has(entry.provider)) {
      return "provider 已被中台出域策略拒绝";
    }
    const meta = providerMap.get(entry.provider);
    if (!meta) {
      return registryConfigured ? "provider 不在模型注册表内" : null;
    }
    if (!meta.enabled) {
      return "provider 在注册表中已禁用";
    }
    const targetModel = entry.model ?? meta.model;
    if (targetModel && !isModelAllowed(meta, targetModel)) {
      return `模型「${targetModel}」未通过黑白名单或启用位校验`;
    }
    return null;
  }

  /** 尽力写审计日志（失败只告警，绝不打断模型推理或配置读写）。 */
  private recordAudit(payload: {
    action: string;
    resource: string;
    resourceId: string;
    detail: Record<string, unknown>;
    result: "success" | "failure";
  }): void {
    void this.audit
      ?.log(payload)
      .catch((err) =>
        this.logger.warn(
          `fallback 审计写入失败(${payload.action})：${err instanceof Error ? err.message : String(err)}`,
        ),
      );
  }
}

/**
 * 流式候选编排结果：归一化响应 + 是否已向消费者产出过 chunk。
 *
 * `produced` 是"首块边界"判据：false 表示本次尝试在吐出任何 chunk 前就失败了，
 * 备选链可以切下一家；true 之后再失败，标记为不可切换并原样上抛。
 */
export interface StreamChainInvocation<T> {
  result: T;
  produced: boolean;
}
