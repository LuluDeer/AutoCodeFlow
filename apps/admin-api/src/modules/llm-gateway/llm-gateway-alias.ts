import { isModelAllowed, type AiProviderEntry } from "../ai/ai-providers";
import { LlmGatewayError } from "./llm-gateway.errors";

/**
 * W4-1：稳定模型别名的纯解析 / 校验层（零 Nest / DB 依赖，可单测）。
 *
 * 别名映射存 `system_configs`（key `llmGateway.aliases`），值为
 * `{ "<alias>": { "providerId": "<注册表 id>", "model": "<模型名>" } }`；
 * 别名可指向另一个别名（沿 `providerId` 链解引用，最大 8 层防死循环）。
 */

/** 三个稳定别名字面量封闭值；枚举集合用数组 + `@IsIn`（不声明 PG enum 映射对象）。 */
export const LLM_GATEWAY_ALIAS_KEYS = [
  "fast",
  "balanced",
  "reasoning",
] as const;

export type LlmGatewayAliasKey = (typeof LLM_GATEWAY_ALIAS_KEYS)[number];

/** 别名落点：注册表 provider id + 模型名。 */
export interface LlmGatewayAliasTarget {
  providerId: string;
  model: string;
}

export type LlmGatewayAliasMap = Record<string, LlmGatewayAliasTarget>;

/** 解析结果：未命中别名时 `providerId` 为 null，`model` 原样回传。 */
export interface ResolvedAlias {
  providerId: string | null;
  model: string;
  aliasKey: string | null;
}

/** 别名链最大解引用深度（防死循环 / 自映射卡死）。 */
export const ALIAS_MAX_DEPTH = 8;

/** 校验单点目标形态；返回错误文案，null 表示合法。 */
export function validateAliasTargetShape(
  target: LlmGatewayAliasTarget | undefined | null,
): string | null {
  if (!target || typeof target !== "object") return "目标必须是对象";
  const providerId =
    typeof target.providerId === "string" ? target.providerId.trim() : "";
  const model = typeof target.model === "string" ? target.model.trim() : "";
  if (!providerId || !model) return "providerId 与 model 均不能为空";
  return null;
}

/** 目标 provider 在注册表中可用：启用 + OpenAI 传输面 + 模型名过白/黑名单。 */
export function isKnownProviderTarget(
  entry: AiProviderEntry | undefined,
  model: string,
): boolean {
  if (!entry || !entry.enabled) return false;
  if (entry.transport !== "openai") return false;
  return isModelAllowed(entry, model);
}

/** DFS 检测别名环；返回环路径文案，null 表示无环。 */
export function detectAliasCycle(map: LlmGatewayAliasMap): string | null {
  const visited = new Set<string>();
  const stack = new Set<string>();

  const dfs = (key: string): string | null => {
    if (stack.has(key)) return `别名存在环：${[...stack, key].join(" → ")}`;
    if (visited.has(key)) return null;
    visited.add(key);
    stack.add(key);
    const next = map[key]?.providerId;
    if (next && next in map) {
      const cycle = dfs(next);
      if (cycle) return cycle;
    }
    stack.delete(key);
    return null;
  };

  for (const key of Object.keys(map)) {
    const cycle = dfs(key);
    if (cycle) return cycle;
  }
  return null;
}

/**
 * 沿别名链解引用；未命中别名直接原样返回。环 / 超深链抛
 * `LLM_GATEWAY_ALIAS_INVALID`。
 */
export function resolveAliasChain(
  map: LlmGatewayAliasMap,
  name: string,
): ResolvedAlias {
  const requested = (name ?? "").trim();
  if (!requested) {
    throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
      detail: "model 缺失",
    });
  }
  let current = requested;
  const chain: string[] = [];
  const visited = new Set<string>();

  for (let depth = 0; depth <= ALIAS_MAX_DEPTH; depth += 1) {
    if (!(current in map)) {
      return {
        providerId: null,
        model: current,
        aliasKey: chain.length > 0 ? chain[0] : null,
      };
    }
    if (visited.has(current)) {
      throw new LlmGatewayError("LLM_GATEWAY_ALIAS_INVALID", {
        detail: "别名存在环",
      });
    }
    visited.add(current);
    const target = map[current];
    chain.push(current);
    const next = target.providerId;
    if (next in map) {
      current = next;
      continue;
    }
    return {
      providerId: target.providerId,
      model: target.model,
      aliasKey: chain[0],
    };
  }
  throw new LlmGatewayError("LLM_GATEWAY_ALIAS_INVALID", {
    detail: `别名链超过 ${ALIAS_MAX_DEPTH} 层`,
  });
}
