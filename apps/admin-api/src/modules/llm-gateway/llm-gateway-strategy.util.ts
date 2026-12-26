import { estimateInputTokens } from "../ai/ai-quota.util";
import type { MultimodalMessage } from "../ai/ai.service";
import { LlmGatewayError } from "./llm-gateway.errors";
import type { GatewayCapability } from "./llm-gateway-routing.service";
import {
  pickRoutingVariant,
  ROUTING_VARIANT_BUCKETS,
  stableRoutingHash,
  type LlmGatewayRoutingReason,
} from "./llm-gateway-routing-variants";

/**
 * W46-2（E2）：LLM 网关智能路由策略纯决策层（零 Nest / DB 依赖，可独立单测）。
 *
 * 支持四种选路策略（按 alias 落 `system_configs` 键 `llmGateway.routingStrategies`）：
 * - `weighted`（默认，100% 兼容 W17-4 稳定哈希加权桶）；
 * - `cheapest`：通过能力筛选的候选中，按每 1k Token 综合单价最低优先（缺价排后不按 0 元计）；
 * - `fastest`：通过能力筛选的候选中，按近期健康与延迟综合指标最优优先（高错误率/不可用降级）；
 * - `context_fit`：按估算需求上下文 `required` 选满足 `contextWindow >= required` 的最小窗口模型。
 */
export const LLM_GATEWAY_ROUTING_STRATEGIES = [
  "weighted",
  "cheapest",
  "fastest",
  "context_fit",
] as const;

export type LlmGatewayRoutingStrategy =
  (typeof LLM_GATEWAY_ROUTING_STRATEGIES)[number];

/** 默认选路策略（向后兼容）。 */
export const DEFAULT_ROUTING_STRATEGY: LlmGatewayRoutingStrategy = "weighted";

/** `system_configs` 存储键：alias -> strategy 映射。 */
export const CONFIG_KEY_ROUTING_STRATEGIES = "llmGateway.routingStrategies";

/** 路由策略保存的审计 action。 */
export const LLM_GATEWAY_ROUTING_STRATEGIES_UPSERT_AUDIT_ACTION =
  "llm_gateway.routing_strategies_upsert";

/** 请求特征画像（供智能选路与 Dry-Run 共用）。 */
export interface StrategyRequestProfile {
  estimatedPromptTokens?: number | null;
  maxTokens?: number | null;
  hasVision?: boolean;
  hasTools?: boolean;
}

/** 候选模型的单价摘要。 */
export interface CandidatePriceEntry {
  provider: string;
  model: string;
  inputMicroUsdPer1k: number;
  outputMicroUsdPer1k: number;
  effectiveFrom: string;
}

/** 候选模型的近期健康与延迟摘要（来自最近 24h 台账 + 注册表可用性）。 */
export interface CandidateLatencyMetric {
  calls: number;
  errors: number;
  errorRate: number;
  avgLatencyMs: number;
  providerAvailable: boolean;
}

/** 参与策略决策的单个已解析变体候选。 */
export interface ResolvedStrategyCandidate {
  /** 变体表里配置的原始 model 字段（用于 `routingVariant` 留痕）。 */
  rawVariantModel: string;
  providerId: string | null;
  model: string;
  target: string;
  weight: number;
  enabled: boolean;
  capability: GatewayCapability | null;
  price: CandidatePriceEntry | null;
  latency: CandidateLatencyMetric | null;
}

/** 单个候选在评估过程中的轨迹记录。 */
export interface StrategyCandidateEvaluation {
  target: string;
  kept: boolean;
  reason: string;
}

/** 策略选路结果。 */
export interface StrategySelectionResult {
  selected: ResolvedStrategyCandidate | null;
  reason: LlmGatewayRoutingReason;
  candidatesEvaluated: StrategyCandidateEvaluation[];
  summary: string;
}

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** 规范化目标展示名：`providerId/model` 或裸 `model`。 */
export function formatCanonicalTarget(
  providerId: string | null | undefined,
  model: string,
): string {
  const cleanModel = (model ?? "").trim();
  const cleanProvider = (providerId ?? "").trim();
  return cleanProvider ? `${cleanProvider}/${cleanModel}` : cleanModel;
}

