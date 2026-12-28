import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { isModelAllowed } from "../../ai/ai-providers";
import { AiProviderHealthService } from "../../ai/ai-provider-health";
import { AiService, type MultimodalMessage } from "../../ai/ai.service";
import { SystemConfigService } from "../../config/config.service";
import {
  resolveAliasChain,
  type LlmGatewayAliasMap,
} from "../../llm-gateway/llm-gateway-alias";
import { LlmGatewayAliasService } from "../../llm-gateway/llm-gateway-alias.service";
import { LlmGatewayRoutingService } from "../../llm-gateway/llm-gateway-routing.service";
import {
  assertAgentSessionAccess,
  assertAgentSessionOperate,
} from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  AvailableModelItemDto,
  AvailableModelsResponseDto,
  ClearSessionModelPreferenceResponseDto,
  DefaultModelSelectionDto,
  ModelAliasOptionDto,
  SessionModelPreferenceResponseDto,
  SetSessionModelPreferenceDto,
} from "./dto/session-model-preference.dto";
import {
  AgentSessionModelPreference,
  SESSION_MODEL_ALIAS_KEYS,
  type SessionModelAlias,
} from "./entities/agent-session-model-preference.entity";
import {
  ALIAS_TIER_DESCRIPTORS,
  MODEL_SELECTOR_POLICY_CONFIG_KEY,
  activePolicyLayers,
  buildModelCapabilities,
  collectProviderModels,
  extractSessionEmployeeId,
  formatPreferenceActor,
  formatProviderModelRef,
  isAliasAllowedByPolicy,
  isModelAllowedByPolicy,
  isPolicyRestrictive,
  isProviderUsable,
  parseModelSelectorPolicy,
  truncateFallbackReason,
  type ExtendedGatewayCapability,
  type ModelSelectorPolicy,
  type SafeProviderView,
} from "./model-catalog.util";

/** 运行时模型解析的能力需求参数。 */
export interface SessionModelRequirements {
  vision?: boolean;
  tools?: boolean;
  estimatedInputTokens?: number;
}

/** 运行时解析生效模型的来源标识。 */
export type EffectiveModelSource =
  "session_alias" | "session_explicit" | "fallback_alias" | "system_default";

/** `resolveEffectiveModelForSession` 返回结构（供 AgentRuntimeService 消费）。 */
export interface EffectiveSessionModelResolution {
  /** 生效 Provider 编号；null 表示系统尚未配置可用 AI 路由。 */
  provider: string | null;
  /** 生效模型名称；null 表示沿用默认路由。 */
  model: string | null;
  /** 可直接传入 `AiService.chatMultimodal({ provider })` 的组合引用（`provider/model` 或 provider id）。 */
  providerRef: string | null;
  /** 生效来源。 */
  source: EffectiveModelSource;
  /** 命中的标准别名档位（无别名时为 null）。 */
  alias: SessionModelAlias | null;
  /** 本次解析是否触发了自动回落。 */
  fallbackTriggered: boolean;
  /** 回落原因（未触发回落时为 null）。 */
  fallbackReason: string | null;
}

interface CatalogSnapshot {
  allProviders: SafeProviderView[];
  usableById: Map<string, SafeProviderView>;
  activeRoute: { provider: string; model: string };
  aliasMap: LlmGatewayAliasMap;
  capabilities: Record<string, ExtendedGatewayCapability>;
  cooledDown: Set<string>;
  policy: ModelSelectorPolicy;
}

/** 供 `LlmGatewayRoutingService.assessTarget` 做视觉准入检查的最小占位消息。 */
const SYNTHETIC_VISION_MESSAGES: MultimodalMessage[] = [
  {
    role: "user",
    content: [
      {
        type: "image_url",
        image_url: { url: "https://example.invalid/vision-probe.png" },
      },
    ],
  },
];

const VALID_ALIAS_SET = new Set<string>(SESSION_MODEL_ALIAS_KEYS);

