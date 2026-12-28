// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 922 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { AiService } from "../../ai/ai.service";
import { isModelAllowed, type AiProviderEntry } from "../../ai/ai-providers";
import { ApiKey } from "../../api-keys/entities/api-key.entity";
import { AuditService, type AuditLogPayload } from "../../audit/audit.service";
import { SystemConfigService } from "../../config/config.service";
import { LlmGatewayAliasService } from "../llm-gateway-alias.service";
import {
  LlmGatewayBudgetService,
  type ModelPriceView,
} from "../llm-gateway-budget.service";
import { LlmGatewayPolicyService } from "../llm-gateway-policy.service";
import { LlmGatewayRoutingService } from "../llm-gateway-routing.service";
import { LlmGatewayError } from "../llm-gateway.errors";
import {
  BUNDLED_MODEL_CATALOG,
  BUNDLED_MODEL_CATALOG_VERSION,
  MODEL_EFFORT_LEVELS,
  matchBundledModel,
  type BundledModelCatalogEntry,
  type ModelEffortLevel,
} from "./bundled-model-catalog";
import {
  BUNDLED_OFFPEAK_TARIFF_TEMPLATES,
  computeTariffCostPreview,
  evaluateOffPeakMultiplier,
  microUsdToUsdDisplay,
  validateOffPeakWindow,
  type OffPeakTariffWindow,
} from "./offpeak-tariff.util";
import type {
  ActiveOffPeakTemplateDto,
  BundledCatalogResponseDto,
  CatalogCapabilitySnapshotDto,
  CatalogProviderProbeResultDto,
  CatalogSyncDiffItemDto,
  CatalogSyncRequestDto,
  CatalogSyncResponseDto,
  CatalogSyncSkippedLockedItemDto,
  CatalogSyncUnmatchedModelDto,
  OffPeakTariffWindowDto,
  SelfServiceKeyLimitDto,
  SelfServiceLimitsResponseDto,
  TariffPreviewRequestDto,
  TariffPreviewResponseDto,
} from "./dto/catalog-sync.dto";

export interface CatalogSyncActor {
  userId?: number;
  username?: string;
  ip?: string;
}

interface StoredCapabilityRecord {
  contextWindow?: unknown;
  visionSupported?: unknown;
  maxOutputTokens?: unknown;
  toolCallingSupported?: unknown;
  reasoningSupported?: unknown;
  promptCacheSupported?: unknown;
  effortLevels?: unknown;
  lockedByAdmin?: unknown;
  source?: unknown;
  matchedPattern?: unknown;
  syncedAt?: unknown;
  [key: string]: unknown;
}

interface DiscoveredModelTarget {
  readonly capabilityKey: string;
  readonly providerId: string;
  readonly model: string;
}

const PROBE_CONCURRENCY = 4;

/**
 * Model Capability Catalog Auto-Discovery Sync + Off-Peak Tariff Calculator +
 * Gateway Self-Service Limits service (zero DB migration).
 *
 * Persists capability enrichment into existing `system_configs` keys:
 * - `llmGateway.capabilities` (fully backward-compatible with `LlmGatewayRoutingService.readCapabilities`)
 * - `llmGateway.catalogMeta` (extended capability & admin lock metadata)
 */
@Injectable()
export class CatalogSyncService {
  private readonly logger = new Logger(CatalogSyncService.name);

  static readonly CONFIG_KEY_CAPABILITIES =
    LlmGatewayRoutingService.CONFIG_KEY_CAPABILITIES;
  static readonly CONFIG_KEY_CATALOG_META = "llmGateway.catalogMeta";
  static readonly AUDIT_ACTION_SYNC = "llm_gateway.catalog.sync";
  static readonly AUDIT_RESOURCE = "llm_gateway_catalog";

  constructor(
    private readonly systemConfig: SystemConfigService,
    @Optional() private readonly ai?: AiService,
    @Optional() private readonly aliases?: LlmGatewayAliasService,
    @Optional() private readonly budget?: LlmGatewayBudgetService,
    @Optional() private readonly policies?: LlmGatewayPolicyService,
    @Optional()
    @InjectRepository(ApiKey)
    private readonly apiKeyRepo?: Repository<ApiKey>,
    @Optional()
    @Inject(AuditService)
    private readonly audit?: AuditService,
  ) {}

