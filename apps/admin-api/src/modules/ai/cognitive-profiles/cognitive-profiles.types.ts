import { createHash } from "crypto";
import {
  parseProviderModelVariant,
  resolveReasoningEffort,
} from "../provider-ref";

/**
 * 认知职责 / 辅助任务模型槽位封闭集合。
 *
 * 将高价值推理槽位（规划、编码、核验、安全复核）与高频轻量辅助槽位
 * （上下文压缩、会话命名、时间线摘要）解耦，在保障核心准确率与安全底线
 * 的前提下显著降低 Token 成本。
 */
export const COGNITIVE_MODEL_SLOTS = [
  "planner",
  "executor",
  "reasoning_coding",
  "multimodal",
  "verifier",
  "compaction",
  "session_title",
  "timeline_summary",
  "auto_review",
] as const;

export type CognitiveModelSlot = (typeof COGNITIVE_MODEL_SLOTS)[number];

/** 单个槽位的路由策略封闭集合。 */
export const COGNITIVE_SLOT_STRATEGIES = [
  "primary",
  "default_auxiliary",
  "alias",
  "explicit",
] as const;

export type CognitiveSlotStrategy = (typeof COGNITIVE_SLOT_STRATEGIES)[number];

/** 全局默认辅助模型（`default_auxiliary`）的落地策略。 */
export const DEFAULT_AUXILIARY_STRATEGIES = [
  "alias",
  "explicit",
  "primary",
] as const;

export type DefaultAuxiliaryStrategy =
  (typeof DEFAULT_AUXILIARY_STRATEGIES)[number];

/** 推理强度档位（对齐 `provider-ref.ts` 的 reasoningEffort 语义）。 */
export const COGNITIVE_REASONING_EFFORTS = ["low", "medium", "high"] as const;

export type CognitiveReasoningEffort =
  (typeof COGNITIVE_REASONING_EFFORTS)[number];

/** 槽位所属功能分组（供管理面分组展示与成本治理视图使用）。 */
export const COGNITIVE_SLOT_CATEGORIES = [
  "cognitive",
  "auxiliary",
  "safety",
] as const;

export type CognitiveSlotCategory = (typeof COGNITIVE_SLOT_CATEGORIES)[number];

/** 槽位安全底线策略标识。 */
export type CognitiveSlotSafetyFloor =
  "primary_unless_explicit_downgrade" | "none";

/**
 * 受安全底线保护的槽位清单：默认跟随 `primary`，除非显式声明
 * `allowDowngrade: true`，否则拒绝降级至非 `primary` 目标。
 */
export const COGNITIVE_SAFETY_FLOOR_SLOTS: readonly CognitiveModelSlot[] = [
  "auto_review",
] as const;

/** 单个槽位的受控路由策略配置。 */
export interface CognitiveSlotPolicy {
  strategy: CognitiveSlotStrategy;
  /** 当 `strategy === "alias"` 时指向 `llmGateway.aliases` 中的别名键（如 `fast`/`balanced`/`reasoning`）。 */
  aliasKey?: string;
  /** 当 `strategy === "explicit"` 时指向注册表 Provider ID。 */
  providerId?: string;
  /** 当 `strategy === "explicit"` 时指向具体模型名（也接受 `provider:model` 或 `provider/model` 并在保存时规范化）。 */
  model?: string;
  /** 可选推理强度提示（`low` / `medium` / `high`）。 */
  reasoningEffort?: CognitiveReasoningEffort;
  /**
   * 显式降级放行位：仅对受安全底线保护的槽位（如 `auto_review`）生效；
   * 缺省或 `false` 时拒绝降级到非 `primary` 策略。
   */
  allowDowngrade?: boolean;
}

/** 组织级默认辅助模型目标（所有 `strategy: "default_auxiliary"` 槽位的共享落点）。 */
export interface DefaultAuxiliaryTarget {
  strategy: DefaultAuxiliaryStrategy;
  aliasKey?: string;
  providerId?: string;
  model?: string;
  reasoningEffort?: CognitiveReasoningEffort;
}

/** 完整 9 槽位映射表。 */
export type CognitiveSlotPolicyMap = Record<
  CognitiveModelSlot,
  CognitiveSlotPolicy
