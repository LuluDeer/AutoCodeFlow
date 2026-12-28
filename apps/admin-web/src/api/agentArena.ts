/**
 * 工作台多模型并行对比竞技场 API 客户端（对接 FEAT-MULTI-MODEL-ARENA & FEAT-ARENA-BLIND-ELO）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已解包信封）：
 *  - `POST /api/agent/arena/compare`（超时 120s，tools=[]，支持 blindMode 盲测洗牌）
 *  - `POST /api/agent/arena/runs/:runId/vote`（成对投票 + 自动揭晓 + 返回即时 Elo 增量）
 *  - `POST /api/agent/arena/runs/:runId/reveal`（不投票主动揭晓盲测真实模型身份）
 *  - `GET /api/agent/arena/leaderboard`（确定性 Elo 排行榜与紧凑两两交锋矩阵）
 *
 * 契约类型声明位于工作台竞技场组件文件并在此处仅做 `export type` 重导出，
 * 遵循 `check-web-type-drift` 棘轮约束。
 */
import { isCancel } from 'axios';
import { client } from './client';
import { formatProviderModelRef } from './sessionDiagnostics';
import type { AvailableModelsResponse } from './sessionModelPref';
import type {
  ArenaCandidateResult,
  ArenaComparePayload,
  ArenaCompareResponse,
  ArenaLaneKey,
} from '../components/workbench/MultiModelArenaModal';
import type {
  ArenaLeaderboardParams,
  ArenaLeaderboardResponse,
  ArenaRevealedLane,
  ArenaRevealResponse,
  ArenaVotePayload,
  ArenaVoteResponse,
} from '../components/workbench/ArenaLeaderboardTab';

export type {
  ArenaCandidateResult,
  ArenaCandidateStatus,
  ArenaComparePayload,
  ArenaCompareResponse,
  ArenaCompareSideEffects,
  ArenaCompareSummary,
  ArenaLaneKey,
  ArenaVoteWinnerLane,
} from '../components/workbench/MultiModelArenaModal';

export type {
  ArenaEloDelta,
  ArenaHeadToHeadCell,
  ArenaLeaderboardModel,
  ArenaLeaderboardParams,
  ArenaLeaderboardResponse,
  ArenaRevealedLane,
  ArenaRevealResponse,
  ArenaTagCount,
  ArenaVotePayload,
  ArenaVoteResponse,
} from '../components/workbench/ArenaLeaderboardTab';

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

/** 常用企业任务场景标签预设（投票归因与 Elo 排行榜筛选共用）。 */
export const ARENA_TASK_TAG_PRESETS = [
  'sql',
  'ops_triage',
  'sop',
  'code',
  'summary',
] as const;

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
 * 自动清洗首尾空白并剔除未填写的可选覆盖参数；开启 `blindMode: true` 时透传给服务端洗牌遮罩。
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

  if (payload.blindMode === true) {
    body.blindMode = true;
  }

  return client.post<ArenaCompareResponse>('/agent/arena/compare', body, {
    timeout: ARENA_COMPARE_TIMEOUT_MS,
    ...(signal ? { signal } : {}),
  });
}

/** `compareModelsInArena` 语义别名。 */
export const compareArena = compareModelsInArena;

/**
 * 为单次竞技场对比提交成对投票（`POST /api/agent/arena/runs/:runId/vote`）。
 * 自动揭晓盲测模型身份并返回各参评模型的即时 Elo 增量。
 */
export function voteArenaRun(
  runId: string,
  dto: ArenaVotePayload,
  signal?: AbortSignal,
): Promise<ArenaVoteResponse> {
  const body: ArenaVotePayload = {
    winnerLane: dto.winnerLane,
  };
  const cleanTag = dto.taskTag?.trim().toLowerCase();
  if (cleanTag) {
    body.taskTag = cleanTag;
  }
  const cleanNote = dto.note?.trim();
  if (cleanNote) {
    body.note = cleanNote;
  }
  const path = `/agent/arena/runs/${encodeURIComponent(runId.trim())}/vote`;
  return client.post<ArenaVoteResponse>(path, body, signal ? { signal } : undefined);
}

/**
 * 不投票直接揭晓盲测对比的真实模型身份（`POST /api/agent/arena/runs/:runId/reveal`）。
 */
export function revealArenaRun(
  runId: string,
  signal?: AbortSignal,
): Promise<ArenaRevealResponse> {
  const path = `/agent/arena/runs/${encodeURIComponent(runId.trim())}/reveal`;
  return client.post<ArenaRevealResponse>(path, {}, signal ? { signal } : undefined);
}

