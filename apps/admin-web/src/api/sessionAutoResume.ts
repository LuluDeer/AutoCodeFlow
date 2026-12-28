import { client } from './client';
import type { components } from '../types/generated/api-types';

/**
 * 工作台重启中断会话自动恢复（Session Auto-Resume）API 封装（对接 W45-3 `AgentAutoResumeController`）。
 *
 * `client` 的 `baseURL` 已包含 `/api`，本模块统一使用 `/agent/session-auto-resume/*` 相对路径。
 */

export const AUTO_RESUME_POLICIES = ['resume', 'ask', 'off'] as const;
export type AutoResumePolicy = (typeof AUTO_RESUME_POLICIES)[number];

export const AUTO_RESUME_UNSETTLED_POLICIES = ['ask', 'off'] as const;
export type AutoResumeUnsettledPolicy = (typeof AUTO_RESUME_UNSETTLED_POLICIES)[number];

/** 单次批量继续 / 批量放弃最多提交的会话数（对齐后端 `AUTO_RESUME_BATCH_MAX_SIZE`）。 */
export const AUTO_RESUME_BATCH_MAX_SIZE = 50;

/** 跨组件触发重新拉取中断待恢复候选列表的自定义事件名。 */
export const AUTO_RESUME_REFRESH_EVENT = 'acf:session-auto-resume-refresh';

/** axios 请求配置透传类型（支持 `signal`、`skipGlobalToast`、`skipRetry` 等）。 */
export type SessionAutoResumeRequestConfig = Parameters<typeof client.get>[1];

/** 最小候选引用（与后端 `AutoResumeCandidateDto` 对齐）。 */
export interface AutoResumeCandidateRef {
  sessionId: string;
  turn: number;
}

/** `GET /api/agent/session-auto-resume/candidates` 返回的单条候选卡片。 */
export interface AutoResumeCandidateCard extends AutoResumeCandidateRef {
  title: string | null;
  startedAt: string;
  resumeCount: number;
  /** 可选扩展字段：若后端补充步数或更新时间则一并展示。 */
  stepCount?: number;
  updatedAt?: string;
}

/** `GET /api/agent/session-auto-resume/candidates` 归一化响应视图。 */
export interface AutoResumeCandidatesView {
  policy: AutoResumePolicy;
  effectivePolicy: AutoResumePolicy;
  settled: boolean;
  candidates: AutoResumeCandidateCard[];
}

/** `GET /api/agent/session-auto-resume/policy` 响应视图。 */
export interface AutoResumePolicyView {
  policy: AutoResumePolicy;
  unsettledPolicy: AutoResumeUnsettledPolicy;
  settleMs: number;
  settleWindowMs: number;
  concurrency: number;
  selectionLimit: number;
}

/** `POST /api/agent/session-auto-resume/continue-batch` 请求体。 */
export interface ContinueBatchAutoResumePayload {
  sessionIds?: string[];
  candidates?: AutoResumeCandidateRef[];
}

/** `POST /api/agent/session-auto-resume/continue-batch` 归一化响应视图。 */
export interface AutoResumeBatchContinueResult {
  policy: AutoResumePolicy;
  effectivePolicy?: AutoResumePolicy;
  settled?: boolean;
  candidates: AutoResumeCandidateRef[];
  resumed: AutoResumeCandidateRef[];
  skipped: number;
}

/** 请求体直接派生自后端 `DismissBatchAutoResumeDto`（避免与同名响应 DTO 误配）。 */
export type DismissBatchAutoResumePayload =
  components['schemas']['DismissBatchAutoResumeDto'];

/** `POST /api/agent/session-auto-resume/dismiss-batch` 归一化响应视图。 */
export interface AutoResumeBatchDismissResult {
  ok: boolean;
  dismissed: number;
  sessionIds: string[];
}

function toNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.trunc(value);
}

function dedupeSessionIds(sessionIds: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of sessionIds) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= AUTO_RESUME_BATCH_MAX_SIZE) break;
  }
  return out;
}

