import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { isModelAllowed, type AiProviderEntry } from "../../ai/ai-providers";
import { parseProviderModelVariant } from "../../ai/provider-ref";
import type { LlmGatewayAliasMap } from "../../llm-gateway/llm-gateway-alias";
import type { GatewayCapability } from "../../llm-gateway/llm-gateway-routing.service";
import {
  SESSION_MODEL_ALIAS_KEYS,
  type SessionModelAlias,
} from "./entities/agent-session-model-preference.entity";
import type {
  ModelCapabilitiesDto,
  ModelTier,
} from "./dto/session-model-preference.dto";

/**
 * 企业级模型选择器约束策略在 `system_configs` 中的配置键。
 * 未配置或配置为空对象时，自动回落到全部已启用且未禁用的注册表模型。
 */
export const MODEL_SELECTOR_POLICY_CONFIG_KEY = "agent.modelSelector.policy";

/** `last_fallback_reason` 列最大长度（与迁移 1790000000391 一致）。 */
export const MAX_FALLBACK_REASON_LENGTH = 200;

/** 单个范围层（全局或按员工覆盖）的模型选择约束。 */
export interface ModelSelectorScopeRule {
  allowedAliases?: SessionModelAlias[];
  allowedProviders?: string[];
  allowedModels?: string[];
  deniedModels?: string[];
  defaultAlias?: SessionModelAlias;
}

/** 企业级受控模型选择器策略（存 `system_configs` JSON）。 */
export interface ModelSelectorPolicy extends ModelSelectorScopeRule {
  employeeOverrides?: Record<string, ModelSelectorScopeRule>;
}

/** 与 `AiService.listProviderViews()` 返回项对齐的只读投影（永不含密钥值）。 */
export interface SafeProviderView extends AiProviderEntry {
  hasApiKey: boolean;
  legacy: boolean;
  deniedForUse: boolean;
}

/** 扩展能力元数据（兼容网关 `GatewayCapability` 及可选 `toolsSupported` 位）。 */
export interface ExtendedGatewayCapability extends GatewayCapability {
  toolsSupported?: boolean;
}

/** 三个标准档位的展示元信息。 */
export const ALIAS_TIER_DESCRIPTORS: Readonly<
  Record<
    SessionModelAlias,
    { label: string; description: string; tier: ModelTier }
  >
> = {
  fast: {
    label: "极速经济",
    description: "低延迟、低成本，适合日常问答与简单指令",
    tier: "fast",
  },
  balanced: {
    label: "均衡通用",
    description: "速度与推理能力均衡，适合大多数通用业务协作",
    tier: "balanced",
  },
  reasoning: {
    label: "深度推理",
    description: "更强逻辑与分析能力，适合复杂代码、财务核算与多步规划",
    tier: "reasoning",
  },
};

const FAST_MODEL_RE =
  /(?:^|[-_./:])(mini|flash|haiku|lite|nano|fast|turbo|small|instant)(?:$|[-_./:\d])/i;
const REASONING_MODEL_RE =
  /(?:^|[-_./:])(o1|o3|o4|r1|qwq|reasoner|reasoning|thinking|think|pro-reason)(?:$|[-_./:\d])/i;
const VALID_ALIAS_SET = new Set<string>(SESSION_MODEL_ALIAS_KEYS);

function normalizeStringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeAliasList(raw: unknown): SessionModelAlias[] | undefined {
  const list = normalizeStringList(raw);
  if (!list) return undefined;
  return list.filter((a): a is SessionModelAlias => VALID_ALIAS_SET.has(a));
}

function normalizeScopeRule(raw: unknown): ModelSelectorScopeRule {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const allowedAliases = normalizeAliasList(obj.allowedAliases);
  const allowedProviders = normalizeStringList(obj.allowedProviders)?.map((p) =>
    p.toLowerCase(),
  );
  const allowedModels = normalizeStringList(obj.allowedModels);
  const deniedModels = normalizeStringList(obj.deniedModels);
  const defaultAlias =
    typeof obj.defaultAlias === "string" &&
    VALID_ALIAS_SET.has(obj.defaultAlias.trim())
      ? (obj.defaultAlias.trim() as SessionModelAlias)
      : undefined;

  return {
    ...(allowedAliases !== undefined ? { allowedAliases } : {}),
    ...(allowedProviders !== undefined ? { allowedProviders } : {}),
    ...(allowedModels !== undefined ? { allowedModels } : {}),
    ...(deniedModels !== undefined ? { deniedModels } : {}),
    ...(defaultAlias !== undefined ? { defaultAlias } : {}),
  };
}

