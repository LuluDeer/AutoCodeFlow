/**
 * R106-T3: React wiring for deterministic focus fallback after a list row is removed.
 * Pure decision/application logic lives in lib/focus-fallback.ts.
 */
import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import {
  applyFocusFallback,
  resolveFocusFallback,
  type FocusFallbackDecision,
} from '../../lib/focus-fallback';

export function useEmployeeListFocusFallback(
  filtered: readonly { id: string }[],
  tableBodyRef: RefObject<HTMLDivElement | null>,
): (rowCount: number, deletedIndex: number) => void {
  const pendingFocusRef = useRef<FocusFallbackDecision | null>(null);

  useEffect(() => {
    const decision = pendingFocusRef.current;
    if (!decision) return;
    pendingFocusRef.current = null;
    const tableRows = Array.from(
      tableBodyRef.current?.querySelectorAll<HTMLElement>('tr[data-row-key]') ?? [],
    );
    applyFocusFallback(decision, { rows: tableRows, container: tableBodyRef.current });
  }, [filtered, tableBodyRef]);

  return useCallback((rowCount: number, deletedIndex: number) => {
    pendingFocusRef.current = resolveFocusFallback({ rowCount, deletedIndex });
  }, []);
}