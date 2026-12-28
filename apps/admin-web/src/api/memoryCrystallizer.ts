/**
 * Memory Decay Radar, Contradiction Auto-Triage & SOP Crystallizer API client
 * (`/api/memory-governance/crystallizer/*`).
 *
 * `client` baseURL already includes `/api`. All interface/type definitions live in
 * `pages/memory-hub/governance/memoryCrystallizerTypes.ts` and are re-exported strictly
 * via `export type` so `scripts/check-web-type-drift.mjs` stays at 0.
 */
import { client } from './client';
import {
  clampApiHalfLifeDays,
  clampStaleThreshold,
  MEMORY_ARCHIVE_MAX_BATCH_SIZE,
  MEMORY_ARCHIVE_REASON_MAX_LEN,
  MEMORY_DECAY_API_MAX_HALF_LIFE_DAYS,
  MEMORY_DECAY_API_MIN_HALF_LIFE_DAYS,
  MEMORY_DECAY_DEFAULT_HALF_LIFE_DAYS,
  MEMORY_DECAY_DEFAULT_LIMIT,
  MEMORY_DECAY_DEFAULT_STALE_THRESHOLD,
  MEMORY_DECAY_HALF_LIFE_PRESETS,
  MEMORY_DECAY_MAX_HALF_LIFE_DAYS,
  MEMORY_DECAY_MAX_LIMIT,
  MEMORY_DECAY_MAX_STALE_THRESHOLD,
  MEMORY_DECAY_MIN_HALF_LIFE_DAYS,
  MEMORY_DECAY_MIN_STALE_THRESHOLD,
  MEMORY_SOP_CLUSTER_ID_MAX_LEN,
  MEMORY_SOP_MAX_MEMORY_IDS,
  MEMORY_SOP_TITLE_HINT_MAX_LEN,
  type ArchiveStaleItemDto,
  type ArchiveStaleItemStatus,
  type ArchiveStaleMemoriesInput,
  type ArchiveStaleMemoriesResultDto,
  type ArchiveStaleSkippedItemDto,
  type ArchiveStaleSkipReason,
  type ContradictionSeverityFilter,
  type ContradictionTypeFilter,
  type CrystallizedMemoryOutcome,
  type CrystallizedSopDraftDto,
  type CrystallizedSopStepDto,
  type CrystallizedSopStepPhase,
  type CrystallizedSourceMemoryRefDto,
  type EpisodicClusterCandidateDto,
  type MemoryContradictionEvidenceDto,
  type MemoryContradictionMemoryRefDto,
  type MemoryContradictionPairDto,
  type MemoryContradictionSeverity,
  type MemoryContradictionType,
  type MemoryCrystallizerPanelProps,
  type MemoryCrystallizerTab,
  type MemoryDecayCandidateDto,
  type MemoryDecayDistributionDto,
  type MemoryDecayRadarResponseDto,
  type MemoryDecayTier,
  type MemoryDecayViewMode,
  type MemoryKindValue,
  type MemoryRadarQuery,
  type MemoryScopeValue,
  type PreviewSopFromMemoryInput,
  type SopDrawerViewMode,
} from '../pages/memory-hub/governance/memoryCrystallizerTypes';

export {
  MEMORY_ARCHIVE_MAX_BATCH_SIZE,
  MEMORY_ARCHIVE_REASON_MAX_LEN,
  MEMORY_DECAY_API_MAX_HALF_LIFE_DAYS,
  MEMORY_DECAY_API_MIN_HALF_LIFE_DAYS,
  MEMORY_DECAY_DEFAULT_HALF_LIFE_DAYS,
  MEMORY_DECAY_DEFAULT_LIMIT,
  MEMORY_DECAY_DEFAULT_STALE_THRESHOLD,
  MEMORY_DECAY_HALF_LIFE_PRESETS,
  MEMORY_DECAY_MAX_HALF_LIFE_DAYS,
  MEMORY_DECAY_MAX_LIMIT,
  MEMORY_DECAY_MAX_STALE_THRESHOLD,
  MEMORY_DECAY_MIN_HALF_LIFE_DAYS,
  MEMORY_DECAY_MIN_STALE_THRESHOLD,
  MEMORY_SOP_CLUSTER_ID_MAX_LEN,
  MEMORY_SOP_MAX_MEMORY_IDS,
  MEMORY_SOP_TITLE_HINT_MAX_LEN,
};

export type {
  ArchiveStaleItemDto,
  ArchiveStaleItemStatus,
  ArchiveStaleMemoriesInput,
  ArchiveStaleMemoriesResultDto,
  ArchiveStaleSkippedItemDto,
  ArchiveStaleSkipReason,
  ContradictionSeverityFilter,
  ContradictionTypeFilter,
  CrystallizedMemoryOutcome,
  CrystallizedSopDraftDto,
  CrystallizedSopStepDto,
  CrystallizedSopStepPhase,
  CrystallizedSourceMemoryRefDto,
  EpisodicClusterCandidateDto,
  MemoryContradictionEvidenceDto,
  MemoryContradictionMemoryRefDto,
  MemoryContradictionPairDto,
  MemoryContradictionSeverity,
  MemoryContradictionType,
  MemoryCrystallizerPanelProps,
  MemoryCrystallizerTab,
  MemoryDecayCandidateDto,
  MemoryDecayDistributionDto,
  MemoryDecayRadarResponseDto,
  MemoryDecayTier,
  MemoryDecayViewMode,
  MemoryKindValue,
  MemoryRadarQuery,
  MemoryScopeValue,
  PreviewSopFromMemoryInput,
  SopDrawerViewMode,
};

