/**
 * Types, constants, and pure formatting helpers for the Memory Decay Radar,
 * Contradiction Auto-Triage & SOP Crystallizer Panel.
 *
 * Mirrors `apps/admin-api/src/modules/memory-governance/dto/memory-crystallizer.dto.ts`
 * (`/api/memory-governance/crystallizer/*`).
 * Kept outside `src/api/` so `src/api/memoryCrystallizer.ts` uses strictly
 * `export type` re-exports and introduces zero `check-web-type-drift` entries.
 */

export const MEMORY_DECAY_DEFAULT_HALF_LIFE_DAYS = 45;
export const MEMORY_DECAY_MIN_HALF_LIFE_DAYS = 7;
export const MEMORY_DECAY_MAX_HALF_LIFE_DAYS = 180;
export const MEMORY_DECAY_API_MIN_HALF_LIFE_DAYS = 1;
export const MEMORY_DECAY_API_MAX_HALF_LIFE_DAYS = 3650;
export const MEMORY_DECAY_HALF_LIFE_PRESETS = [7, 30, 45, 90, 180] as const;

export const MEMORY_DECAY_DEFAULT_STALE_THRESHOLD = 0.25;
export const MEMORY_DECAY_MIN_STALE_THRESHOLD = 0.05;
export const MEMORY_DECAY_MAX_STALE_THRESHOLD = 0.9;

export const MEMORY_DECAY_DEFAULT_LIMIT = 100;
export const MEMORY_DECAY_MAX_LIMIT = 150;
export const MEMORY_ARCHIVE_MAX_BATCH_SIZE = 50;
export const MEMORY_SOP_MAX_MEMORY_IDS = 30;
export const MEMORY_ARCHIVE_REASON_MAX_LEN = 200;
export const MEMORY_SOP_TITLE_HINT_MAX_LEN = 120;
export const MEMORY_SOP_CLUSTER_ID_MAX_LEN = 64;

export type MemoryDecayTier = 'fresh' | 'aging' | 'stale_candidate';
export type MemoryContradictionType = 'polarity_conflict' | 'value_conflict';
export type MemoryContradictionSeverity = 'high' | 'medium';
export type MemoryScopeValue = 'role' | 'team' | 'private' | 'task';
export type MemoryKindValue = 'fact' | 'episode' | 'experience';
export type CrystallizedSopStepPhase = 'diagnose' | 'mitigate' | 'verify' | 'prevent';
export type CrystallizedMemoryOutcome = 'succeeded' | 'failed' | 'cancelled' | null;
export type ArchiveStaleItemStatus = 'would_archive' | 'archived';
export type ArchiveStaleSkipReason =
  | 'not_found'
  | 'not_active'
  | 'not_stale'
  | 'race_conflict';

export type MemoryCrystallizerTab = 'decay' | 'contradictions' | 'clusters';
export type MemoryDecayViewMode = 'stale' | 'all';
export type ContradictionSeverityFilter = 'all' | MemoryContradictionSeverity;
export type ContradictionTypeFilter = 'all' | MemoryContradictionType;
export type SopDrawerViewMode = 'structured' | 'markdown' | 'json';

export interface MemoryRadarQuery {
  employeeId?: string;
  halfLifeDays?: number;
  staleThreshold?: number;
  limit?: number;
}

export interface MemoryDecayDistributionDto {
  total: number;
  fresh: number;
  aging: number;
  staleCandidate: number;
  freshPct: number;
  agingPct: number;
  staleCandidatePct: number;
  avgRetentionScore: number;
  halfLifeDays: number;
  staleThreshold: number;
  freshThreshold: number;
}

export interface MemoryDecayCandidateDto {
  memoryId: string;
  employeeId: string;
  employeeName: string | null;
  scope: MemoryScopeValue;
  kind: MemoryKindValue;
  contentPreview: string;
  tags: string[];
  importance: number;
  vitality: number;
  accessCount: number;
  lastActiveAt: string;
  idleDays: number;
  retentionScore: number;
  tier: MemoryDecayTier;
  decayReasons: string[];
}

export interface MemoryContradictionMemoryRefDto {
  memoryId: string;
  employeeId: string;
  employeeName: string | null;
  scope: MemoryScopeValue;
  kind: MemoryKindValue;
  contentPreview: string;
  importance: number;
  updatedAt: string;
}

export interface MemoryContradictionEvidenceDto {
  detail: string;
  positiveCue?: string;
  negativeCue?: string;
  slot?: string;
  valueA?: string;
  valueB?: string;
}

