import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { SystemConfigService } from "../../config/config.service";
import { AuditService, type AuditLogPayload } from "../../audit/audit.service";
import { LlmGatewayError } from "../llm-gateway.errors";
import {
  computePolicyFingerprint,
  DEFAULT_MASKING_POLICY,
  MASKING_CATEGORIES,
  MASKING_CATEGORY_ACTIONS,
  MASKING_DEFAULT_MAX_REPLACEMENTS,
  MASKING_GLOSSARY_ACTIONS,
  MASKING_MAX_ALLOWLIST_PATTERNS,
  MASKING_MAX_GLOSSARY_ENTRIES,
  MASKING_MAX_REPLACEMENTS_PER_REQUEST,
  MASKING_MIN_REPLACEMENTS_PER_REQUEST,
  MASKING_MODES,
  MASKING_PLACEHOLDER_OPEN,
  MaskingSessionContext,
  sanitizePlaceholderPrefix,
  type MaskingCategory,
  type MaskingCategoryAction,
  type MaskingCategoryPolicyMap,
  type MaskingGlossaryAction,
  type MaskingGlossaryEntry,
  type MaskingMode,
  type MaskingPolicy,
  type MaskingPolicyView,
  type MaskingStats,
  type PartialMaskingPolicy,
} from "./masking.types";
import {
  maskMessages,
  maskOutboundText,
  StreamingUnmasker,
  unmaskInboundText,
  unmaskToolCalls,
  validateAllowlistPattern,
  type MaskableMessage,
  type MaskableToolCall,
  type MaskMessagesResult,
  type MaskTextResult,
} from "./reversible-masker.util";

export interface MaskingPolicyActor {
  userId?: number;
  username?: string;
  ip?: string;
}

export interface MaskingPreviewResult {
  maskedOutbound: string;
  restoredInbound: string;
  stats: MaskingStats;
  blocked: boolean;
  blockedReason?: string;
  policyFingerprint: string;
}

export interface MaskingRequestSession {
  readonly policy: MaskingPolicy;
  readonly policyFingerprint: string;
  readonly ctx: MaskingSessionContext;
  readonly enabled: boolean;
  maskMessages<T extends MaskableMessage>(
    messages: readonly T[],
  ): MaskMessagesResult<T>;
  maskText(text: string): MaskTextResult;
  unmaskText(text: string): string;
  unmaskToolCalls<T extends MaskableToolCall>(
    toolCalls: readonly T[] | undefined,
  ): T[] | undefined;
  createStreamingUnmasker(): StreamingUnmasker;
  destroy(): void;
}

interface CachedPolicyEntry {
  policy: MaskingPolicy;
  policyFingerprint: string;
  expiresAt: number;
}

/**
 * 企业级 LLM 网关脱敏策略服务。
 *
 * 职责：
 * - 从 `system_configs` 读写脱敏策略，提供 5 秒 TTL 内存缓存与跨实例失效联动；
 * - 提供 `preview()` 实时 Try Masking 演练沙箱（纯内存，零落库，零明文日志）；
 * - 提供 `createRequestSession()` 供 `LlmGatewayController` 在单次请求内执行出站脱敏与入站（含流式）透明还原。
 */
