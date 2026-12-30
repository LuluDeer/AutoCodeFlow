/**
 * R106-T2: roving-tabindex keyboard navigation for TaskListPage rows.
 *
 * Keeps TaskListPage under its size-cap baseline by owning the focus state,
 * the onRow prop builder and DOM focus traversal. Pure index math lives in
 * row-keyboard-nav.ts; selection is injected via onToggle so the page keeps
 * a single selection source (useTaskListSelection).
 */
import { useCallback, useState } from 'react';
import type React from 'react';
import {
  nextRowFocusIndex,
  rowKeyboardDirection,
  shouldHandleRowKeyboardKey,
} from './row-keyboard-nav';

export interface TaskRowKeyboardOptions {
  rowIds: string[];
  selectedIds: string[];
  onToggle: (id: string) => void;
}

export type TaskRowKeyboardProps = React.HTMLAttributes<HTMLElement> & {
  'data-row-focus'?: string;
};

export function useTaskRowKeyboardNav(
  { rowIds, selectedIds, onToggle }: TaskRowKeyboardOptions,
): (record: { id: string }) => TaskRowKeyboardProps {
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const [focusSource, setFocusSource] = useState<'keyboard' | 'pointer'>('keyboard');
  // 焦点行越界（筛选/分页/删除后）回退首行，保证永远恰好一个 tab stop。
  const activeIndex =
    focusIndex !== null && focusIndex >= 0 && focusIndex < rowIds.length ? focusIndex : 0;

  return useCallback((record: { id: string }): TaskRowKeyboardProps => {
    const index = rowIds.indexOf(record.id);
    const isFocusedRow = index >= 0 && index === activeIndex;
    return {
      className: 'acf-task-row-keyboard',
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
          onToggle(record.id);
        }
      },
    };
  }, [rowIds, activeIndex, selectedIds, focusSource, onToggle]);
}