/**
 * W44-15（r78 G3）：会话级模型 / Provider 偏好与受控模型选择器服务。
 *
 * 职责边界：
 *  1. `listAvailableModels`：聚合注册表可用 Provider、标准别名档位（fast/balanced/reasoning）、
 *     能力标签（vision/tools/contextWindow/tier）、健康冷却态与企业/员工策略约束，绝不回传任何密钥；
 *  2. `getPreference` / `setPreference` / `clearPreference`：严格校验会话属主或 ADMIN，
 *     写面校验目标是否在当前合规可用清单内（非法/禁用直接 400）并落 ownership 审计证据；
 *  3. `resolveEffectiveModelForSession`：供运行时调用，优先命中会话偏好；若能力不满足、
 *     策略禁止或 Provider 冷却不健康，自动回落默认档位并持久化 `last_fallback_reason` 留痕。
 */
@Injectable()
export class SessionModelPreferenceService {
  private readonly logger = new Logger(SessionModelPreferenceService.name);

  constructor(
    @InjectRepository(AgentSessionModelPreference)
    private readonly prefs: Repository<AgentSessionModelPreference>,
    private readonly sessions: AgentSessionService,
    private readonly ai: AiService,
    @Optional()
    private readonly aliasService?: LlmGatewayAliasService | null,
    @Optional()
    private readonly routingService?: LlmGatewayRoutingService | null,
    @Optional()
    private readonly providerHealth?: AiProviderHealthService | null,
    @Optional()
    private readonly systemConfig?: SystemConfigService | null,
  ) {}

  // ── 1. 受控可用模型选择器清单 ─────────────────────────────────────────

  /**
   * 返回当前用户（及可选数字员工上下文）在企业约束下可选的模型与标准别名档位清单。
   * 仅返回公开展示与能力元数据，永不泄露任何 API Key 或内部连接凭据。
   */
  async listAvailableModels(
    _viewer: AuthUser,
    employeeId?: string,
  ): Promise<AvailableModelsResponseDto> {
    const cleanEmployeeId = (employeeId ?? "").trim() || null;
    const snap = await this.loadSnapshot();

    const models: AvailableModelItemDto[] = [];
    for (const entry of snap.usableById.values()) {
      const candidateModels = collectProviderModels(
        entry,
        snap.aliasMap,
        snap.capabilities,
      );
      const inCooldown = snap.cooledDown.has(entry.id);
      for (const modelName of candidateModels) {
        if (
          !isModelAllowedByPolicy(
            entry.id,
            modelName,
            snap.policy,
            cleanEmployeeId,
          )
        ) {
          continue;
        }
        const capabilities = buildModelCapabilities(
          entry,
          modelName,
          snap.aliasMap,
          snap.capabilities,
        );
        const isDefault =
          snap.activeRoute.provider === entry.id &&
          snap.activeRoute.model === modelName;
        models.push({
          provider: entry.id,
          providerLabel: entry.label || entry.id,
          model: modelName,
          label: `${entry.label || entry.id} / ${modelName}`,
          healthy: !inCooldown,
          inCooldown,
          isDefault,
          capabilities,
        });
      }
    }

    const aliases: ModelAliasOptionDto[] = [];
    for (const aliasKey of SESSION_MODEL_ALIAS_KEYS) {
      if (!isAliasAllowedByPolicy(aliasKey, snap.policy, cleanEmployeeId)) {
        continue;
      }
      const descriptor = ALIAS_TIER_DESCRIPTORS[aliasKey];
      const target = this.resolveConfiguredAliasTarget(
        aliasKey,
        snap,
        cleanEmployeeId,
      );
      if (target) {
        const inCooldown = snap.cooledDown.has(target.entry.id);
        const caps = buildModelCapabilities(
          target.entry,
          target.model,
          snap.aliasMap,
          snap.capabilities,
        );
        aliases.push({
          alias: aliasKey,
          label: descriptor.label,
          description: descriptor.description,
          tier: descriptor.tier,
          configured: true,
          healthy: !inCooldown,
          target: {
            provider: target.entry.id,
            providerLabel: target.entry.label || target.entry.id,
            model: target.model,
          },
          capabilities: {
            ...caps,
            tier: descriptor.tier,
          },
        });
      } else {
        aliases.push({
          alias: aliasKey,
          label: descriptor.label,
          description: descriptor.description,
          tier: descriptor.tier,
          configured: false,
          healthy: false,
          target: null,
          capabilities: {
            vision: false,
            tools: false,
            contextWindow: null,
            tier: descriptor.tier,
          },
        });
      }
    }

    const defaultSelection = this.buildDefaultSelection(
      aliases,
      models,
      snap,
      cleanEmployeeId,
    );

    return {
      aliases,
      models,
      defaultSelection,
      restrictedByPolicy: isPolicyRestrictive(snap.policy, cleanEmployeeId),
    };
  }