/** 计算安全非负整数 token 数。 */
export function safeTokenCount(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

/**
 * 计算上下文窗口需求下界：
 * - 提供了显式正数 `maxTokens` 时 = `estimatedPromptTokens + maxTokens`；
 * - 未提供 `maxTokens` 时 = `estimatedPromptTokens`（与 `assessTarget` 同口径）。
 */
export function computeRequiredContextTokens(
  estimatedPromptTokens?: number | null,
  maxTokens?: number | null,
): number {
  return safeTokenCount(estimatedPromptTokens) + safeTokenCount(maxTokens);
}

/** 每 1k Token 综合单价（输入/输出 1:1 均值，微美元）。 */
export function computeCompositeMicroUsdPer1k(
  inputMicroUsdPer1k: number,
  outputMicroUsdPer1k: number,
): number {
  const input = Math.max(0, Number(inputMicroUsdPer1k) || 0);
  const output = Math.max(0, Number(outputMicroUsdPer1k) || 0);
  return (input + output) / 2;
}

/** 从消息体提取视觉与输入 token 特征（纯函数，无服务依赖）。 */
export function extractMessageFeatures(
  messages: readonly MultimodalMessage[],
): { hasVision: boolean; estimatedPromptTokens: number } {
  let hasVision = false;
  for (const msg of messages) {
    if (typeof msg.content !== "string" && Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part.type === "image_url" || part.type === "video_url") {
          hasVision = true;
        }
      }
    }
  }
  return {
    hasVision,
    estimatedPromptTokens: estimateInputTokens([...messages]),
  };
}

/** 读取目标能力元数据：优先 `providerId/model`，退回裸 `model`。 */
export function lookupCapabilityEntry(
  providerId: string | null,
  model: string,
  caps: Record<string, GatewayCapability>,
): GatewayCapability | null {
  if (providerId) {
    const scoped = caps[`${providerId}/${model}`];
    if (scoped) return scoped;
  }
  return caps[model] ?? null;
}

/** 查找目标单价：优先精确 `(provider, model)`，退回同 `model` 最新生效版本。 */
export function lookupPriceEntry(
  providerId: string | null,
  model: string,
  prices: readonly CandidatePriceEntry[],
): CandidatePriceEntry | null {
  if (providerId) {
    const exact = prices.find(
      (p) => p.provider === providerId && p.model === model,
    );
    if (exact) return exact;
  }
  let best: CandidatePriceEntry | null = null;
  for (const p of prices) {
    if (p.model !== model) continue;
    if (!best || p.effectiveFrom > best.effectiveFrom) {
      best = p;
    }
  }
  return best;
}

/** 评估单个目标是否满足本次请求的能力需求（未登记能力元数据按保守放行）。 */
export function assessCandidateCapability(
  capability: GatewayCapability | null,
  profile: StrategyRequestProfile,
): { eligible: boolean; reason: string | null } {
  if (!capability) return { eligible: true, reason: null };

  if (profile.hasVision === true && capability.visionSupported === false) {
    return { eligible: false, reason: "vision-unsupported" };
  }
  const required = computeRequiredContextTokens(
    profile.estimatedPromptTokens,
    profile.maxTokens,
  );
  if (
    capability.contextWindow != null &&
    required > 0 &&
    required > capability.contextWindow
  ) {
    return {
      eligible: false,
      reason: `context-window-exceeded (${capability.contextWindow} < ${required})`,
    };
  }
  return { eligible: true, reason: null };
}

/** 校验并归一化管理面写入的 `routingStrategies` 映射表。 */
export function normalizeRoutingStrategies(
  input: unknown,
  allowedAliases: ReadonlySet<string>,
): Record<string, LlmGatewayRoutingStrategy> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
      detail: "strategies 必须是对象映射",
    });
  }
  const allowedStrategies = new Set<string>(LLM_GATEWAY_ROUTING_STRATEGIES);
  const out: Record<string, LlmGatewayRoutingStrategy> = {};
  for (const [rawAlias, rawStrategy] of Object.entries(
    input as Record<string, unknown>,
  )) {
    const alias = rawAlias.trim();
    if (
      !alias ||
      alias.length > 128 ||
      RESERVED_KEYS.has(alias) ||
      !allowedAliases.has(alias)
    ) {
      throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
        detail: `未知或非法别名「${rawAlias}」`,
      });
    }
    if (
      typeof rawStrategy !== "string" ||
      !allowedStrategies.has(rawStrategy)
    ) {
      throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
        detail: `别名「${alias}」的策略「${String(rawStrategy)}」无效，允许值：${LLM_GATEWAY_ROUTING_STRATEGIES.join(" / ")}`,
      });
    }
    out[alias] = rawStrategy as LlmGatewayRoutingStrategy;
  }
  return out;
}

