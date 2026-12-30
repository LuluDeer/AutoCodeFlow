/**
 * TaskListPage row-selection controller backed by lib/list-selection.ts.
 * Keeps antd v6 selection gestures (shift range / additive / header all-none-invert)
 * mapped onto the pure model without weakening batch confirmation or undo semantics.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import type { TableRowSelection } from 'antd/es/table/interface';
import {
  EMPTY_LIST_SELECTION,
  createListSelectionState,
  flipAllFiltered,
  listSelectionSummary,
  normalizeSelectionIds,
  resolveBulkAction,
  selectAllFiltered,
  updateListSelection,
  type ListSelectionState,
} from '../../lib/list-selection';

interface PendingGesture {
  readonly id: string;
  readonly shift: boolean;
  readonly additive: boolean;
}

export interface UseTaskListSelectionParams {
  readonly pageIds: readonly string[];
  readonly filteredIds: readonly string[];
  readonly columnWidth?: number;
  readonly applies?: (id: string) => boolean;
  readonly isInTargetState?: (id: string) => boolean;
}

export function useTaskListSelection<T extends { id: string }>({
  pageIds,
  filteredIds,
  columnWidth,
  applies,
  isInTargetState,
}: UseTaskListSelectionParams) {
  const [selection, setSelection] = useState<ListSelectionState>(EMPTY_LIST_SELECTION);
  const gestureRef = useRef<PendingGesture | null>(null);

  const clear = useCallback(() => setSelection(EMPTY_LIST_SELECTION), []);
  const setFailedIds = useCallback((ids: readonly unknown[]) => {
    setSelection(createListSelectionState(ids));
  }, []);
  const selectAcross = useCallback((ids: readonly unknown[]) => {
    setSelection(selectAllFiltered(ids));
  }, []);
  /** Additive toggle used by keyboard Space/Enter row selection. */
  const toggleId = useCallback((id: string) => {
    setSelection((prev) => updateListSelection(prev, { id, additive: true }, pageIds));
  }, [pageIds]);

  const rowSelection = useMemo<TableRowSelection<T>>(() => ({
    selectedRowKeys: [...selection.selectedIds],
    // across 选中集含非当前页 id，需让 antd 保留这些 key 而不静默裁掉。
    preserveSelectedRowKeys: selection.across,
    ...(columnWidth === undefined ? {} : { columnWidth }),
    onSelect: (record, _selected, _rows, nativeEvent) => {
      const ev = nativeEvent as MouseEvent | undefined;
      gestureRef.current = {
        id: record.id,
        shift: Boolean(ev?.shiftKey),
        additive: Boolean(ev?.ctrlKey || ev?.metaKey),
      };
    },
    onChange: (keys, _rows, info) => {
      const gesture = gestureRef.current;
      gestureRef.current = null;
      if (info.type === 'none') {
        setSelection(EMPTY_LIST_SELECTION);
        return;
      }
      if (info.type === 'all') {
        // antd 表头复选框在全选态再点会给 all + 空 keys（取消全选）。
        setSelection(keys.length === 0 ? EMPTY_LIST_SELECTION : selectAllFiltered(filteredIds));
        return;
      }
      if (info.type === 'invert') {
        setSelection((prev) => flipAllFiltered(prev, filteredIds, 'invert'));
        return;
      }
      if (info.type === 'multiple') {
        // antd v6 默认 checkStrictly=true：shift 范围由 antd 的 multipleSelect 算出，
        // 这里直接采纳其 keys（不再按单 id 覆盖）。
        setSelection(createListSelectionState(keys));
        return;
      }
      const id = gesture?.id ?? normalizeSelectionIds(keys)[0];
      if (!id) return;
      if (gesture?.shift) {
        setSelection((prev) => updateListSelection(prev, { id, shift: true }, pageIds));
        return;
      }
      // antd 的受控勾选框默认是逐行 toggle（非 replace）；保持既有行为。
      setSelection((prev) => updateListSelection(prev, { id, additive: true }, pageIds));
    },
  }), [selection, pageIds, filteredIds, columnWidth]);

  const bulk = useMemo(
    () => resolveBulkAction(selection.selectedIds, applies ?? (() => true), isInTargetState ?? (() => false)),
    [selection.selectedIds, applies, isInTargetState],
  );

  const selectedIds = useMemo(() => [...selection.selectedIds], [selection.selectedIds]);

  return {
    selection,
    selectedIds,
    bulk,
    summary: listSelectionSummary(selection, filteredIds),
    rowSelection,
    clear,
    setFailedIds,
    selectAcross,
    toggleId,
  };
}
