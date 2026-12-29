/**
 * Unified Faceted Enterprise Search API client (`GET /api/search/faceted` &
 * `GET /api/search/facets`).
 *
 * `client` already configures `/api` as baseURL, so relative `/search/*` paths
 * are used. Response & query interfaces live in `components/CommandPaletteFacetBar.tsx`
 * and are re-exported here via `export type` to keep `check-web-type-drift` clean.
 */
import { client } from './client';
import type {
  FacetDescriptor,
  FacetDescriptorsResponse,
  FacetedParsedQuery,
  FacetedSearchDegradation,
  FacetedSearchItem,
  FacetedSearchQueryParams,
  FacetedSearchResponse,
} from '../components/CommandPaletteFacetBar';

/** Supported unified faceted entity kinds (mirrors backend `FacetedKind`). */
export const FACETED_KINDS = [
  'session',
  'kb',
  'sop',
  'task',
  'employee',
  'artifact',
] as const;

export type FacetedKind = (typeof FACETED_KINDS)[number];

export type {
  FacetDescriptor,
  FacetDescriptorsResponse,
  FacetedParsedQuery,
  FacetedSearchDegradation,
  FacetedSearchItem,
  FacetedSearchQueryParams,
  FacetedSearchResponse,
};

const FACETED_KIND_SET: ReadonlySet<string> = new Set(FACETED_KINDS);

function serializeKinds(kinds?: string | readonly FacetedKind[]): string | undefined {
  if (!kinds) return undefined;
  const raw = Array.isArray(kinds)
    ? kinds
    : typeof kinds === 'string'
      ? kinds.split(',')
      : [];
  const valid = [...new Set(
    raw
      .map((item) => String(item).trim().toLowerCase())
      .filter((item): item is FacetedKind => FACETED_KIND_SET.has(item)),
  )];
  return valid.length > 0 ? valid.join(',') : undefined;
}

/**
 * Execute a unified faceted search (`GET /api/search/faceted`).
 *
 * Uses `skipGlobalToast` + `skipRetry` so interactive ⌘K typing never spams
 * global error toasts or retries aborted keystrokes.
 */
export function searchFaceted(
  params: FacetedSearchQueryParams,
  signal?: AbortSignal,
): Promise<FacetedSearchResponse> {
  const cleanParams: Record<string, string | number> = {};
  const trimmedQ = (params.q ?? '').trim();
  if (trimmedQ) {
    cleanParams.q = trimmedQ.slice(0, 500);
  }
  const serializedKinds = serializeKinds(params.kinds);
  if (serializedKinds) {
    cleanParams.kinds = serializedKinds;
  }
  if (typeof params.limit === 'number' && Number.isFinite(params.limit)) {
    cleanParams.limit = Math.min(50, Math.max(1, Math.trunc(params.limit)));
  }

  return client.get<FacetedSearchResponse>('/search/faceted', {
    params: cleanParams,
    signal,
    skipGlobalToast: true,
    skipRetry: true,
  });
}

/**
 * Fetch available facet token descriptors & examples (`GET /api/search/facets`).
 */
export function getSearchFacets(
  signal?: AbortSignal,
): Promise<FacetDescriptorsResponse> {
  return client.get<FacetDescriptorsResponse>('/search/facets', {
    signal,
    skipGlobalToast: true,
    skipRetry: true,
  });
}

export const facetedSearchApi = {
  search: searchFaceted,
  getFacets: getSearchFacets,
} as const;
