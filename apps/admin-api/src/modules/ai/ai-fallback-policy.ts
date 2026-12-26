/**
 * W44-5：上游模型降级策略编排纯函数层（按档位 / 成本 / 能力与预算终态）。
 *
 * 职责边界：
 *  · 策略配置模型与归一（持久化在 `system_configs` 键 `ai.fallbacks.policy.<purpose>`，零迁移）；
 *  · 纯函数编排器 `orderFallbackCandidates(candidates, policy, requirements?)`；
 *  · 网关能力元数据与路由元数据合流（不依赖模块注入，纯函数解析）；
 *  · 预算终态结构化错误 `FallbackChainExhaustedError` 与 Dry-run 终态预测。
 *
 * 本文件不触碰数据库、Redis 或网络，便于单测确定性钉住全部策略与终态边界。
 */
import type { AiPurpose } from "./ai-providers";
import type { RouteOverride } from "./ai-route";
import {
  FALLBACK_TIERS,
  normalizeCapabilities,
  normalizeFallbackPriority,
  normalizeFallbackTier,
  normalizeRelativeCost,
  type FallbackTier,
} from "./ai-fallback";

export { FALLBACK_TIERS, type FallbackTier };

/** 支持的降级编排策略。 */
export const FALLBACK_STRATEGIES = [
  "sequential",
  "same_tier_first",
  "cost_optimized",
  "capability_strict",
] as const;
export type FallbackStrategy = (typeof FALLBACK_STRATEGIES)[number];

/** 全部上游耗尽 / 预算超限时的降级姿态。 */
export const FALLBACK_EXHAUSTED_ACTIONS = [
  "error",
  "degrade_readonly_notice",
] as const;
export type FallbackOnExhausted = (typeof FALLBACK_EXHAUSTED_ACTIONS)[number];

/** 降级链终止原因（结构化错误与审计共用稳定枚举）。 */
export const FALLBACK_TERMINAL_REASONS = [
  "retry_budget_exhausted",
  "latency_budget_exhausted",
  "all_candidates_exhausted",
] as const;
export type FallbackTerminalReason = (typeof FALLBACK_TERMINAL_REASONS)[number];

/** 候选剔除原因。 */
export type FallbackSkipReason =
  "disabled" | "cooldown" | "capability_mismatch" | "unresolved";

/** 档位匹配关系（用于 same_tier_first 日志与模拟回显）。 */
export type FallbackTierMatch = "exact" | "downgrade" | "upgrade" | "unknown";

/** 切换次数上限范围：0（不切换）..10，默认 3。 */
export const MIN_MAX_RETRIES = 0;
export const MAX_MAX_RETRIES = 10;
export const DEFAULT_MAX_RETRIES = 3;

/** 单次降级链累计延迟预算范围（毫秒）：500ms..10min，默认 45000ms。 */
export const MIN_MAX_CHAIN_LATENCY_MS = 500;
export const MAX_MAX_CHAIN_LATENCY_MS = 600_000;
export const DEFAULT_MAX_CHAIN_LATENCY_MS = 45_000;

/** `onExhausted = "degrade_readonly_notice"` 时的缺省只读降级提示。 */
export const DEFAULT_READONLY_DEGRADE_NOTICE =
  "当前上游 AI 模型均不可用或已超降级预算，已切换为只读降级提示模式，请稍后重试或联系管理员检查模型通道配置。";

/** 持久化在 `system_configs` 的用途级降级编排策略。 */
export interface FallbackPolicy {
  strategy: FallbackStrategy;
  /** 整条备选链的最大切换次数上限（默认 3，上限 10；总尝试数 <= 1 + maxRetries）。 */
  maxRetries: number;
  /** 单次降级链累计等待/尝试时间预算（毫秒，默认 45000ms）。 */
  maxChainLatencyMs: number;
  /** 全部候选耗尽或超预算时的降级姿态。 */
  onExhausted: FallbackOnExhausted;
  /** 可选：显式声明主路由模型档位（供 same_tier_first 精确对齐）。 */
  primaryTier?: FallbackTier;
  /** 可选：显式声明主路由能力标签（缺省时由路由与网关能力元数据自动推断）。 */
  primaryCapabilities?: string[];
}

