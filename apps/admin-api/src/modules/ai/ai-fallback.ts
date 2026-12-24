/**
 * R40-S12：用途级 Provider 备选链（Fallback）纯函数层。
 *
 * 职责边界：
 *  · 配置归一（`ai.fallbacks.<purpose>` JSON → 有序条目）；
 *  · 候选顺序规划（主用优先 / 冷却推迟到末尾 / 禁用条目剔除）；
 *  · 错误归类（给冷却记账一个稳定短标签，不含 apiKey / 请求正文）。
 *
 * **不做**路由解析、不碰注册表读库、不做冷却读写——那些在 service / health
 * 层。本文件只做无副作用的纯变换，便于单测钉住顺序与归一语义。
 *
 * 安全约束（与 `resolveAiRoute` 一致，绝不允许借 fallback 绕过）：
 *  · managed deny / model 黑白名单 / 能力硬闸仍由 `resolveAiRoute` +
 *    `isModelAllowed` 在解析每条候选时强制；非法候选只跳过，不抛整链失败。
 */
import type { AiPurpose } from "./ai-providers";
import type { RouteOverride } from "./ai-route";

/** 单用途备选条数上限（有序，超出拒绝保存）。 */
export const MAX_FALLBACKS = 5;

/** 受支持的用途（与 `AI_PURPOSES` 同集合，本地再封一份避免跨文件环依赖）。 */
export const FALLBACK_PURPOSES: readonly AiPurpose[] = [
  "analysis",
  "agent",
  "video",
];

/** 一条备选配置。 */
export interface FallbackEntry {
  /** provider id（小写归一）。 */
  provider: string;
  /** 可选覆盖模型名；缺省 = 用该条目缺省模型。 */
  model?: string;
  /** 是否启用；缺省 true。 */
  enabled: boolean;
}

/** 持久化形态：`{ fallbacks: FallbackEntry[] }`。 */
export interface FallbackConfigPayload {
  fallbacks: FallbackEntry[];
}

/** 配置键：`ai.fallbacks.<purpose>`。 */
export const fallbackConfigKey = (purpose: AiPurpose): string =>
  `ai.fallbacks.${purpose}`;

function normalizeId(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

function normalizeModel(raw: unknown): string | undefined {
  const v = typeof raw === "string" ? raw.trim() : "";
  return v ? v : undefined;
}

/**
 * 把持久化 JSON 归一为有序备选条目。
 *
 * 容错姿态：脏形态（非对象 / 非数组 / 单条缺 provider）一律丢弃该条，不整链失效；
 * 上限 `MAX_FALLBACKS`，按出现顺序截断；同 provider 去重（保留首次出现）。
 */
export function parseFallbackConfig(
  raw: string | null | undefined,
): FallbackEntry[] {
  const text = (raw ?? "").trim();
  if (!text) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }

  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { fallbacks?: unknown })?.fallbacks)
      ? (parsed as { fallbacks: unknown[] }).fallbacks
      : [];

  const out: FallbackEntry[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (out.length >= MAX_FALLBACKS) break;
    const record = item as Record<string, unknown> | null;
    if (!record || typeof record !== "object") continue;
    const provider = normalizeId(record.provider);
    if (!provider) continue;
    if (seen.has(provider)) continue;
    seen.add(provider);
    out.push({
      provider,
      model: normalizeModel(record.model),
      enabled: record.enabled !== false,
    });
  }
  return out;
}

/**
 * 候选规划结果：一条待解析的路由覆盖。
 *
 * `source` 标明是主用还是备选；`fallbackIndex` 仅备选有效（-1 = 主用）。
 */
export interface FallbackCandidatePlan {
  source: "primary" | "fallback";
  override: RouteOverride;
  fallbackIndex: number;
}