@Injectable()
export class LlmMaskingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LlmMaskingService.name);

  static readonly CONFIG_KEY = "llmGateway.maskingPolicy";
  static readonly CACHE_TTL_MS = 5_000;
  static readonly AUDIT_ACTION_UPDATE = "llm_gateway.masking_policy.update";
  static readonly AUDIT_RESOURCE = "llm_gateway_masking_policy";

  private cache: CachedPolicyEntry | null = null;
  private unregisterInvalidation: (() => void) | null = null;

  constructor(
    private readonly systemConfig: SystemConfigService,
    @Optional()
    @Inject(AuditService)
    private readonly audit?: AuditService,
  ) {}

  onModuleInit(): void {
    if (typeof this.systemConfig?.registerInvalidationListener === "function") {
      this.unregisterInvalidation =
        this.systemConfig.registerInvalidationListener((key?: string) => {
          if (!key || key === LlmMaskingService.CONFIG_KEY) {
            this.invalidateCache();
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
  }

  invalidateCache(): void {
    this.cache = null;
  }

  /** 读取当前生效策略（含 5 秒 TTL 缓存）；缺行或脏配置安全回落默认关闭策略。 */
  async getPolicy(): Promise<MaskingPolicyView> {
    const now = Date.now();
    if (this.cache && now < this.cache.expiresAt) {
      return {
        ...clonePolicy(this.cache.policy),
        policyFingerprint: this.cache.policyFingerprint,
      };
    }

    const loaded = await this.loadPolicyFromStore();
    const policyFingerprint = computePolicyFingerprint(loaded);
    this.cache = {
      policy: clonePolicy(loaded),
      policyFingerprint,
      expiresAt: now + LlmMaskingService.CACHE_TTL_MS,
    };
    return {
      ...clonePolicy(loaded),
      policyFingerprint,
    };
  }

  /** 校验并整体保存脱敏策略到 system_configs，同步写入 append-only 审计日志（零明文）。 */
  async savePolicy(
    input: PartialMaskingPolicy,
    actor?: MaskingPolicyActor,
  ): Promise<MaskingPolicyView> {
    const previous = await this.getPolicy();
    const normalized = validateAndNormalizePolicy(
      input,
      DEFAULT_MASKING_POLICY,
    );
    const policyFingerprint = computePolicyFingerprint(normalized);

    await this.systemConfig.upsert(
      {
        key: LlmMaskingService.CONFIG_KEY,
        value: JSON.stringify(normalized),
        description: "LLM 网关企业级可逆 PII 与密钥脱敏策略",
        valueType: "json",
      },
      {
        userId: actor?.userId,
        username: actor?.username,
        ipAddress: actor?.ip,
      },
    );

    this.cache = {
      policy: clonePolicy(normalized),
      policyFingerprint,
      expiresAt: Date.now() + LlmMaskingService.CACHE_TTL_MS,
    };

    const glossaryBlockCount = normalized.customGlossary.filter(
      (g) => g.action === "block",
    ).length;

    await this.writeAudit({
      action: LlmMaskingService.AUDIT_ACTION_UPDATE,
      resource: LlmMaskingService.AUDIT_RESOURCE,
      resourceId: LlmMaskingService.CONFIG_KEY,
      userId: actor?.userId,
      username: actor?.username,
      ip: actor?.ip,
      result: "success",
      // 审计仅记录类别配置、数量与策略指纹，绝不记录术语明文或白名单细节。
      detail: {
        enabled: normalized.enabled,
        mode: normalized.mode,
        categories: normalized.categories,
        customGlossaryCount: normalized.customGlossary.length,
        customGlossaryBlockCount: glossaryBlockCount,
        allowlistPatternCount: normalized.allowlistPatterns.length,
        maxReplacementsPerRequest: normalized.maxReplacementsPerRequest,
        policyFingerprint,
        previousPolicyFingerprint: previous.policyFingerprint,
      },
    });

    return {
      ...clonePolicy(normalized),
      policyFingerprint,
    };
  }

  /**
   * 实时 "Try Masking" 预览沙箱（不发上游、不落库、不记样本明文）。
   *
   * - 支持传入未保存的 `policyOverride` 实时对比策略效果；
   * - 未传 `sampleAssistantReply` 时自动以 `maskedOutbound` 做回环还原，验证双向可逆保真度；
   * - 结束时在 finally 中销毁临时上下文。
   */
  async preview(
    sampleText: string,
    sampleAssistantReply?: string,
    policyOverride?: PartialMaskingPolicy,
  ): Promise<MaskingPreviewResult> {
    const base = await this.getPolicy();
    const effective = policyOverride
      ? validateAndNormalizePolicy(policyOverride, base)
      : clonePolicy(base);
    const policyFingerprint = computePolicyFingerprint(effective);

    const ctx = new MaskingSessionContext(policyFingerprint);
    try {
      const outbound = maskOutboundText(sampleText ?? "", effective, ctx);
      if (outbound.blocked) {
        return {
          maskedOutbound: "",
          restoredInbound: "",
          stats: outbound.stats,
          blocked: true,
          blockedReason: outbound.blockedReason,
          policyFingerprint,
        };
      }

      const inboundSource =
        sampleAssistantReply !== undefined
          ? sampleAssistantReply
          : outbound.masked;
      const restoredInbound = unmaskInboundText(inboundSource, ctx);

      return {
        maskedOutbound: outbound.masked,
        restoredInbound,
        stats: outbound.stats,
        blocked: false,
        policyFingerprint,
      };
    } finally {
      ctx.destroy();
    }
  }

  /**
   * 为单次网关请求创建短暂可逆脱敏会话（供 `LlmGatewayController` 调用）。
   * 调用方必须在 `try / finally` 中执行 `session.destroy()` 以立即释放内存映射。
   */
  async createRequestSession(
    policyOverride?: PartialMaskingPolicy,
  ): Promise<MaskingRequestSession> {
    const current = await this.getPolicy();
    const policy = policyOverride
      ? validateAndNormalizePolicy(policyOverride, current)
      : clonePolicy(current);
    const policyFingerprint = computePolicyFingerprint(policy);
    const ctx = new MaskingSessionContext(policyFingerprint);

    return {
      policy,
      policyFingerprint,
      ctx,
      enabled: policy.enabled,
      maskMessages: <T extends MaskableMessage>(messages: readonly T[]) =>
        maskMessages(messages, policy, ctx),
      maskText: (text: string) => maskOutboundText(text, policy, ctx),
      unmaskText: (text: string) => unmaskInboundText(text, ctx),
      unmaskToolCalls: <T extends MaskableToolCall>(
        toolCalls: readonly T[] | undefined,
      ) => unmaskToolCalls(toolCalls, ctx),
      createStreamingUnmasker: () => new StreamingUnmasker(ctx),
      destroy: () => ctx.destroy(),
    };
  }

  private async loadPolicyFromStore(): Promise<MaskingPolicy> {
    try {
      const row = await this.systemConfig.findOne(LlmMaskingService.CONFIG_KEY);
      if (!row?.value) return clonePolicy(DEFAULT_MASKING_POLICY);
      const parsed: unknown = JSON.parse(row.value);
      return coerceStoredPolicy(parsed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // 首次启动尚未落库时 CONFIG_ITEM_NOT_FOUND 属正常态，不打噪告警。
      if (
        !msg.includes("CONFIG_ITEM_NOT_FOUND") &&
        !msg.includes("不存在") &&
        !msg.includes("not found")
      ) {
        this.logger.warn(`读取网关脱敏策略失败，回落默认关闭策略：${msg}`);
      }
      return clonePolicy(DEFAULT_MASKING_POLICY);
    }
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err) {
      this.logger.warn(
        `脱敏策略审计写入失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

/** ── 策略校验与规范化（纯函数） ────────────────────────────────────────── */

function clonePolicy(policy: MaskingPolicy): MaskingPolicy {
  return {
    enabled: policy.enabled,
    mode: policy.mode,
    categories: { ...policy.categories },
    customGlossary: policy.customGlossary.map((g) => ({ ...g })),
    allowlistPatterns: [...policy.allowlistPatterns],
    maxReplacementsPerRequest: policy.maxReplacementsPerRequest,
  };
}

function invalidPolicy(detail: string): LlmGatewayError {
  return new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", { detail });
}

function isMaskingMode(val: unknown): val is MaskingMode {
  return (
    typeof val === "string" &&
    (MASKING_MODES as readonly string[]).includes(val)
  );
}

function isCategoryAction(val: unknown): val is MaskingCategoryAction {
  return (
    typeof val === "string" &&
    (MASKING_CATEGORY_ACTIONS as readonly string[]).includes(val)
  );
}

function isGlossaryAction(val: unknown): val is MaskingGlossaryAction {
  return (
    typeof val === "string" &&
    (MASKING_GLOSSARY_ACTIONS as readonly string[]).includes(val)
  );
}

/** 严格校验写路径与预览覆盖策略，任何非法项抛 400。 */
export function validateAndNormalizePolicy(
  input: PartialMaskingPolicy,
  base: MaskingPolicy,
): MaskingPolicy {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw invalidPolicy("masking policy 必须是 JSON 对象");
  }

  const enabled =
    input.enabled !== undefined ? Boolean(input.enabled) : base.enabled;

  const mode = input.mode !== undefined ? input.mode : base.mode;
  if (!isMaskingMode(mode)) {
    throw invalidPolicy(`mode 仅支持 ${MASKING_MODES.join(" / ")}`);
  }

  const categories: MaskingCategoryPolicyMap = { ...base.categories };
  if (input.categories !== undefined) {
    if (
      !input.categories ||
      typeof input.categories !== "object" ||
      Array.isArray(input.categories)
    ) {
      throw invalidPolicy("categories 必须是对象");
    }
    const allowedKeys = new Set<string>(MASKING_CATEGORIES);
    for (const [key, rawAction] of Object.entries(input.categories)) {
      if (!allowedKeys.has(key)) {
        throw invalidPolicy(`未知脱敏类别「${key}」`);
      }
      if (rawAction === undefined) continue;
      if (!isCategoryAction(rawAction)) {
        throw invalidPolicy(
          `类别 ${key} 的动作仅支持 ${MASKING_CATEGORY_ACTIONS.join(" / ")}`,
        );
      }
      categories[key as MaskingCategory] = rawAction;
    }
  }

  let customGlossary: MaskingGlossaryEntry[] = base.customGlossary.map((g) => ({
    ...g,
  }));
  if (input.customGlossary !== undefined) {
    if (!Array.isArray(input.customGlossary)) {
      throw invalidPolicy("customGlossary 必须是数组");
    }
    if (input.customGlossary.length > MASKING_MAX_GLOSSARY_ENTRIES) {
      throw invalidPolicy(
        `customGlossary 条目数不能超过 ${MASKING_MAX_GLOSSARY_ENTRIES}`,
      );
    }
    const seenTerms = new Set<string>();
    customGlossary = input.customGlossary.map((entry, idx) => {
      if (!entry || typeof entry !== "object") {
        throw invalidPolicy(`customGlossary[${idx}] 形态不合法`);
      }
      const term = typeof entry.term === "string" ? entry.term.trim() : "";
      if (term.length < 2 || term.length > 120) {
        throw invalidPolicy(
          `customGlossary[${idx}].term 长度必须在 2–120 字符之间`,
        );
      }
      if (term.includes(MASKING_PLACEHOLDER_OPEN)) {
        throw invalidPolicy(
          `customGlossary[${idx}].term 不得包含保留占位符前缀 "${MASKING_PLACEHOLDER_OPEN}"`,
        );
      }
      const lower = term.toLowerCase();
      if (seenTerms.has(lower)) {
        throw invalidPolicy(`customGlossary[${idx}] 存在重复术语`);
      }
      seenTerms.add(lower);

      if (!isGlossaryAction(entry.action)) {
        throw invalidPolicy(
          `customGlossary[${idx}].action 仅支持 ${MASKING_GLOSSARY_ACTIONS.join(" / ")}`,
        );
      }
      const normalizedEntry: MaskingGlossaryEntry = {
        term,
        action: entry.action,
      };
      if (
        typeof entry.replacementPrefix === "string" &&
        entry.replacementPrefix.trim().length > 0
      ) {
        const rawPrefix = entry.replacementPrefix.trim();
        if (rawPrefix.length > 24 || !/^[A-Za-z0-9_-]+$/.test(rawPrefix)) {
          throw invalidPolicy(
            `customGlossary[${idx}].replacementPrefix 仅允许 1–24 位字母、数字、下划线或连字符`,
          );
        }
        normalizedEntry.replacementPrefix =
          sanitizePlaceholderPrefix(rawPrefix);
      }
      return normalizedEntry;
    });
  }

  let allowlistPatterns = [...base.allowlistPatterns];
  if (input.allowlistPatterns !== undefined) {
    if (!Array.isArray(input.allowlistPatterns)) {
      throw invalidPolicy("allowlistPatterns 必须是字符串数组");
    }
    if (input.allowlistPatterns.length > MASKING_MAX_ALLOWLIST_PATTERNS) {
      throw invalidPolicy(
        `allowlistPatterns 数量不能超过 ${MASKING_MAX_ALLOWLIST_PATTERNS}`,
      );
    }
    allowlistPatterns = input.allowlistPatterns.map((pattern, idx) => {
      const err = validateAllowlistPattern(pattern);
      if (err) {
        throw invalidPolicy(`allowlistPatterns[${idx}] 不合法：${err}`);
      }
      return pattern.trim();
    });
  }

  const maxReplacementsPerRequest =
    input.maxReplacementsPerRequest !== undefined
      ? input.maxReplacementsPerRequest
      : base.maxReplacementsPerRequest;
  if (
    typeof maxReplacementsPerRequest !== "number" ||
    !Number.isInteger(maxReplacementsPerRequest) ||
    maxReplacementsPerRequest < MASKING_MIN_REPLACEMENTS_PER_REQUEST ||
    maxReplacementsPerRequest > MASKING_MAX_REPLACEMENTS_PER_REQUEST
  ) {
    throw invalidPolicy(
      `maxReplacementsPerRequest 必须是 ${MASKING_MIN_REPLACEMENTS_PER_REQUEST}–${MASKING_MAX_REPLACEMENTS_PER_REQUEST} 之间的整数`,
    );
  }

  return {
    enabled,
    mode,
    categories,
    customGlossary,
    allowlistPatterns,
    maxReplacementsPerRequest,
  };
}

/** 宽松反序列化库中已有配置（任何坏字段安全回落默认值，不阻断网关流量）。 */
function coerceStoredPolicy(raw: unknown): MaskingPolicy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return clonePolicy(DEFAULT_MASKING_POLICY);
  }
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === "boolean" ? obj.enabled : false;
  const mode = isMaskingMode(obj.mode) ? obj.mode : DEFAULT_MASKING_POLICY.mode;

  const categories: MaskingCategoryPolicyMap = {
    ...DEFAULT_MASKING_POLICY.categories,
  };
  if (obj.categories && typeof obj.categories === "object") {
    const rawCats = obj.categories as Record<string, unknown>;
    for (const cat of MASKING_CATEGORIES) {
      if (isCategoryAction(rawCats[cat])) {
        categories[cat] = rawCats[cat];
      }
    }
  }

  const customGlossary: MaskingGlossaryEntry[] = [];
  if (Array.isArray(obj.customGlossary)) {
    for (const item of obj.customGlossary.slice(
      0,
      MASKING_MAX_GLOSSARY_ENTRIES,
    )) {
      if (!item || typeof item !== "object") continue;
      const g = item as Record<string, unknown>;
      const term = typeof g.term === "string" ? g.term.trim() : "";
      if (
        term.length < 2 ||
        term.length > 120 ||
        term.includes(MASKING_PLACEHOLDER_OPEN)
      ) {
        continue;
      }
      const action = isGlossaryAction(g.action) ? g.action : "mask";
      const entry: MaskingGlossaryEntry = { term, action };
      if (
        typeof g.replacementPrefix === "string" &&
        g.replacementPrefix.trim().length > 0
      ) {
        entry.replacementPrefix = sanitizePlaceholderPrefix(
          g.replacementPrefix,
        );
      }
      customGlossary.push(entry);
    }
  }

  const allowlistPatterns: string[] = [];
  if (Array.isArray(obj.allowlistPatterns)) {
    for (const rawPattern of obj.allowlistPatterns.slice(
      0,
      MASKING_MAX_ALLOWLIST_PATTERNS,
    )) {
      if (
        typeof rawPattern === "string" &&
        validateAllowlistPattern(rawPattern) === null
      ) {
        allowlistPatterns.push(rawPattern.trim());
      }
    }
  }

  const maxRaw = obj.maxReplacementsPerRequest;
  const maxReplacementsPerRequest =
    typeof maxRaw === "number" &&
    Number.isInteger(maxRaw) &&
    maxRaw >= MASKING_MIN_REPLACEMENTS_PER_REQUEST &&
    maxRaw <= MASKING_MAX_REPLACEMENTS_PER_REQUEST
      ? maxRaw
      : MASKING_DEFAULT_MAX_REPLACEMENTS;

  return {
    enabled,
    mode,
    categories,
    customGlossary,
    allowlistPatterns,
    maxReplacementsPerRequest,
  };
}