>;

/** 局部槽位覆盖表（用于增量更新或员工级覆盖）。 */
export type PartialCognitiveSlotPolicyMap = Partial<
  Record<CognitiveModelSlot, CognitiveSlotPolicy>
>;

/** 持久化在 `system_configs`（`ai.cognitiveModelProfiles`）的组织级配置结构。 */
export interface CognitiveProfilesConfig {
  version: number;
  defaultAuxiliary: DefaultAuxiliaryTarget;
  slots: CognitiveSlotPolicyMap;
}

/** 单个槽位的说明元数据（供管理面 `GET /ai/cognitive-profiles` 渲染）。 */
export interface CognitiveSlotDescriptor {
  slot: CognitiveModelSlot;
  category: CognitiveSlotCategory;
  label: string;
  description: string;
  safetyFloor: CognitiveSlotSafetyFloor;
  defaultPolicy: CognitiveSlotPolicy;
}

/** 安全默认基线视图。 */
export interface CognitiveProfilesSafetyDefaults {
  safetyFloorSlots: CognitiveModelSlot[];
  autoReviewRequiresExplicitDowngrade: boolean;
  standardAliases: string[];
  defaults: CognitiveProfilesConfig;
}

/** 网关已配置的稳定别名目标摘要（只读视图，不含任何密钥）。 */
export interface CognitiveAliasTargetView {
  providerId: string;
  model: string;
}

/** `GET / PUT /ai/cognitive-profiles` 管理面响应结构。 */
export interface CognitiveProfilesView {
  config: CognitiveProfilesConfig;
  configFingerprint: string;
  slots: CognitiveSlotDescriptor[];
  safetyDefaults: CognitiveProfilesSafetyDefaults;
  configuredAliases: Record<string, CognitiveAliasTargetView>;
}

/** 写路径审计操作者上下文。 */
export interface CognitiveProfilesActor {
  userId?: number;
  username?: string;
  ip?: string;
}

/** 组织级配置更新入参。 */
export interface UpdateCognitiveProfilesInput {
  defaultAuxiliary?: DefaultAuxiliaryTarget;
  slots?: PartialCognitiveSlotPolicyMap;
  /** 为 true 时以默认基线为底重新应用本次入参（便于一键恢复安全默认）。 */
  resetToDefaults?: boolean;
}

/** 槽位解析入参（运行时调用与 Dry-run 预览共用）。 */
export interface ResolveCognitiveSlotOptions {
  /** 当前会话/任务的主模型引用（支持 `provider:model`、`provider/model[#effort]` 或裸模型名）。 */
  primaryModelRef?: string;
  /** 员工级 / 岗位级槽位覆盖（优先级高于组织级槽位策略，仍受安全底线约束）。 */
  employeeProfileOverrides?: PartialCognitiveSlotPolicyMap;
  /** 可选未保存的默认辅助目标覆盖（仅用于 Dry-run 演练预览，不落库）。 */
  defaultAuxiliaryOverride?: DefaultAuxiliaryTarget;
}

/** 生效策略来源标识。 */
export type ResolvedCognitiveSlotSource =
  | "employee_override"
  | "org_slot_policy"
  | "default_slot_policy"
  | "safety_floor";

/** 最终落地目标形态。 */
export type ResolvedCognitiveTargetKind = "primary" | "alias" | "explicit";

/** `resolveSlot()` 与 `POST /ai/cognitive-profiles/resolve` 的完整解析结果。 */
export interface ResolvedCognitiveSlot {
  slot: CognitiveModelSlot;
  source: ResolvedCognitiveSlotSource;
  configuredStrategy: CognitiveSlotStrategy;
  effectiveStrategy: CognitiveSlotStrategy;
  resolvedTargetKind: ResolvedCognitiveTargetKind;
  providerId: string | null;
  model: string | null;
  /** 规范化 `provider:model` 引用（无 providerId 时返回裸 model，均缺失时为 null）。 */
  modelRef: string | null;
  /** 兼容 `AiService` / `provider-ref.ts` 的 `provider/model[#effort]` 引用。 */
  providerRef: string | null;
  aliasKey: string | null;
  reasoningEffort: CognitiveReasoningEffort | null;
  safetyFloorEnforced: boolean;
  allowDowngrade: boolean;
  fallbackTriggered: boolean;
  fallbackReason: string | null;
  notes: string[];
  configFingerprint: string;
}