/** 缺省策略：完全兼容既有 sequential 行为。 */
export const DEFAULT_FALLBACK_POLICY: FallbackPolicy = {
  strategy: "sequential",
  maxRetries: DEFAULT_MAX_RETRIES,
  maxChainLatencyMs: DEFAULT_MAX_CHAIN_LATENCY_MS,
  onExhausted: "error",
};

/** 策略配置键：`ai.fallbacks.policy.<purpose>`。 */
export const fallbackPolicyConfigKey = (purpose: AiPurpose): string =>
  `ai.fallbacks.policy.${purpose}`;

function normalizeStrategy(raw: unknown): FallbackStrategy {
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if ((FALLBACK_STRATEGIES as readonly string[]).includes(v)) {
      return v as FallbackStrategy;
    }
  }
  return DEFAULT_FALLBACK_POLICY.strategy;
}

function normalizeOnExhausted(raw: unknown): FallbackOnExhausted {
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if ((FALLBACK_EXHAUSTED_ACTIONS as readonly string[]).includes(v)) {
      return v as FallbackOnExhausted;
    }
  }
  return DEFAULT_FALLBACK_POLICY.onExhausted;
}

function normalizeMaxRetries(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_MAX_RETRIES;
  }
  return Math.min(MAX_MAX_RETRIES, Math.max(MIN_MAX_RETRIES, Math.floor(raw)));
}

function normalizeMaxChainLatencyMs(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_MAX_CHAIN_LATENCY_MS;
  }
  return Math.min(
    MAX_MAX_CHAIN_LATENCY_MS,
    Math.max(MIN_MAX_CHAIN_LATENCY_MS, Math.floor(raw)),
  );
}

/** 把任意输入对象归一为合法的 `FallbackPolicy`（非法或缺失字段回落缺省值）。 */
export function normalizeFallbackPolicy(raw: unknown): FallbackPolicy {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_FALLBACK_POLICY };
  }
  const rec = raw as Record<string, unknown>;
  const primaryTier = normalizeFallbackTier(rec.primaryTier);
  const primaryCapabilities = normalizeCapabilities(rec.primaryCapabilities);
  return {
    strategy: normalizeStrategy(rec.strategy),
    maxRetries: normalizeMaxRetries(rec.maxRetries),
    maxChainLatencyMs: normalizeMaxChainLatencyMs(rec.maxChainLatencyMs),
    onExhausted: normalizeOnExhausted(rec.onExhausted),
    ...(primaryTier ? { primaryTier } : {}),
    ...(primaryCapabilities ? { primaryCapabilities } : {}),
  };
}

/** 从 `system_configs` JSON 文本解析策略；缺键或脏 JSON 安全回落缺省策略。 */
export function parseFallbackPolicyConfig(
  raw: string | null | undefined,
): FallbackPolicy {
  const text = (raw ?? "").trim();
  if (!text) return { ...DEFAULT_FALLBACK_POLICY };
  try {
    return normalizeFallbackPolicy(JSON.parse(text));
  } catch {
    return { ...DEFAULT_FALLBACK_POLICY };
  }
}

// ── 候选编排纯函数 ──────────────────────────────────────────────────────────

/** 编排器输入的单条候选描述。 */
export interface FallbackCandidateInput {
  source?: "primary" | "fallback";
  provider: string;
  model?: string;
  /** 原始配置下标（-1 = 主用，>=0 = 备选下标）。 */
  fallbackIndex?: number;
  enabled?: boolean;
  inCooldown?: boolean;
  tier?: FallbackTier;
  relativeCost?: number;
  capabilities?: readonly string[];
  priority?: number;
  override?: RouteOverride;
}

/** 本次编排的需求约束。 */
export interface FallbackRequirements {
  /** 请求所需的模型能力（如 ['vision', 'tools', 'json']）。 */
  requiredCapabilities?: readonly string[];
  /** 主路由的模型档位（缺省回落主候选自身的 tier 或 policy.primaryTier）。 */
  primaryTier?: FallbackTier;
}

/** 被剔除的候选及其归因。 */
export interface SkippedCandidate {
  source: "primary" | "fallback";
  provider: string;
  model?: string;
  fallbackIndex: number;
  reason: FallbackSkipReason;
  detail?: string;
  missingCapabilities?: string[];
}

