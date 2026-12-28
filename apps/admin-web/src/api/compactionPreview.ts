/**
 * 上下文压缩预览、步骤固定（Step-Pin）与执行压缩 API 客户端。
 *
 * 后端路由契约（`client` 的 baseURL 已含 `/api`，响应拦截器已拆信封）：
 * - `GET  /agent/sessions/:sessionId/compaction/preview?keepRecentSteps=N`
 * - `PUT  /agent/sessions/:sessionId/compaction/pins`
 * - `POST /agent/sessions/:sessionId/compaction/apply`
 *
 * 类型策略：所有契约接口均定义在 `compactionPreviewTypes.ts`，
 * 本文件仅使用 `export type { ... }` 重导出，保持 `check-web-type-drift` 为 0。
 */
import { client } from './client';
import {
  COMPACTION_DISPOSITIONS,
  COMPACTION_KEEP_RECENT_DEFAULT,
  COMPACTION_KEEP_RECENT_MAX,
  COMPACTION_KEEP_RECENT_MIN,
  type ApplyCompactionPayload,
  type ApplyCompactionResponse,
  type CompactionPreviewResponse,
  type CompactionPreviewStep,
  type CompactionStepDisposition,
  type CompactionStepFilter,
  type UpdateCompactionPinsPayload,
  type UpdateCompactionPinsResponse,
} from '../components/workbench/compactionPreviewTypes';

export type {
  ApplyCompactionPayload,
  ApplyCompactionResponse,
  CompactionPreviewResponse,
  CompactionPreviewStep,
  CompactionStepDisposition,
  CompactionStepFilter,
  UpdateCompactionPinsPayload,
  UpdateCompactionPinsResponse,
};

const DISPOSITION_SET = new Set<string>(COMPACTION_DISPOSITIONS);

export function clampKeepRecentSteps(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return COMPACTION_KEEP_RECENT_DEFAULT;
  }
  const rounded = Math.trunc(value);
  return Math.min(
    COMPACTION_KEEP_RECENT_MAX,
    Math.max(COMPACTION_KEEP_RECENT_MIN, rounded),
  );
}

function asNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.trunc(value));
}

function asSavingsPct(value: unknown, before: number, saved: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(100, Math.max(0, Math.round(value * 10) / 10));
  }
  if (before <= 0 || saved <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((saved / before) * 1000) / 10));
}

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeDisposition(
  raw: unknown,
  pinned: boolean,
): CompactionStepDisposition {
  if (typeof raw === 'string' && DISPOSITION_SET.has(raw)) {
    return raw as CompactionStepDisposition;
  }
  return pinned ? 'keep_pinned' : 'summarize';
}

function normalizeStep(
  raw: unknown,
  pinnedSet: Set<string>,
  fallbackIndex: number,
): CompactionPreviewStep {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const stepId =
    typeof rec.stepId === 'string' && rec.stepId.trim()
      ? rec.stepId.trim()
      : `step-${fallbackIndex + 1}`;
  const pinned =
    typeof rec.pinned === 'boolean' ? rec.pinned : pinnedSet.has(stepId);
  const role =
    typeof rec.role === 'string' && rec.role.trim() ? rec.role.trim() : 'unknown';
  const kind =
    typeof rec.kind === 'string' && rec.kind.trim() ? rec.kind.trim() : role;
  const preview = typeof rec.preview === 'string' ? rec.preview : '';

  return {
    stepId,
    seq: asNonNegativeInt(rec.seq, fallbackIndex + 1),
    role,
    kind,
    preview,
    estimatedTokens: asNonNegativeInt(rec.estimatedTokens, 0),
    pinned,
    disposition: normalizeDisposition(rec.disposition, pinned),
  };
}

function normalizePreviewResponse(
  raw: unknown,
  fallbackSessionId: string,
): CompactionPreviewResponse {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const pinnedStepIds = normalizeStringList(rec.pinnedStepIds);
  const pinnedSet = new Set(pinnedStepIds);
  const rawSteps = Array.isArray(rec.steps) ? rec.steps : [];
  const steps = rawSteps.map((item, idx) => normalizeStep(item, pinnedSet, idx));

  const before = asNonNegativeInt(rec.estimatedTokensBefore, 0);
  const after = asNonNegativeInt(rec.estimatedTokensAfter, before);
  const saved = asNonNegativeInt(
    rec.estimatedSavedTokens,
    Math.max(0, before - after),
  );
  const savingsPct = asSavingsPct(rec.estimatedSavingsPct, before, saved);

  return {
    sessionId:
      typeof rec.sessionId === 'string' && rec.sessionId.trim()
        ? rec.sessionId.trim()
        : fallbackSessionId,
    totalSteps: asNonNegativeInt(rec.totalSteps, steps.length),
    estimatedTokensBefore: before,
    estimatedTokensAfter: after,
    estimatedSavedTokens: saved,
    estimatedSavingsPct: savingsPct,
    pinnedStepIds,
    steps,
  };
}

