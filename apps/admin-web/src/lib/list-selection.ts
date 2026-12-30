/**
 * Pure list-selection model (no UI wiring).
 * Patterns: R15 list-multi-selection (intent / anchor / additive range / prune),
 * R16 history-selection (across filtered set / mixed narrowing / section state),
 * R16 batchActions (toward-target flip / partial applicability count).
 *
 * All id inputs are normalized fail-closed: invalid ids are dropped and duplicates
 * are removed while preserving first-seen order; invalid gestures do not mutate state.
 */

export type ListSelectionIntent = 'replace' | 'toggle' | 'range';
export type BulkActionKind = 'apply' | 'revert' | 'mixed' | 'empty';

export interface ListSelectionState {
  readonly selectedIds: readonly string[];
  readonly anchorId: string | null;
  /** True immediately after selecting the whole current filtered set across pages. */
  readonly across: boolean;
}

export interface ListSelectionGesture {
  readonly id: string;
  /** Ctrl/Meta additive toggle; shift takes precedence over additive. */
  readonly additive?: boolean;
  readonly shift?: boolean;
  /** Range endpoints; defaults to inclusive of the anchor. */
  readonly includeAnchor?: boolean;
}

export interface NarrowedSelection {
  readonly actionableIds: readonly string[];
  readonly excludedIds: readonly string[];
  readonly partialCount: number;
  readonly totalSelected: number;
  readonly mode: 'all' | 'partial' | 'none';
}

export interface BulkActionResolution extends NarrowedSelection {
  readonly kind: BulkActionKind;
  /** True when every selected actionable row is already in the target state. */
  readonly toward: boolean;
}

export const EMPTY_LIST_SELECTION: ListSelectionState = Object.freeze({
  selectedIds: Object.freeze([]) as readonly string[],
  anchorId: null,
  across: false,
});

const MAX_SELECTION_ID_LENGTH = 256;