/** 解析后的模型引用结构。 */
export interface ParsedModelRef {
  providerId: string | null;
  model: string;
  reasoningEffort?: CognitiveReasoningEffort;
}

/** Provider ID / 别名键合法字符集（与 `ai-providers.ts` 的 ID_RE 对齐）。 */
export const PROVIDER_OR_ALIAS_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** 显式模型名允许长度上界。 */
export const MAX_MODEL_NAME_LENGTH = 160;

/**
 * 默认组织级认知角色与辅助任务模型配置：
 * - 核心认知与安全槽位（`planner` / `executor` / `reasoning_coding` / `multimodal` /
 *   `verifier` / `auto_review`）默认跟随 `primary`，确保不静默降智；
 * - 高频轻量辅助槽位（`compaction` / `session_title` / `timeline_summary`）默认走
 *   `default_auxiliary` + `low` 推理强度，自动将辅助开销路由至 `fast` 别名或轻量模型；
 * - `auto_review` 显式锁定 `allowDowngrade: false` 安全底线。
 */
export const DEFAULT_COGNITIVE_PROFILES_CONFIG: CognitiveProfilesConfig = {
  version: 1,
  defaultAuxiliary: {
    strategy: "alias",
    aliasKey: "fast",
    reasoningEffort: "low",
  },
  slots: {
    planner: {
      strategy: "primary",
      reasoningEffort: "high",
    },
    executor: {
      strategy: "primary",
      reasoningEffort: "medium",
    },
    reasoning_coding: {
      strategy: "primary",
      reasoningEffort: "high",
    },
    multimodal: {
      strategy: "primary",
    },
    verifier: {
      strategy: "primary",
      reasoningEffort: "medium",
    },
    compaction: {
      strategy: "default_auxiliary",
      reasoningEffort: "low",
    },
    session_title: {
      strategy: "default_auxiliary",
      reasoningEffort: "low",
    },
    timeline_summary: {
      strategy: "default_auxiliary",
      reasoningEffort: "low",
    },
    auto_review: {
      strategy: "primary",
      reasoningEffort: "high",
      allowDowngrade: false,
    },
  },
};

/** 全部 9 个槽位的静态说明与安全基线元数据。 */
export const COGNITIVE_SLOT_DESCRIPTORS: readonly CognitiveSlotDescriptor[] = [
  {
    slot: "planner",
    category: "cognitive",
    label: "规划推理（Planner）",
    description:
      "负责复杂任务拆解、步骤编排与计划制定，默认使用主模型高推理强度以保障路径质量。",
    safetyFloor: "none",
    defaultPolicy: { ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots.planner },
  },
  {
    slot: "executor",
    category: "cognitive",
    label: "工具执行（Executor）",
    description:
      "负责日常工具调用、状态推进与多轮交互执行，默认跟随主模型中等推理强度。",
    safetyFloor: "none",
    defaultPolicy: { ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots.executor },
  },
  {
    slot: "reasoning_coding",
    category: "cognitive",
    label: "深度编程推理（Reasoning / Coding）",
    description:
      "负责代码生成、缺陷根因分析与架构重构等高密度逻辑场景，默认跟随主模型高推理强度。",
    safetyFloor: "none",
    defaultPolicy: {
      ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots.reasoning_coding,
    },
  },
  {
    slot: "multimodal",
    category: "cognitive",
    label: "多模态理解（Multimodal）",
    description:
      "负责图像、截图与视频等多模态输入解析，默认跟随主模型或显式指定具备视觉能力的模型。",
    safetyFloor: "none",
    defaultPolicy: { ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots.multimodal },
  },
  {
    slot: "verifier",
    category: "cognitive",
    label: "结果核验（Verifier）",
    description:
      "负责交付结果验收、测试断言核查与客观质量评估，默认使用主模型避免误放行。",
    safetyFloor: "none",
    defaultPolicy: { ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots.verifier },
  },
  {
    slot: "compaction",
    category: "auxiliary",
    label: "上下文压缩（Compaction）",
    description:
      "负责长对话历史提炼与上下文窗口压缩，默认走辅助轻量模型 + low 强度以大幅降低成本。",
    safetyFloor: "none",
    defaultPolicy: { ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots.compaction },
  },
  {
    slot: "session_title",
    category: "auxiliary",
    label: "会话命名（Session Title）",
    description:
      "负责自动生成简短会话标题，属于低风险高频辅助任务，默认走辅助轻量模型 + low 强度。",
    safetyFloor: "none",
    defaultPolicy: { ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots.session_title },
  },
  {
    slot: "timeline_summary",
    category: "auxiliary",
    label: "时间线摘要（Timeline Summary）",
    description:
      "负责执行轨迹、运维简报与历史事件摘要，默认走辅助轻量模型 + low 强度以节省预算。",
    safetyFloor: "none",
    defaultPolicy: {
      ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots.timeline_summary,
    },
  },
  {
    slot: "auto_review",
    category: "safety",
    label: "安全自动复核（Auto Review）",
    description:
      "负责高风险动作、权限边界与代码安全自动复核。内置防降级安全底线：默认锁定主模型，除非显式设置 allowDowngrade=true 否则拒绝降级。",
    safetyFloor: "primary_unless_explicit_downgrade",
    defaultPolicy: { ...DEFAULT_COGNITIVE_PROFILES_CONFIG.slots.auto_review },
  },
];

