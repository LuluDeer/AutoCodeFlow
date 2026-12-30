import { describe, it, expect } from 'vitest';
import {
  captureListScrollAnchor,
  createListScrollAnchorStore,
  listQueryKey,
  needsScrollRestore,
  resolveListScrollRestore,
  type ListQuerySnapshot,
  type ListRowPosition,
} from './list-scroll-anchor';

const BASE_QUERY: ListQuerySnapshot = {
  scopeKey: 'employee-list',
  filterKey: 'q=|status=|project=all',
  sortKey: 'default',
  page: 1,
  pageSize: 20,
  version: 1,
};

const ROWS: ListRowPosition[] = [
  { id: 'emp-1', topPx: 0, heightPx: 64 },
  { id: 'emp-2', topPx: 64, heightPx: 64 },
  { id: 'emp-3', topPx: 128, heightPx: 64 },
  { id: 'emp-4', topPx: 192, heightPx: 64 },
];

describe('list-scroll-anchor pure model', () => {
  it('computes a stable query fingerprint and rejects invalid inputs', () => {
    const key = listQueryKey(BASE_QUERY);
    expect(key).toBe(listQueryKey({ ...BASE_QUERY }));
    expect(key.length).toBeGreaterThan(0);
    expect(listQueryKey({ ...BASE_QUERY, scopeKey: '' })).toBe('');
    expect(listQueryKey({ ...BASE_QUERY, page: 0 })).toBe('');
    expect(listQueryKey({ ...BASE_QUERY, version: Number.NaN })).toBe('');
    expect(listQueryKey({ ...BASE_QUERY, pageSize: 1.5 })).toBe('');
  });

  it('captures the first visible row as anchor with its offset', () => {
    const key = listQueryKey(BASE_QUERY);
    const record = captureListScrollAnchor({ queryKey: key, scrollTop: 180, rows: ROWS, capturedAt: 123 });
    expect(record).toEqual({
      queryKey: key,
      scrollTop: 180,
      anchorId: 'emp-3',
      anchorIndex: 2,
      anchorOffsetPx: 52,
      capturedAt: 123,
    });
  });

  it('falls back to raw scrollTop with no anchor when no row is visible or rows are invalid', () => {
    const key = listQueryKey(BASE_QUERY);
    const pastEnd = captureListScrollAnchor({ queryKey: key, scrollTop: 900, rows: ROWS });
    expect(pastEnd?.anchorId).toBeNull();
    expect(pastEnd?.anchorIndex).toBe(-1);
    expect(pastEnd?.scrollTop).toBe(900);
    const noRows = captureListScrollAnchor({ queryKey: key, scrollTop: 120, rows: [] });
    expect(noRows?.anchorId).toBeNull();
    expect(noRows?.scrollTop).toBe(120);
    expect(captureListScrollAnchor({ queryKey: '', scrollTop: 10, rows: ROWS })).toBeNull();
  });

  it('restores by anchor row position when returning to the same query', () => {
    const key = listQueryKey(BASE_QUERY);
    const record = captureListScrollAnchor({ queryKey: key, scrollTop: 180, rows: ROWS });
    // Current render shifts row tops by +32px: anchor-relative restore follows the row.
    const shiftedRows = ROWS.map((r) => ({ ...r, topPx: r.topPx + 32 }));
    expect(resolveListScrollRestore({ record, queryKey: key, rows: shiftedRows })).toEqual({
      scrollTop: 212,
      anchorId: 'emp-3',
    });
  });

  it('falls back to scrollTop when record has no anchor', () => {
    const key = listQueryKey(BASE_QUERY);
    const record = captureListScrollAnchor({ queryKey: key, scrollTop: 75, rows: [] });
    expect(resolveListScrollRestore({ record, queryKey: key, rows: [] })).toEqual({
      scrollTop: 75,
      anchorId: null,
    });
  });

  it('invalidates on filter, sort, page, size or version change', () => {
    const key = listQueryKey(BASE_QUERY);
    const record = captureListScrollAnchor({ queryKey: key, scrollTop: 180, rows: ROWS });
    const changes: ListQuerySnapshot[] = [
      { ...BASE_QUERY, filterKey: 'q=abc|status=|project=all' },
      { ...BASE_QUERY, sortKey: 'updatedAt-desc' },
      { ...BASE_QUERY, page: 2 },
      { ...BASE_QUERY, pageSize: 50 },
      { ...BASE_QUERY, version: 2 },
    ];
    for (const changed of changes) {
      expect(resolveListScrollRestore({ record, queryKey: listQueryKey(changed), rows: ROWS })).toBeNull();
    }
    expect(resolveListScrollRestore({ record: null, queryKey: key, rows: ROWS })).toBeNull();
    expect(resolveListScrollRestore({ record, queryKey: '', rows: ROWS })).toBeNull();
  });

  it('does not restore a stale anchor whose row disappeared', () => {
    const key = listQueryKey(BASE_QUERY);
    const record = captureListScrollAnchor({ queryKey: key, scrollTop: 180, rows: ROWS });
    expect(resolveListScrollRestore({ record, queryKey: key, rows: ROWS.slice(0, 2) })).toBeNull();
  });

  it('skips repeated restores to the same scrollTop (idempotent)', () => {
    expect(needsScrollRestore(180, 180)).toBe(false);
    expect(needsScrollRestore(180, 180.5)).toBe(false);
    expect(needsScrollRestore(180, 212)).toBe(true);
    expect(needsScrollRestore(Number.NaN, 100)).toBe(false);
  });

  it('store round-trips valid records and fails closed on corrupt or invalid data', () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v); },
      removeItem: (k: string) => { mem.delete(k); },
    };
    const store = createListScrollAnchorStore({ storage });
    const key = listQueryKey(BASE_QUERY);
    const record = captureListScrollAnchor({ queryKey: key, scrollTop: 180, rows: ROWS });
    expect(record).not.toBeNull();
    expect(store.save('employee-list', record)).toBe(true);
    expect(store.load('employee-list')).toEqual(record);
    mem.set('acf.list-scroll-anchor.v1:employee-list', '{broken');
    expect(store.load('employee-list')).toBeNull();
    mem.set('acf.list-scroll-anchor.v1:employee-list', JSON.stringify({ ...record, scrollTop: -5 }));
    expect(store.load('employee-list')).toBeNull();
    expect(store.save('employee-list', null)).toBe(false);
    store.invalidate('employee-list');
    expect(store.load('employee-list')).toBeNull();
  });
});