  // ── 2. 会话偏好读写与清除 ──────────────────────────────────────────────

  /** 读取单条会话的模型偏好（无记录时返回默认态视图）。 */
  async getPreference(
    sessionId: string,
    viewer: AuthUser,
  ): Promise<SessionModelPreferenceResponseDto> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);
    const row = await this.prefs.findOne({ where: { sessionId } });
    return this.toPreferenceView(sessionId, row);
  }

  /** 设置或覆盖单条会话的模型偏好（仅会话属主或 ADMIN；目标必须在当前可用清单内）。 */
  async setPreference(
    sessionId: string,
    dto: SetSessionModelPreferenceDto,
    viewer: AuthUser,
  ): Promise<SessionModelPreferenceResponseDto> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionOperate(viewer, session);
    recordOwnershipAssertion("agent-session-model-preference", "write");

    const normalized = this.normalizePreferenceInput(dto);
    const employeeId = extractSessionEmployeeId(session.contextJson);
    const catalog = await this.listAvailableModels(
      viewer,
      employeeId ?? undefined,
    );

    if (normalized.alias) {
      const aliasOpt = catalog.aliases.find(
        (item) => item.alias === normalized.alias,
      );
      if (!aliasOpt) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `标准档位「${normalized.alias}」不在当前企业策略允许范围内`,
        });
      }
      if (!aliasOpt.configured || !aliasOpt.target) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `标准档位「${normalized.alias}」尚未映射到可用模型，或目标 Provider 已被禁用`,
        });
      }
    } else if (normalized.provider && normalized.model) {
      const found = catalog.models.find(
        (item) =>
          item.provider === normalized.provider &&
          item.model === normalized.model,
      );
      if (!found) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `模型「${normalized.provider}/${normalized.model}」不在当前可用清单内（可能不存在、已禁用、未配置密钥或受企业策略禁止）`,
        });
      }
    }

    const now = new Date();
    const record: AgentSessionModelPreference = this.prefs.create({
      sessionId,
      alias: normalized.alias,
      provider: normalized.provider,
      model: normalized.model,
      updatedBy: formatPreferenceActor(viewer),
      updatedAt: now,
      lastFallbackReason: null,
    });

    await this.prefs.upsert(record, ["sessionId"]);
    const saved = await this.prefs.findOne({ where: { sessionId } });
    return this.toPreferenceView(sessionId, saved ?? record);
  }

  /** 清除会话模型偏好并恢复系统默认配置（幂等，仅会话属主或 ADMIN）。 */
  async clearPreference(
    sessionId: string,
    viewer: AuthUser,
  ): Promise<ClearSessionModelPreferenceResponseDto> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionOperate(viewer, session);
    recordOwnershipAssertion("agent-session-model-preference", "write");

    const result = await this.prefs.delete({ sessionId });
    return {
      sessionId,
      cleared: true,
      hadPreference: (result.affected ?? 0) > 0,
    };
  }

  // ── 3. 运行时模型解析与能力/健康自动回落 ──────────────────────────────

  /**
   * 供 Agent 运行时在每次 LLM 推理前解析实际生效的模型。
   *
   * 行为：
   *  - 未设置会话偏好 → 返回系统默认档位（`balanced` 或当前激活 Agent 路由）；
   *  - 已设置偏好且健康、合规、满足 `requirements`（vision / tools / contextWindow）→ 命中会话偏好；
   *  - 偏好不满足能力要求、Provider 处于失败冷却或已被禁用/禁止 → 自动回落默认档位并落库 `last_fallback_reason` 留痕。
   */
  async resolveEffectiveModelForSession(
    sessionId: string,
    requirements: SessionModelRequirements = {},
  ): Promise<EffectiveSessionModelResolution> {
    const [pref, session, snap] = await Promise.all([
      this.prefs.findOne({ where: { sessionId } }),
      this.sessions.findById(sessionId).catch((): null => null),
      this.loadSnapshot(),
    ]);

    const employeeId = extractSessionEmployeeId(session?.contextJson);

    if (!pref) {
      return this.resolveDefaultTarget(snap, employeeId, requirements, null);
    }

    const preferredCheck = await this.evaluatePreference(
      pref,
      snap,
      employeeId,
      requirements,
    );

    if (preferredCheck.ok === true) {
      return {
        provider: preferredCheck.provider,
        model: preferredCheck.model,
        providerRef: formatProviderModelRef(
          preferredCheck.provider,
          preferredCheck.model,
        ),
        source: pref.alias ? "session_alias" : "session_explicit",
        alias: pref.alias,
        fallbackTriggered: false,
        fallbackReason: null,
      };
    }

    const reason = truncateFallbackReason(
      "reason" in preferredCheck ? preferredCheck.reason : "preference_invalid",
    );
    await this.persistFallbackReason(sessionId, reason);
    return this.resolveDefaultTarget(snap, employeeId, requirements, reason);
  }

  // ── 内部解析与校验辅助 ─────────────────────────────────────────────────

  private normalizePreferenceInput(dto: SetSessionModelPreferenceDto): {
    alias: SessionModelAlias | null;
    provider: string | null;
    model: string | null;
  } {
    const rawAlias = typeof dto?.alias === "string" ? dto.alias.trim() : "";
    const rawProvider =
      typeof dto?.provider === "string"
        ? dto.provider.trim().toLowerCase()
        : "";
    const rawModel = typeof dto?.model === "string" ? dto.model.trim() : "";

    const hasAlias = rawAlias.length > 0;
    const hasProvider = rawProvider.length > 0;
    const hasModel = rawModel.length > 0;

    if (hasAlias && (hasProvider || hasModel)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "不能同时指定 alias 与 provider/model，请选择标准档位或显式模型之一",
      });
    }
    if (!hasAlias && !hasProvider && !hasModel) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "必须提供 alias 或 provider + model；如需恢复默认请调用 DELETE",
      });
    }
    if (hasAlias) {
      if (!VALID_ALIAS_SET.has(rawAlias)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `非法模型档位「${rawAlias}」，仅允许：${SESSION_MODEL_ALIAS_KEYS.join(" / ")}`,
        });
      }
      return {
        alias: rawAlias as SessionModelAlias,
        provider: null,
        model: null,
      };
    }

    if (!hasProvider || !hasModel) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "显式指定模型时必须同时提供非空的 provider 与 model",
      });
    }
    return {
      alias: null,
      provider: rawProvider,
      model: rawModel,
    };
  }

  private async loadSnapshot(): Promise<CatalogSnapshot> {
    const [providerView, activeRoute, aliasMap, capabilities, policy] =
      await Promise.all([
        this.readProviderViews(),
        this.readActiveRoute(),
        this.readAliasMap(),
        this.readCapabilities(),
        this.readPolicy(),
      ]);

    const usableById = new Map<string, SafeProviderView>();
    for (const entry of providerView) {
      if (isProviderUsable(entry)) {
        usableById.set(entry.id, entry);
      }
    }

    const cooledDown = await this.readCooledDownIds(
      providerView.map((p) => p.id),
    );

    return {
      allProviders: providerView,
      usableById,
      activeRoute,
      aliasMap,
      capabilities,
      cooledDown,
      policy,
    };
  }

  private async readProviderViews(): Promise<SafeProviderView[]> {
    try {
      const { providers } = await this.ai.listProviderViews();
      return providers;
    } catch (err) {
      this.logger.warn(
        `读取 AI Provider 视图失败：${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private async readActiveRoute(): Promise<{
    provider: string;
    model: string;
  }> {
    try {
      return await this.ai.getActiveRoute("agent");
    } catch (err) {
      this.logger.warn(
        `读取默认 Agent 路由失败：${err instanceof Error ? err.message : String(err)}`,
      );
      return { provider: "disabled", model: "" };
    }
  }

  private async readAliasMap(): Promise<LlmGatewayAliasMap> {
    if (!this.aliasService) return {};
    try {
      return await this.aliasService.readAliasMap();
    } catch (err) {
      this.logger.warn(
        `读取模型别名映射失败，按空表处理：${err instanceof Error ? err.message : String(err)}`,
      );
      return {};
    }
  }

  private async readCapabilities(): Promise<
    Record<string, ExtendedGatewayCapability>
  > {
    if (!this.routingService) return {};
    try {
      return await this.routingService.readCapabilities();
    } catch (err) {
      this.logger.warn(
        `读取模型能力表失败，按空表处理：${err instanceof Error ? err.message : String(err)}`,
      );
      return {};
    }
  }

  private async readCooledDownIds(providerIds: string[]): Promise<Set<string>> {
    if (!this.providerHealth || providerIds.length === 0) return new Set();
    try {
      return await this.providerHealth.cooledDownIds(providerIds);
    } catch (err) {
      this.logger.warn(
        `读取 Provider 健康冷却态失败，按健康处理：${err instanceof Error ? err.message : String(err)}`,
      );
      return new Set();
    }
  }

  private async readPolicy(): Promise<ModelSelectorPolicy> {
    if (!this.systemConfig) return {};
    try {
      const row = await this.systemConfig.findOne(
        MODEL_SELECTOR_POLICY_CONFIG_KEY,
      );
      return parseModelSelectorPolicy(row?.value);
    } catch {
      // 未配置该键（CONFIG_ITEM_NOT_FOUND）属正常缺省态：不施加额外策略过滤。
      return {};
    }
  }

  private resolveConfiguredAliasTarget(
    aliasKey: SessionModelAlias,
    snap: CatalogSnapshot,
    employeeId: string | null,
  ): { entry: SafeProviderView; model: string } | null {
    if (aliasKey in snap.aliasMap) {
      try {
        const resolved = resolveAliasChain(snap.aliasMap, aliasKey);
        const providerId = resolved.providerId?.trim().toLowerCase() ?? "";
        const model = resolved.model.trim();
        const entry = snap.usableById.get(providerId);
        if (
          entry &&
          model &&
          isModelAllowed(entry, model) &&
          isModelAllowedByPolicy(entry.id, model, snap.policy, employeeId)
        ) {
          return { entry, model };
        }
        return null;
      } catch {
        return null;
      }
    }

    // 尚未显式配置 `llmGateway.aliases.balanced` 时，回落到系统当前激活的 agent 路由。
    if (
      aliasKey === "balanced" &&
      snap.activeRoute.provider &&
      snap.activeRoute.provider !== "disabled" &&
      snap.activeRoute.model
    ) {
      const entry = snap.usableById.get(
        snap.activeRoute.provider.trim().toLowerCase(),
      );
      const model = snap.activeRoute.model.trim();
      if (
        entry &&
        isModelAllowed(entry, model) &&
        isModelAllowedByPolicy(entry.id, model, snap.policy, employeeId)
      ) {
        return { entry, model };
      }
    }
    return null;
  }

  private resolvePolicyDefaultAlias(
    policy: ModelSelectorPolicy,
    employeeId: string | null,
  ): SessionModelAlias {
    const layers = activePolicyLayers(policy, employeeId);
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      const candidate = layers[i].defaultAlias;
      if (candidate && isAliasAllowedByPolicy(candidate, policy, employeeId)) {
        return candidate;
      }
    }
    return "balanced";
  }

  private buildDefaultSelection(
    aliases: ModelAliasOptionDto[],
    models: AvailableModelItemDto[],
    snap: CatalogSnapshot,
    employeeId: string | null,
  ): DefaultModelSelectionDto {
    const preferredAlias = this.resolvePolicyDefaultAlias(
      snap.policy,
      employeeId,
    );
    const aliasOpt = aliases.find(
      (a) => a.alias === preferredAlias && a.configured && a.target,
    );
    if (aliasOpt?.target) {
      return {
        alias: aliasOpt.alias,
        provider: aliasOpt.target.provider,
        model: aliasOpt.target.model,
      };
    }

    const defaultModel =
      models.find((m) => m.isDefault) ??
      models.find((m) => m.healthy) ??
      models[0] ??
      null;
    if (defaultModel) {
      return {
        alias: null,
        provider: defaultModel.provider,
        model: defaultModel.model,
      };
    }

    return { alias: null, provider: null, model: null };
  }

  private async evaluatePreference(
    pref: AgentSessionModelPreference,
    snap: CatalogSnapshot,
    employeeId: string | null,
    requirements: SessionModelRequirements,
  ): Promise<
    | { ok: true; provider: string; model: string }
    | { ok: false; reason: string }
  > {
    let providerId = "";
    let model = "";

    if (pref.alias) {
      if (!isAliasAllowedByPolicy(pref.alias, snap.policy, employeeId)) {
        return { ok: false, reason: `alias_policy_denied:${pref.alias}` };
      }
      if (pref.alias in snap.aliasMap) {
        try {
          const resolved = resolveAliasChain(snap.aliasMap, pref.alias);
          providerId = resolved.providerId?.trim().toLowerCase() ?? "";
          model = resolved.model.trim();
        } catch (err) {
          return {
            ok: false,
            reason: `alias_invalid:${pref.alias}:${err instanceof Error ? err.message : String(err)}`,
          };
        }
      } else if (
        pref.alias === "balanced" &&
        snap.activeRoute.provider &&
        snap.activeRoute.provider !== "disabled" &&
        snap.activeRoute.model
      ) {
        providerId = snap.activeRoute.provider.trim().toLowerCase();
        model = snap.activeRoute.model.trim();
      } else {
        return { ok: false, reason: `alias_unconfigured:${pref.alias}` };
      }
    } else if (pref.provider && pref.model) {
      providerId = pref.provider.trim().toLowerCase();
      model = pref.model.trim();
    } else {
      return { ok: false, reason: "preference_incomplete" };
    }

    if (!providerId || !model) {
      return {
        ok: false,
        reason: pref.alias
          ? `alias_target_empty:${pref.alias}`
          : "preference_incomplete",
      };
    }

    const failure = await this.checkCandidateEligibility(
      providerId,
      model,
      snap,
      employeeId,
      requirements,
    );
    if (failure) return { ok: false, reason: failure };
    return { ok: true, provider: providerId, model };
  }

  private async checkCandidateEligibility(
    providerId: string,
    model: string,
    snap: CatalogSnapshot,
    employeeId: string | null,
    requirements: SessionModelRequirements,
  ): Promise<string | null> {
    const entry = snap.allProviders.find((p) => p.id === providerId);
    if (!entry) return `provider_missing:${providerId}`;
    if (!entry.enabled) return `provider_disabled:${providerId}`;
    if (entry.deniedForUse) return `provider_denied:${providerId}`;
    if (!/^https?:\/\//i.test((entry.baseUrl ?? "").trim())) {
      return `provider_invalid_url:${providerId}`;
    }
    if (entry.transport === "openai" && !entry.hasApiKey) {
      return `provider_missing_key:${providerId}`;
    }
    if (!isModelAllowed(entry, model)) {
      return `model_disallowed:${providerId}/${model}`;
    }
    if (!isModelAllowedByPolicy(entry.id, model, snap.policy, employeeId)) {
      return `policy_disallowed:${providerId}/${model}`;
    }
    if (snap.cooledDown.has(entry.id)) {
      return `provider_unhealthy:${providerId}:in_cooldown`;
    }

    const caps = buildModelCapabilities(
      entry,
      model,
      snap.aliasMap,
      snap.capabilities,
    );

    if (requirements.vision) {
      if (this.routingService) {
        try {
          const assessment = await this.routingService.assessTarget(
            entry.id,
            model,
            SYNTHETIC_VISION_MESSAGES,
          );
          if (!assessment.eligible) {
            return `capability_missing:${assessment.reason ?? "vision"}:${providerId}/${model}`;
          }
        } catch {
          // 网关评估异常时回落本地能力表判定，不打断主链。
        }
      }
      if (!caps.vision) {
        return `capability_missing:vision:${providerId}/${model}`;
      }
    }

    if (requirements.tools && !caps.tools) {
      return `capability_missing:tools:${providerId}/${model}`;
    }

    if (
      typeof requirements.estimatedInputTokens === "number" &&
      requirements.estimatedInputTokens > 0 &&
      caps.contextWindow !== null &&
      requirements.estimatedInputTokens > caps.contextWindow
    ) {
      return `capability_missing:context_window:${providerId}/${model}`;
    }

    return null;
  }

  private async resolveDefaultTarget(
    snap: CatalogSnapshot,
    employeeId: string | null,
    requirements: SessionModelRequirements,
    fallbackReason: string | null,
  ): Promise<EffectiveSessionModelResolution> {
    const fallbackTriggered = fallbackReason !== null;
    const defaultAlias = this.resolvePolicyDefaultAlias(
      snap.policy,
      employeeId,
    );

    // 1. 优先尝试策略默认档位（缺省 balanced）及其它标准档位。
    const aliasOrder: SessionModelAlias[] = [
      defaultAlias,
      ...SESSION_MODEL_ALIAS_KEYS.filter(
        (k: SessionModelAlias) => k !== defaultAlias,
      ),
    ];
    for (const aliasKey of aliasOrder) {
      if (!isAliasAllowedByPolicy(aliasKey, snap.policy, employeeId)) continue;
      const target = this.resolveConfiguredAliasTarget(
        aliasKey,
        snap,
        employeeId,
      );
      if (!target) continue;
      const err = await this.checkCandidateEligibility(
        target.entry.id,
        target.model,
        snap,
        employeeId,
        requirements,
      );
      if (!err) {
        return {
          provider: target.entry.id,
          model: target.model,
          providerRef: formatProviderModelRef(target.entry.id, target.model),
          source: fallbackTriggered ? "fallback_alias" : "system_default",
          alias: aliasKey,
          fallbackTriggered,
          fallbackReason,
        };
      }
    }

    // 2. 尝试系统激活的 Agent 路由。
    if (
      snap.activeRoute.provider &&
      snap.activeRoute.provider !== "disabled" &&
      snap.activeRoute.model
    ) {
      const providerId = snap.activeRoute.provider.trim().toLowerCase();
      const model = snap.activeRoute.model.trim();
      const err = await this.checkCandidateEligibility(
        providerId,
        model,
        snap,
        employeeId,
        requirements,
      );
      if (!err) {
        return {
          provider: providerId,
          model,
          providerRef: formatProviderModelRef(providerId, model),
          source: "system_default",
          alias: null,
          fallbackTriggered,
          fallbackReason,
        };
      }
    }

    // 3. 尝试当前注册表中任意健康且满足能力要求的合规模型。
    for (const entry of snap.usableById.values()) {
      for (const modelName of collectProviderModels(
        entry,
        snap.aliasMap,
        snap.capabilities,
      )) {
        const err = await this.checkCandidateEligibility(
          entry.id,
          modelName,
          snap,
          employeeId,
          requirements,
        );
        if (!err) {
          return {
            provider: entry.id,
            model: modelName,
            providerRef: formatProviderModelRef(entry.id, modelName),
            source: "system_default",
            alias: null,
            fallbackTriggered,
            fallbackReason,
          };
        }
      }
    }

    // 4. 全部受限或无可用健康候选时，交回系统激活默认路由（由 AiService 既有链路兜底）。
    const hasActive =
      !!snap.activeRoute.provider &&
      snap.activeRoute.provider !== "disabled" &&
      !!snap.activeRoute.model;
    return {
      provider: hasActive ? snap.activeRoute.provider : null,
      model: hasActive ? snap.activeRoute.model : null,
      providerRef: hasActive
        ? formatProviderModelRef(
            snap.activeRoute.provider,
            snap.activeRoute.model,
          )
        : null,
      source: "system_default",
      alias: null,
      fallbackTriggered,
      fallbackReason,
    };
  }

  private async persistFallbackReason(
    sessionId: string,
    reason: string,
  ): Promise<void> {
    try {
      await this.prefs.update(
        { sessionId },
        { lastFallbackReason: truncateFallbackReason(reason) },
      );
    } catch (err) {
      // 回落留痕写库失败不得阻断 Agent 推理主链。
      this.logger.warn(
        `记录会话 ${sessionId} 模型回落原因失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private toPreferenceView(
    sessionId: string,
    row: AgentSessionModelPreference | null,
  ): SessionModelPreferenceResponseDto {
    if (!row) {
      return {
        sessionId,
        alias: null,
        provider: null,
        model: null,
        isDefault: true,
        updatedBy: null,
        updatedAt: null,
        lastFallbackReason: null,
      };
    }
    return {
      sessionId: row.sessionId,
      alias: row.alias ?? null,
      provider: row.provider ?? null,
      model: row.model ?? null,
      isDefault: !row.alias && !row.provider && !row.model,
      updatedBy: row.updatedBy ?? null,
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt.toISOString()
          : row.updatedAt
            ? String(row.updatedAt)
            : null,
      lastFallbackReason: row.lastFallbackReason ?? null,
    };
  }
}