/** 解析企业受控模型策略；缺键或脏 JSON 一律返回空策略（fail-open，不阻断默认清单）。 */
export function parseModelSelectorPolicy(
  raw: string | null | undefined,
): ModelSelectorPolicy {
  const text = (raw ?? "").trim();
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const obj = parsed as Record<string, unknown>;
    const base = normalizeScopeRule(obj);
    const overridesRaw = obj.employeeOverrides;
    const employeeOverrides: Record<string, ModelSelectorScopeRule> = {};
    if (
      overridesRaw &&
      typeof overridesRaw === "object" &&
      !Array.isArray(overridesRaw)
    ) {
      for (const [empId, rule] of Object.entries(
        overridesRaw as Record<string, unknown>,
      )) {
        const cleanId = empId.trim();
        if (!cleanId) continue;
        employeeOverrides[cleanId] = normalizeScopeRule(rule);
      }
    }
    return {
      ...base,
      ...(Object.keys(employeeOverrides).length > 0
        ? { employeeOverrides }
        : {}),
    };
  } catch {
    return {};
  }
}

/** 汇总当前生效的策略层（全局层 + 员工覆盖层，均须满足，保证员工配置只能收紧不能越权放宽）。 */
export function activePolicyLayers(
  policy: ModelSelectorPolicy,
  employeeId?: string | null,
): ModelSelectorScopeRule[] {
  const layers: ModelSelectorScopeRule[] = [policy];
  const cleanEmp = (employeeId ?? "").trim();
  if (cleanEmp && policy.employeeOverrides?.[cleanEmp]) {
    layers.push(policy.employeeOverrides[cleanEmp]);
  }
  return layers;
}

/** 判断策略是否施加了任何过滤约束。 */
export function isPolicyRestrictive(
  policy: ModelSelectorPolicy,
  employeeId?: string | null,
): boolean {
  return activePolicyLayers(policy, employeeId).some(
    (layer) =>
      (layer.allowedAliases !== undefined && layer.allowedAliases.length > 0) ||
      (layer.allowedProviders !== undefined &&
        layer.allowedProviders.length > 0) ||
      (layer.allowedModels !== undefined && layer.allowedModels.length > 0) ||
      (layer.deniedModels !== undefined && layer.deniedModels.length > 0),
  );
}

/** 校验某个标准别名是否被企业/员工策略允许。 */
export function isAliasAllowedByPolicy(
  alias: SessionModelAlias,
  policy: ModelSelectorPolicy,
  employeeId?: string | null,
): boolean {
  for (const layer of activePolicyLayers(policy, employeeId)) {
    if (
      layer.allowedAliases &&
      layer.allowedAliases.length > 0 &&
      !layer.allowedAliases.includes(alias)
    ) {
      return false;
    }
  }
  return true;
}

function matchesModelRule(
  ruleList: readonly string[],
  providerId: string,
  model: string,
): boolean {
  const composite = `${providerId}/${model}`;
  return ruleList.includes(composite) || ruleList.includes(model);
}

/** 校验某个 `(provider, model)` 是否被企业/员工策略允许（黑名单优先于白名单）。 */
export function isModelAllowedByPolicy(
  providerId: string,
  model: string,
  policy: ModelSelectorPolicy,
  employeeId?: string | null,
): boolean {
  const normalizedProvider = providerId.trim().toLowerCase();
  const normalizedModel = model.trim();
  for (const layer of activePolicyLayers(policy, employeeId)) {
    if (
      layer.deniedModels &&
      matchesModelRule(layer.deniedModels, normalizedProvider, normalizedModel)
    ) {
      return false;
    }
    if (
      layer.allowedProviders &&
      layer.allowedProviders.length > 0 &&
      !layer.allowedProviders.includes(normalizedProvider)
    ) {
      return false;
    }
    if (
      layer.allowedModels &&
      layer.allowedModels.length > 0 &&
      !matchesModelRule(
        layer.allowedModels,
        normalizedProvider,
        normalizedModel,
      )
    ) {
      return false;
    }
  }
  return true;
}