/** 编排后的可执行候选（含顺序号、命中档位与选中原因）。 */
export interface OrderedFallbackCandidate {
  source: "primary" | "fallback";
  provider: string;
  model?: string;
  fallbackIndex: number;
  enabled: boolean;
  inCooldown: boolean;
  tier?: FallbackTier;
  relativeCost?: number;
  capabilities?: string[];
  priority?: number;
  override: RouteOverride;
  order: number;
  selectionReason: string;
  tierMatch?: FallbackTierMatch;
}

/** `orderFallbackCandidates` 编排结果。 */
export interface OrderFallbackCandidatesResult {
  strategy: FallbackStrategy;
  ordered: OrderedFallbackCandidate[];
  skipped: SkippedCandidate[];
}

const TIER_RANK: Record<FallbackTier, number> = {
  fast: 0,
  balanced: 1,
  reasoning: 2,
};

interface NormalizedCandidate {
  source: "primary" | "fallback";
  provider: string;
  model?: string;
  fallbackIndex: number;
  enabled: boolean;
  inCooldown: boolean;
  tier?: FallbackTier;
  relativeCost?: number;
  capabilities?: string[];
  priority?: number;
  override: RouteOverride;
}

function normalizeCandidateInput(
  raw: FallbackCandidateInput,
  index: number,
): NormalizedCandidate {
  const source: "primary" | "fallback" = raw.source ?? "fallback";
  const provider = (raw.provider ?? "").trim().toLowerCase();
  const model =
    typeof raw.model === "string" && raw.model.trim()
      ? raw.model.trim()
      : undefined;
  const fallbackIndex =
    typeof raw.fallbackIndex === "number"
      ? raw.fallbackIndex
      : source === "primary"
        ? -1
        : index;
  const tier = normalizeFallbackTier(raw.tier);
  const relativeCost = normalizeRelativeCost(raw.relativeCost);
  const capabilities = normalizeCapabilities(raw.capabilities);
  const priority = normalizeFallbackPriority(raw.priority);
  const override: RouteOverride = raw.override ?? {
    provider,
    ...(model ? { model } : {}),
  };

  return {
    source,
    provider,
    ...(model ? { model } : {}),
    fallbackIndex,
    enabled: raw.enabled !== false,
    inCooldown: raw.inCooldown === true,
    ...(tier ? { tier } : {}),
    ...(relativeCost !== undefined ? { relativeCost } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(priority !== undefined ? { priority } : {}),
    override,
  };
}

function findMissingCapabilities(
  candidateCaps: readonly string[] | undefined,
  requiredCaps: readonly string[],
): string[] {
  if (requiredCaps.length === 0) return [];
  const capSet = new Set(candidateCaps ?? []);
  return requiredCaps.filter((req) => !capSet.has(req));
}

function tierProximity(
  primaryTier: FallbackTier | undefined,
  candidateTier: FallbackTier | undefined,
): { group: number; distance: number; match: FallbackTierMatch } {
  if (!primaryTier) {
    return { group: 0, distance: 0, match: "unknown" };
  }
  if (!candidateTier) {
    return { group: 3, distance: 0, match: "unknown" };
  }
  if (candidateTier === primaryTier) {
    return { group: 0, distance: 0, match: "exact" };
  }
  const pRank = TIER_RANK[primaryTier];
  const cRank = TIER_RANK[candidateTier];
  if (cRank < pRank) {
    // 优先向相邻次档位平滑降级（reasoning → balanced → fast）
    return { group: 1, distance: pRank - cRank, match: "downgrade" };
  }
  // 无更低档位或次档位耗尽后再向相邻更高档位兜底
  return { group: 2, distance: cRank - pRank, match: "upgrade" };
}

function priorityValue(c: NormalizedCandidate): number {
  return c.priority ?? Number.POSITIVE_INFINITY;
}

function costValue(c: NormalizedCandidate): number {
  return c.relativeCost ?? Number.POSITIVE_INFINITY;
}

/**
 * 纯函数策略编排器：依据策略、健康/冷却状态与能力需求规划候选尝试顺序。
 *
 * 策略语义：
 *  - `sequential`        完全兼容既有 `planCandidates` 顺序（主用健康优先 → 启用健康备选按配置序 → 冷却主用末尾兜底）；
 *  - `same_tier_first`   优先尝试与主路由同 `tier` 的健康候选，再平滑降级到次档位；同档内按 priority / 配置序决胜；
 *  - `cost_optimized`    满足能力要求的健康备选按 `relativeCost` 升序排列（缺省成本排在已标价候选之后）；
 *  - `capability_strict` 严格过滤缺失任一 `requiredCapabilities` 的候选并记录 `capability_mismatch`。
 */
export function orderFallbackCandidates(
  candidates: readonly FallbackCandidateInput[],
  policyInput: Partial<FallbackPolicy> | FallbackPolicy,
  requirements?: FallbackRequirements,
): OrderFallbackCandidatesResult {
  const policy = normalizeFallbackPolicy(policyInput);
  const normalized = candidates.map((c, idx) =>
    normalizeCandidateInput(c, idx),
  );
  const requiredCaps =
    normalizeCapabilities(requirements?.requiredCapabilities) ?? [];

  const primaryCandidate = normalized.find((c) => c.source === "primary");
  const primaryTier =
    normalizeFallbackTier(requirements?.primaryTier) ??
    primaryCandidate?.tier ??
    policy.primaryTier;

  const enforceCapabilityFilter =
    requiredCaps.length > 0 &&
    (policy.strategy === "capability_strict" ||
      policy.strategy === "cost_optimized");

  const skipped: SkippedCandidate[] = [];
  const healthyPrimary: NormalizedCandidate[] = [];
  const cooledPrimary: NormalizedCandidate[] = [];
  const healthyFallbacks: NormalizedCandidate[] = [];

  for (const c of normalized) {
    if (!c.enabled) {
      skipped.push({
        source: c.source,
        provider: c.provider,
        ...(c.model ? { model: c.model } : {}),
        fallbackIndex: c.fallbackIndex,
        reason: "disabled",
        detail: "备选条目已禁用",
      });
      continue;
    }

    if (enforceCapabilityFilter) {
      const missing = findMissingCapabilities(c.capabilities, requiredCaps);
      if (missing.length > 0) {
        skipped.push({
          source: c.source,
          provider: c.provider,
          ...(c.model ? { model: c.model } : {}),
          fallbackIndex: c.fallbackIndex,
          reason: "capability_mismatch",
          detail: `缺少所需能力：${missing.join(", ")}`,
          missingCapabilities: missing,
        });
        continue;
      }
    }

    if (c.inCooldown) {
      if (c.source === "primary") {
        cooledPrimary.push(c);
      } else {
        skipped.push({
          source: c.source,
          provider: c.provider,
          ...(c.model ? { model: c.model } : {}),
          fallbackIndex: c.fallbackIndex,
          reason: "cooldown",
          detail: "provider 处于冷却或不可用状态",
        });
      }
      continue;
    }

    if (c.source === "primary") {
      healthyPrimary.push(c);
    } else {
      healthyFallbacks.push(c);
    }
  }

  // 对健康备选按策略排序
  const sortedFallbacks = [...healthyFallbacks];
  if (policy.strategy === "same_tier_first") {
    sortedFallbacks.sort((a, b) => {
      const pa = tierProximity(primaryTier, a.tier);
      const pb = tierProximity(primaryTier, b.tier);
      if (pa.group !== pb.group) return pa.group - pb.group;
      if (pa.distance !== pb.distance) return pa.distance - pb.distance;
      const prioDiff = priorityValue(a) - priorityValue(b);
      if (prioDiff !== 0) return prioDiff;
      return a.fallbackIndex - b.fallbackIndex;
    });
  } else if (policy.strategy === "cost_optimized") {
    sortedFallbacks.sort((a, b) => {
      const costDiff = costValue(a) - costValue(b);
      if (costDiff !== 0) return costDiff;
      const prioDiff = priorityValue(a) - priorityValue(b);
      if (prioDiff !== 0) return prioDiff;
      return a.fallbackIndex - b.fallbackIndex;
    });
  } else if (policy.strategy === "capability_strict") {
    sortedFallbacks.sort((a, b) => {
      const prioDiff = priorityValue(a) - priorityValue(b);
      if (prioDiff !== 0) return prioDiff;
      return a.fallbackIndex - b.fallbackIndex;
    });
  }
  // sequential 严格保持原配置顺序，不重排。

  const ordered: OrderedFallbackCandidate[] = [];
  const pushOrdered = (
    c: NormalizedCandidate,
    selectionReason: string,
    tierMatch?: FallbackTierMatch,
  ) => {
    ordered.push({
      ...c,
      order: ordered.length,
      selectionReason,
      ...(tierMatch ? { tierMatch } : {}),
    });
  };

  for (const p of healthyPrimary) {
    const tm =
      policy.strategy === "same_tier_first"
        ? tierProximity(primaryTier, p.tier ?? primaryTier).match
        : undefined;
    pushOrdered(p, "primary", tm);
  }

  for (const fb of sortedFallbacks) {
    if (policy.strategy === "same_tier_first") {
      const prox = tierProximity(primaryTier, fb.tier);
      const reason =
        prox.match === "exact"
          ? `same_tier_match:${fb.tier}`
          : prox.match === "downgrade"
            ? `tier_downgrade:${fb.tier}`
            : prox.match === "upgrade"
              ? `tier_upgrade:${fb.tier}`
              : "tier_unknown";
      pushOrdered(fb, reason, prox.match);
    } else if (policy.strategy === "cost_optimized") {
      const reason =
        fb.relativeCost !== undefined
          ? `cost_rank:${fb.relativeCost}`
          : "cost_unpriced";
      pushOrdered(fb, reason);
    } else if (policy.strategy === "capability_strict") {
      pushOrdered(
        fb,
        requiredCaps.length > 0
          ? `capability_matched:${requiredCaps.join("+")}`
          : "capability_strict_order",
      );
    } else {
      pushOrdered(fb, `sequential:${fb.fallbackIndex}`);
    }
  }

  for (const p of cooledPrimary) {
    const tm =
      policy.strategy === "same_tier_first"
        ? tierProximity(primaryTier, p.tier ?? primaryTier).match
        : undefined;
    pushOrdered(p, "primary_cooldown_last_resort", tm);
  }

  return {
    strategy: policy.strategy,
    ordered,
    skipped,
  };
}

// ── 网关 / 路由能力元数据合流 ───────────────────────────────────────────────

/** 与 `llmGateway.capabilities` 同构的单条模型能力元数据。 */
export interface GatewayCapabilityMeta {
  contextWindow: number | null;
  visionSupported: boolean;
}

/** 网关能力元数据配置键（与 `LlmGatewayRoutingService.CONFIG_KEY_CAPABILITIES` 对齐）。 */
export const LLM_GATEWAY_CAPABILITIES_CONFIG_KEY = "llmGateway.capabilities";

/** 解析 `llmGateway.capabilities` JSON；缺键或脏数据返回空表（fail-open）。 */
export function parseGatewayCapabilitiesJson(
  raw: string | null | undefined,
): Record<string, GatewayCapabilityMeta> {
  const text = (raw ?? "").trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

  const out: Record<string, GatewayCapabilityMeta> = {};
  for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
    const cleanKey = key.trim();
    if (!cleanKey || !val || typeof val !== "object" || Array.isArray(val)) {
      continue;
    }
    const entry = val as Record<string, unknown>;
    const contextWindow =
      typeof entry.contextWindow === "number" &&
      Number.isFinite(entry.contextWindow) &&
      entry.contextWindow > 0
        ? Math.floor(entry.contextWindow)
        : null;
    out[cleanKey] = {
      contextWindow,
      visionSupported: entry.visionSupported === true,
    };
  }
  return out;
}

