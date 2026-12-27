// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1073 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { AuditService, type AuditLogPayload } from "../../audit/audit.service";
import {
  SystemConfigService,
  type LockedConfigReader,
} from "../../config/config.service";
import {
  LLM_GATEWAY_ALIAS_KEYS,
  resolveAliasChain,
  type LlmGatewayAliasMap,
} from "../../llm-gateway/llm-gateway-alias";
import type { ProviderViewWithDeny } from "../ai-egress.util";
import { isModelAllowed, type AiProviderEntry } from "../ai-providers";
import { AiService } from "../ai.service";
import {
  cloneCognitiveProfilesConfig,
  COGNITIVE_MODEL_SLOTS,
  COGNITIVE_REASONING_EFFORTS,
  COGNITIVE_SAFETY_FLOOR_SLOTS,
  COGNITIVE_SLOT_DESCRIPTORS,
  COGNITIVE_SLOT_STRATEGIES,
  computeCognitiveProfilesFingerprint,
  DEFAULT_AUXILIARY_STRATEGIES,
  DEFAULT_COGNITIVE_PROFILES_CONFIG,
  formatModelRef,
  formatProviderRef,
  isCognitiveModelSlot,
  isCognitiveReasoningEffort,
  isCognitiveSlotStrategy,
  isDefaultAuxiliaryStrategy,
  isSafetyFlooredSlot,
  MAX_MODEL_NAME_LENGTH,
  parseModelRef,
  PROVIDER_OR_ALIAS_ID_RE,
  type CognitiveAliasTargetView,
  type CognitiveModelSlot,
  type CognitiveProfilesActor,
  type CognitiveProfilesConfig,
  type CognitiveProfilesView,
  type CognitiveReasoningEffort,
  type CognitiveSlotPolicy,
  type CognitiveSlotPolicyMap,
  type DefaultAuxiliaryTarget,
  type ParsedModelRef,
  type ResolveCognitiveSlotOptions,
  type ResolvedCognitiveSlot,
  type ResolvedCognitiveSlotSource,
  type UpdateCognitiveProfilesInput,
} from "./cognitive-profiles.types";

interface CachedProfilesEntry {
  config: CognitiveProfilesConfig;
  configFingerprint: string;
  customizedSlots: Set<CognitiveModelSlot>;
  expiresAt: number;
}

interface CachedAliasesEntry {
  aliases: LlmGatewayAliasMap;
  expiresAt: number;
}

type ProviderCatalogEntry = AiProviderEntry & ProviderViewWithDeny;

/**
 * 认知角色多模型画像与辅助任务路由治理服务。
 *
 * 职责：
 * - 将 9 个稳定认知/辅助槽位映射持久化至 `system_configs`（`ai.cognitiveModelProfiles`，零 DB 迁移）；
 * - 维护 5 秒 TTL 内存缓存并与 `SystemConfigService` 跨实例失效广播联动；
 * - 强制执行 `auto_review` 等安全底线槽位的防降级护栏（未显式声明 `allowDowngrade: true` 拒绝降级）；
 * - 按 `employeeOverride -> orgSlotPolicy -> default_auxiliary / primary` 解析有效模型目标，并处理缺失别名/禁用 Provider 的安全回落；
 * - 配置更新同步写入 append-only 审计日志（`AuditService`）。
 */