/** 判断一条注册表 Provider 是否具备运行条件（启用、未被出域禁止、协议地址合法、OpenAI 需已配密钥）。 */
export function isProviderUsable(entry: SafeProviderView): boolean {
  if (!entry.enabled || entry.deniedForUse) return false;
  if (!/^https?:\/\//i.test((entry.baseUrl ?? "").trim())) return false;
  if (entry.transport === "openai" && !entry.hasApiKey) return false;
  return true;
}

/** 收集某 Provider 下所有合规可选的模型名称（去重、保序、过白/黑名单与模型开关）。 */
export function collectProviderModels(
  entry: SafeProviderView,
  aliasMap: LlmGatewayAliasMap,
  capabilities: Readonly<Record<string, ExtendedGatewayCapability>>,
): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | undefined) => {
    const name = (raw ?? "").trim();
    if (!name || seen.has(name)) return;
    if (!isModelAllowed(entry, name)) return;
    seen.add(name);
    candidates.push(name);
  };

  if (entry.allowedModels && entry.allowedModels.length > 0) {
    // 管理员显式维护白名单时，按白名单顺序展开；若默认模型也在白名单内会自动去重。
    add(entry.model);
    for (const model of entry.allowedModels) add(model);
  } else {
    add(entry.model);
    if (entry.modelEnabled) {
      for (const [model, enabled] of Object.entries(entry.modelEnabled)) {
        if (enabled === true) add(model);
      }
    }
    for (const target of Object.values(aliasMap)) {
      if (target.providerId.trim().toLowerCase() === entry.id) {
        add(target.model);
      }
    }
    const prefix = `${entry.id}/`;
    for (const key of Object.keys(capabilities)) {
      if (key.startsWith(prefix)) {
        add(key.slice(prefix.length));
      }
    }
  }

  return candidates;
}

/** 查找 `providerId/model` 对应的网关能力元数据。 */
export function lookupModelCapability(
  providerId: string,
  model: string,
  capabilities: Readonly<Record<string, ExtendedGatewayCapability>>,
): ExtendedGatewayCapability | null {
  const key = `${providerId}/${model}`;
  return capabilities[key] ?? null;
}

/** 根据别名绑定与模型命名启发式推导档位标签（别名命中优先）。 */
export function inferModelTier(
  providerId: string,
  model: string,
  aliasMap: LlmGatewayAliasMap,
): ModelTier {
  for (const key of SESSION_MODEL_ALIAS_KEYS) {
    const target = aliasMap[key];
    if (
      target &&
      target.providerId.trim().toLowerCase() === providerId &&
      target.model.trim() === model
    ) {
      return key;
    }
  }
  if (REASONING_MODEL_RE.test(model)) return "reasoning";
  if (FAST_MODEL_RE.test(model)) return "fast";
  return "balanced";
}

/**
 * 构建单个模型的能力标签：
 *  - `vision`：优先采纳 `llmGateway.capabilities` 显式声明，缺省回落 `entry.supportsVideo`；
 *  - `tools`：若能力表显式 `toolsSupported === false` 则为 false，否则 OpenAI / Agent Ollama 兼容面均为 true；
 *  - `contextWindow`：取自网关能力表（未登记保持 null，不捏造数字）；
 *  - `tier`：别名映射优先，其次按模型命名分类。
 */
export function buildModelCapabilities(
  entry: SafeProviderView,
  model: string,
  aliasMap: LlmGatewayAliasMap,
  capabilities: Readonly<Record<string, ExtendedGatewayCapability>>,
): ModelCapabilitiesDto {
  const meta = lookupModelCapability(entry.id, model, capabilities);
  const vision = meta
    ? meta.visionSupported === true
    : entry.supportsVideo === true;
  const tools =
    meta?.toolsSupported !== undefined
      ? meta.toolsSupported === true
      : entry.transport === "openai" || entry.transport === "ollama";
  return {
    vision,
    tools,
    contextWindow: meta?.contextWindow ?? null,
    tier: inferModelTier(entry.id, model, aliasMap),
  };
}

/** 构造可供 `AiService.chatMultimodal({ provider })` 消费的 `provider/model` 引用。 */
export function formatProviderModelRef(
  providerId: string,
  model: string,
): string {
  const composite = `${providerId}/${model}`;
  return parseProviderModelVariant(composite) ? composite : providerId;
}

/** 将操作者归一化为审计主体标识（与 `agent_sessions.createdBy` 口径一致）。 */
export function formatPreferenceActor(
  viewer: AuthUser | null | undefined,
): string {
  if (!viewer) return "system";
  const username =
    typeof viewer.username === "string" ? viewer.username.trim() : "";
  if (username) {
    return `user:${username}`.slice(0, 64);
  }
  if (viewer.id !== undefined && viewer.id !== null) {
    return `user:${String(viewer.id)}`.slice(0, 64);
  }
  return "system";
}

/** 从会话上下文 JSON 中提取关联的数字员工 ID（若存在）。 */
export function extractSessionEmployeeId(
  contextJson: Record<string, unknown> | null | undefined,
): string | null {
  if (!contextJson || typeof contextJson !== "object") return null;
  const raw = contextJson.employeeId;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** 截断回落原因，保证永不超 `last_fallback_reason` 列长上限（200 字符）。 */
export function truncateFallbackReason(reason: string): string {
  const clean = reason.trim();
  if (clean.length <= MAX_FALLBACK_REASON_LENGTH) return clean;
  return clean.slice(0, MAX_FALLBACK_REASON_LENGTH);
}
