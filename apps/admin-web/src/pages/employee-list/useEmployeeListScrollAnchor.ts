/**
 * R105-S1: React wiring for list scroll anchor (scroll position memory / anchor restore).
 * Pure model lives in lib/list-scroll-anchor.ts; this hook only owns DOM measurement
 * and sessionStorage-backed persistence for EmployeeListPage.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  captureListScrollAnchor,
  createListScrollAnchorStore,
  needsScrollRestore,
  resolveListScrollRestore,
  type ListRowPosition,
} from '../../lib/list-scroll-anchor';

const SCROLL_ANCHOR_SCOPE = 'employee-list';

export function useEmployeeListScrollAnchor(options: {
  queryKey: string;
  enabled: boolean;
}): {
  tableBodyRef: React.RefObject<HTMLDivElement | null>;
  captureAnchor: () => void;
} {
  const anchorStore = useMemo(() => createListScrollAnchorStore(), []);
  const tableBodyRef = useRef<HTMLDivElement | null>(null);
  const queryKeyRef = useRef(options.queryKey);
  queryKeyRef.current = options.queryKey;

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
    const key = options.queryKey;
    if (!key) return;
    const stored = anchorStore.load(SCROLL_ANCHOR_SCOPE);
    // Filter / sort / page / version change invalidates any previously saved position.
    if (stored && stored.queryKey !== key) anchorStore.invalidate(SCROLL_ANCHOR_SCOPE);
    if (!options.enabled) return;
    const restore = resolveListScrollRestore({ record: stored, queryKey: key, rows: measureRows() });
    if (restore && needsScrollRestore(window.scrollY, restore.scrollTop)) {
      window.scrollTo(0, restore.scrollTop);
    }
  }, [anchorStore, measureRows, options.enabled, options.queryKey]);

  return { tableBodyRef, captureAnchor };
}