export function isValidSelectionId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  if (id.length === 0 || id.length > MAX_SELECTION_ID_LENGTH) return false;
  if (id.trim().length !== id.length) return false;
  for (let i = 0; i < id.length; i += 1) {
    const code = id.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

export function normalizeSelectionIds(ids: readonly unknown[]): string[] {
  if (!Array.isArray(ids)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (!isValidSelectionId(raw) || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

export function createListSelectionState(ids: readonly unknown[] = [], across = false): ListSelectionState {
  const selectedIds = normalizeSelectionIds(ids);
  return {
    selectedIds,
    anchorId: selectedIds.length > 0 ? selectedIds[selectedIds.length - 1] : null,
    across: selectedIds.length > 0 && across,
  };
}

/** Shift wins over additive; otherwise additive means toggle, plain click means replace. */
export function getListSelectionIntent(gesture: Pick<ListSelectionGesture, 'shift' | 'additive'>): ListSelectionIntent {
  if (gesture.shift) return 'range';
  if (gesture.additive) return 'toggle';
  return 'replace';
}

export function updateListSelection(
  state: ListSelectionState,
  gesture: ListSelectionGesture,
  orderedIds: readonly string[],
): ListSelectionState {
  if (!isValidSelectionId(gesture.id)) return state;
  const current = normalizeSelectionIds(state.selectedIds);
  const visible = normalizeSelectionIds(orderedIds);
  const intent = getListSelectionIntent(gesture);

  if (intent === 'replace') {
    return { selectedIds: [gesture.id], anchorId: gesture.id, across: false };
  }

  if (intent === 'toggle') {
    const exists = current.includes(gesture.id);
    const next = exists ? current.filter((id) => id !== gesture.id) : [...current, gesture.id];
    return {
      selectedIds: next,
      anchorId: gesture.id,
      across: false,
    };
  }

  // Range: anchor and target must both be visible; otherwise fail-closed to a single pick.
  const anchorId = state.anchorId && visible.includes(state.anchorId) ? state.anchorId : gesture.id;
  const from = visible.indexOf(anchorId);
  const to = visible.indexOf(gesture.id);
  if (from < 0 || to < 0) {
    return { selectedIds: [gesture.id], anchorId: gesture.id, across: false };
  }
  const [low, high] = from <= to ? [from, to] : [to, from];
  const slice = visible.slice(low, high + 1);
  const rangeIds = gesture.includeAnchor === false
    ? slice.filter((id) => id !== anchorId)
    : slice;
  const base = gesture.additive ? current : [];
  const merged = normalizeSelectionIds([...base, ...rangeIds]);
  return { selectedIds: merged, anchorId: gesture.id, across: false };
}

/** Select the entire current filtered set (across pages), not just the visible page. */
export function selectAllFiltered(filteredIds: readonly unknown[]): ListSelectionState {
  const ids = normalizeSelectionIds(filteredIds);
  return {
    selectedIds: ids,
    anchorId: ids.length > 0 ? ids[0] : null,
    across: ids.length > 0,
  };
}

/** Flip the header checkbox: clear when all filtered ids are selected, else select/invert. */
export function flipAllFiltered(
  state: ListSelectionState,
  filteredIds: readonly unknown[],
  mode: 'clear' | 'invert' = 'clear',
): ListSelectionState {
  const filtered = normalizeSelectionIds(filteredIds);
  const selected = new Set(normalizeSelectionIds(state.selectedIds));
  const allSelected = filtered.length > 0 && filtered.every((id) => selected.has(id));
  if (allSelected) return { selectedIds: [], anchorId: null, across: false };
  const next = mode === 'invert' ? filtered.filter((id) => !selected.has(id)) : filtered;
  return createListSelectionState(next, true);
}

/** Prune ids that left the available set; keep optional retained (collapsed) ids. */
export function pruneListSelection(
  state: ListSelectionState,
  availableIds: readonly unknown[],
  retainedIds: readonly unknown[] = [],
  fallbackAnchorIds: readonly unknown[] = [],
): ListSelectionState {
  const available = new Set(normalizeSelectionIds(availableIds));
  const retained = new Set(normalizeSelectionIds(retainedIds));
  const kept = normalizeSelectionIds(state.selectedIds).filter((id) => available.has(id) || retained.has(id));
  const anchor = state.anchorId && available.has(state.anchorId)
    ? state.anchorId
    : (normalizeSelectionIds(fallbackAnchorIds).find((id) => available.has(id)) ?? kept.find((id) => available.has(id)) ?? null);
  const filteredAvailable = normalizeSelectionIds(availableIds);
  const across = state.across && kept.length === filteredAvailable.length && filteredAvailable.every((id) => kept.includes(id));
  return { selectedIds: kept, anchorId: anchor, across };
}

/** Narrow a mixed selection to actionable ids and report the partial applicability count. */
export function narrowMixedSelection(
  selectedIds: readonly unknown[],
  applies: (id: string) => boolean,
): NarrowedSelection {
  const selected = normalizeSelectionIds(selectedIds);
  const actionableIds = selected.filter(applies);
  const excludedIds = selected.filter((id) => !applies(id));
  const partialCount = excludedIds.length;
  return {
    actionableIds,
    excludedIds,
    partialCount,
    totalSelected: selected.length,
    mode: actionableIds.length === 0 ? 'none' : partialCount > 0 ? 'partial' : 'all',
  };
}

/**
 * Resolve a bulk action toward a target state (R16 toward / partialCount / mixed).
 * Mixed selections never produce a dangerous action until narrowed.
 */
export function resolveBulkAction(
  selectedIds: readonly unknown[],
  applies: (id: string) => boolean,
  isInTargetState: (id: string) => boolean,
): BulkActionResolution {
  const narrowed = narrowMixedSelection(selectedIds, applies);
  if (narrowed.mode === 'none') return { ...narrowed, kind: 'empty', toward: false };
  if (narrowed.mode === 'partial') return { ...narrowed, kind: 'mixed', toward: false };
  const toward = narrowed.actionableIds.every(isInTargetState);
  return { ...narrowed, kind: toward ? 'revert' : 'apply', toward };
}

export function areListSelectionsEqual(a: ListSelectionState, b: ListSelectionState): boolean {
  const left = normalizeSelectionIds(a.selectedIds);
  const right = normalizeSelectionIds(b.selectedIds);
  return a.anchorId === b.anchorId && a.across === b.across
    && left.length === right.length && left.every((id, i) => id === right[i]);
}

export function listSelectionSummary(state: ListSelectionState, filteredIds: readonly unknown[]) {
  const selected = normalizeSelectionIds(state.selectedIds);
  const filtered = normalizeSelectionIds(filteredIds);
  const selectedSet = new Set(selected);
  const selectedInFiltered = filtered.filter((id) => selectedSet.has(id)).length;
  const offFilterCount = selected.length - selectedInFiltered;
  return {
    selectedCount: selected.length,
    filteredCount: filtered.length,
    selectedInFiltered,
    offFilterCount,
    allFilteredSelected: filtered.length > 0 && selectedInFiltered === filtered.length,
    across: state.across,
  };
}