function dedupeCandidateRefs(
  candidates: readonly AutoResumeCandidateRef[],
): AutoResumeCandidateRef[] {
  const seen = new Set<string>();
  const out: AutoResumeCandidateRef[] = [];
  for (const item of candidates) {
    const sessionId = typeof item?.sessionId === 'string' ? item.sessionId.trim() : '';
    if (!sessionId) continue;
    const turn = toNonNegativeInt(item.turn, 0);
    const key = `${sessionId}:${turn}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ sessionId, turn });
    if (out.length >= AUTO_RESUME_BATCH_MAX_SIZE) break;
  }
  return out;
}

/** 将未知策略值归一化为合法的 `AutoResumePolicy`。 */
export function normalizeAutoResumePolicy(raw: unknown): AutoResumePolicy {
  if (raw === 'resume' || raw === 'ask' || raw === 'off') {
    return raw;
  }
  return 'off';
}

function normalizeCandidateRef(raw: unknown): AutoResumeCandidateRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Partial<AutoResumeCandidateRef>;
  const sessionId = typeof record.sessionId === 'string' ? record.sessionId.trim() : '';
  if (!sessionId) return null;
  return {
    sessionId,
    turn: toNonNegativeInt(record.turn, 0),
  };
}

/** 归一化单条候选会话卡片，丢弃缺失 `sessionId` 的异常项。 */
export function normalizeAutoResumeCandidateCard(
  raw: unknown,
): AutoResumeCandidateCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'].trim() : '';
  if (!sessionId) return null;

  const rawTitle = typeof record['title'] === 'string' ? record['title'].trim() : '';
  const updatedAt =
    typeof record['updatedAt'] === 'string' && record['updatedAt'].trim()
      ? record['updatedAt'].trim()
      : undefined;
  const startedAtRaw =
    typeof record['startedAt'] === 'string' && record['startedAt'].trim()
      ? record['startedAt'].trim()
      : (updatedAt ?? '');
  const stepCount =
    typeof record['stepCount'] === 'number' && Number.isFinite(record['stepCount']) && record['stepCount'] >= 0
      ? Math.trunc(record['stepCount'])
      : undefined;

  return {
    sessionId,
    turn: toNonNegativeInt(record['turn'], 0),
    title: rawTitle || null,
    startedAt: startedAtRaw,
    resumeCount: toNonNegativeInt(record['resumeCount'], 0),
    ...(stepCount !== undefined ? { stepCount } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

/** 归一化 `GET /candidates` 响应，兼容 `policy` 与 `effectivePolicy` 字段。 */
export function normalizeAutoResumeCandidatesView(raw: unknown): AutoResumeCandidatesView {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const policy = normalizeAutoResumePolicy(record['policy']);
  const effectivePolicy =
    record['effectivePolicy'] !== undefined
      ? normalizeAutoResumePolicy(record['effectivePolicy'])
      : policy;
  const settled = record['settled'] !== false;
  const rawList = Array.isArray(record['candidates']) ? record['candidates'] : [];
  const seen = new Set<string>();
  const candidates: AutoResumeCandidateCard[] = [];
  for (const item of rawList) {
    const normalized = normalizeAutoResumeCandidateCard(item);
    if (!normalized) continue;
    const key = `${normalized.sessionId}:${normalized.turn}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(normalized);
  }
  return {
    policy,
    effectivePolicy,
    settled,
    candidates,
  };
}

/** 归一化 `POST /continue-batch` 响应。 */
export function normalizeAutoResumeBatchContinueResult(
  raw: unknown,
): AutoResumeBatchContinueResult {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const policy = normalizeAutoResumePolicy(record['policy']);
  const effectivePolicy =
    record['effectivePolicy'] !== undefined
      ? normalizeAutoResumePolicy(record['effectivePolicy'])
      : undefined;
  const settled = typeof record['settled'] === 'boolean' ? record['settled'] : undefined;
  const candidates = (Array.isArray(record['candidates']) ? record['candidates'] : [])
    .map((item) => normalizeCandidateRef(item))
    .filter((item): item is AutoResumeCandidateRef => item !== null);
  const resumed = (Array.isArray(record['resumed']) ? record['resumed'] : [])
    .map((item) => normalizeCandidateRef(item))
    .filter((item): item is AutoResumeCandidateRef => item !== null);
  const skipped = toNonNegativeInt(record['skipped'], 0);

  return {
    policy,
    ...(effectivePolicy !== undefined ? { effectivePolicy } : {}),
    ...(settled !== undefined ? { settled } : {}),
    candidates,
    resumed,
    skipped,
  };
}