/** 容错解析 `system_configs` 中的路由策略表（脏数据自动忽略，fail-open）。 */
export function parseStoredRoutingStrategies(
  raw: Record<string, unknown>,
): Record<string, LlmGatewayRoutingStrategy> {
  const allowed = new Set<string>(LLM_GATEWAY_ROUTING_STRATEGIES);
  const out: Record<string, LlmGatewayRoutingStrategy> = {};
  for (const [key, value] of Object.entries(raw)) {
    const clean = key.trim();
    if (!clean || RESERVED_KEYS.has(clean)) continue;
    if (typeof value === "string" && allowed.has(value)) {
      out[clean] = value as LlmGatewayRoutingStrategy;
    }
  }
  return out;
}

/**
 * 按指定策略在候选变体中做确定性选路，并返回完整候选评估轨迹。
 *
 * - `weighted`：100% 沿用 `pickRoutingVariant`（稳定哈希桶 + 权重 > 0）；
 * - `cheapest` / `fastest` / `context_fit`：先过滤 disabled 与不满足能力条件的候选，
 *   再按对应策略目标排序取最优；无可用候选时返回 `selected = null, reason = "fallback"`。
 */
export function selectVariantByStrategy(
  strategy: LlmGatewayRoutingStrategy,
  candidates: readonly ResolvedStrategyCandidate[],
  hashKey: string,
  profile: StrategyRequestProfile,
): StrategySelectionResult {
  if (strategy === "weighted") {
    return selectWeighted(candidates, hashKey);
  }

  // 智能策略统一先过启用位 + 能力筛选
  const evaluations = new Map<string, StrategyCandidateEvaluation>();
  const eligible: ResolvedStrategyCandidate[] = [];

  for (const c of candidates) {
    if (!c.enabled) {
      evaluations.set(c.rawVariantModel, {
        target: c.target,
        kept: false,
        reason: "disabled",
      });
      continue;
    }
    const cap = assessCandidateCapability(c.capability, profile);
    if (!cap.eligible) {
      evaluations.set(c.rawVariantModel, {
        target: c.target,
        kept: false,
        reason: cap.reason ?? "capability-denied",
      });
      continue;
    }
    eligible.push(c);
  }

  if (eligible.length === 0) {
    return {
      selected: null,
      reason: "fallback",
      candidatesEvaluated: candidates.map(
        (c) =>
          evaluations.get(c.rawVariantModel) ?? {
            target: c.target,
            kept: false,
            reason: "filtered",
          },
      ),
      summary: `策略 ${strategy} 无通过筛选的变体，回落别名基线目标`,
    };
  }

  if (strategy === "cheapest") {
    return selectCheapest(candidates, eligible, evaluations);
  }
  if (strategy === "fastest") {
    return selectFastest(candidates, eligible, evaluations);
  }
  return selectContextFit(candidates, eligible, evaluations, profile);
}

function selectWeighted(
  candidates: readonly ResolvedStrategyCandidate[],
  hashKey: string,
): StrategySelectionResult {
  const decision = pickRoutingVariant(
    candidates.map((c) => ({
      model: c.rawVariantModel,
      weight: c.weight,
      enabled: c.enabled,
    })),
    hashKey,
  );
  const bucket = stableRoutingHash(hashKey) % ROUTING_VARIANT_BUCKETS;
  const selected =
    decision.variant != null
      ? (candidates.find((c) => c.rawVariantModel === decision.variant) ?? null)
      : null;

  const candidatesEvaluated: StrategyCandidateEvaluation[] = candidates.map(
    (c) => {
      if (!c.enabled) {
        return { target: c.target, kept: false, reason: "disabled" };
      }
      if (!Number.isInteger(c.weight) || c.weight <= 0) {
        return { target: c.target, kept: false, reason: "zero-weight" };
      }
      if (selected && c.rawVariantModel === selected.rawVariantModel) {
        return {
          target: c.target,
          kept: true,
          reason: `selected (weighted: weight=${c.weight}, bucket=${bucket})`,
        };
      }
      return {
        target: c.target,
        kept: true,
        reason: `eligible (weighted: weight=${c.weight})`,
      };
    },
  );

  const summary = selected
    ? `加权哈希桶 #${bucket} 选中 "${selected.target}"（reason=${decision.reason}）`
    : `加权哈希桶 #${bucket} 未命中有效变体，回落别名基线目标（reason=${decision.reason}）`;

  return {
    selected,
    reason: decision.reason,
    candidatesEvaluated,
    summary,
  };
}