/**
 * 获取企业多模型确定性 Elo 排行榜与紧凑两两交锋胜负矩阵（`GET /api/agent/arena/leaderboard`）。
 */
export function getArenaLeaderboard(
  params?: ArenaLeaderboardParams,
  signal?: AbortSignal,
): Promise<ArenaLeaderboardResponse> {
  const query: Record<string, string | number> = {};
  const cleanTag = params?.tag?.trim().toLowerCase();
  if (cleanTag) {
    query.tag = cleanTag;
  }
  if (
    typeof params?.rangeDays === 'number' &&
    Number.isInteger(params.rangeDays) &&
    params.rangeDays >= 1 &&
    params.rangeDays <= 365
  ) {
    query.rangeDays = params.rangeDays;
  }
  return client.get<ArenaLeaderboardResponse>('/agent/arena/leaderboard', {
    ...(Object.keys(query).length > 0 ? { params: query } : {}),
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

const ARENA_LANE_KEYS: readonly ArenaLaneKey[] = ['A', 'B', 'C', 'D'];

function isAbortError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err && typeof err === 'object') {
    const rec = err as { name?: unknown; code?: unknown };
    return rec.name === 'AbortError' || rec.name === 'CanceledError' || rec.code === 'ERR_CANCELED';
  }
  return false;
}

function formatElapsed(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

function laneKeyFor(item: ArenaCandidateResult, idx: number): ArenaLaneKey {
  return item.laneKey ?? ARENA_LANE_KEYS[idx] ?? 'A';
}

function areModelListsEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((val, idx) => val === b[idx]);
}

function buildCrossProviderRefs(catalog: AvailableModelsResponse | null): string[] {
  const models = catalog?.models ?? [];
  if (models.length === 0) return [];
  const healthy = models.filter((m) => m.healthy && !m.inCooldown);
  const pool = healthy.length >= ARENA_MIN_MODELS ? healthy : models;
  const picked: string[] = [];
  const seenProviders = new Set<string>();
  const seenRefs = new Set<string>();

  for (const item of pool) {
    const ref = formatProviderModelRef(item.provider, item.model);
    if (ref === '—' || seenRefs.has(ref) || seenProviders.has(item.provider)) continue;
    seenProviders.add(item.provider);
    seenRefs.add(ref);
    picked.push(ref);
    if (picked.length >= 3) break;
  }
  for (const item of pool) {
    if (picked.length >= Math.min(3, pool.length)) break;
    const ref = formatProviderModelRef(item.provider, item.model);
    if (ref === '—' || seenRefs.has(ref)) continue;
    seenRefs.add(ref);
    picked.push(ref);
  }
  return picked.slice(0, ARENA_MAX_MODELS);
}

function pickInitialModelRefs(catalog: AvailableModelsResponse | null): string[] {
  const configured = (catalog?.aliases ?? []).filter((a) => a.configured).map((a) => a.alias);
  if (configured.includes('fast') && configured.includes('reasoning')) return ['fast', 'reasoning'];
  if (configured.length >= ARENA_MIN_MODELS) return configured.slice(0, ARENA_MIN_MODELS);
  const concrete = buildCrossProviderRefs(catalog);
  return concrete.length >= ARENA_MIN_MODELS ? concrete.slice(0, ARENA_MIN_MODELS) : ['fast', 'reasoning'];
}

function computeCheapestRevealedLane(
  results: readonly ArenaCandidateResult[],
  revealedByLane: ReadonlyMap<ArenaLaneKey, ArenaRevealedLane>,
): ArenaLaneKey | null {
  let bestLane: ArenaLaneKey | null = null;
  let bestCost = Number.POSITIVE_INFINITY;
  results.forEach((item, idx) => {
    if (!isArenaCandidateSucceeded(item)) return;
    const lane = laneKeyFor(item, idx);
    const cost = revealedByLane.get(lane)?.costMicroUsd ?? resolveCandidateCostMicroUsd(item);
    if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 && cost < bestCost) {
      bestCost = cost;
      bestLane = lane;
    }
  });
  return bestLane;
}

export const agentArenaApi = {
  compare: compareModelsInArena,
  vote: voteArenaRun,
  reveal: revealArenaRun,
  leaderboard: getArenaLeaderboard,
  laneKeys: ARENA_LANE_KEYS,
  isAbortError,
  formatElapsed,
  laneKeyFor,
  areModelListsEqual,
  buildCrossProviderRefs,
  pickInitialModelRefs,
  computeCheapestRevealedLane,
};