  /**
   * List air-gap-safe bundled model catalog, off-peak tariff templates,
   * and live off-peak window status at the current timestamp.
   */
  getBundledCatalog(now: Date = new Date()): BundledCatalogResponseDto {
    const activeTemplates: ActiveOffPeakTemplateDto[] = [];
    for (const tpl of BUNDLED_OFFPEAK_TARIFF_TEMPLATES) {
      const evaluation = evaluateOffPeakMultiplier(now, [tpl]);
      if (evaluation.isOffPeak && evaluation.matchedWindow) {
        activeTemplates.push({
          name: tpl.name ?? "offpeak-template",
          modelPattern: tpl.modelPattern ?? "*",
          timezone: tpl.timezone,
          startTime: tpl.startTime,
          endTime: tpl.endTime,
          multiplier: evaluation.multiplier,
          discountPercent: evaluation.discountPercent,
          evaluatedLocalTime: evaluation.evaluatedLocalTime,
        });
      }
    }

    return {
      catalogVersion: BUNDLED_MODEL_CATALOG_VERSION,
      models: BUNDLED_MODEL_CATALOG.map((entry) => ({
        modelPattern: entry.modelPattern,
        family: entry.family,
        vendor: entry.vendor,
        contextWindow: entry.contextWindow,
        maxOutputTokens: entry.maxOutputTokens,
        visionSupported: entry.visionSupported,
        toolCallingSupported: entry.toolCallingSupported,
        reasoningSupported: entry.reasoningSupported,
        promptCacheSupported: entry.promptCacheSupported,
        effortLevels: [...entry.effortLevels],
        defaultInputMicroUsdPer1M: entry.defaultInputMicroUsdPer1M,
        defaultOutputMicroUsdPer1M: entry.defaultOutputMicroUsdPer1M,
        defaultCacheReadMicroUsdPer1M: entry.defaultCacheReadMicroUsdPer1M,
      })),
      offPeakTemplates: BUNDLED_OFFPEAK_TARIFF_TEMPLATES.map((tpl) =>
        this.toWindowDto(tpl),
      ),
      activeOffPeakNow: {
        evaluatedAt: now.toISOString(),
        activeTemplates,
      },
    };
  }

