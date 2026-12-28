import { LlmGatewayError } from "./llm-gateway.errors";

/**
 * W17-4：模型路由 A/B 变体的纯决策 / 校验层（零 Nest / DB 依赖，可单测）。
 *
 * 路由桶口径：每个 alias 的 100 个桶按候选 model 名字典序排列，按 weight 顺序
 * 占位（0 权重跳过）。请求键 = apiKeyId +（会话 / 调用方粘性键，若有）做
 * FNV-1a 32 位稳定哈希取模 → 同键永远落同一桶 → 稳定选同一变体；桶落入
 * 未分配的余量（权重和 < 100）或候选全禁用 / 0 权重 → 回落原 alias 解析。
 *
 * 决策原因（写调用台账 `routingReason`）：
 * - `weighted`：多个可用变体，按稳定哈希桶选中某一 model；
 * - `cheapest`：按每 1k Token 综合单价最低选中；
 * - `fastest`：按近期健康与延迟指标最优选中；
 * - `context_fit`：按满足上下文窗口下界的最小窗口模型选中；
 * - `single`：只有一个可用变体（或别名无变体配置，单目标直走）；
 * - `fallback`：变体组存在但无可用项 / 桶落空 → 原 alias 解析；
 * - `explicit`：请求直接点名 model（未命中 alias），显式选路。
 */
export const LLM_GATEWAY_ROUTING_REASONS = [
  "weighted",
  "cheapest",
  "fastest",
  "context_fit",
  "explicit",
  "fallback",
  "single",
] as const;

export type LlmGatewayRoutingReason =
  (typeof LLM_GATEWAY_ROUTING_REASONS)[number];

/** 路由变体候选（决策只看 model / weight / enabled）。 */
export interface RoutingVariantCandidate {
  model: string;
  weight: number;
  enabled: boolean;
}

export interface RoutingVariantDecision {
  /** 命中的变体 model；回落 / 显式时为 null。 */
  variant: string | null;
  reason: LlmGatewayRoutingReason;
}

/** 归一化后的路由变体写载荷。 */
export interface NormalizedRoutingVariant {
  model: string;
  weight: number;
  enabled: boolean;
}

/** 权重桶总数（百分比口径，权重和 ≤ 100）。 */
export const ROUTING_VARIANT_BUCKETS = 100;

/**
 * 稳定哈希键：apiKeyId + 会话 / 调用方粘性键（若有），无粘性键时只用 apiKeyId。
 * 粘性键沿用 `stickyKeyOf` 的前缀命名空间（`s:` 会话头 / `u:` user）；`k:` 是
 * 无粘性键时的 Key 主体回退，不作为额外盐值（否则等于 apiKeyId 重复）。
 */
export function routingHashKey(
  apiKeyId: number,
  stickyKey?: string | null,
): string {
  const sticky = (stickyKey ?? "").trim();
  if (!sticky || sticky === `k:${apiKeyId}`) return String(apiKeyId);
  return `${apiKeyId}:${sticky}`;
}

/** FNV-1a 32 位稳定哈希（跨进程 / 重启恒定，无随机盐）。 */
export function stableRoutingHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 按稳定哈希桶选变体：候选按 model 字典序固定顺序、累计 weight 占桶。
 * 0 权重 / 禁用跳过；桶落空或全不可用 → fallback（调用方回落原 alias 解析）。
 */
export function pickRoutingVariant(
  candidates: RoutingVariantCandidate[],
  hashKey: string,
): RoutingVariantDecision {
  const eligible = candidates
    .filter(
      (candidate) =>
        candidate.enabled === true &&
        Number.isInteger(candidate.weight) &&
        candidate.weight > 0,
    )
    .slice()
    .sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : 0));
  if (eligible.length === 0) return { variant: null, reason: "fallback" };

  const bucket = stableRoutingHash(hashKey) % ROUTING_VARIANT_BUCKETS;
  let cursor = 0;
  for (const candidate of eligible) {
    cursor += candidate.weight;
    if (bucket < cursor) {
      return {
        variant: candidate.model,
        reason: eligible.length === 1 ? "single" : "weighted",
      };
    }
  }
  return { variant: null, reason: "fallback" };
}

/**
 * 校验并归一化 PUT 路由变体整组载荷（权重和 ≤ 100、权重 0..100 整数、
 * 同组 model 唯一、model 非空 ≤ 128）。非法统一抛 MODEL_ROUTING_INVALID_VARIANTS
 * （400），detail 只描述规则，不回显请求正文。
 */
export function normalizeRoutingVariants(
  input: unknown,
): NormalizedRoutingVariant[] {
  if (!Array.isArray(input)) {
    throw new LlmGatewayError("MODEL_ROUTING_INVALID_VARIANTS", {
      detail: "variants 必须是数组",
    });
  }
  const list: unknown[] = input;
  if (list.length > 200) {
    throw new LlmGatewayError("MODEL_ROUTING_INVALID_VARIANTS", {
      detail: "variants 最多 200 条",
    });
  }
  const fail = (detail: string): never => {
    throw new LlmGatewayError("MODEL_ROUTING_INVALID_VARIANTS", { detail });
  };

  const out: NormalizedRoutingVariant[] = [];
  const seen = new Set<string>();
  let totalWeight = 0;

  for (let i = 0; i < list.length; i += 1) {
    const row: unknown = list[i];
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      fail(`第 ${i + 1} 条变体必须是对象`);
    }
    const record = row as Record<string, unknown>;
    const model = typeof record.model === "string" ? record.model.trim() : "";
    if (!model) fail(`第 ${i + 1} 条变体 model 不能为空`);
    if (model.length > 128) fail(`第 ${i + 1} 条变体 model 超过 128 字符`);
    if (seen.has(model)) fail(`变体 model 重复：${model}`);
    seen.add(model);

    const weight = record.weight;
    if (
      typeof weight !== "number" ||
      !Number.isInteger(weight) ||
      weight < 0 ||
      weight > 100
    ) {
      fail(`第 ${i + 1} 条变体 weight 须为 0..100 的整数`);
    }
    const enabled = record.enabled === undefined ? true : record.enabled;
    if (typeof enabled !== "boolean") {
      fail(`第 ${i + 1} 条变体 enabled 必须是布尔值`);
    }
    totalWeight += weight as number;
    out.push({ model, weight: weight as number, enabled: enabled as boolean });
  }

  if (totalWeight > 100) {
    fail(`权重和 ${totalWeight} 超过 100`);
  }
  return out;
}