function selectCheapest(
  allCandidates: readonly ResolvedStrategyCandidate[],
  eligible: readonly ResolvedStrategyCandidate[],
  evaluations: Map<string, StrategyCandidateEvaluation>,
): StrategySelectionResult {
  const scored = eligible.map((c) => ({
    candidate: c,
    composite: c.price
      ? computeCompositeMicroUsdPer1k(
          c.price.inputMicroUsdPer1k,
          c.price.outputMicroUsdPer1k,
        )
      : null,
    input: c.price ? c.price.inputMicroUsdPer1k : Number.POSITIVE_INFINITY,
  }));

  scored.sort((a, b) => {
    const aHas = a.composite !== null ? 0 : 1;
    const bHas = b.composite !== null ? 0 : 1;
    if (aHas !== bHas) return aHas - bHas;
    if (
      a.composite !== null &&
      b.composite !== null &&
      a.composite !== b.composite
    ) {
      return a.composite - b.composite;
    }
    if (a.input !== b.input) return a.input - b.input;
    if (b.candidate.weight !== a.candidate.weight) {
      return b.candidate.weight - a.candidate.weight;
    }
    return a.candidate.target.localeCompare(b.candidate.target);
  });

  const winner = scored[0];
  for (const item of scored) {
    const isWinner =
      item.candidate.rawVariantModel === winner.candidate.rawVariantModel;
    const priceTag =
      item.composite !== null
        ? `${item.composite} microUsd/1k`
        : "pricing-missing";
    evaluations.set(item.candidate.rawVariantModel, {
      target: item.candidate.target,
      kept: true,
      reason: `${isWinner ? "selected" : "eligible"} (cheapest: ${priceTag})`,
    });
  }

  const priceSummary =
    winner.composite !== null
      ? `${winner.composite} microUsd/1k`
      : "无单价数据，按权重/字典序兜底";
  return {
    selected: winner.candidate,
    reason: "cheapest",
    candidatesEvaluated: allCandidates.map((c) =>
      evaluations.get(c.rawVariantModel)!,
    ),
    summary: `成本最优策略选中 "${winner.candidate.target}"（${priceSummary}）`,
  };
}

