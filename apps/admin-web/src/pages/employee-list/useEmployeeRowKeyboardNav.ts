/**
 * R107-U2: roving-tabindex keyboard navigation for EmployeeListPage rows.
 *
 * Reuses the pure index/key helpers from task-list/row-keyboard-nav.ts without
 * changing their semantics. EmployeeListPage has no batch action bar, so the
 * keyboard selection state lives here (aria-selected + highlighted row) rather
 * than adding a checkbox column that would alter the table geometry.
 */
import { useCallback, useState } from 'react';
import type React from 'react';
import {
  nextRowFocusIndex,
  rowKeyboardDirection,
  shouldHandleRowKeyboardKey,
} from '../task-list/row-keyboard-nav';

export interface EmployeeRowKeyboardOptions {
  rowIds: string[];
}

export type EmployeeRowKeyboardProps = React.HTMLAttributes<HTMLElement> & {
  'data-row-focus'?: string;
};

export function useEmployeeRowKeyboardNav(
  { rowIds }: EmployeeRowKeyboardOptions,
): (record: { id: string }) => EmployeeRowKeyboardProps {
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const [focusSource, setFocusSource] = useState<'keyboard' | 'pointer'>('keyboard');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // 焦点行越界（筛选/分页/删除后）回退首行，保证永远恰好一个 tab stop。
  const activeIndex =
    focusIndex !== null && focusIndex >= 0 && focusIndex < rowIds.length ? focusIndex : 0;

  return useCallback((record: { id: string }): EmployeeRowKeyboardProps => {
    const index = rowIds.indexOf(record.id);
    const isFocusedRow = index >= 0 && index === activeIndex;
    return {
      className: 'acf-employee-row-keyboard',
      'aria-selected': selectedIds.includes(record.id),
      tabIndex: isFocusedRow ? 0 : -1,
      'data-row-focus': isFocusedRow ? focusSource : undefined,
      onMouseDown: () => setFocusSource('pointer'),
      onFocus: (event) => {
        if (event.target === event.currentTarget && index >= 0) setFocusIndex(index);
      },
      onKeyDown: (event) => {
        if (!shouldHandleRowKeyboardKey(event.target, event.currentTarget)) return;
        const direction = rowKeyboardDirection(event.key);
        if (direction) {
          event.preventDefault();
          const rows = Array.from(
            event.currentTarget.parentElement?.querySelectorAll<HTMLTableRowElement>('tr[data-row-key]') ?? [],
          );
          const next = nextRowFocusIndex(index, rows.length, direction);
          if (next === null) return;
          setFocusIndex(next);
          setFocusSource('keyboard');
          rows[next]?.focus();
          return;
        }
        if (event.key === ' ' || event.key === 'Enter') {
          event.preventDefault();
          setFocusSource('keyboard');
          setSelectedIds((prev) =>
            prev.includes(record.id) ? prev.filter((id) => id !== record.id) : [...prev, record.id],
          );
        }
      },
    };
  }, [rowIds, activeIndex, selectedIds, focusSource]);
}