@Injectable()
export class CognitiveProfilesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CognitiveProfilesService.name);

  /** `system_configs` 持久化键。 */
  static readonly CONFIG_KEY = "ai.cognitiveModelProfiles";
  /** 网关稳定别名映射键（只读消费，与 `LlmGatewayAliasService` 共享同一事实源）。 */
  static readonly ALIAS_CONFIG_KEY = "llmGateway.aliases";
  /** 内存缓存 TTL（5 秒，跨实例失效广播可提前逐出）。 */
  static readonly CACHE_TTL_MS = 5_000;
  static readonly AUDIT_ACTION_UPDATE = "ai.cognitive_profiles.update";
  static readonly AUDIT_RESOURCE = "ai_cognitive_profiles";

  private cache: CachedProfilesEntry | null = null;
  private aliasCache: CachedAliasesEntry | null = null;
  private unregisterInvalidation: (() => void) | null = null;

  constructor(
    private readonly systemConfig: SystemConfigService,
    @Optional()
    @Inject(AuditService)
    private readonly audit?: AuditService,
    @Optional()
    private readonly ai?: AiService,
  ) {}

  onModuleInit(): void {
    if (typeof this.systemConfig?.registerInvalidationListener === "function") {
      this.unregisterInvalidation =
        this.systemConfig.registerInvalidationListener((key?: string) => {
          if (!key || key === CognitiveProfilesService.CONFIG_KEY) {
            this.invalidateCache();
          }
          if (!key || key === CognitiveProfilesService.ALIAS_CONFIG_KEY) {
            this.invalidateAliasCache();
          }
        });
    }
  }

  onModuleDestroy(): void {
    if (this.unregisterInvalidation) {
      this.unregisterInvalidation();
      this.unregisterInvalidation = null;
    }
    this.invalidateCache();
    this.invalidateAliasCache();
  }

  invalidateCache(): void {
    this.cache = null;
  }

  invalidateAliasCache(): void {
    this.aliasCache = null;
  }

  /** 读取当前生效的组织级配置快照（含 5 秒 TTL 缓存；缺行或脏配置安全回落默认基线）。 */
  async getConfig(): Promise<{
    config: CognitiveProfilesConfig;
    configFingerprint: string;
    customizedSlots: Set<CognitiveModelSlot>;
  }> {
    const now = Date.now();
    if (this.cache && now < this.cache.expiresAt) {
      return {
        config: cloneCognitiveProfilesConfig(this.cache.config),
        configFingerprint: this.cache.configFingerprint,
        customizedSlots: new Set(this.cache.customizedSlots),
      };
    }

    const loaded = await this.loadConfigFromStore();
    const configFingerprint = computeCognitiveProfilesFingerprint(
      loaded.config,
    );
    this.cache = {
      config: cloneCognitiveProfilesConfig(loaded.config),
      configFingerprint,
      customizedSlots: new Set(loaded.customizedSlots),
      expiresAt: now + CognitiveProfilesService.CACHE_TTL_MS,
    };
    return {
      config: cloneCognitiveProfilesConfig(loaded.config),
      configFingerprint,
      customizedSlots: new Set(loaded.customizedSlots),
    };
  }

  /** 管理面完整视图：当前配置 + 9 槽位说明 + 安全默认基线 + 当前网关别名映射。 */
  async getAdminView(): Promise<CognitiveProfilesView> {
    const [{ config, configFingerprint }, aliasMap] = await Promise.all([
      this.getConfig(),
      this.loadAliases(),
    ]);
    return this.buildAdminView(config, configFingerprint, aliasMap);
  }

  /**
   * 校验并保存组织级认知角色与辅助模型配置到 `system_configs`，同步落审计日志。
   *
   * 强制护栏：
   * - 拒绝未知槽位名与非法策略/推理强度；
   * - 拒绝未经 `allowDowngrade: true` 显式授权的 `auto_review` 降级；
   * - 若可读取注册表且显式目标指向被 `provider.use` 拒绝出域的 Provider，则直接拒写。
   */
  async saveConfig(
    input: UpdateCognitiveProfilesInput,
    actor?: CognitiveProfilesActor,
  ): Promise<CognitiveProfilesView> {
    const executeSave = async (read?: LockedConfigReader) => {
      // 写路径始终绕过 5 秒内存缓存直读最新库值；在支持 PG 咨询锁的实例上串行化读改写，
      // 防止并发保存或跨实例更新发生丢失更新（lost update）。
      const previousLoaded = await this.loadConfigFromStore(read);
      const previousConfig = previousLoaded.config;
      const previousFingerprint =
        computeCognitiveProfilesFingerprint(previousConfig);
      const base = input?.resetToDefaults
        ? cloneCognitiveProfilesConfig(DEFAULT_COGNITIVE_PROFILES_CONFIG)
        : previousConfig;

      const normalized = validateAndNormalizeCognitiveProfilesConfig(
        input,
        base,
      );
      await this.assertExplicitTargetsNotDenied(normalized);

      const configFingerprint = computeCognitiveProfilesFingerprint(normalized);

      await this.systemConfig.upsert(
        {
          key: CognitiveProfilesService.CONFIG_KEY,
          value: JSON.stringify(normalized),
          description: "AI 认知角色多模型画像与辅助任务路由策略",
          valueType: "json",
        },
        {
          userId: actor?.userId,
          username: actor?.username,
          ipAddress: actor?.ip,
        },
      );

      return {
        previousConfig,
        previousFingerprint,
        normalized,
        configFingerprint,
      };
    };

    const {
      previousConfig,
      previousFingerprint,
      normalized,
      configFingerprint,
    } =
      typeof this.systemConfig?.withAdvisoryLock === "function"
        ? await this.systemConfig.withAdvisoryLock(
            CognitiveProfilesService.CONFIG_KEY,
            (lockedRead) => executeSave(lockedRead),
          )
        : await executeSave();

    // 提交后失效内存缓存，确保后续读路径重新从持久层/锁后最新态装载。
    this.invalidateCache();

    const changedSlots = diffChangedTargets(previousConfig, normalized);
    await this.writeAudit({
      action: CognitiveProfilesService.AUDIT_ACTION_UPDATE,
      resource: CognitiveProfilesService.AUDIT_RESOURCE,
      resourceId: CognitiveProfilesService.CONFIG_KEY,
      userId: actor?.userId,
      username: actor?.username,
      ip: actor?.ip,
      result: "success",
      detail: {
        changedSlots,
        resetToDefaults: Boolean(input?.resetToDefaults),
        defaultAuxiliaryStrategy: normalized.defaultAuxiliary.strategy,
        autoReviewStrategy: normalized.slots.auto_review.strategy,
        autoReviewAllowDowngrade: Boolean(
          normalized.slots.auto_review.allowDowngrade,
        ),
        configFingerprint,
        previousFingerprint,
      },
    });

    const aliasMap = await this.loadAliases();
    return this.buildAdminView(normalized, configFingerprint, aliasMap);
  }

  /**
   * 按治理优先级解析指定槽位的最终路由目标：
   * `employeeOverride -> orgSlotPolicy -> default_auxiliary / primary`
   *
   * 兼供运行时调用与管理面 `POST /ai/cognitive-profiles/resolve` Dry-run 演练预览使用。
   */
  async resolveSlot(
    slot: CognitiveModelSlot,
    options?: ResolveCognitiveSlotOptions,
  ): Promise<ResolvedCognitiveSlot> {
    if (!isCognitiveModelSlot(slot)) {
      throw validationError(
        `未知模型槽位「${String(slot)}」，允许值：${COGNITIVE_MODEL_SLOTS.join(", ")}`,
      );
    }

    const [
      { config, configFingerprint, customizedSlots },
      aliasMap,
      providers,
    ] = await Promise.all([
      this.getConfig(),
      this.loadAliases(),
      this.loadProviderCatalog(),
    ]);

    const effectiveConfig = cloneCognitiveProfilesConfig(config);
    const notes: string[] = [];

    if (options?.defaultAuxiliaryOverride !== undefined) {
      effectiveConfig.defaultAuxiliary = validateAndNormalizeDefaultAuxiliary(
        options.defaultAuxiliaryOverride,
      );
      notes.push(
        "Applied unsaved defaultAuxiliaryOverride for dry-run preview.",
      );
    }

    const primary = await this.resolvePrimaryRef(
      options?.primaryModelRef,
      providers,
      notes,
    );

    const orgPolicy = effectiveConfig.slots[slot];
    const orgSource: ResolvedCognitiveSlotSource = customizedSlots.has(slot)
      ? "org_slot_policy"
      : "default_slot_policy";

    let selectedPolicy: CognitiveSlotPolicy = { ...orgPolicy };
    let source: ResolvedCognitiveSlotSource = orgSource;
    let safetyFloorEnforced = false;

    const rawEmployeeOverride = options?.employeeProfileOverrides?.[slot];
    if (rawEmployeeOverride !== undefined) {
      const normalizedOverride = validateAndNormalizeSlotPolicy(
        slot,
        rawEmployeeOverride,
        { enforceSafetyFloorThrow: false },
      );

      if (
        isSafetyFlooredSlot(slot) &&
        normalizedOverride.strategy !== "primary" &&
        normalizedOverride.allowDowngrade !== true
      ) {
        safetyFloorEnforced = true;
        notes.push(
          `Safety floor blocked employee override downgrading '${slot}' to '${normalizedOverride.strategy}' without allowDowngrade=true.`,
        );
        // 回落到组织级策略（前提是组织级策略自身合规），否则强制回落 primary
        if (
          orgPolicy.strategy === "primary" ||
          orgPolicy.allowDowngrade === true
        ) {
          selectedPolicy = { ...orgPolicy };
          source = orgSource;
        } else {
          selectedPolicy = {
            ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots[slot],
          };
          source = "safety_floor";
        }
      } else {
        selectedPolicy = normalizedOverride;
        source = "employee_override";
        if (
          isSafetyFlooredSlot(slot) &&
          normalizedOverride.strategy !== "primary" &&
          normalizedOverride.allowDowngrade === true
        ) {
          notes.push(
            `Employee override explicitly downgraded '${slot}' with allowDowngrade=true.`,
          );
        }
      }
    }

    // 二次纵深防线：确保即便是组织级配置（或脏数据）也绝对遵守安全底线
    if (
      isSafetyFlooredSlot(slot) &&
      selectedPolicy.strategy !== "primary" &&
      selectedPolicy.allowDowngrade !== true
    ) {
      safetyFloorEnforced = true;
      notes.push(
        `Safety floor enforced 'primary' for '${slot}' because allowDowngrade is not true.`,
      );
      selectedPolicy = { ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots[slot] };
      source = "safety_floor";
    }

    return this.evaluatePolicyTarget({
      slot,
      source,
      policy: selectedPolicy,
      defaultAuxiliary: effectiveConfig.defaultAuxiliary,
      primary,
      aliasMap,
      providers,
      safetyFloorEnforced,
      configFingerprint,
      notes,
    });
  }

  // ── 内部解析与存储辅助 ───────────────────────────────────────────────────

  private evaluatePolicyTarget(ctx: {
    slot: CognitiveModelSlot;
    source: ResolvedCognitiveSlotSource;
    policy: CognitiveSlotPolicy;
    defaultAuxiliary: DefaultAuxiliaryTarget;
    primary: ParsedModelRef | null;
    aliasMap: LlmGatewayAliasMap;
    providers: ProviderCatalogEntry[];
    safetyFloorEnforced: boolean;
    configFingerprint: string;
    notes: string[];
  }): ResolvedCognitiveSlot {
    const {
      slot,
      source,
      policy,
      defaultAuxiliary,
      primary,
      aliasMap,
      providers,
      safetyFloorEnforced,
      configFingerprint,
      notes,
    } = ctx;

    const configuredStrategy = policy.strategy;
    const allowDowngrade = Boolean(policy.allowDowngrade);

    const buildPrimary = (opts: {
      reasoningEffort?: CognitiveReasoningEffort | null;
      aliasKey?: string | null;
      fallbackTriggered?: boolean;
      fallbackReason?: string | null;
    }): ResolvedCognitiveSlot => {
      const effort = opts.reasoningEffort ?? primary?.reasoningEffort ?? null;
      const providerId = primary?.providerId ?? null;
      const model = primary?.model ?? null;
      return {
        slot,
        source,
        configuredStrategy,
        effectiveStrategy: "primary",
        resolvedTargetKind: "primary",
        providerId,
        model,
        modelRef: formatModelRef(providerId, model),
        providerRef: formatProviderRef(providerId, model, effort),
        aliasKey: opts.aliasKey ?? null,
        reasoningEffort: effort,
        safetyFloorEnforced,
        allowDowngrade,
        fallbackTriggered: Boolean(opts.fallbackTriggered),
        fallbackReason: opts.fallbackReason ?? null,
        notes,
        configFingerprint,
      };
    };

    const resolveAliasTarget = (
      aliasKey: string,
      effort: CognitiveReasoningEffort | null,
      effectiveStrategy: "alias" | "default_auxiliary",
      missingReason: string,
    ): ResolvedCognitiveSlot => {
      if (!(aliasKey in aliasMap)) {
        notes.push(
          `Gateway alias '${aliasKey}' is not configured in '${CognitiveProfilesService.ALIAS_CONFIG_KEY}'; falling back to primary model.`,
        );
        return buildPrimary({
          reasoningEffort: effort,
          aliasKey,
          fallbackTriggered: true,
          fallbackReason: missingReason,
        });
      }

      let resolved: { providerId: string | null; model: string };
      try {
        resolved = resolveAliasChain(aliasMap, aliasKey);
      } catch (err) {
        notes.push(
          `Failed to resolve alias chain '${aliasKey}': ${err instanceof Error ? err.message : String(err)}; falling back to primary model.`,
        );
        return buildPrimary({
          reasoningEffort: effort,
          aliasKey,
          fallbackTriggered: true,
          fallbackReason: "alias_chain_invalid",
        });
      }

      if (!resolved.providerId || !resolved.model) {
        notes.push(
          `Gateway alias '${aliasKey}' did not resolve to a concrete provider/model; falling back to primary model.`,
        );
        return buildPrimary({
          reasoningEffort: effort,
          aliasKey,
          fallbackTriggered: true,
          fallbackReason: "alias_target_incomplete",
        });
      }

      const catalogCheck = checkCatalogAvailability(
        providers,
        resolved.providerId,
        resolved.model,
      );
      if (catalogCheck) {
        notes.push(
          `Resolved target '${resolved.providerId}:${resolved.model}' for alias '${aliasKey}' is unavailable (${catalogCheck.reason}); falling back to primary model.`,
        );
        return buildPrimary({
          reasoningEffort: effort,
          aliasKey,
          fallbackTriggered: true,
          fallbackReason: catalogCheck.code,
        });
      }

      return {
        slot,
        source,
        configuredStrategy,
        effectiveStrategy,
        resolvedTargetKind: "alias",
        providerId: resolved.providerId,
        model: resolved.model,
        modelRef: formatModelRef(resolved.providerId, resolved.model),
        providerRef: formatProviderRef(
          resolved.providerId,
          resolved.model,
          effort,
        ),
        aliasKey,
        reasoningEffort: effort,
        safetyFloorEnforced,
        allowDowngrade,
        fallbackTriggered: false,
        fallbackReason: null,
        notes,
        configFingerprint,
      };
    };

    const resolveExplicitTarget = (
      providerId: string | undefined,
      model: string | undefined,
      effort: CognitiveReasoningEffort | null,
      effectiveStrategy: "explicit" | "default_auxiliary",
    ): ResolvedCognitiveSlot => {
      const normalizedPair = extractExplicitProviderModel(providerId, model);
      if (!normalizedPair) {
        notes.push(
          `Explicit target for slot '${slot}' is incomplete; falling back to primary model.`,
        );
        return buildPrimary({
          reasoningEffort: effort,
          fallbackTriggered: true,
          fallbackReason: "explicit_target_incomplete",
        });
      }

      const catalogCheck = checkCatalogAvailability(
        providers,
        normalizedPair.providerId,
        normalizedPair.model,
      );
      if (catalogCheck) {
        notes.push(
          `Explicit target '${normalizedPair.providerId}:${normalizedPair.model}' is unavailable (${catalogCheck.reason}); falling back to primary model.`,
        );
        return buildPrimary({
          reasoningEffort: effort,
          fallbackTriggered: true,
          fallbackReason: catalogCheck.code,
        });
      }

      return {
        slot,
        source,
        configuredStrategy,
        effectiveStrategy,
        resolvedTargetKind: "explicit",
        providerId: normalizedPair.providerId,
        model: normalizedPair.model,
        modelRef: formatModelRef(
          normalizedPair.providerId,
          normalizedPair.model,
        ),
        providerRef: formatProviderRef(
          normalizedPair.providerId,
          normalizedPair.model,
          effort,
        ),
        aliasKey: null,
        reasoningEffort: effort,
        safetyFloorEnforced,
        allowDowngrade,
        fallbackTriggered: false,
        fallbackReason: null,
        notes,
        configFingerprint,
      };
    };

    if (policy.strategy === "primary") {
      return buildPrimary({
        reasoningEffort: policy.reasoningEffort ?? null,
      });
    }

    if (policy.strategy === "alias") {
      return resolveAliasTarget(
        policy.aliasKey ?? "",
        policy.reasoningEffort ?? null,
        "alias",
        "alias_not_configured",
      );
    }

    if (policy.strategy === "explicit") {
      return resolveExplicitTarget(
        policy.providerId,
        policy.model,
        policy.reasoningEffort ?? null,
        "explicit",
      );
    }

    // strategy === "default_auxiliary"
    const auxEffort =
      policy.reasoningEffort ?? defaultAuxiliary.reasoningEffort ?? "low";

    if (defaultAuxiliary.strategy === "alias" && defaultAuxiliary.aliasKey) {
      return resolveAliasTarget(
        defaultAuxiliary.aliasKey,
        auxEffort,
        "default_auxiliary",
        "default_auxiliary_alias_not_configured",
      );
    }

    if (defaultAuxiliary.strategy === "explicit") {
      return resolveExplicitTarget(
        defaultAuxiliary.providerId,
        defaultAuxiliary.model,
        auxEffort,
        "default_auxiliary",
      );
    }

    notes.push(
      "defaultAuxiliary is configured with strategy 'primary'; using primary model.",
    );
    return buildPrimary({
      reasoningEffort: auxEffort,
      fallbackTriggered: true,
      fallbackReason: "default_auxiliary_uses_primary",
    });
  }

  private async resolvePrimaryRef(
    rawPrimaryModelRef: string | undefined,
    providers: ProviderCatalogEntry[],
    notes: string[],
  ): Promise<ParsedModelRef | null> {
    if (rawPrimaryModelRef !== undefined && rawPrimaryModelRef.trim() !== "") {
      const parsed = parseModelRef(rawPrimaryModelRef);
      if (!parsed) {
        notes.push(
          "Provided primaryModelRef could not be parsed; leaving primary target unresolved.",
        );
        return null;
      }
      return parsed;
    }

    // 未显式传入 primaryModelRef 时，尝试从平台主路由配置读取（只读、非致命）
    const activeProviderId = await this.readActivePlatformProviderId();
    if (!activeProviderId) return null;

    const matched = providers.find((p) => p.id === activeProviderId);
    if (matched && matched.model) {
      return {
        providerId: matched.id,
        model: matched.model,
      };
    }

    const parsedFromProviderId = parseModelRef(activeProviderId);
    return parsedFromProviderId;
  }

  private async readActivePlatformProviderId(): Promise<string | null> {
    for (const key of ["ai.routes.agent.provider", "ai.provider"]) {
      try {
        const row = await this.systemConfig.findOne(key);
        const val = typeof row?.value === "string" ? row.value.trim() : "";
        if (val) return val;
      } catch {
        // 缺省键正常跳过
      }
    }
    return null;
  }

  private async loadConfigFromStore(read?: LockedConfigReader): Promise<{
    config: CognitiveProfilesConfig;
    customizedSlots: Set<CognitiveModelSlot>;
  }> {
    try {
      const row = read
        ? await read(CognitiveProfilesService.CONFIG_KEY)
        : await this.systemConfig.findOne(CognitiveProfilesService.CONFIG_KEY);
      if (!row?.value) {
        return {
          config: cloneCognitiveProfilesConfig(
            DEFAULT_COGNITIVE_PROFILES_CONFIG,
          ),
          customizedSlots: new Set(),
        };
      }
      const parsed: unknown = JSON.parse(row.value);
      return coerceStoredConfig(parsed, (msg) => this.logger.warn(msg));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        !msg.includes("CONFIG_ITEM_NOT_FOUND") &&
        !msg.includes("不存在") &&
        !msg.includes("not found")
      ) {
        this.logger.warn(`读取认知角色模型配置失败，回落安全默认基线：${msg}`);
      }
      return {
        config: cloneCognitiveProfilesConfig(DEFAULT_COGNITIVE_PROFILES_CONFIG),
        customizedSlots: new Set(),
      };
    }
  }

  private async loadAliases(): Promise<LlmGatewayAliasMap> {
    const now = Date.now();
    if (this.aliasCache && now < this.aliasCache.expiresAt) {
      return cloneAliasMap(this.aliasCache.aliases);
    }

    const out: LlmGatewayAliasMap = {};
    try {
      const row = await this.systemConfig.findOne(
        CognitiveProfilesService.ALIAS_CONFIG_KEY,
      );
      if (row?.value) {
        const parsed: unknown = JSON.parse(row.value);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [key, raw] of Object.entries(
            parsed as Record<string, unknown>,
          )) {
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
            const rec = raw as Record<string, unknown>;
            const providerId =
              typeof rec.providerId === "string" ? rec.providerId.trim() : "";
            const model = typeof rec.model === "string" ? rec.model.trim() : "";
            if (providerId && model) {
              out[key] = { providerId, model };
            }
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        !msg.includes("CONFIG_ITEM_NOT_FOUND") &&
        !msg.includes("不存在") &&
        !msg.includes("not found")
      ) {
        this.logger.warn(`读取网关稳定别名映射失败，按空表处理：${msg}`);
      }
    }

    this.aliasCache = {
      aliases: cloneAliasMap(out),
      expiresAt: now + CognitiveProfilesService.CACHE_TTL_MS,
    };
    return out;
  }

  private async loadProviderCatalog(): Promise<ProviderCatalogEntry[]> {
    if (!this.ai) return [];
    try {
      const { providers } = await this.ai.listProviderViews();
      return providers;
    } catch (err) {
      this.logger.warn(
        `读取 AI 注册表视图失败，跳过目录态检查：${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private async assertExplicitTargetsNotDenied(
    config: CognitiveProfilesConfig,
  ): Promise<void> {
    const providers = await this.loadProviderCatalog();
    if (providers.length === 0) return;

    const byId = new Map(providers.map((p) => [p.id, p]));
    const checkProvider = (label: string, providerId: string | undefined) => {
      if (!providerId) return;
      const entry = byId.get(providerId);
      if (entry?.deniedForUse) {
        throw validationError(
          `${label} 指向的 Provider「${providerId}」已被出域策略（provider.use deny）禁用`,
        );
      }
    };

    if (config.defaultAuxiliary.strategy === "explicit") {
      checkProvider("defaultAuxiliary", config.defaultAuxiliary.providerId);
    }
    for (const slot of COGNITIVE_MODEL_SLOTS) {
      const policy = config.slots[slot];
      if (policy.strategy === "explicit") {
        checkProvider(`槽位 ${slot}`, policy.providerId);
      }
    }
  }

  private buildAdminView(
    config: CognitiveProfilesConfig,
    configFingerprint: string,
    aliasMap: LlmGatewayAliasMap,
  ): CognitiveProfilesView {
    const configuredAliases: Record<string, CognitiveAliasTargetView> = {};
    for (const [key, target] of Object.entries(aliasMap)) {
      configuredAliases[key] = {
        providerId: target.providerId,
        model: target.model,
      };
    }

    return {
      config: cloneCognitiveProfilesConfig(config),
      configFingerprint,
      slots: COGNITIVE_SLOT_DESCRIPTORS.map((d) => ({
        ...d,
        defaultPolicy: { ...d.defaultPolicy },
      })),
      safetyDefaults: {
        safetyFloorSlots: [...COGNITIVE_SAFETY_FLOOR_SLOTS],
        autoReviewRequiresExplicitDowngrade: true,
        standardAliases: [...LLM_GATEWAY_ALIAS_KEYS],
        defaults: cloneCognitiveProfilesConfig(
          DEFAULT_COGNITIVE_PROFILES_CONFIG,
        ),
      },
      configuredAliases,
    };
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err) {
      this.logger.warn(
        `认知角色模型配置审计写入失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

// ── 纯校验、规范化与工具函数 ────────────────────────────────────────────────

function validationError(detail: string): AppError {
  return new AppError(ErrorCode.VALIDATION_FAILED, { detail });
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return !!val && typeof val === "object" && !Array.isArray(val);
}

function cloneAliasMap(map: LlmGatewayAliasMap): LlmGatewayAliasMap {
  const out: LlmGatewayAliasMap = {};
  for (const [k, v] of Object.entries(map)) {
    out[k] = { providerId: v.providerId, model: v.model };
  }
  return out;
}

/**
 * 提取显式路由目标的 `(providerId, model)` 对。
 * 支持分开传 `{ providerId, model }`，也支持在 `model` 中直接传 `provider:model` 或 `provider/model`。
 */
export function extractExplicitProviderModel(
  rawProviderId: unknown,
  rawModel: unknown,
): { providerId: string; model: string } | null {
  const providerTrimmed =
    typeof rawProviderId === "string" ? rawProviderId.trim().toLowerCase() : "";
  const modelTrimmed = typeof rawModel === "string" ? rawModel.trim() : "";

  if (providerTrimmed && modelTrimmed) {
    if (
      !PROVIDER_OR_ALIAS_ID_RE.test(providerTrimmed) ||
      modelTrimmed.length > MAX_MODEL_NAME_LENGTH ||
      /[\r\n\t\0\s]/.test(modelTrimmed)
    ) {
      return null;
    }
    return { providerId: providerTrimmed, model: modelTrimmed };
  }

  if (!providerTrimmed && modelTrimmed) {
    const parsed = parseModelRef(modelTrimmed);
    if (
      parsed &&
      parsed.providerId &&
      PROVIDER_OR_ALIAS_ID_RE.test(parsed.providerId) &&
      parsed.model.length > 0 &&
      parsed.model.length <= MAX_MODEL_NAME_LENGTH
    ) {
      return { providerId: parsed.providerId, model: parsed.model };
    }
  }

  return null;
}

/** 校验并规范化组织级 `defaultAuxiliary` 目标。 */
export function validateAndNormalizeDefaultAuxiliary(
  raw: unknown,
): DefaultAuxiliaryTarget {
  if (!isPlainObject(raw)) {
    throw validationError("defaultAuxiliary 必须是对象");
  }

  const strategy = raw.strategy;
  if (!isDefaultAuxiliaryStrategy(strategy)) {
    throw validationError(
      `defaultAuxiliary.strategy 仅支持 ${DEFAULT_AUXILIARY_STRATEGIES.join(" / ")}`,
    );
  }

  let reasoningEffort: CognitiveReasoningEffort | undefined;
  if (raw.reasoningEffort !== undefined) {
    if (!isCognitiveReasoningEffort(raw.reasoningEffort)) {
      throw validationError(
        `defaultAuxiliary.reasoningEffort 仅支持 ${COGNITIVE_REASONING_EFFORTS.join(" / ")}`,
      );
    }
    reasoningEffort = raw.reasoningEffort;
  }

  if (strategy === "primary") {
    return {
      strategy: "primary",
      ...(reasoningEffort ? { reasoningEffort } : {}),
    };
  }

  if (strategy === "alias") {
    const aliasKey =
      typeof raw.aliasKey === "string" ? raw.aliasKey.trim().toLowerCase() : "";
    if (!aliasKey || !PROVIDER_OR_ALIAS_ID_RE.test(aliasKey)) {
      throw validationError(
        "defaultAuxiliary.strategy=alias 时必须提供合法的 aliasKey（允许 a-z0-9._-，长度 1–64）",
      );
    }
    return {
      strategy: "alias",
      aliasKey,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    };
  }

  // strategy === "explicit"
  const pair = extractExplicitProviderModel(raw.providerId, raw.model);
  if (!pair) {
    throw validationError(
      "defaultAuxiliary.strategy=explicit 时必须提供合法的 providerId 与 model（或 provider:model 格式）",
    );
  }
  return {
    strategy: "explicit",
    providerId: pair.providerId,
    model: pair.model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

/** 校验并规范化单个槽位策略；写路径强制执行 `auto_review` 防降级安全底线。 */
export function validateAndNormalizeSlotPolicy(
  slot: CognitiveModelSlot,
  raw: unknown,
  opts: { enforceSafetyFloorThrow: boolean } = {
    enforceSafetyFloorThrow: true,
  },
): CognitiveSlotPolicy {
  if (!isPlainObject(raw)) {
    throw validationError(`槽位 ${slot} 的策略必须是对象`);
  }

  const strategy = raw.strategy;
  if (!isCognitiveSlotStrategy(strategy)) {
    throw validationError(
      `槽位 ${slot} 的 strategy 仅支持 ${COGNITIVE_SLOT_STRATEGIES.join(" / ")}`,
    );
  }

  let reasoningEffort: CognitiveReasoningEffort | undefined;
  if (raw.reasoningEffort !== undefined) {
    if (!isCognitiveReasoningEffort(raw.reasoningEffort)) {
      throw validationError(
        `槽位 ${slot} 的 reasoningEffort 仅支持 ${COGNITIVE_REASONING_EFFORTS.join(" / ")}`,
      );
    }
    reasoningEffort = raw.reasoningEffort;
  }

  let allowDowngrade: boolean | undefined;
  if (raw.allowDowngrade !== undefined) {
    if (typeof raw.allowDowngrade !== "boolean") {
      throw validationError(`槽位 ${slot} 的 allowDowngrade 必须是布尔值`);
    }
    allowDowngrade = raw.allowDowngrade;
  }

  if (
    opts.enforceSafetyFloorThrow &&
    isSafetyFlooredSlot(slot) &&
    strategy !== "primary" &&
    allowDowngrade !== true
  ) {
    throw validationError(
      `槽位 ${slot} 内置防降级安全底线：禁止在未显式声明 allowDowngrade=true 的情况下将策略设为 ${strategy}`,
    );
  }

  const allowDowngradeProp =
    isSafetyFlooredSlot(slot) || allowDowngrade !== undefined
      ? { allowDowngrade: Boolean(allowDowngrade) }
      : {};

  if (strategy === "primary" || strategy === "default_auxiliary") {
    return {
      strategy,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...allowDowngradeProp,
    };
  }

  if (strategy === "alias") {
    const aliasKey =
      typeof raw.aliasKey === "string" ? raw.aliasKey.trim().toLowerCase() : "";
    if (!aliasKey || !PROVIDER_OR_ALIAS_ID_RE.test(aliasKey)) {
      throw validationError(
        `槽位 ${slot} 在 strategy=alias 时必须提供合法的 aliasKey（允许 a-z0-9._-，长度 1–64）`,
      );
    }
    return {
      strategy: "alias",
      aliasKey,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...allowDowngradeProp,
    };
  }

  // strategy === "explicit"
  const pair = extractExplicitProviderModel(raw.providerId, raw.model);
  if (!pair) {
    throw validationError(
      `槽位 ${slot} 在 strategy=explicit 时必须提供合法的 providerId 与 model（或 provider:model 格式）`,
    );
  }
  return {
    strategy: "explicit",
    providerId: pair.providerId,
    model: pair.model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...allowDowngradeProp,
  };
}

/** 严格校验整份更新载荷并与基线配置合并，任何非法项直接抛 400。 */
export function validateAndNormalizeCognitiveProfilesConfig(
  input: UpdateCognitiveProfilesInput,
  base: CognitiveProfilesConfig,
): CognitiveProfilesConfig {
  if (!isPlainObject(input)) {
    throw validationError("cognitive profiles 配置必须是 JSON 对象");
  }

  const next = cloneCognitiveProfilesConfig(base);

  if (input.defaultAuxiliary !== undefined) {
    next.defaultAuxiliary = validateAndNormalizeDefaultAuxiliary(
      input.defaultAuxiliary,
    );
  }

  if (input.slots !== undefined) {
    if (!isPlainObject(input.slots)) {
      throw validationError("slots 必须是对象");
    }
    for (const [key, rawPolicy] of Object.entries(input.slots)) {
      if (rawPolicy === undefined) continue;
      if (!isCognitiveModelSlot(key)) {
        throw validationError(
          `未知模型槽位「${key}」，允许值：${COGNITIVE_MODEL_SLOTS.join(", ")}`,
        );
      }
      next.slots[key] = validateAndNormalizeSlotPolicy(key, rawPolicy, {
        enforceSafetyFloorThrow: true,
      });
    }
  }

  return next;
}

/** 读路径宽容解析持久化配置；损坏项单条回落默认，受保护槽位强制执行安全底线。 */
function coerceStoredConfig(
  raw: unknown,
  warn: (msg: string) => void,
): {
  config: CognitiveProfilesConfig;
  customizedSlots: Set<CognitiveModelSlot>;
} {
  const result = cloneCognitiveProfilesConfig(
    DEFAULT_COGNITIVE_PROFILES_CONFIG,
  );
  const customizedSlots = new Set<CognitiveModelSlot>();

  if (!isPlainObject(raw)) {
    warn("ai.cognitiveModelProfiles 持久化值不是对象，已回落安全默认基线");
    return { config: result, customizedSlots };
  }

  if (raw.defaultAuxiliary !== undefined) {
    try {
      result.defaultAuxiliary = validateAndNormalizeDefaultAuxiliary(
        raw.defaultAuxiliary,
      );
    } catch (err) {
      warn(
        `ai.cognitiveModelProfiles.defaultAuxiliary 异常，已回落默认：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (isPlainObject(raw.slots)) {
    const slots = {} as CognitiveSlotPolicyMap;
    for (const slot of COGNITIVE_MODEL_SLOTS) {
      const rawSlot = raw.slots[slot];
      if (rawSlot === undefined) {
        slots[slot] = { ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots[slot] };
        continue;
      }
      try {
        slots[slot] = validateAndNormalizeSlotPolicy(slot, rawSlot, {
          enforceSafetyFloorThrow: true,
        });
        customizedSlots.add(slot);
      } catch (err) {
        warn(
          `ai.cognitiveModelProfiles.slots.${slot} 不合规，已回落安全默认：${err instanceof Error ? err.message : String(err)}`,
        );
        slots[slot] = { ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots[slot] };
      }
    }
    result.slots = slots;
  }

  return { config: result, customizedSlots };
}

function checkCatalogAvailability(
  providers: ProviderCatalogEntry[],
  providerId: string,
  model: string,
): { code: string; reason: string } | null {
  if (providers.length === 0) return null;
  const entry = providers.find((p) => p.id === providerId);
  if (!entry) return null;
  if (entry.deniedForUse) {
    return {
      code: "provider_denied",
      reason: "provider denied by egress policy",
    };
  }
  if (!entry.enabled) {
    return { code: "provider_disabled", reason: "provider disabled" };
  }
  if (!isModelAllowed(entry, model)) {
    return {
      code: "model_not_allowed",
      reason: "model blocked by provider allow/deny list",
    };
  }
  return null;
}

function diffChangedTargets(
  prev: CognitiveProfilesConfig,
  next: CognitiveProfilesConfig,
): string[] {
  const changed: string[] = [];
  if (
    JSON.stringify(prev.defaultAuxiliary) !==
    JSON.stringify(next.defaultAuxiliary)
  ) {
    changed.push("defaultAuxiliary");
  }
  for (const slot of COGNITIVE_MODEL_SLOTS) {
    if (JSON.stringify(prev.slots[slot]) !== JSON.stringify(next.slots[slot])) {
      changed.push(slot);
    }
  }
  return changed;
}
