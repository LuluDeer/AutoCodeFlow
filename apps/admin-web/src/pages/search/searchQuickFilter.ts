/**
 * R90-D2: global search quick-filter enum (R16 pattern).
 *
 * The quick filter is a fixed, closed enum derived from our own search types
 * (all + every SearchType), NOT a free-form value. URL stays the single source
 * of truth: a single picked type maps to `?types=<type>`, "all" maps to no types param.
 */
import { SEARCH_TYPES, type SearchGroup, type SearchType } from './types';

export const SEARCH_QUICK_FILTERS = ['all', ...SEARCH_TYPES] as const;

export type SearchQuickFilter = 'all' | SearchType;

/** Derive the active quick filter from the URL-driven type selection. */
export function quickFilterFromTypes(types: SearchType[]): SearchQuickFilter | null {
  if (types.length >= SEARCH_TYPES.length) return 'all';
  if (types.length === 1) return types[0];
  return null;
}

/** Inverse mapping: the type selection a quick filter stands for. */
export function typesForQuickFilter(filter: SearchQuickFilter): SearchType[] {
  return filter === 'all' ? [...SEARCH_TYPES] : [filter];
}

/** Keep only groups matching the quick filter; "all" is the identity. */
export function applySearchQuickFilter(groups: SearchGroup[], filter: SearchQuickFilter): SearchGroup[] {
  if (filter === 'all') return groups;
  return groups.filter((group) => group.type === filter);
}
