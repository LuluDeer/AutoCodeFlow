/**
 * R105-S1: list scroll position memory / anchor restore.
 *
 * Pure model only: no React/DOM side effects. A stored anchor is valid only for
 * the exact query fingerprint it was captured with; any filter / sort / page /
 * size / version change invalidates the record (fail-closed, no stale restore).
 */

export interface ListRowPosition {
  id: string;
  /** Row top relative to the scroll container origin, in CSS px. */
  topPx: number;
  heightPx: number;
}

export interface ListQuerySnapshot {
  scopeKey: string;
  filterKey: string;
  sortKey: string;
  page: number;
  pageSize: number;
  version: number;
}

export interface ListScrollAnchorRecord {
  queryKey: string;
  scrollTop: number;
  anchorId: string | null;
  anchorIndex: number;
  anchorOffsetPx: number;
  capturedAt: number;
}

export interface ListScrollRestore {
  scrollTop: number;
  anchorId: string | null;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** Stable query fingerprint; returns '' for invalid input (fail-closed). */
export function listQueryKey(query: ListQuerySnapshot): string {
  if (!query || typeof query.scopeKey !== 'string' || !query.scopeKey) return '';
  if (typeof query.filterKey !== 'string' || typeof query.sortKey !== 'string') return '';
  if (!isPositiveInt(query.page) || !isPositiveInt(query.pageSize) || !isPositiveInt(query.version)) return '';
  return JSON.stringify([
    query.scopeKey,
    query.filterKey,
    query.sortKey,
    query.page,
    query.pageSize,
    query.version,
  ]);
}

/**
 * Capture the first visible row as an anchor plus its offset from the viewport top.
 * If no measurable row is visible, fall back to raw scrollTop with no anchor.
 */
export function captureListScrollAnchor(input: {
  queryKey: string;
  scrollTop: number;
  rows: readonly ListRowPosition[];
  capturedAt?: number;
}): ListScrollAnchorRecord | null {
  if (!input.queryKey) return null;
  const scrollTop = isFiniteNonNegative(input.scrollTop) ? input.scrollTop : 0;
  let anchor: ListRowPosition | null = null;
  let anchorIndex = -1;
  const rows = Array.isArray(input.rows) ? input.rows : [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || typeof row.id !== 'string' || !row.id) continue;
    if (!isFiniteNonNegative(row.topPx) || !isFiniteNonNegative(row.heightPx) || row.heightPx <= 0) continue;
    if (row.topPx + row.heightPx > scrollTop) {
      anchor = row;
      anchorIndex = i;
      break;
    }
  }
  return {
    queryKey: input.queryKey,
    scrollTop,
    anchorId: anchor?.id ?? null,
    anchorIndex,
    anchorOffsetPx: anchor ? Math.min(Math.max(0, scrollTop - anchor.topPx), anchor.heightPx) : 0,
    capturedAt: isFiniteNonNegative(input.capturedAt) ? input.capturedAt : 0,
  };
}

/**
 * Resolve a stored anchor against current rows and query fingerprint.
 * Returns null when the query changed or the anchored row is no longer present.
 * Without an anchor, falls back to clamped raw scrollTop.
 */
export function resolveListScrollRestore(input: {
  record: ListScrollAnchorRecord | null;
  queryKey: string;
  rows: readonly ListRowPosition[];
}): ListScrollRestore | null {
  const { record, queryKey, rows } = input;
  if (!record || !queryKey || record.queryKey !== queryKey) return null;
  if (!isFiniteNonNegative(record.scrollTop) || !isFiniteNonNegative(record.anchorOffsetPx)) return null;
  const currentRows = Array.isArray(rows) ? rows : [];
  if (record.anchorId) {
    const row = currentRows.find((r) => r && r.id === record.anchorId);
    if (!row || !isFiniteNonNegative(row.topPx)) return null;
    return {
      scrollTop: Math.max(0, row.topPx + record.anchorOffsetPx),
      anchorId: record.anchorId,
    };
  }
  return { scrollTop: record.scrollTop, anchorId: null };
}

/** Idempotency guard: repeated restore to the same scrollTop is a no-op. */
export function needsScrollRestore(currentScrollTop: number, targetScrollTop: number, epsilonPx = 1): boolean {
  if (!isFiniteNonNegative(currentScrollTop) || !isFiniteNonNegative(targetScrollTop)) return false;
  return Math.abs(currentScrollTop - targetScrollTop) > epsilonPx;
}

export interface ListScrollAnchorStore {
  save(scopeKey: string, record: ListScrollAnchorRecord | null): boolean;
  load(scopeKey: string): ListScrollAnchorRecord | null;
  invalidate(scopeKey: string): void;
}

function isValidRecord(value: unknown): value is ListScrollAnchorRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return typeof r.queryKey === 'string' && r.queryKey.length > 0
    && isFiniteNonNegative(r.scrollTop)
    && (r.anchorId === null || (typeof r.anchorId === 'string' && r.anchorId.length > 0))
    && typeof r.anchorIndex === 'number' && Number.isInteger(r.anchorIndex) && r.anchorIndex >= -1
    && isFiniteNonNegative(r.anchorOffsetPx)
    && isFiniteNonNegative(r.capturedAt);
}

/** sessionStorage-backed (with safe in-memory no-op fallback) per-scope anchor store. */
export function createListScrollAnchorStore(options?: {
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  prefix?: string;
}): ListScrollAnchorStore {
  const prefix = options?.prefix ?? 'acf.list-scroll-anchor.v1';
  let storage = options?.storage;
  if (storage === undefined) {
    try {
      storage = globalThis.sessionStorage ?? null;
    } catch {
      storage = null;
    }
  }
  const keyFor = (scopeKey: string): string | null =>
    typeof scopeKey === 'string' && scopeKey ? `${prefix}:${scopeKey}` : null;
  return {
    save(scopeKey, record) {
      const key = keyFor(scopeKey);
      if (!key || !record || !isValidRecord(record)) return false;
      if (!storage) return false;
      try {
        storage.setItem(key, JSON.stringify(record));
        return true;
      } catch {
        return false;
      }
    },
    load(scopeKey) {
      const key = keyFor(scopeKey);
      if (!key || !storage) return null;
      try {
        const raw = storage.getItem(key);
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        return isValidRecord(parsed) ? parsed : null;
      } catch {
        return null;
      }
    },
    invalidate(scopeKey) {
      const key = keyFor(scopeKey);
      if (!key || !storage) return;
      try {
        storage.removeItem(key);
      } catch {
        // storage unavailable: no-op
      }
    },
  };
}