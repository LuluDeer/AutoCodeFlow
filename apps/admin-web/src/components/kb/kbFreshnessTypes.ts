/**
 * Knowledge Base Freshness Radar & Duplicate Chunk Panel contract types and
 * pure helpers.
 *
 * Backend source: `apps/admin-api/src/modules/kb-watch` (`/api/kb-watch/**`).
 * All interfaces and type aliases live here and are re-exported via
 * `export type` from `src/api/kbFreshness.ts` so `scripts/check-web-type-drift.mjs`
 * remains at zero drift.
 */

export const KB_FRESHNESS_STATUSES = [
  'fresh',
  'aging',
  'stale',
  'critical_stale',
] as const;

export type KbFreshnessStatus = (typeof KB_FRESHNESS_STATUSES)[number];

export const KB_FRESHNESS_FILTER_OPTIONS = [
  'all',
  'critical_stale',
  'stale',
  'aging',
  'fresh',
] as const;

export type KbFreshnessFilterStatus =
  (typeof KB_FRESHNESS_FILTER_OPTIONS)[number];

export type KbWatchDocVisibility = 'private' | 'project' | 'authenticated';

export type KbWatchDocSensitivity = 'public' | 'internal' | 'confidential';

export type KbHealthBand = 'healthy' | 'watch' | 'risk';

export type KbFreshnessRadarTab = 'docs' | 'duplicates';

export const KB_FRESHNESS_DEFAULT_MAX_AGE_DAYS = 90;
export const KB_FRESHNESS_MIN_MAX_AGE_DAYS = 1;
export const KB_FRESHNESS_MAX_MAX_AGE_DAYS = 3650;
export const KB_FRESHNESS_SOURCE_URI_MAX_LEN = 512;
export const KB_FRESHNESS_SEARCH_MAX_LEN = 120;

export const KB_DUPLICATE_DEFAULT_THRESHOLD = 0.82;
export const KB_DUPLICATE_MIN_THRESHOLD = 0.5;
export const KB_DUPLICATE_MAX_THRESHOLD = 0.99;
export const KB_DUPLICATE_DEFAULT_LIMIT = 50;
export const KB_DUPLICATE_MAX_LIMIT = 200;
export const KB_DUPLICATE_THRESHOLD_PRESETS = [0.75, 0.82, 0.9, 0.95] as const;

export const KB_FRESHNESS_REDACTED_PLACEHOLDER =
  '[REDACTED: confidential document]';

/** Query parameters accepted by `GET /kb-watch/radar`. */
export interface KbWatchRadarQuery {
  status?: KbFreshnessStatus;
  search?: string;
  onlyEmpty?: boolean;
  duplicateThreshold?: number;
  duplicateLimit?: number;
}

/** Request payload accepted by `PUT /kb-watch/policies/:docId`. */
export interface UpsertKbFreshnessPolicyInput {
  maxAgeDays?: number;
  sourceUri?: string | null;
  ownerUserId?: number | null;
  contentSha256?: string | null;
}

/** Per-document freshness & aging item returned by `GET /kb-watch/radar`. */
export interface KbWatchDocFreshnessItem {
  docId: string;
  title: string;
  folder: string;
  visibility: KbWatchDocVisibility;
  sensitivity: KbWatchDocSensitivity;
  confidential: boolean;
  preview: string;
  previewMasked: boolean;
  status: KbFreshnessStatus;
  ageDays: number;
  daysUntilStale: number;
  maxAgeDays: number;
  chunkCount: number;
  isEmpty: boolean;
  docOwnerUserId: number | null;
  policyOwnerUserId: number | null;
  sourceUri: string | null;
  contentSha256: string | null;
  docUpdatedAt: string;
  lastVerifiedAt: string | null;
  lastVerifiedBy: number | null;
  reindexRequestedAt: string | null;
  hasPolicy: boolean;
}

/** High-similarity near-duplicate chunk pair returned by `GET /kb-watch/radar`. */
export interface KbWatchDuplicatePair {
  chunkAId: string;
  chunkBId: string;
  docAId: string;
  docBId: string;
  docATitle: string;
  docBTitle: string;
  chunkAOrdinal: number;
  chunkBOrdinal: number;
  /** Jaccard similarity on `0..1` scale (e.g. `0.9143` => `91.4%`). */
  similarity: number;
  preview: string;
  previewMasked: boolean;
  confidential: boolean;
}