function selectFastest(
  allCandidates: readonly ResolvedStrategyCandidate[],
  eligible: readonly ResolvedStrategyCandidate[],
  evaluations: Map<string, StrategyCandidateEvaluation>,
): StrategySelectionResult {
  const scored = eligible.map((c) => {
    const m = c.latency;
    const calls = m?.calls ?? 0;
    const errorRate = m?.errorRate ?? 0;
    const avgLatencyMs = m?.avgLatencyMs ?? 0;
    const providerAvailable = m?.providerAvailable ?? true;
    const healthy = providerAvailable && !(calls >= 3 && errorRate >= 0.5);
    const hasSamples = calls > 0 && avgLatencyMs > 0;
    // 健康惩罚：错误率越高有效延迟权重越大，避免选到“快速报错”的坏节点
    const effectiveLatencyMs = hasSamples
      ? Math.round(avgLatencyMs * (1 + errorRate * 4))
      : Number.POSITIVE_INFINITY;
    const tier = !healthy ? 2 : hasSamples ? 0 : 1;
    return {
      candidate: c,
      tier,
      healthy,
      providerAvailable,
      calls,
      errorRate,
      avgLatencyMs,
      effectiveLatencyMs,
    };
  });

  scored.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.tier === 0) {
      if (a.effectiveLatencyMs !== b.effectiveLatencyMs) {
        return a.effectiveLatencyMs - b.effectiveLatencyMs;
      }
      if (a.errorRate !== b.errorRate) return a.errorRate - b.errorRate;
    } else if (a.tier === 2) {
      const aAvail = a.providerAvailable ? 0 : 1;
      const bAvail = b.providerAvailable ? 0 : 1;
      if (aAvail !== bAvail) return aAvail - bAvail;
      if (a.errorRate !== b.errorRate) return a.errorRate - b.errorRate;
      if (a.effectiveLatencyMs !== b.effectiveLatencyMs) {
        return a.effectiveLatencyMs - b.effectiveLatencyMs;
      }
    }
    if (b.candidate.weight !== a.candidate.weight) {
      return b.candidate.weight - a.candidate.weight;
    }
    return a.candidate.target.localeCompare(b.candidate.target);
  });

  const winner = scored[0];
  for (const item of scored) {
    const isWinner =
      item.candidate.rawVariantModel === winner.candidate.rawVariantModel;
    const pct = Math.round(item.errorRate * 1000) / 10;
    const metricTag = !item.providerAvailable
      ? "provider-unavailable"
      : item.calls > 0
        ? `avg=${item.avgLatencyMs}ms, err=${pct}%, score=${item.effectiveLatencyMs}ms`
        : "no-recent-samples";
    evaluations.set(item.candidate.rawVariantModel, {
      target: item.candidate.target,
      kept: true,
      reason: `${isWinner ? "selected" : "eligible"} (fastest: ${metricTag})`,
    });
  }

  const winMetric =
    winner.calls > 0
      ? `avg=${winner.avgLatencyMs}ms, err=${Math.round(winner.errorRate * 1000) / 10}%`
      : "暂无近期延迟样本，按默认优先级兜底";
  return {
    selected: winner.candidate,
    reason: "fastest",
    candidatesEvaluated: allCandidates.map((c) =>
      evaluations.get(c.rawVariantModel)!,
    ),
    summary: `延迟与健康最优策略选中 "${winner.candidate.target}"（${winMetric}）`,
  };
}

function selectContextFit(
  allCandidates: readonly ResolvedStrategyCandidate[],
  eligible: readonly ResolvedStrategyCandidate[],
  evaluations: Map<string, StrategyCandidateEvaluation>,
  profile: StrategyRequestProfile,
): StrategySelectionResult {
  const required = computeRequiredContextTokens(
    profile.estimatedPromptTokens,
    profile.maxTokens,
  );
  const scored = eligible.map((c) => {
    const window = c.capability?.contextWindow ?? null;
    const compositePrice = c.price
      ? computeCompositeMicroUsdPer1k(
          c.price.inputMicroUsdPer1k,
          c.price.outputMicroUsdPer1k,
        )
      : Number.POSITIVE_INFINITY;
    return {
      candidate: c,
      window,
      compositePrice,
    };
  });

  scored.sort((a, b) => {
    const aKnown = a.window !== null ? 0 : 1;
    const bKnown = b.window !== null ? 0 : 1;
    if (aKnown !== bKnown) return aKnown - bKnown;
    if (a.window !== null && b.window !== null && a.window !== b.window) {
      return a.window - b.window;
    }
    if (a.compositePrice !== b.compositePrice) {
      return a.compositePrice - b.compositePrice;
    }
    if (b.candidate.weight !== a.candidate.weight) {
      return b.candidate.weight - a.candidate.weight;
    }
    return a.candidate.target.localeCompare(b.candidate.target);
  });

  const winner = scored[0];
  for (const item of scored) {
    const isWinner =
      item.candidate.rawVariantModel === winner.candidate.rawVariantModel;
    const winTag =
      item.window !== null
        ? `window=${item.window} >= ${required}`
        : `window=unknown (required=${required})`;
    evaluations.set(item.candidate.rawVariantModel, {
      target: item.candidate.target,
      kept: true,
      reason: `${isWinner ? "selected" : "eligible"} (context_fit: ${winTag})`,
    });
  }

  const winLabel =
    winner.window !== null
      ? `最小适配窗口 ${winner.window} >= ${required}`
      : `无窗口元数据，保守兜底（required=${required}）`;
  return {
    selected: winner.candidate,
    reason: "context_fit",
    candidatesEvaluated: allCandidates.map((c) =>
      evaluations.get(c.rawVariantModel)!,
    ),
    summary: `最小上下文窗适配策略选中 "${winner.candidate.target}"（${winLabel}）`,
  };
}