/** 归一化 `POST /dismiss-batch` 响应。 */
export function normalizeAutoResumeBatchDismissResult(
  raw: unknown,
): AutoResumeBatchDismissResult {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawSessionIds = Array.isArray(record['sessionIds']) ? record['sessionIds'] : [];
  const sessionIds = dedupeSessionIds(
    rawSessionIds.filter((item): item is string => typeof item === 'string'),
  );
  return {
    ok: record['ok'] !== false,
    dismissed: toNonNegativeInt(record['dismissed'], 0),
    sessionIds,
  };
}

/** `GET /api/agent/session-auto-resume/candidates` — 查询当前可恢复的中断会话候选（只读）。 */
export async function getAutoResumeCandidates(
  config?: SessionAutoResumeRequestConfig,
): Promise<AutoResumeCandidatesView> {
  const raw = await client.get<unknown>('/agent/session-auto-resume/candidates', config);
  return normalizeAutoResumeCandidatesView(raw);
}

/** `GET /api/agent/session-auto-resume/policy` — 查询当前会话自动恢复策略快照。 */
export function getAutoResumePolicy(
  config?: SessionAutoResumeRequestConfig,
): Promise<AutoResumePolicyView> {
  return client.get<AutoResumePolicyView>('/agent/session-auto-resume/policy', config);
}

/**
 * `POST /api/agent/session-auto-resume/continue-batch` — 批量继续中断会话。
 * 省略 `sessionIds` 与 `candidates` 时继续当前全部候选；最多提交 50 条。
 */
export async function continueAutoResumeBatch(
  payload: ContinueBatchAutoResumePayload = {},
  config?: SessionAutoResumeRequestConfig,
): Promise<AutoResumeBatchContinueResult> {
  const body: ContinueBatchAutoResumePayload = {};
  if (payload.candidates !== undefined) {
    body.candidates = dedupeCandidateRefs(payload.candidates);
  } else if (payload.sessionIds !== undefined) {
    body.sessionIds = dedupeSessionIds(payload.sessionIds);
  }
  const raw = await client.post<unknown>(
    '/agent/session-auto-resume/continue-batch',
    body,
    config,
  );
  return normalizeAutoResumeBatchContinueResult(raw);
}

/**
 * `POST /api/agent/session-auto-resume/dismiss-batch` — 批量放弃中断会话的恢复提示。
 * 省略 `sessionIds` 时结算当前全部可恢复候选；最多提交 50 条。
 */
export async function dismissAutoResumeBatch(
  payload: DismissBatchAutoResumePayload = {},
  config?: SessionAutoResumeRequestConfig,
): Promise<AutoResumeBatchDismissResult> {
  const body: DismissBatchAutoResumePayload = {};
  if (payload.sessionIds !== undefined) {
    body.sessionIds = dedupeSessionIds(payload.sessionIds);
  }
  const raw = await client.post<unknown>(
    '/agent/session-auto-resume/dismiss-batch',
    body,
    config,
  );
  return normalizeAutoResumeBatchDismissResult(raw);
}

/** 广播事件，通知工作台恢复提示条刷新候选列表。 */
export function dispatchAutoResumeRefresh(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(AUTO_RESUME_REFRESH_EVENT));
}

export const sessionAutoResumeApi = {
  getCandidates: getAutoResumeCandidates,
  getPolicy: getAutoResumePolicy,
  continueBatch: continueAutoResumeBatch,
  dismissBatch: dismissAutoResumeBatch,
  dispatchRefresh: dispatchAutoResumeRefresh,
};
