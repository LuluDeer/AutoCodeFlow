/**
 * Knowledge Base Freshness Radar & Duplicate Chunk API client (`/api/kb-watch`).
 *
 * `client` baseURL already includes `/api`. All interface/type definitions live in
 * `components/kb/kbFreshnessTypes.ts` and are re-exported strictly via `export type`
 * so `scripts/check-web-type-drift.mjs` stays at 0.
 */
import { client } from './client';
import {
  KB_DUPLICATE_DEFAULT_LIMIT,
  KB_DUPLICATE_DEFAULT_THRESHOLD,
  KB_DUPLICATE_MAX_LIMIT,
  KB_DUPLICATE_MAX_THRESHOLD,
  KB_DUPLICATE_MIN_THRESHOLD,
  KB_DUPLICATE_THRESHOLD_PRESETS,
  KB_FRESHNESS_DEFAULT_MAX_AGE_DAYS,
  KB_FRESHNESS_FILTER_OPTIONS,
  KB_FRESHNESS_MAX_MAX_AGE_DAYS,
  KB_FRESHNESS_MIN_MAX_AGE_DAYS,
  KB_FRESHNESS_REDACTED_PLACEHOLDER,
  KB_FRESHNESS_SEARCH_MAX_LEN,
  KB_FRESHNESS_SOURCE_URI_MAX_LEN,
  KB_FRESHNESS_STATUSES,
  type KbFreshnessFilterStatus,
  type KbFreshnessPolicyView,
  type KbFreshnessRadarPanelProps,
  type KbFreshnessRadarTab,
  type KbFreshnessStatus,
  type KbHealthBand,
  type KbWatchDocFreshnessItem,
  type KbWatchDocSensitivity,
  type KbWatchDocVisibility,
  type KbWatchDuplicatePair,
  type KbWatchRadarQuery,
  type KbWatchRadarResponse,
  type KbWatchReindexResponse,
  type UpsertKbFreshnessPolicyInput,
} from '../components/kb/kbFreshnessTypes';

export {
  KB_DUPLICATE_DEFAULT_LIMIT,
  KB_DUPLICATE_DEFAULT_THRESHOLD,
  KB_DUPLICATE_MAX_LIMIT,
  KB_DUPLICATE_MAX_THRESHOLD,
  KB_DUPLICATE_MIN_THRESHOLD,
  KB_DUPLICATE_THRESHOLD_PRESETS,
  KB_FRESHNESS_DEFAULT_MAX_AGE_DAYS,
  KB_FRESHNESS_FILTER_OPTIONS,
  KB_FRESHNESS_MAX_MAX_AGE_DAYS,
  KB_FRESHNESS_MIN_MAX_AGE_DAYS,
  KB_FRESHNESS_REDACTED_PLACEHOLDER,
  KB_FRESHNESS_SEARCH_MAX_LEN,
  KB_FRESHNESS_SOURCE_URI_MAX_LEN,
  KB_FRESHNESS_STATUSES,
};

export type {
  KbFreshnessFilterStatus,
  KbFreshnessPolicyView,
  KbFreshnessRadarPanelProps,
  KbFreshnessRadarTab,
  KbFreshnessStatus,
  KbHealthBand,
  KbWatchDocFreshnessItem,
  KbWatchDocSensitivity,
  KbWatchDocVisibility,
  KbWatchDuplicatePair,
  KbWatchRadarQuery,
  KbWatchRadarResponse,
  KbWatchReindexResponse,
  UpsertKbFreshnessPolicyInput,
};

function buildRadarParams(
  query?: KbWatchRadarQuery,
): Record<string, string | number | boolean> | undefined {
  if (!query) return undefined;
  const params: Record<string, string | number | boolean> = {};
  if (query.status) {
    params.status = query.status;
  }
  const search = query.search?.trim();
  if (search) {
    params.search = search.slice(0, KB_FRESHNESS_SEARCH_MAX_LEN);
  }
  if (query.onlyEmpty === true) {
    params.onlyEmpty = true;
  }
  if (
    typeof query.duplicateThreshold === 'number' &&
    Number.isFinite(query.duplicateThreshold)
  ) {
    const clamped = Math.max(
      KB_DUPLICATE_MIN_THRESHOLD,
      Math.min(KB_DUPLICATE_MAX_THRESHOLD, query.duplicateThreshold),
    );
    params.duplicateThreshold = Math.round(clamped * 1000) / 1000;
  }
  if (
    typeof query.duplicateLimit === 'number' &&
    Number.isFinite(query.duplicateLimit) &&
    query.duplicateLimit >= 1
  ) {
    params.duplicateLimit = Math.min(
      KB_DUPLICATE_MAX_LIMIT,
      Math.floor(query.duplicateLimit),
    );
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

/**
 * `GET /kb-watch/radar` — fetch KB freshness KPIs, filtered aging docs, and
 * high-similarity near-duplicate chunk pairs.
 * Read requests skip global toast so the panel renders inline error + retry.
 */
export function getKbWatchRadar(
  query?: KbWatchRadarQuery,
  signal?: AbortSignal,
): Promise<KbWatchRadarResponse> {
  return client.get<KbWatchRadarResponse>('/kb-watch/radar', {
    params: buildRadarParams(query),
    signal,
    skipGlobalToast: true,
  });
}

/**
 * `PUT /kb-watch/policies/:docId` — upsert freshness policy (`maxAgeDays`,
 * `sourceUri`, optional `ownerUserId`/`contentSha256`). ADMIN only.
 */
export function upsertKbFreshnessPolicy(
  docId: string,
  input: UpsertKbFreshnessPolicyInput,
): Promise<KbFreshnessPolicyView> {
  const body: UpsertKbFreshnessPolicyInput = {};
  if (
    typeof input.maxAgeDays === 'number' &&
    Number.isFinite(input.maxAgeDays)
  ) {
    body.maxAgeDays = Math.round(input.maxAgeDays);
  }
  if (input.sourceUri !== undefined) {
    const trimmed = input.sourceUri?.trim() ?? '';
    body.sourceUri = trimmed.length > 0 ? trimmed : null;
  }
  if (input.ownerUserId !== undefined) {
    body.ownerUserId = input.ownerUserId;
  }
  if (input.contentSha256 !== undefined) {
    body.contentSha256 = input.contentSha256;
  }
  return client.put<KbFreshnessPolicyView>(
    `/kb-watch/policies/${encodeURIComponent(docId.trim())}`,
    body,
  );
}

/**
 * `POST /kb-watch/docs/:docId/verify-fresh` — stamp `lastVerifiedAt` as now.
 * ADMIN only.
 */
export function verifyKbDocFresh(
  docId: string,
): Promise<KbFreshnessPolicyView> {
  return client.post<KbFreshnessPolicyView>(
    `/kb-watch/docs/${encodeURIComponent(docId.trim())}/verify-fresh`,
  );
}

/**
 * `POST /kb-watch/docs/:docId/request-reindex` — stamp `reindexRequestedAt`
 * and emit `kb_watch.reindex_requested`. ADMIN only.
 */
export function requestKbDocReindex(
  docId: string,
): Promise<KbWatchReindexResponse> {
  return client.post<KbWatchReindexResponse>(
    `/kb-watch/docs/${encodeURIComponent(docId.trim())}/request-reindex`,
  );
}

export const kbFreshnessApi = {
  getRadar: getKbWatchRadar,
  upsertPolicy: upsertKbFreshnessPolicy,
  verifyFresh: verifyKbDocFresh,
  requestReindex: requestKbDocReindex,
};