export interface MemoryContradictionPairDto {
  contradictionId: string;
  employeeId: string;
  employeeName: string | null;
  conflictType: MemoryContradictionType;
  severity: MemoryContradictionSeverity;
  confidence: number;
  subjectOverlap: number;
  sharedTopics: string[];
  memoryA: MemoryContradictionMemoryRefDto;
  memoryB: MemoryContradictionMemoryRefDto;
  evidence: MemoryContradictionEvidenceDto;
}

export interface EpisodicClusterCandidateDto {
  clusterId: string;
  employeeId: string;
  employeeName: string | null;
  topicLabel: string;
  sharedTopics: string[];
  memoryIds: string[];
  memoryCount: number;
  succeededCount: number;
  failedCount: number;
  avgImportance: number;
  latestAt: string;
  suggestedTitle: string;
  suggestedSlug: string;
  readinessPct: number;
  samplePreviews: string[];
}

export interface MemoryDecayRadarResponseDto {
  generatedAt: string;
  employeeId: string | null;
  scannedCount: number;
  degraded: boolean;
  distribution: MemoryDecayDistributionDto;
  scoredItems: MemoryDecayCandidateDto[];
  staleCandidates: MemoryDecayCandidateDto[];
  contradictions: MemoryContradictionPairDto[];
  episodicClusters: EpisodicClusterCandidateDto[];
}

export interface PreviewSopFromMemoryInput {
  employeeId?: string;
  memoryIds?: string[];
  clusterId?: string;
  titleHint?: string;
}

export interface CrystallizedSopStepDto {
  order: number;
  phase: CrystallizedSopStepPhase;
  action: string;
  rationale: string;
  sourceMemoryIds: string[];
}

export interface CrystallizedSourceMemoryRefDto {
  memoryId: string;
  employeeId: string;
  kind: MemoryKindValue;
  outcome: CrystallizedMemoryOutcome;
  contentPreview: string;
  createdAt: string;
}

export interface CrystallizedSopDraftDto {
  suggestedSlug: string;
  title: string;
  triggerCondition: string;
  steps: CrystallizedSopStepDto[];
  sourceMemoryIds: string[];
  sourceMemories: CrystallizedSourceMemoryRefDto[];
  employeeId: string | null;
  employeeName: string | null;
  confidencePct: number;
  contentSha256: string;
  markdown: string;
  dryRunOnly: true;
  generatedAt: string;
}

export interface ArchiveStaleMemoriesInput {
  dryRun?: boolean;
  employeeId?: string;
  memoryIds?: string[];
  halfLifeDays?: number;
  staleThreshold?: number;
  limit?: number;
  reason?: string;
}

export interface ArchiveStaleItemDto {
  memoryId: string;
  employeeId: string;
  scope: MemoryScopeValue;
  kind: MemoryKindValue;
  contentPreview: string;
  retentionScore: number;
  idleDays: number;
  status: ArchiveStaleItemStatus;
}

export interface ArchiveStaleSkippedItemDto {
  memoryId: string;
  reason: ArchiveStaleSkipReason;
  retentionScore?: number;
}

export interface ArchiveStaleMemoriesResultDto {
  dryRun: boolean;
  requestedCount: number;
  eligibleCount: number;
  archivedCount: number;
  skippedCount: number;
  maxBatchSize: number;
  halfLifeDays: number;
  staleThreshold: number;
  items: ArchiveStaleItemDto[];
  skipped: ArchiveStaleSkippedItemDto[];
  audited: boolean;
  executedAt: string;
}

export interface MemoryCrystallizerPanelProps {
  /** Optional employee UUID filter; changing this resets panel selection & previews. */
  employeeId?: string;
  /** Whether ADMIN stale-archive mutations are enabled (falls back to current auth user role). */
  canManage?: boolean;
}

/** Clamp a 0..1 score (or 0..100 already scaled value) into an integer 0..100 percentage. */
export function clampUnitPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const scaled = value <= 1 ? value * 100 : value;
  return Math.min(100, Math.max(0, Math.round(scaled)));
}

/** Format a 0..1 retention / overlap / confidence score as a percentage string. */
export function formatScorePct(value: number, decimals = 0): string {
  if (!Number.isFinite(value)) return '0%';
  const pct = Math.min(100, Math.max(0, value * 100));
  return `${pct.toFixed(decimals)}%`;
}

/** Format an already-percentage value (0..100) with clamped range. */
export function formatPercentValue(value: number, decimals = 1): string {
  if (!Number.isFinite(value)) return '0%';
  const clamped = Math.min(100, Math.max(0, value));
  return `${decimals === 0 ? Math.round(clamped) : clamped.toFixed(decimals)}%`;
}