/** Full radar payload returned by `GET /kb-watch/radar`. */
export interface KbWatchRadarResponse {
  generatedAt: string;
  healthScore: number;
  totalDocs: number;
  freshCount: number;
  agingCount: number;
  staleCount: number;
  criticalStaleCount: number;
  emptyDocCount: number;
  duplicatePairCount: number;
  scannedChunkCount: number;
  duplicateThreshold: number;
  canManage: boolean;
  degraded: boolean;
  docs: KbWatchDocFreshnessItem[];
  duplicatePairs: KbWatchDuplicatePair[];
}

/** Persisted policy record returned by policy upsert & verify-fresh endpoints. */
export interface KbFreshnessPolicyView {
  id: string;
  docId: string;
  maxAgeDays: number;
  sourceUri: string | null;
  contentSha256: string | null;
  ownerUserId: number | null;
  lastVerifiedAt: string | null;
  lastVerifiedBy: number | null;
  reindexRequestedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Response returned by `POST /kb-watch/docs/:docId/request-reindex`. */
export interface KbWatchReindexResponse extends KbFreshnessPolicyView {
  reindexRequestedAt: string;
  queued: true;
  eventName: 'kb_watch.reindex_requested';
}

/** Props for `<KbFreshnessRadarPanel />`. */
export interface KbFreshnessRadarPanelProps {
  /**
   * Whether the caller holds ADMIN governance permission.
   * When `false`, all write actions (Mark Verified Fresh, Queue Re-Index,
   * Edit Policy) are strictly disabled with a read-only tooltip.
   */
  canManage?: boolean;
  /** Optional callback to open a KB document drawer from the radar table or duplicate inspector. */
  onOpenDoc?: (docId: string) => void;
}

/** Clamp a numeric health score into `0..100` integer range. */
export function clampHealthScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.max(0, Math.min(100, Math.round(score)));
}

/** Map a `0..100` health score into a semantic band. */
export function resolveHealthBand(score: number): KbHealthBand {
  const clamped = clampHealthScore(score);
  if (clamped >= 80) return 'healthy';
  if (clamped >= 50) return 'watch';
  return 'risk';
}

/** Compute document age as an integer percentage of `maxAgeDays` (unclamped above 100%). */
export function computeAgeRatioPct(
  ageDays: number,
  maxAgeDays: number,
): number {
  if (!Number.isFinite(ageDays) || ageDays <= 0) return 0;
  const safeMax =
    Number.isFinite(maxAgeDays) && maxAgeDays > 0
      ? maxAgeDays
      : KB_FRESHNESS_DEFAULT_MAX_AGE_DAYS;
  return Math.max(0, Math.round((ageDays / safeMax) * 100));
}

/** Clamp visual bar fill width to `0..100` percent. */
export function clampBarPct(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(100, pct));
}

/** Format `0..1` Jaccard similarity into percentage text (e.g. `0.9143` -> `91.4%`). */
export function formatSimilarityPct(similarity: number): string {
  if (!Number.isFinite(similarity)) return '0.0%';
  const pct = Math.max(0, Math.min(100, similarity * 100));
  return `${pct.toFixed(1)}%`;
}

/** Format numeric days cleanly (integers stay whole; fractional values keep 1 decimal). */
export function formatAgeDaysValue(days: number): string {
  if (!Number.isFinite(days)) return '0';
  const safe = Math.max(0, days);
  return Number.isInteger(safe) ? String(safe) : safe.toFixed(1);
}

const FORBIDDEN_URI_SCHEME_RE = /^\s*(javascript|data|vbscript)\s*:/i;

/** Detect schemes blocked by backend policy validation (`javascript:`, `data:`, `vbscript:`). */
export function hasForbiddenUriScheme(uri: string): boolean {
  return FORBIDDEN_URI_SCHEME_RE.test(uri);
}

/** Check whether a URI can safely be rendered as an external clickable `https://` or `http://` link. */
export function isSafeExternalHttpUri(
  uri: string | null | undefined,
): boolean {
  if (!uri) return false;
  const trimmed = uri.trim();
  if (!trimmed || hasForbiddenUriScheme(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