/**
 * 合并单条候选的生效能力集合：
 *  1. 若条目/策略已显式声明 `explicitCapabilities`，以显式声明为准；
 *  2. 否则依据 `llmGateway.capabilities`（`${provider}/${model}` → `${model}`）与
 *     路由/注册表元数据（`supportsVideo` / `transport`）自动推导，避免重复手填。
 */
export function resolveCandidateCapabilities(opts: {
  provider: string;
  model?: string;
  explicitCapabilities?: readonly string[];
  transport?: "openai" | "ollama";
  supportsVideo?: boolean;
  gatewayCapabilities?: Readonly<Record<string, GatewayCapabilityMeta>>;
}): string[] {
  const explicit = normalizeCapabilities(opts.explicitCapabilities);
  if (explicit) return explicit;

  const caps = new Set<string>();
  if (opts.transport === "openai") {
    caps.add("tools");
    caps.add("json");
  }
  if (opts.supportsVideo === true) {
    caps.add("video");
    caps.add("vision");
  }

  const gw = opts.gatewayCapabilities;
  if (gw && opts.model) {
    const scoped = gw[`${opts.provider}/${opts.model}`] ?? gw[opts.model];
    if (scoped?.visionSupported === true) {
      caps.add("vision");
    }
  }

  return [...caps];
}

