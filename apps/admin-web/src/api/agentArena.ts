/**
 * 工作台多模型并行对比竞技场 API 客户端（对接 FEAT-MULTI-MODEL-ARENA）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已解包信封）：
 *  - `POST /api/agent/arena/compare`（超时 120s，tools=[]，零副作用不改动原会话）
 *
 * 契约类型声明位于 `components/workbench/MultiModelArenaModal.tsx` 并在此处仅做
 * `export type` 重导出，遵循 `check-web-type-drift` 棘轮约束。
 */
import { client } from './client';
import type {
  ArenaCandidateResult,
  ArenaComparePayload,
  ArenaCompareResponse,
} from '../components/workbench/MultiModelArenaModal';

export type {
  ArenaCandidateResult,
  ArenaCandidateStatus,
  ArenaComparePayload,
  ArenaCompareResponse,
  ArenaCompareSideEffects,
  ArenaCompareSummary,
} from '../components/workbench/MultiModelArenaModal';

/** 并行多模型对比等待多路上游 LLM 响应的超时上限（ms）。 */
export const ARENA_COMPARE_TIMEOUT_MS = 120_000;

/** 竞技场允许最少/最多并行对比的模型数量（与后端 ArenaCompareRequestDto 对齐）。 */
export const ARENA_MIN_MODELS = 2;
export const ARENA_MAX_MODELS = 4;

/** 竞技场允许配置的最大输出 Token 上限（与后端 @Max(8192) 对齐）。 */
export const ARENA_MAX_TOKENS_LIMIT = 8_192;

/** 提示词与系统提示词长度上限（与后端 ArenaCompareRequestDto 对齐）。 */
export const ARENA_PROMPT_MAX_LENGTH = 16_000;
export const ARENA_SYSTEM_PROMPT_MAX_LENGTH = 8_000;

/** 去空白、去重并保持顺序地规范化模型引用列表。 */
export function normalizeArenaModelRefs(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * 发起一次零副作用多模型并行对比（`POST /api/agent/arena/compare`）。
 * 自动清洗首尾空白并剔除未填写的可选覆盖参数。
 */
export function compareModelsInArena(
  payload: ArenaComparePayload,
  signal?: AbortSignal,
): Promise<ArenaCompareResponse> {
  const body: ArenaComparePayload = {
    prompt: payload.prompt.trim(),
    modelRefs: normalizeArenaModelRefs(payload.modelRefs).slice(0, ARENA_MAX_MODELS),
  };

  const systemPrompt = payload.systemPrompt?.trim();
  if (systemPrompt) {
    body.systemPrompt = systemPrompt;
  }

  if (
    typeof payload.temperature === 'number' &&
    Number.isFinite(payload.temperature)
  ) {
    body.temperature = payload.temperature;
  }

  if (
    typeof payload.maxTokens === 'number' &&
    Number.isInteger(payload.maxTokens) &&
    payload.maxTokens >= 1
  ) {
    body.maxTokens = payload.maxTokens;
  }

  const sessionId = payload.sessionId?.trim();
  if (sessionId) {
    body.sessionId = sessionId;
  }

  return client.post<ArenaCompareResponse>('/agent/arena/compare', body, {
    timeout: ARENA_COMPARE_TIMEOUT_MS,
    ...(signal ? { signal } : {}),
  });
}

/** 判断单路候选模型是否成功产出回复（对齐后端 `ok`，兼顾 `succeeded` / `completed`）。 */
export function isArenaCandidateSucceeded(item: ArenaCandidateResult): boolean {
  return (
    item.status === 'ok' ||
    item.status === 'succeeded' ||
    item.status === 'completed'
  );
}

/** 读取单路实际命中的 Provider（对齐后端 `resolvedProvider`，兼容 `provider`）。 */
export function resolveCandidateProvider(
  item: ArenaCandidateResult,
): string | null {
  const value = (item.resolvedProvider ?? item.provider)?.trim();
  return value || null;
}

/** 读取单路实际命中的模型名（对齐后端 `resolvedModel`，兼容 `model`）。 */
export function resolveCandidateModel(
  item: ArenaCandidateResult,
): string | null {
  const value = (item.resolvedModel ?? item.model)?.trim();
  return value || null;
}

/** 读取单路端到端延迟（ms，对齐后端 `latencyMs`，兼容 `durationMs`）。 */
export function resolveCandidateLatencyMs(
  item: ArenaCandidateResult,
): number | null {
  if (typeof item.latencyMs === 'number' && Number.isFinite(item.latencyMs)) {
    return item.latencyMs;
  }
  if (typeof item.durationMs === 'number' && Number.isFinite(item.durationMs)) {
    return item.durationMs;
  }
  return null;
}

/** 读取单路输入 Token 数（对齐后端 `promptTokens`，兼容 `tokensIn`）。 */
export function resolveCandidatePromptTokens(
  item: ArenaCandidateResult,
): number | null {
  if (typeof item.promptTokens === 'number' && Number.isFinite(item.promptTokens)) {
    return item.promptTokens;
  }
  if (typeof item.tokensIn === 'number' && Number.isFinite(item.tokensIn)) {
    return item.tokensIn;
  }
  return null;
}

/** 读取单路输出 Token 数（对齐后端 `completionTokens`，兼容 `tokensOut`）。 */
export function resolveCandidateCompletionTokens(
  item: ArenaCandidateResult,
): number | null {
  if (
    typeof item.completionTokens === 'number' &&
    Number.isFinite(item.completionTokens)
  ) {
    return item.completionTokens;
  }
  if (typeof item.tokensOut === 'number' && Number.isFinite(item.tokensOut)) {
    return item.tokensOut;
  }
  return null;
}

/** 读取单路估算微美元费用（对齐后端 `estimatedCostMicroUsd`，兼容 `costMicroUsd`）。 */
export function resolveCandidateCostMicroUsd(
  item: ArenaCandidateResult,
): number | null {
  if (
    typeof item.estimatedCostMicroUsd === 'number' &&
    Number.isFinite(item.estimatedCostMicroUsd)
  ) {
    return item.estimatedCostMicroUsd;
  }
  if (
    typeof item.costMicroUsd === 'number' &&
    Number.isFinite(item.costMicroUsd)
  ) {
    return item.costMicroUsd;
  }
  return null;
}

/** 读取单路失败诊断信息（对齐后端 `errorMessage`，兼容 `error`）。 */
export function resolveCandidateError(
  item: ArenaCandidateResult,
): string | null {
  const primary = item.errorMessage?.trim();
  if (primary) return primary;
  const fallback = item.error?.trim();
  if (fallback) return fallback;
  return null;
}

export const agentArenaApi = {
  compare: compareModelsInArena,
};
