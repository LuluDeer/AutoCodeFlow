/**
 * R107-U1: React wiring for list scroll anchor on TaskListPage.
 * Pure model lives in lib/list-scroll-anchor.ts; this hook owns DOM measurement,
 * query fingerprint and sessionStorage-backed persistence for task-list scope.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  captureListScrollAnchor,
  createListScrollAnchorStore,
  listQueryKey,
  needsScrollRestore,
  resolveListScrollRestore,
  type ListRowPosition,
} from '../../lib/list-scroll-anchor';

const SCROLL_ANCHOR_SCOPE = 'task-list';

export function useTaskListScrollAnchor(options: {
  search: string;
  statusFilter?: string;
  triggerFilter?: string;
  lastStatusFilter?: string;
  stablePaging: boolean;
  cursorIndex: number;
  page: number;
  pageSize: number;
  enabled: boolean;
}): {
  tableBodyRef: React.RefObject<HTMLDivElement | null>;
  captureAnchor: () => void;
} {
  // Debounced search, all filters, cursor mode/index and pagination form the exact
  // query fingerprint; any change invalidates the stored anchor (fail-closed).
  const queryKey = useMemo(() => listQueryKey({
    scopeKey: SCROLL_ANCHOR_SCOPE,
    filterKey: JSON.stringify([
      options.search,
      options.statusFilter ?? '',
      options.triggerFilter ?? '',
      options.lastStatusFilter ?? '',
      options.stablePaging,
      options.cursorIndex,
    ]),
    sortKey: 'default',
    page: options.page,
    pageSize: options.pageSize,
    version: 1,
  }), [options.search, options.statusFilter, options.triggerFilter, options.lastStatusFilter,
    options.stablePaging, options.cursorIndex, options.page, options.pageSize]);

  const anchorStore = useMemo(() => createListScrollAnchorStore(), []);
  const tableBodyRef = useRef<HTMLDivElement | null>(null);
  const queryKeyRef = useRef(queryKey);
  queryKeyRef.current = queryKey;

  const measureRows = useCallback((): ListRowPosition[] => {
    const nodes = tableBodyRef.current?.querySelectorAll<HTMLTableRowElement>('tr[data-row-key]');
    if (!nodes) return [];
    const positions: ListRowPosition[] = [];
    nodes.forEach((node) => {
      const rect = node.getBoundingClientRect();
      positions.push({
        id: node.getAttribute('data-row-key') || '',
        topPx: rect.top,
        heightPx: rect.height,
      });
    });
    return positions;
  }, []);

  const captureAnchor = useCallback(() => {
    const key = queryKeyRef.current;
    if (!key) return;
    const record = captureListScrollAnchor({
      queryKey: key,
      scrollTop: window.scrollY,
      rows: measureRows(),
      capturedAt: Date.now(),
    });
    if (!record) return;
    // Never downgrade an anchored record to an anchorless fallback (e.g. DOM detached on unmount).
    const previous = anchorStore.load(SCROLL_ANCHOR_SCOPE);
    if (!record.anchorId && previous?.anchorId && previous.queryKey === key) return;
    anchorStore.save(SCROLL_ANCHOR_SCOPE, record);
  }, [anchorStore, measureRows]);

  useEffect(() => {
    const onScroll = () => captureAnchor();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      captureAnchor();
    };
  }, [captureAnchor]);

  useEffect(() => {
    if (!queryKey) return;
    const stored = anchorStore.load(SCROLL_ANCHOR_SCOPE);
    if (stored && stored.queryKey !== queryKey) anchorStore.invalidate(SCROLL_ANCHOR_SCOPE);
    if (!options.enabled) return;
    const restore = resolveListScrollRestore({ record: stored, queryKey, rows: measureRows() });
    if (restore && needsScrollRestore(window.scrollY, restore.scrollTop)) {
      window.scrollTo(0, restore.scrollTop);
    }
  }, [anchorStore, measureRows, options.enabled, queryKey]);

  return { tableBodyRef, captureAnchor };
}