// ── 结构化预算终态错误 ──────────────────────────────────────────────────────

/** 单次候选尝试的可审计轨迹（不含密钥与请求正文）。 */
export interface FallbackAttemptTrace {
  source: "primary" | "fallback";
  provider: string;
  model: string;
  tier?: FallbackTier;
  tierMatch?: FallbackTierMatch;
  selectionReason: string;
  errorKind: string;
  durationMs: number;
}

export interface FallbackChainExhaustedDetails {
  reason: FallbackTerminalReason;
  purpose: AiPurpose;
  strategy: FallbackStrategy;
  onExhausted: FallbackOnExhausted;
  retriesUsed: number;
  maxRetries: number;
  elapsedMs: number;
  maxChainLatencyMs: number;
  attempts: readonly FallbackAttemptTrace[];
  skipped: readonly SkippedCandidate[];
  lastError: unknown;
}

function buildExhaustedMessage(d: FallbackChainExhaustedDetails): string {
  const base =
    d.reason === "retry_budget_exhausted"
      ? `AI 降级链(${d.purpose})触发切换次数上限（已切换 ${d.retriesUsed}/${d.maxRetries} 次）`
      : d.reason === "latency_budget_exhausted"
        ? `AI 降级链(${d.purpose})触发延迟时间预算上限（累计 ${d.elapsedMs}ms >= ${d.maxChainLatencyMs}ms）`
        : `AI 降级链(${d.purpose})全部候选均不可用（已尝试 ${d.attempts.length} 个，剔除 ${d.skipped.length} 个）`;
  return d.onExhausted === "degrade_readonly_notice"
    ? `${base}；已进入只读降级提示姿态`
    : base;
}