const SLOT_SET = new Set<string>(COGNITIVE_MODEL_SLOTS);
const STRATEGY_SET = new Set<string>(COGNITIVE_SLOT_STRATEGIES);
const DEFAULT_AUX_STRATEGY_SET = new Set<string>(DEFAULT_AUXILIARY_STRATEGIES);
const EFFORT_SET = new Set<string>(COGNITIVE_REASONING_EFFORTS);
const SAFETY_FLOOR_SET = new Set<string>(COGNITIVE_SAFETY_FLOOR_SLOTS);

export function isCognitiveModelSlot(val: unknown): val is CognitiveModelSlot {
  return typeof val === "string" && SLOT_SET.has(val);
}

export function isCognitiveSlotStrategy(
  val: unknown,
): val is CognitiveSlotStrategy {
  return typeof val === "string" && STRATEGY_SET.has(val);
}

export function isDefaultAuxiliaryStrategy(
  val: unknown,
): val is DefaultAuxiliaryStrategy {
  return typeof val === "string" && DEFAULT_AUX_STRATEGY_SET.has(val);
}

export function isCognitiveReasoningEffort(
  val: unknown,
): val is CognitiveReasoningEffort {
  return typeof val === "string" && EFFORT_SET.has(val);
}

export function isSafetyFlooredSlot(slot: CognitiveModelSlot): boolean {
  return SAFETY_FLOOR_SET.has(slot);
}

/**
 * 解析模型引用字符串。
 *
 * 支持三种企业常用形态：
 * 1. `provider/model[#variant]`（对齐 `provider-ref.ts`，例如 `ollama/llama3:8b#low`）；
 * 2. `provider:model[#variant]`（例如 `openai:gpt-5`、`anthropic:claude-sonnet-4-5#high`）；
 * 3. 裸模型名（例如 `gpt-5`，仅用于 `primaryModelRef` 回显，此时 `providerId` 为 null）。
 */