/** Format non-negative idle days cleanly for tabular cells. */
export function formatIdleDays(days: number): string {
  if (!Number.isFinite(days) || days <= 0) return '0';
  if (days >= 10) return String(Math.round(days));
  return Number.isInteger(days) ? String(days) : days.toFixed(1);
}

/** Clamp half-life days to the slider UX range [7, 180]. */
export function clampSliderHalfLifeDays(days: number): number {
  if (!Number.isFinite(days)) return MEMORY_DECAY_DEFAULT_HALF_LIFE_DAYS;
  return Math.min(
    MEMORY_DECAY_MAX_HALF_LIFE_DAYS,
    Math.max(MEMORY_DECAY_MIN_HALF_LIFE_DAYS, Math.round(days)),
  );
}

/** Clamp half-life days to the backend DTO range [1, 3650]. */
export function clampApiHalfLifeDays(days: number): number {
  if (!Number.isFinite(days)) return MEMORY_DECAY_DEFAULT_HALF_LIFE_DAYS;
  return Math.min(
    MEMORY_DECAY_API_MAX_HALF_LIFE_DAYS,
    Math.max(MEMORY_DECAY_API_MIN_HALF_LIFE_DAYS, Math.round(days)),
  );
}

/** Clamp stale threshold to the backend DTO range [0.05, 0.90]. */
export function clampStaleThreshold(value: number): number {
  if (!Number.isFinite(value)) return MEMORY_DECAY_DEFAULT_STALE_THRESHOLD;
  const clamped = Math.min(
    MEMORY_DECAY_MAX_STALE_THRESHOLD,
    Math.max(MEMORY_DECAY_MIN_STALE_THRESHOLD, value),
  );
  return Math.round(clamped * 100) / 100;
}

/** Shorten a 64-char SHA-256 hex digest for compact badges while keeping full hash in tooltip. */
export function shortSha256(sha256: string, length = 12): string {
  const trimmed = sha256.trim();
  if (trimmed.length <= length) return trimmed;
  return `${trimmed.slice(0, length)}…`;
}

/** Serialize an SOP draft into deterministic pretty-printed JSON for clipboard export. */
export function buildSopDraftJson(draft: CrystallizedSopDraftDto): string {
  return JSON.stringify(
    {
      suggestedSlug: draft.suggestedSlug,
      title: draft.title,
      triggerCondition: draft.triggerCondition,
      confidencePct: draft.confidencePct,
      contentSha256: draft.contentSha256,
      employeeId: draft.employeeId,
      employeeName: draft.employeeName,
      steps: draft.steps,
      sourceMemoryIds: draft.sourceMemoryIds,
      dryRunOnly: draft.dryRunOnly,
      generatedAt: draft.generatedAt,
    },
    null,
    2,
  );
}

/** Resolve Markdown export text, falling back to synthesized Markdown if backend field is empty. */
export function buildSopDraftMarkdown(draft: CrystallizedSopDraftDto): string {
  if (draft.markdown && draft.markdown.trim().length > 0) {
    return draft.markdown;
  }
  const lines = [
    `# ${draft.title}`,
    '',
    `- Slug: \`${draft.suggestedSlug}\``,
    `- Confidence: ${clampUnitPct(draft.confidencePct)}%`,
    `- SHA-256: \`${draft.contentSha256}\``,
    '',
    '## Trigger Condition',
    draft.triggerCondition,
    '',
    '## Steps',
    ...draft.steps.map(
      (step) => `${step.order}. [${step.phase.toUpperCase()}] ${step.action} — ${step.rationale}`,
    ),
  ];
  return lines.join('\n');
}

/**
 * Split text safely into highlighted / non-highlighted segments for contradiction cues
 * without using dangerouslySetInnerHTML.
 */
export function splitHighlightSegments(
  text: string,
  terms: ReadonlyArray<string | undefined>,
): Array<{ text: string; highlighted: boolean }> {
  const cleanTerms = Array.from(
    new Set(
      terms
        .map((item) => (item ?? '').trim())
        .filter((item) => item.length >= 2),
    ),
  ).sort((a, b) => b.length - a.length);

  if (cleanTerms.length === 0 || text.length === 0) {
    return [{ text, highlighted: false }];
  }

  const escaped = cleanTerms.map((term) =>
    term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );
  const matcher = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(matcher);
  const lowerSet = new Set(cleanTerms.map((term) => term.toLowerCase()));

  return parts
    .filter((part) => part.length > 0)
    .map((part) => ({
      text: part,
      highlighted: lowerSet.has(part.toLowerCase()),
    }));
}