  /**
   * Compare configured provider models against the air-gap-safe bundled catalog.
   *
   * Safety invariants:
   * - `dryRun` defaults to `true` (zero writes, zero audit log).
   * - Entries marked `lockedByAdmin: true` are NEVER overwritten, even if
   *   `overwriteUnlockedOnly: false` is supplied.
   * - When `dryRun === false`, persists updated capabilities + catalog meta into
   *   `system_configs` and records an `AuditService.log` (`llm_gateway.catalog.sync`).
   */
  async syncCatalog(
    dto: CatalogSyncRequestDto = {},
    actor?: CatalogSyncActor,
  ): Promise<CatalogSyncResponseDto> {
    const dryRun = dto.dryRun ?? true;
    const overwriteUnlockedOnly = dto.overwriteUnlockedOnly ?? true;
    const includeProviderProbe = dto.includeProviderProbe ?? false;
    const seedMissingPrices = dto.seedMissingPrices ?? false;
    const syncedAt = new Date().toISOString();

    const { targets, probeResults } =
      await this.discoverConfiguredModels(includeProviderProbe);

    const [rawCapabilities, rawCatalogMeta, existingPrices] = await Promise.all(
      [
        this.readJsonConfig(CatalogSyncService.CONFIG_KEY_CAPABILITIES),
        this.readJsonConfig(CatalogSyncService.CONFIG_KEY_CATALOG_META),
        this.listPricesSafe(),
      ],
    );

    const pricedKeySet = new Set<string>();
    for (const p of existingPrices) {
      pricedKeySet.add(`${p.provider}/${p.model}`.toLowerCase());
    }

    const nextCapabilities: Record<string, StoredCapabilityRecord> = {
      ...this.cloneRecordMap(rawCapabilities),
    };
    const nextCatalogMeta: Record<string, StoredCapabilityRecord> = {
      ...this.cloneRecordMap(rawCatalogMeta),
    };

    const added: CatalogSyncDiffItemDto[] = [];
    const updated: CatalogSyncDiffItemDto[] = [];
    const skippedLocked: CatalogSyncSkippedLockedItemDto[] = [];
    const unmatchedModels: CatalogSyncUnmatchedModelDto[] = [];
    const matchedEntriesByKey = new Map<string, BundledModelCatalogEntry>();
    let unchangedCount = 0;

    for (const target of targets) {
      const matched = matchBundledModel(target.model);
      if (!matched) {
        unmatchedModels.push({
          capabilityKey: target.capabilityKey,
          providerId: target.providerId,
          model: target.model,
          reason: "no_bundled_pattern_match",
        });
        continue;
      }

      matchedEntriesByKey.set(target.capabilityKey, matched);
      const proposed = this.entryToSnapshot(matched);
      const existingCap = this.asRecord(rawCapabilities[target.capabilityKey]);
      const existingMeta = this.asRecord(rawCatalogMeta[target.capabilityKey]);
      const exists = existingCap !== null || existingMeta !== null;
      const isLocked =
        existingCap?.lockedByAdmin === true ||
        existingMeta?.lockedByAdmin === true;

      if (exists && isLocked) {
        skippedLocked.push({
          capabilityKey: target.capabilityKey,
          providerId: target.providerId,
          model: target.model,
          matchedPattern: matched.modelPattern,
          reason: "locked_by_admin",
          current: this.extractSnapshot(existingCap, existingMeta, true),
          proposed,
        });
        continue;
      }

      const hasConfiguredPrice = pricedKeySet.has(
        target.capabilityKey.toLowerCase(),
      );

      if (!exists) {
        added.push({
          capabilityKey: target.capabilityKey,
          providerId: target.providerId,
          model: target.model,
          matchedPattern: matched.modelPattern,
          family: matched.family,
          vendor: matched.vendor,
          before: null,
          after: proposed,
          changedFields: [
            "contextWindow",
            "visionSupported",
            "maxOutputTokens",
            "toolCallingSupported",
            "reasoningSupported",
            "promptCacheSupported",
            "effortLevels",
          ],
          defaultInputMicroUsdPer1M: matched.defaultInputMicroUsdPer1M,
          defaultOutputMicroUsdPer1M: matched.defaultOutputMicroUsdPer1M,
          hasConfiguredPrice,
        });
        this.stageCatalogRecord(
          nextCapabilities,
          nextCatalogMeta,
          target.capabilityKey,
          matched,
          syncedAt,
        );
        continue;
      }

      const before = this.extractSnapshot(existingCap, existingMeta, false);
      const changedFields = this.diffSnapshots(before, proposed);
      if (changedFields.length === 0) {
        unchangedCount += 1;
        continue;
      }

      updated.push({
        capabilityKey: target.capabilityKey,
        providerId: target.providerId,
        model: target.model,
        matchedPattern: matched.modelPattern,
        family: matched.family,
        vendor: matched.vendor,
        before,
        after: proposed,
        changedFields,
        defaultInputMicroUsdPer1M: matched.defaultInputMicroUsdPer1M,
        defaultOutputMicroUsdPer1M: matched.defaultOutputMicroUsdPer1M,
        hasConfiguredPrice,
      });
      this.stageCatalogRecord(
        nextCapabilities,
        nextCatalogMeta,
        target.capabilityKey,
        matched,
        syncedAt,
      );
    }

    if (!dryRun) {
      if (added.length > 0 || updated.length > 0) {
        await this.systemConfig.upsert({
          key: CatalogSyncService.CONFIG_KEY_CAPABILITIES,
          value: JSON.stringify(nextCapabilities),
          description:
            "LLM 网关模型能力元数据（上下文窗口 / 视觉支持 / 扩展目录能力）",
          valueType: "json",
        });
        await this.systemConfig.upsert({
          key: CatalogSyncService.CONFIG_KEY_CATALOG_META,
          value: JSON.stringify(nextCatalogMeta),
          description:
            "LLM 网关模型能力目录扩展元数据与管理员锁定状态（catalog-sync）",
          valueType: "json",
        });
      }

      if (seedMissingPrices && this.budget) {
        for (const item of [...added, ...updated]) {
          if (item.hasConfiguredPrice) continue;
          const matched = matchedEntriesByKey.get(item.capabilityKey);
          if (!matched) continue;
          try {
            await this.budget.upsertPrice({
              provider: item.providerId,
              model: item.model,
              inputMicroUsdPer1k: Math.round(
                matched.defaultInputMicroUsdPer1M / 1_000,
              ),
              outputMicroUsdPer1k: Math.round(
                matched.defaultOutputMicroUsdPer1M / 1_000,
              ),
              cacheReadMicroUsdPer1k:
                matched.defaultCacheReadMicroUsdPer1M != null
                  ? Math.round(matched.defaultCacheReadMicroUsdPer1M / 1_000)
                  : null,
            });
            item.priceSeeded = true;
            item.hasConfiguredPrice = true;
          } catch (err) {
            this.logger.warn(
              `catalog-sync seedMissingPrices skipped ${item.capabilityKey}: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
        }
      }

      await this.writeAudit({
        userId: actor?.userId,
        username: actor?.username,
        ip: actor?.ip,
        action: CatalogSyncService.AUDIT_ACTION_SYNC,
        resource: CatalogSyncService.AUDIT_RESOURCE,
        resourceId: "bundled_sync",
        result: "success",
        detail: {
          catalogVersion: BUNDLED_MODEL_CATALOG_VERSION,
          overwriteUnlockedOnly,
          lockedProtectionEnforced: true,
          includeProviderProbe,
          seedMissingPrices,
          addedCount: added.length,
          updatedCount: updated.length,
          skippedLockedCount: skippedLocked.length,
          unmatchedCount: unmatchedModels.length,
          unchangedCount,
          addedKeys: added.map((a) => a.capabilityKey),
          updatedKeys: updated.map((u) => u.capabilityKey),
          skippedLockedKeys: skippedLocked.map((s) => s.capabilityKey),
          syncedAt,
        },
      });
    }

    return {
      dryRun,
      catalogVersion: BUNDLED_MODEL_CATALOG_VERSION,
      overwriteUnlockedOnly,
      added,
      updated,
      skippedLocked,
      unmatchedModels,
      unchangedCount,
      ...(includeProviderProbe ? { probeResults } : {}),
      syncedAt,
    };
  }

  /**
   * Compute exact base vs off-peak discounted micro-USD cost for a model & token usage.
   *
   * Pricing lookup order:
   * 1. Configured `model_prices` row via `LlmGatewayBudgetService` (exact `provider/model`, then bare `model`).
   * 2. Air-gap-safe bundled catalog (`matchBundledModel`).
   */
  async previewTariff(
    dto: TariffPreviewRequestDto,
  ): Promise<TariffPreviewResponseDto> {
    const modelId = (dto.modelId ?? "").trim();
    if (!modelId) {
      throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
        detail: "modelId must be a non-empty string",
      });
    }

    const atDate = dto.at ? new Date(dto.at) : new Date();
    if (Number.isNaN(atDate.getTime())) {
      throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
        detail: `Invalid ISO-8601 timestamp: ${dto.at}`,
      });
    }

    const windows: readonly OffPeakTariffWindow[] =
      dto.offPeakWindows !== undefined
        ? dto.offPeakWindows
        : BUNDLED_OFFPEAK_TARIFF_TEMPLATES;

    for (const win of windows) {
      const err = validateOffPeakWindow(win);
      if (err) {
        throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
          detail: err,
        });
      }
    }

    const resolvedPricing = await this.resolvePricingForModel(modelId);
    if (!resolvedPricing) {
      const parsed = this.splitModelId(modelId);
      throw new LlmGatewayError("LLM_GATEWAY_TARGET_UNKNOWN", {
        providerId: parsed.provider ?? "catalog",
        model: parsed.model,
      });
    }

    const offPeak = evaluateOffPeakMultiplier(atDate, windows, modelId);
    const preview = computeTariffCostPreview({
      inputTokens: dto.inputTokens,
      outputTokens: dto.outputTokens,
      cachedInputTokens: dto.cachedInputTokens,
      inputMicroUsdPer1M: resolvedPricing.inputMicroUsdPer1M,
      outputMicroUsdPer1M: resolvedPricing.outputMicroUsdPer1M,
      cacheReadMicroUsdPer1M: resolvedPricing.cacheReadMicroUsdPer1M,
      multiplier: offPeak.multiplier,
    });

    return {
      modelId,
      matchedPattern: resolvedPricing.matchedPattern,
      pricingSource: resolvedPricing.pricingSource,
      pricingRates: {
        inputMicroUsdPer1M: resolvedPricing.inputMicroUsdPer1M,
        outputMicroUsdPer1M: resolvedPricing.outputMicroUsdPer1M,
        cacheReadMicroUsdPer1M: resolvedPricing.cacheReadMicroUsdPer1M,
      },
      tokens: preview.tokens,
      offPeak: {
        isOffPeak: offPeak.isOffPeak,
        multiplier: offPeak.multiplier,
        discountPercent: offPeak.discountPercent,
        evaluatedAt: offPeak.evaluatedAt,
        evaluatedLocalTime: offPeak.evaluatedLocalTime,
        matchedWindow: offPeak.matchedWindow
          ? this.toWindowDto(offPeak.matchedWindow)
          : null,
        matchedWindows: offPeak.matchedWindows.map((w) => this.toWindowDto(w)),
      },
      baseCost: preview.baseCost,
      discountedCost: preview.discountedCost,
    };
  }

  /**
   * Gateway Self-Service Limits API: returns the authenticated user's own
   * non-revoked API keys along with gateway rate limits, concurrency caps,
   * allowed models, spend caps, and current window utilization.
   */
  async getMyLimits(userId: number): Promise<SelfServiceLimitsResponseDto> {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
        detail: "Invalid authenticated userId",
      });
    }

    const generatedAt = new Date().toISOString();
    const userKeys = this.apiKeyRepo
      ? await this.apiKeyRepo.find({
          where: { userId },
          order: { createdAt: "DESC" },
        })
      : [];
    const activeOwnedKeys = userKeys.filter((k) => k.revokedAt == null);

    type PolicyList = Awaited<
      ReturnType<LlmGatewayPolicyService["listPolicies"]>
    >;
    type SpendRows = Awaited<
      ReturnType<LlmGatewayBudgetService["getSpendSummary"]>
    >;

    const [policyList, spendRows] = await Promise.all([
      this.policies
        ? this.policies.listPolicies().catch((err): PolicyList => {
            this.logger.warn(
              `getMyLimits listPolicies failed: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
            return [];
          })
        : Promise.resolve<PolicyList>([]),
      this.budget
        ? this.budget.getSpendSummary().catch((err): SpendRows => {
            this.logger.warn(
              `getMyLimits getSpendSummary failed: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
            return [];
          })
        : Promise.resolve<SpendRows>([]),
    ]);

    const policyByKeyId = new Map(policyList.map((p) => [p.apiKeyId, p]));
    const spendByKeyId = new Map(spendRows.map((s) => [s.apiKeyId, s]));

    let activeKeys = 0;
    let totalSpendMicroUsd = 0;

    const keys: SelfServiceKeyLimitDto[] = activeOwnedKeys.map((key) => {
      const policy = policyByKeyId.get(key.id);
      const spend = spendByKeyId.get(key.id);
      const enabled = policy ? policy.enabled : true;
      if (enabled) activeKeys += 1;

      const spendMicroUsd = spend?.spendMicroUsd ?? 0;
      totalSpendMicroUsd += spendMicroUsd;

      const spendCapMicroUsd = policy?.spendCapMicroUsd ?? null;
      const remainingMicroUsd =
        spendCapMicroUsd !== null
          ? Math.max(0, spendCapMicroUsd - spendMicroUsd)
          : null;
      const utilizationRatio =
        spendCapMicroUsd !== null && spendCapMicroUsd > 0
          ? Math.round((spendMicroUsd / spendCapMicroUsd) * 10_000) / 10_000
          : null;

      return {
        apiKeyId: key.id,
        name: key.name,
        keyPrefix: key.keyPrefix,
        scope: key.scope,
        enabled,
        expiresAt: key.expiresAt ? key.expiresAt.toISOString() : null,
        allowedModels: policy?.allowedModels ?? null,
        requestsPerMinute: policy?.requestsPerMinute ?? null,
        maxConcurrentRequests: policy?.maxConcurrentRequests ?? null,
        spendCapPeriod: policy?.spendCapPeriod ?? null,
        spendCapMicroUsd,
        spendMicroUsd,
        remainingMicroUsd,
        utilizationRatio,
        callCount: spend?.callCount ?? 0,
      };
    });

    return {
      userId,
      totalKeys: keys.length,
      activeKeys,
      totalSpendMicroUsd,
      totalSpendUsd: microUsdToUsdDisplay(totalSpendMicroUsd),
      keys,
      generatedAt,
    };
  }

  // ── Internal helpers ──────────────────────────────────────────────────────

  private async discoverConfiguredModels(
    includeProviderProbe: boolean,
  ): Promise<{
    targets: DiscoveredModelTarget[];
    probeResults: CatalogProviderProbeResultDto[];
  }> {
    const byKey = new Map<string, DiscoveredModelTarget>();
    const probeResults: CatalogProviderProbeResultDto[] = [];

    const addTarget = (providerId: string, model: string) => {
      const cleanProvider = providerId.trim();
      const cleanModel = model.trim();
      if (!cleanProvider || !cleanModel) return;
      const capabilityKey = `${cleanProvider}/${cleanModel}`;
      if (!byKey.has(capabilityKey)) {
        byKey.set(capabilityKey, {
          capabilityKey,
          providerId: cleanProvider,
          model: cleanModel,
        });
      }
    };

    let providerViews: Array<
      AiProviderEntry & { hasApiKey?: boolean; deniedForUse?: boolean }
    > = [];

    if (this.ai) {
      try {
        const view = await this.ai.listProviderViews();
        providerViews = view.providers ?? [];
      } catch (err) {
        this.logger.warn(
          `catalog-sync listProviderViews failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    for (const entry of providerViews) {
      if (entry.deniedForUse) continue;
      for (const modelName of this.extractProviderModels(entry)) {
        addTarget(entry.id, modelName);
      }
    }

    if (includeProviderProbe && this.ai) {
      const probeable = providerViews.filter(
        (p) => p.enabled && p.hasApiKey && !p.deniedForUse,
      );
      const probed = await this.mapBounded(
        probeable,
        PROBE_CONCURRENCY,
        async (entry): Promise<CatalogProviderProbeResultDto> => {
          const started = Date.now();
          try {
            const res = await this.ai!.testProvider({
              providerId: entry.id,
              purpose: "agent",
            });
            const discoveredModel =
              res.ok && res.model && isModelAllowed(entry, res.model)
                ? res.model.trim()
                : null;
            if (discoveredModel) {
              addTarget(entry.id, discoveredModel);
            }
            return {
              providerId: entry.id,
              ok: res.ok,
              discoveredModel,
              latencyMs: res.latencyMs ?? Date.now() - started,
              errorCode: res.errorCode ?? null,
              message: res.message,
            };
          } catch (err) {
            return {
              providerId: entry.id,
              ok: false,
              discoveredModel: null,
              latencyMs: Date.now() - started,
              errorCode: "PROBE_ERROR",
              message: err instanceof Error ? err.message : String(err),
            };
          }
        },
      );
      probeResults.push(...probed);
    }

    if (this.aliases) {
      try {
        const aliasMap = await this.aliases.readAliasMap();
        for (const target of Object.values(aliasMap)) {
          addTarget(target.providerId, target.model);
        }
      } catch (err) {
        this.logger.warn(
          `catalog-sync readAliasMap failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    const targets = [...byKey.values()].sort((a, b) =>
      a.capabilityKey.localeCompare(b.capabilityKey),
    );
    return { targets, probeResults };
  }

  private extractProviderModels(entry: AiProviderEntry): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (raw?: string) => {
      const name = (raw ?? "").trim();
      if (!name || seen.has(name)) return;
      if (!isModelAllowed(entry, name)) return;
      seen.add(name);
      out.push(name);
    };

    add(entry.model);
    if (Array.isArray(entry.allowedModels)) {
      for (const m of entry.allowedModels) add(m);
    }
    if (entry.modelEnabled) {
      for (const [m, enabled] of Object.entries(entry.modelEnabled)) {
        if (enabled === true) add(m);
      }
    }
    return out;
  }

  private async resolvePricingForModel(modelId: string): Promise<{
    pricingSource: "model_price_table" | "bundled_catalog";
    matchedPattern: string | null;
    inputMicroUsdPer1M: number;
    outputMicroUsdPer1M: number;
    cacheReadMicroUsdPer1M: number;
  } | null> {
    let { provider, model } = this.splitModelId(modelId);
    if (!provider && this.aliases) {
      try {
        const resolved = await this.aliases.resolve(modelId);
        if (resolved.providerId && resolved.model) {
          provider = resolved.providerId;
          model = resolved.model;
        }
      } catch {
        // Fallback to raw modelId lookup when alias resolution is unavailable.
      }
    }

    const bundled = matchBundledModel(model) ?? matchBundledModel(modelId);
    const prices = await this.listPricesSafe();

    let dbPrice: ModelPriceView | undefined;
    if (provider) {
      dbPrice = prices.find(
        (p) =>
          p.provider.toLowerCase() === provider!.toLowerCase() &&
          p.model.toLowerCase() === model.toLowerCase(),
      );
    }
    if (!dbPrice) {
      dbPrice = prices.find(
        (p) => p.model.toLowerCase() === model.toLowerCase(),
      );
    }

    if (dbPrice) {
      const inputMicroUsdPer1M = dbPrice.inputMicroUsdPer1k * 1_000;
      const outputMicroUsdPer1M = dbPrice.outputMicroUsdPer1k * 1_000;
      const cacheReadMicroUsdPer1M =
        dbPrice.cacheReadMicroUsdPer1k != null
          ? dbPrice.cacheReadMicroUsdPer1k * 1_000
          : inputMicroUsdPer1M;
      return {
        pricingSource: "model_price_table",
        matchedPattern: bundled?.modelPattern ?? null,
        inputMicroUsdPer1M,
        outputMicroUsdPer1M,
        cacheReadMicroUsdPer1M,
      };
    }

    if (bundled) {
      return {
        pricingSource: "bundled_catalog",
        matchedPattern: bundled.modelPattern,
        inputMicroUsdPer1M: bundled.defaultInputMicroUsdPer1M,
        outputMicroUsdPer1M: bundled.defaultOutputMicroUsdPer1M,
        cacheReadMicroUsdPer1M:
          bundled.defaultCacheReadMicroUsdPer1M ??
          bundled.defaultInputMicroUsdPer1M,
      };
    }

    return null;
  }

  private splitModelId(raw: string): {
    provider: string | null;
    model: string;
  } {
    const trimmed = raw.trim();
    const slash = trimmed.indexOf("/");
    if (slash > 0 && slash < trimmed.length - 1) {
      return {
        provider: trimmed.slice(0, slash),
        model: trimmed.slice(slash + 1),
      };
    }
    return { provider: null, model: trimmed };
  }

  private entryToSnapshot(
    entry: BundledModelCatalogEntry,
  ): CatalogCapabilitySnapshotDto {
    return {
      contextWindow: entry.contextWindow,
      visionSupported: entry.visionSupported,
      maxOutputTokens: entry.maxOutputTokens,
      toolCallingSupported: entry.toolCallingSupported,
      reasoningSupported: entry.reasoningSupported,
      promptCacheSupported: entry.promptCacheSupported,
      effortLevels: [...entry.effortLevels],
      lockedByAdmin: false,
    };
  }

  private extractSnapshot(
    cap: StoredCapabilityRecord | null,
    meta: StoredCapabilityRecord | null,
    lockedByAdmin: boolean,
  ): CatalogCapabilitySnapshotDto {
    const pickNumber = (a: unknown, b: unknown): number | null => {
      for (const candidate of [a, b]) {
        if (
          typeof candidate === "number" &&
          Number.isFinite(candidate) &&
          candidate > 0
        ) {
          return Math.floor(candidate);
        }
      }
      return null;
    };
    const pickBool = (a: unknown, b: unknown): boolean => {
      if (typeof a === "boolean") return a;
      if (typeof b === "boolean") return b;
      return false;
    };
    const pickEfforts = (a: unknown, b: unknown): ModelEffortLevel[] => {
      const src = Array.isArray(a) ? a : Array.isArray(b) ? b : [];
      return src.filter(
        (v): v is ModelEffortLevel =>
          typeof v === "string" &&
          (MODEL_EFFORT_LEVELS as readonly string[]).includes(v),
      );
    };

    return {
      contextWindow: pickNumber(cap?.contextWindow, meta?.contextWindow),
      visionSupported: pickBool(cap?.visionSupported, meta?.visionSupported),
      maxOutputTokens: pickNumber(cap?.maxOutputTokens, meta?.maxOutputTokens),
      toolCallingSupported: pickBool(
        cap?.toolCallingSupported,
        meta?.toolCallingSupported,
      ),
      reasoningSupported: pickBool(
        cap?.reasoningSupported,
        meta?.reasoningSupported,
      ),
      promptCacheSupported: pickBool(
        cap?.promptCacheSupported,
        meta?.promptCacheSupported,
      ),
      effortLevels: pickEfforts(cap?.effortLevels, meta?.effortLevels),
      lockedByAdmin,
    };
  }

  private diffSnapshots(
    before: CatalogCapabilitySnapshotDto,
    after: CatalogCapabilitySnapshotDto,
  ): string[] {
    const changed: string[] = [];
    if (before.contextWindow !== after.contextWindow) {
      changed.push("contextWindow");
    }
    if (before.visionSupported !== after.visionSupported) {
      changed.push("visionSupported");
    }
    if (before.maxOutputTokens !== after.maxOutputTokens) {
      changed.push("maxOutputTokens");
    }
    if (before.toolCallingSupported !== after.toolCallingSupported) {
      changed.push("toolCallingSupported");
    }
    if (before.reasoningSupported !== after.reasoningSupported) {
      changed.push("reasoningSupported");
    }
    if (before.promptCacheSupported !== after.promptCacheSupported) {
      changed.push("promptCacheSupported");
    }
    if (
      before.effortLevels.length !== after.effortLevels.length ||
      before.effortLevels.some((v, idx) => v !== after.effortLevels[idx])
    ) {
      changed.push("effortLevels");
    }
    return changed;
  }

  private stageCatalogRecord(
    nextCapabilities: Record<string, StoredCapabilityRecord>,
    nextCatalogMeta: Record<string, StoredCapabilityRecord>,
    capabilityKey: string,
    matched: BundledModelCatalogEntry,
    syncedAt: string,
  ): void {
    const record: StoredCapabilityRecord = {
      contextWindow: matched.contextWindow,
      visionSupported: matched.visionSupported,
      maxOutputTokens: matched.maxOutputTokens,
      toolCallingSupported: matched.toolCallingSupported,
      reasoningSupported: matched.reasoningSupported,
      promptCacheSupported: matched.promptCacheSupported,
      effortLevels: [...matched.effortLevels],
      lockedByAdmin: false,
      source: "bundled_catalog",
      matchedPattern: matched.modelPattern,
      syncedAt,
    };
    nextCapabilities[capabilityKey] = { ...record };
    nextCatalogMeta[capabilityKey] = {
      ...record,
      family: matched.family,
      vendor: matched.vendor,
      defaultInputMicroUsdPer1M: matched.defaultInputMicroUsdPer1M,
      defaultOutputMicroUsdPer1M: matched.defaultOutputMicroUsdPer1M,
      defaultCacheReadMicroUsdPer1M: matched.defaultCacheReadMicroUsdPer1M,
    };
  }

  private toWindowDto(win: OffPeakTariffWindow): OffPeakTariffWindowDto {
    return {
      ...(win.name !== undefined ? { name: win.name } : {}),
      ...(win.modelPattern !== undefined
        ? { modelPattern: win.modelPattern }
        : {}),
      timezone: win.timezone,
      startTime: win.startTime,
      endTime: win.endTime,
      multiplier: win.multiplier,
      ...(win.daysOfWeek !== undefined
        ? { daysOfWeek: [...win.daysOfWeek] }
        : {}),
    };
  }

  private async readJsonConfig(key: string): Promise<Record<string, unknown>> {
    try {
      const row = await this.systemConfig.findOne(key);
      const parsed: unknown = JSON.parse(row?.value ?? "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }
      return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  private asRecord(raw: unknown): StoredCapabilityRecord | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return null;
    }
    return raw as StoredCapabilityRecord;
  }

  private cloneRecordMap(
    raw: Record<string, unknown>,
  ): Record<string, StoredCapabilityRecord> {
    const out: Record<string, StoredCapabilityRecord> = {};
    for (const [k, v] of Object.entries(raw)) {
      const rec = this.asRecord(v);
      if (rec) {
        out[k] = { ...rec };
      }
    }
    return out;
  }

  private async listPricesSafe(): Promise<ModelPriceView[]> {
    if (!this.budget) return [];
    try {
      return await this.budget.listPrices();
    } catch (err) {
      this.logger.warn(
        `catalog-sync listPrices failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async mapBounded<T, R>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T) => Promise<R>,
  ): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let nextIdx = 0;
    const runners = Array.from(
      { length: Math.min(concurrency, items.length) },
      async () => {
        while (nextIdx < items.length) {
          const current = nextIdx;
          nextIdx += 1;
          results[current] = await worker(items[current]);
        }
      },
    );
    await Promise.all(runners);
    return results;
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err) {
      this.logger.warn(
        `catalog-sync audit write failed (${payload.action}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