export function parseModelRef(raw: unknown): ParsedModelRef | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_MODEL_NAME_LENGTH + 80) return null;
  if (/[\r\n\t\0]/.test(trimmed)) return null;

  // 形态 1：`provider/model[#variant]`（优先识别，完整兼容含冒号的模型名如 `ollama/llama3:8b`）
  if (trimmed.includes("/")) {
    const slashParsed = parseProviderModelVariant(trimmed);
    if (!slashParsed) return null;
    const effort = resolveReasoningEffort(slashParsed.variant) ?? undefined;
    return {
      providerId: slashParsed.provider,
      model: slashParsed.model,
      ...(effort ? { reasoningEffort: effort } : {}),
    };
  }

  // 提取尾部 `#effort` 变体（若存在）
  let base = trimmed;
  let reasoningEffort: CognitiveReasoningEffort | undefined;
  const hashIdx = trimmed.lastIndexOf("#");
  if (hashIdx > 0) {
    const candidateVariant = trimmed.slice(hashIdx + 1);
    const parsedEffort = resolveReasoningEffort(candidateVariant);
    if (parsedEffort) {
      reasoningEffort = parsedEffort;
      base = trimmed.slice(0, hashIdx);
    }
  }

  // 形态 2：`provider:model`
  const colonIdx = base.indexOf(":");
  if (colonIdx > 0) {
    const providerId = base.slice(0, colonIdx).trim().toLowerCase();
    const model = base.slice(colonIdx + 1).trim();
    if (
      PROVIDER_OR_ALIAS_ID_RE.test(providerId) &&
      model.length > 0 &&
      model.length <= MAX_MODEL_NAME_LENGTH
    ) {
      return {
        providerId,
        model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
      };
    }
    return null;
  }

  // 形态 3：裸模型名（不得含空白）
  if (/\s/.test(base) || base.length > MAX_MODEL_NAME_LENGTH) return null;
  return {
    providerId: null,
    model: base,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

/** 格式化为标准 `provider:model` 引用。 */
export function formatModelRef(
  providerId: string | null,
  model: string | null,
): string | null {
  if (!model) return null;
  return providerId ? `${providerId}:${model}` : model;
}

/** 格式化为兼容 `AiService` / `provider-ref.ts` 的 `provider/model[#effort]` 引用。 */
export function formatProviderRef(
  providerId: string | null,
  model: string | null,
  reasoningEffort?: CognitiveReasoningEffort | null,
): string | null {
  if (!providerId || !model) return null;
  return reasoningEffort
    ? `${providerId}/${model}#${reasoningEffort}`
    : `${providerId}/${model}`;
}

/** 深拷贝配置对象，防止调用方误改内存缓存。 */
export function cloneCognitiveProfilesConfig(
  config: CognitiveProfilesConfig,
): CognitiveProfilesConfig {
  const slots = {} as CognitiveSlotPolicyMap;
  for (const slot of COGNITIVE_MODEL_SLOTS) {
    slots[slot] = { ...config.slots[slot] };
  }
  return {
    version: config.version,
    defaultAuxiliary: { ...config.defaultAuxiliary },
    slots,
  };
}

/** 计算配置规范化 SHA-256 指纹（16 位十六进制），用于缓存一致性验证与审计比对。 */
export function computeCognitiveProfilesFingerprint(
  config: CognitiveProfilesConfig,
): string {
  const canonicalSlots: Record<string, CognitiveSlotPolicy> = {};
  for (const slot of COGNITIVE_MODEL_SLOTS) {
    const p = config.slots[slot];
    canonicalSlots[slot] = {
      strategy: p.strategy,
      ...(p.aliasKey !== undefined ? { aliasKey: p.aliasKey } : {}),
      ...(p.providerId !== undefined ? { providerId: p.providerId } : {}),
      ...(p.model !== undefined ? { model: p.model } : {}),
      ...(p.reasoningEffort !== undefined
        ? { reasoningEffort: p.reasoningEffort }
        : {}),
      ...(p.allowDowngrade !== undefined
        ? { allowDowngrade: p.allowDowngrade }
        : {}),
    };
  }
  const canonical = {
    version: config.version,
    defaultAuxiliary: {
      strategy: config.defaultAuxiliary.strategy,
      ...(config.defaultAuxiliary.aliasKey !== undefined
        ? { aliasKey: config.defaultAuxiliary.aliasKey }
        : {}),
      ...(config.defaultAuxiliary.providerId !== undefined
        ? { providerId: config.defaultAuxiliary.providerId }
        : {}),
      ...(config.defaultAuxiliary.model !== undefined
        ? { model: config.defaultAuxiliary.model }
        : {}),
      ...(config.defaultAuxiliary.reasoningEffort !== undefined
        ? { reasoningEffort: config.defaultAuxiliary.reasoningEffort }
        : {}),
    },
    slots: canonicalSlots,
  };
  return createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex")
    .slice(0, 16);
}