function normalizePinsResponse(
  raw: unknown,
  fallbackSessionId: string,
  fallbackPinnedStepIds: readonly string[],
): UpdateCompactionPinsResponse {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const pinnedStepIds = Array.isArray(rec.pinnedStepIds)
    ? normalizeStringList(rec.pinnedStepIds)
    : [...fallbackPinnedStepIds];

  return {
    sessionId:
      typeof rec.sessionId === 'string' && rec.sessionId.trim()
        ? rec.sessionId.trim()
        : fallbackSessionId,
    pinnedStepIds,
  };
}

function normalizeApplyResponse(
  raw: unknown,
  fallbackSessionId: string,
  fallbackDryRun: boolean,
): ApplyCompactionResponse {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const summaryStepId =
    typeof rec.summaryStepId === 'string' && rec.summaryStepId.trim()
      ? rec.summaryStepId.trim()
      : null;

  return {
    sessionId:
      typeof rec.sessionId === 'string' && rec.sessionId.trim()
        ? rec.sessionId.trim()
        : fallbackSessionId,
    dryRun: typeof rec.dryRun === 'boolean' ? rec.dryRun : fallbackDryRun,
    summarizedStepCount: asNonNegativeInt(rec.summarizedStepCount, 0),
    keptStepCount: asNonNegativeInt(rec.keptStepCount, 0),
    estimatedSavedTokens: asNonNegativeInt(rec.estimatedSavedTokens, 0),
    summaryStepId,
  };
}

/**
 * 获取会话上下文压缩预览（含每步预估 token、固定态与处置策略）。
 */
export async function fetchCompactionPreview(
  sessionId: string,
  options?: { keepRecentSteps?: number },
  signal?: AbortSignal,
): Promise<CompactionPreviewResponse> {
  const trimmedSessionId = sessionId.trim();
  const keepRecentSteps = clampKeepRecentSteps(options?.keepRecentSteps);
  const raw = await client.get<unknown>(
    `/agent/sessions/${encodeURIComponent(trimmedSessionId)}/compaction/preview`,
    {
      params: { keepRecentSteps },
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizePreviewResponse(raw, trimmedSessionId);
}

/**
 * 覆盖保存会话中被固定（Pin）保留的步骤 ID 集合。
 */
export async function updateCompactionPins(
  sessionId: string,
  pinnedStepIds: readonly string[],
  signal?: AbortSignal,
): Promise<UpdateCompactionPinsResponse> {
  const trimmedSessionId = sessionId.trim();
  const normalizedIds = normalizeStringList(pinnedStepIds);
  const payload: UpdateCompactionPinsPayload = { pinnedStepIds: normalizedIds };
  const raw = await client.put<unknown>(
    `/agent/sessions/${encodeURIComponent(trimmedSessionId)}/compaction/pins`,
    payload,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizePinsResponse(raw, trimmedSessionId, normalizedIds);
}

/**
 * 执行上下文压缩（`dryRun: false` 真实落库；`dryRun: true` 仅演练不写库）。
 */
export async function applySessionCompaction(
  sessionId: string,
  payload?: ApplyCompactionPayload,
  signal?: AbortSignal,
): Promise<ApplyCompactionResponse> {
  const trimmedSessionId = sessionId.trim();
  const body: ApplyCompactionPayload = {};
  if (payload?.keepRecentSteps !== undefined) {
    body.keepRecentSteps = clampKeepRecentSteps(payload.keepRecentSteps);
  }
  if (payload?.dryRun !== undefined) {
    body.dryRun = Boolean(payload.dryRun);
  }
  const raw = await client.post<unknown>(
    `/agent/sessions/${encodeURIComponent(trimmedSessionId)}/compaction/apply`,
    body,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizeApplyResponse(raw, trimmedSessionId, Boolean(payload?.dryRun));
}