/**
 * 降级链预算超限或全部候选耗尽时的结构化终态错误。
 *
 * 兼容约束：若底层 `lastError` 携带 `response` / `status` / `statusCode`
 * （如上游 axios 503 响应），会透传到本异常实例上，保证存量调用方与测试的
 * 状态码判定逻辑 100% 向后兼容。
 */
export class FallbackChainExhaustedError extends Error {
  readonly code = "AI_FALLBACK_CHAIN_EXHAUSTED";
  readonly reason: FallbackTerminalReason;
  readonly purpose: AiPurpose;
  readonly strategy: FallbackStrategy;
  readonly onExhausted: FallbackOnExhausted;
  readonly readonlyDegraded: boolean;
  readonly degradeNotice: string | null;
  readonly retriesUsed: number;
  readonly maxRetries: number;
  readonly elapsedMs: number;
  readonly maxChainLatencyMs: number;
  readonly attempts: readonly FallbackAttemptTrace[];
  readonly skipped: readonly SkippedCandidate[];
  readonly lastError: unknown;
  readonly status: number;
  readonly response?: unknown;

  constructor(details: FallbackChainExhaustedDetails) {
    super(buildExhaustedMessage(details));
    this.name = "FallbackChainExhaustedError";
    this.reason = details.reason;
    this.purpose = details.purpose;
    this.strategy = details.strategy;
    this.onExhausted = details.onExhausted;
    this.readonlyDegraded = details.onExhausted === "degrade_readonly_notice";
    this.degradeNotice = this.readonlyDegraded
      ? DEFAULT_READONLY_DEGRADE_NOTICE
      : null;
    this.retriesUsed = details.retriesUsed;
    this.maxRetries = details.maxRetries;
    this.elapsedMs = details.elapsedMs;
    this.maxChainLatencyMs = details.maxChainLatencyMs;
    this.attempts = details.attempts;
    this.skipped = details.skipped;
    this.lastError = details.lastError;

    // 透传上游 HTTP 状态/响应形态，确保既有 `describeErrorKind` 与状态断言兼容。
    let inheritedStatus: number | null = null;
    if (details.lastError && typeof details.lastError === "object") {
      const le = details.lastError as Record<string, unknown>;
      if (le.response !== undefined) {
        this.response = le.response;
        const respStatus = Number(
          (le.response as { status?: unknown })?.status,
        );
        if (
          Number.isFinite(respStatus) &&
          respStatus >= 100 &&
          respStatus <= 599
        ) {
          inheritedStatus = Math.floor(respStatus);
        }
      }
      if (inheritedStatus === null) {
        const directStatus = Number(le.status ?? le.statusCode);
        if (
          Number.isFinite(directStatus) &&
          directStatus >= 100 &&
          directStatus <= 599
        ) {
          inheritedStatus = Math.floor(directStatus);
        }
      }
    }
    this.status = inheritedStatus ?? 503;
  }
}