/**
 * 规划候选顺序（不解析、不查注册表）。
 *
 * 顺序语义：
 *  1. 主用未被冷却 → 第一位；
 *  2. 启用且未被冷却的备选，按配置顺序；
 *  3. 主用若在冷却中，**推迟到末尾作为最后兜底**（备选全不可用再试主用一次）；
 *  4. 禁用的备选直接剔除；冷却中的备选不进主链。
 *
 * @param primaryOverride 主用路由覆盖（来自 `routeFor` 的配置/请求解析结果）。
 * @param primaryId       主用 provider id（冷却判定用）。
 * @param fallbacks       已归一的备选条目。
 * @param cooledDownIds   当前处于冷却中的 provider id 集合。
 */
export function planCandidates(
  primaryOverride: RouteOverride,
  primaryId: string,
  fallbacks: readonly FallbackEntry[],
  cooledDownIds: ReadonlySet<string>,
): FallbackCandidatePlan[] {
  const primaryCooled = cooledDownIds.has(primaryId);
  const plans: FallbackCandidatePlan[] = [];

  if (!primaryCooled) {
    plans.push({
      source: "primary",
      override: primaryOverride,
      fallbackIndex: -1,
    });
  }

  fallbacks.forEach((entry, index) => {
    if (!entry.enabled) return;
    if (cooledDownIds.has(entry.provider)) return;
    const override: RouteOverride = { provider: entry.provider };
    if (entry.model) override.model = entry.model;
    plans.push({ source: "fallback", override, fallbackIndex: index });
  });

  if (primaryCooled) {
    plans.push({
      source: "primary",
      override: primaryOverride,
      fallbackIndex: -1,
    });
  }

  return plans;
}

/**
 * 流式候选是否允许切换的纯决策：**只有尚未产出任何 chunk、且错误可重试**才切下一家。
 *
 * 一旦已向消费者吐出至少 1 个 chunk，后续流中错误只记账并上抛——绝不能静默换
 * provider 重发（会产生重复 token / 错乱工具调用）。
 *
 * @param produced 本次尝试是否已经向消费者产出过 chunk。
 * @param retryable 错误是否属于可重试类别（429/5xx/网络/超时）。
 */
export function shouldSwitchCandidate(
  produced: boolean,
  retryable: boolean,
): boolean {
  return !produced && retryable;
}

/** 错误标记：已产出后失败，禁止备选链切换（随错误对象透传）。 */
export const NON_SWITCHABLE_ERROR = "nonSwitchable";

/** 给错误打上"不可切换"标记（首块之后失败路径调用）。 */
export function markNonSwitchable(err: unknown): unknown {
  if (err && typeof err === "object") {
    (err as Record<string, unknown>)[NON_SWITCHABLE_ERROR] = true;
  }
  return err;
}

/** 读取错误是否带"不可切换"标记。 */
export function isNonSwitchable(err: unknown): boolean {
  return (
    !!err &&
    typeof err === "object" &&
    (err as Record<string, unknown>)[NON_SWITCHABLE_ERROR] === true
  );
}

/**
 * 从错误里提取一个稳定短标签（供冷却记账 / 日志归因，不含密钥与正文）。
 *
 * 优先级：HTTP 状态码 → Node 错误码 → 文案关键词 → `unknown`。
 */
export function describeErrorKind(err: unknown): string {
  if (!err || typeof err !== "object") return "unknown";
  const e = err as Record<string, unknown>;

  const response = e.response as { status?: unknown } | undefined;
  const status = Number(response?.status ?? e.status ?? e.statusCode);
  if (Number.isFinite(status) && status >= 100 && status <= 599) {
    return `http_${Math.floor(status)}`;
  }

  const code = typeof e.code === "string" ? e.code : "";
  if (code) return code;

  const message =
    e instanceof Error ? e.message : typeof e === "string" ? e : "";
  if (/timeout|ETIMEDOUT/i.test(message)) return "timeout";
  if (/socket hang up|connection reset|network error/i.test(message))
    return "network";
  return "unknown";
}