function sanitizeUniqueIds(ids: string[] | undefined, maxCount: number): string[] | undefined {
  if (!Array.isArray(ids) || ids.length === 0) return undefined;
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    deduped.push(trimmed);
    if (deduped.length >= maxCount) break;
  }
  return deduped.length > 0 ? deduped : undefined;
}

function buildRadarParams(
  query?: MemoryRadarQuery,
): Record<string, string | number> | undefined {
  if (!query) return undefined;
  const params: Record<string, string | number> = {};
  const employeeId = query.employeeId?.trim();
  if (employeeId) {
    params.employeeId = employeeId;
  }
  if (typeof query.halfLifeDays === 'number' && Number.isFinite(query.halfLifeDays)) {
    params.halfLifeDays = clampApiHalfLifeDays(query.halfLifeDays);
  }
  if (typeof query.staleThreshold === 'number' && Number.isFinite(query.staleThreshold)) {
    params.staleThreshold = clampStaleThreshold(query.staleThreshold);
  }
  if (typeof query.limit === 'number' && Number.isFinite(query.limit) && query.limit >= 1) {
    params.limit = Math.min(MEMORY_DECAY_MAX_LIMIT, Math.floor(query.limit));
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

/**
 * `GET /memory-governance/crystallizer/radar` — fetch memory decay distribution,
 * stale archive candidates, contradiction pairs, and episodic SOP cluster candidates.
 * Skips global toast so the panel renders inline error state with retry.
 */
export function getMemoryDecayRadar(
  query?: MemoryRadarQuery,
  signal?: AbortSignal,
): Promise<MemoryDecayRadarResponseDto> {
  return client.get<MemoryDecayRadarResponseDto>('/memory-governance/crystallizer/radar', {
    params: buildRadarParams(query),
    signal,
    skipGlobalToast: true,
  });
}

/**
 * `POST /memory-governance/crystallizer/preview-sop` — generate a dry-run procedural SOP
 * draft from an episodic cluster or custom-selected memory IDs (zero DB writes).
 */
export function previewSopFromMemories(
  input: PreviewSopFromMemoryInput,
  signal?: AbortSignal,
): Promise<CrystallizedSopDraftDto> {
  const body: PreviewSopFromMemoryInput = {};
  const employeeId = input.employeeId?.trim();
  if (employeeId) {
    body.employeeId = employeeId;
  }
  const memoryIds = sanitizeUniqueIds(input.memoryIds, MEMORY_SOP_MAX_MEMORY_IDS);
  if (memoryIds) {
    body.memoryIds = memoryIds;
  }
  const clusterId = input.clusterId?.trim();
  if (clusterId) {
    body.clusterId = clusterId.slice(0, MEMORY_SOP_CLUSTER_ID_MAX_LEN);
  }
  const titleHint = input.titleHint?.trim();
  if (titleHint) {
    body.titleHint = titleHint.slice(0, MEMORY_SOP_TITLE_HINT_MAX_LEN);
  }
  return client.post<CrystallizedSopDraftDto>(
    '/memory-governance/crystallizer/preview-sop',
    body,
    {
      signal,
      skipGlobalToast: true,
    },
  );
}

/**
 * `POST /memory-governance/crystallizer/archive-stale` — dry-run preview (default) or
 * execute stale memory archival. ADMIN only; callers must explicitly pass `dryRun: false`
 * to mutate data.
 */
export function archiveStaleMemories(
  input: ArchiveStaleMemoriesInput = {},
): Promise<ArchiveStaleMemoriesResultDto> {
  const body: ArchiveStaleMemoriesInput = {
    dryRun: input.dryRun === false ? false : true,
  };
  const employeeId = input.employeeId?.trim();
  if (employeeId) {
    body.employeeId = employeeId;
  }
  const memoryIds = sanitizeUniqueIds(input.memoryIds, MEMORY_ARCHIVE_MAX_BATCH_SIZE);
  if (memoryIds) {
    body.memoryIds = memoryIds;
  }
  if (typeof input.halfLifeDays === 'number' && Number.isFinite(input.halfLifeDays)) {
    body.halfLifeDays = clampApiHalfLifeDays(input.halfLifeDays);
  }
  if (typeof input.staleThreshold === 'number' && Number.isFinite(input.staleThreshold)) {
    body.staleThreshold = clampStaleThreshold(input.staleThreshold);
  }
  if (typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit >= 1) {
    body.limit = Math.min(MEMORY_ARCHIVE_MAX_BATCH_SIZE, Math.floor(input.limit));
  }
  const reason = input.reason?.trim();
  if (reason) {
    body.reason = reason.slice(0, MEMORY_ARCHIVE_REASON_MAX_LEN);
  }
  return client.post<ArchiveStaleMemoriesResultDto>(
    '/memory-governance/crystallizer/archive-stale',
    body,
    {
      skipGlobalToast: true,
    },
  );
}