// ── Dry-run 终态预测纯函数 ──────────────────────────────────────────────────

export interface SimulatedCandidateBudget {
  order: number;
  withinRetryBudget: boolean;
  withinLatencyBudget: boolean;
}

export interface FallbackTerminalPrediction {
  hasExecutableCandidate: boolean;
  executableCount: number;
  truncatedByRetryBudget: number;
  truncatedByLatencyBudget: number;
  firstCandidateProvider: string | null;
  ifAllFailReason: FallbackTerminalReason;
  onExhausted: FallbackOnExhausted;
  degradeNotice: string | null;
  summary: string;
}

/**
 * 依据编排顺序、预算阈值与可选单次模拟耗时，计算每条候选是否落在预算内并预测终态。
 */
export function predictFallbackTerminal(
  ordered: readonly OrderedFallbackCandidate[],
  policy: FallbackPolicy,
  skippedCount: number,
  simulatedAttemptLatencyMs?: number,
): {
  budgets: SimulatedCandidateBudget[];
  prediction: FallbackTerminalPrediction;
} {
  const attemptLatency =
    typeof simulatedAttemptLatencyMs === "number" &&
    Number.isFinite(simulatedAttemptLatencyMs) &&
    simulatedAttemptLatencyMs > 0
      ? Math.floor(simulatedAttemptLatencyMs)
      : null;

  const budgets: SimulatedCandidateBudget[] = [];
  let executableCount = 0;
  let truncatedByRetryBudget = 0;
  let truncatedByLatencyBudget = 0;

  for (let i = 0; i < ordered.length; i++) {
    const withinRetryBudget = i <= policy.maxRetries;
    const withinLatencyBudget =
      attemptLatency === null
        ? true
        : i * attemptLatency < policy.maxChainLatencyMs;

    budgets.push({
      order: i,
      withinRetryBudget,
      withinLatencyBudget,
    });

    if (!withinRetryBudget) {
      truncatedByRetryBudget++;
    } else if (!withinLatencyBudget) {
      truncatedByLatencyBudget++;
    } else {
      executableCount++;
    }
  }

  let ifAllFailReason: FallbackTerminalReason = "all_candidates_exhausted";
  if (ordered.length > 0) {
    const totalLatencyExceeds =
      attemptLatency !== null &&
      executableCount * attemptLatency >= policy.maxChainLatencyMs;
    if (truncatedByLatencyBudget > 0 || totalLatencyExceeds) {
      ifAllFailReason = "latency_budget_exhausted";
    } else if (truncatedByRetryBudget > 0) {
      ifAllFailReason = "retry_budget_exhausted";
    }
  }

  const degradeNotice =
    policy.onExhausted === "degrade_readonly_notice"
      ? DEFAULT_READONLY_DEGRADE_NOTICE
      : null;
  const firstCandidateProvider =
    executableCount > 0 ? ordered[0].provider : null;

  const summary =
    executableCount === 0
      ? `策略=${policy.strategy}：无可执行候选（已剔除 ${skippedCount} 条），将直接进入终态 ${ifAllFailReason}（姿态：${policy.onExhausted}）`
      : `策略=${policy.strategy}：共 ${executableCount}/${ordered.length} 条可执行候选（首选 ${firstCandidateProvider}，已剔除 ${skippedCount} 条）；若全部失败预计终态为 ${ifAllFailReason}（姿态：${policy.onExhausted}）`;

  return {
    budgets,
    prediction: {
      hasExecutableCandidate: executableCount > 0,
      executableCount,
      truncatedByRetryBudget,
      truncatedByLatencyBudget,
      firstCandidateProvider,
      ifAllFailReason,
      onExhausted: policy.onExhausted,
      degradeNotice,
      summary,
    },
  };
}
