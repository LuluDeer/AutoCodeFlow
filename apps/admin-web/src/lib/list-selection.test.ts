import { describe, expect, it } from 'vitest';
import {
  EMPTY_LIST_SELECTION,
  areListSelectionsEqual,
  createListSelectionState,
  flipAllFiltered,
  getListSelectionIntent,
  isValidSelectionId,
  listSelectionSummary,
  narrowMixedSelection,
  normalizeSelectionIds,
  pruneListSelection,
  resolveBulkAction,
  selectAllFiltered,
  updateListSelection,
} from './list-selection';

const ids = ['a', 'b', 'c', 'd', 'e'];

describe('id normalization (fail-closed)', () => {
  it('rejects non-strings, blanks, control chars, NUL and oversized ids', () => {
    expect(isValidSelectionId('')).toBe(false);
    expect(isValidSelectionId(' pad')).toBe(false);
    expect(isValidSelectionId('a\u0000b')).toBe(false);
    expect(isValidSelectionId('a\nb')).toBe(false);
    expect(isValidSelectionId(42)).toBe(false);
    expect(isValidSelectionId('x'.repeat(257))).toBe(false);
    expect(isValidSelectionId('task-1')).toBe(true);
  });

  it('deduplicates while preserving first-seen order and drops invalid ids', () => {
    expect(normalizeSelectionIds(['b', 'a', 'b', '', 'c', 'a', ' d ', 'c'])).toEqual(['b', 'a', 'c']);
  });

  it('does not mutate state on an invalid gesture id', () => {
    const state = createListSelectionState(['a', 'b']);
    expect(updateListSelection(state, { id: '  invalid ', shift: true }, ids)).toBe(state);
    expect(updateListSelection(state, { id: '' }, ids)).toBe(state);
  });
});

describe('selection intent and single gestures', () => {
  it('shift takes precedence over additive; additive means toggle; plain means replace', () => {
    expect(getListSelectionIntent({ shift: true, additive: true })).toBe('range');
    expect(getListSelectionIntent({ shift: false, additive: true })).toBe('toggle');
    expect(getListSelectionIntent({ shift: false, additive: false })).toBe('replace');
  });

  it('plain click replaces selection, anchor and across', () => {
    const state = selectAllFiltered(ids);
    expect(updateListSelection(state, { id: 'c' }, ids)).toEqual({
      selectedIds: ['c'], anchorId: 'c', across: false,
    });
  });

  it('additive toggle adds and removes without dropping the rest', () => {
    const first = createListSelectionState(['a']);
    const added = updateListSelection(first, { id: 'd', additive: true }, ids);
    expect(added.selectedIds).toEqual(['a', 'd']);
    expect(added.anchorId).toBe('d');
    const removed = updateListSelection(added, { id: 'a', additive: true }, ids);
    expect(removed.selectedIds).toEqual(['d']);
    expect(removed.across).toBe(false);
  });
});

describe('anchor + shift range selection', () => {
  it('selects an inclusive range forward from the anchor', () => {
    const anchor = updateListSelection(EMPTY_LIST_SELECTION, { id: 'b' }, ids);
    const ranged = updateListSelection(anchor, { id: 'd', shift: true }, ids);
    expect(ranged.selectedIds).toEqual(['b', 'c', 'd']);
    expect(ranged.anchorId).toBe('d');
  });

  it('selects an inclusive range backward from the anchor', () => {
    const anchor = updateListSelection(EMPTY_LIST_SELECTION, { id: 'd' }, ids);
    const ranged = updateListSelection(anchor, { id: 'b', shift: true }, ids);
    expect(ranged.selectedIds).toEqual(['b', 'c', 'd']);
  });

  it('supports excluding the anchor endpoint when requested', () => {
    const anchor = updateListSelection(EMPTY_LIST_SELECTION, { id: 'b' }, ids);
    const ranged = updateListSelection(anchor, { id: 'e', shift: true, includeAnchor: false }, ids);
    expect(ranged.selectedIds).toEqual(['c', 'd', 'e']);
    expect(ranged.anchorId).toBe('e');
  });

  it('Ctrl+Shift keeps the previous selection as an additive range', () => {
    const base = createListSelectionState(['a', 'e']);
    const anchor = updateListSelection(base, { id: 'b', additive: true }, ids);
    const ranged = updateListSelection(anchor, { id: 'd', shift: true, additive: true }, ids);
    expect(ranged.selectedIds).toEqual(['a', 'e', 'b', 'c', 'd']);
  });

  it('falls back to a single pick when anchor or target is absent from visible ids', () => {
    const anchor = createListSelectionState(['ghost']);
    const ranged = updateListSelection(anchor, { id: 'c', shift: true }, ids);
    expect(ranged.selectedIds).toEqual(['c']);
    expect(ranged.anchorId).toBe('c');
  });
});

describe('across filtered set and header flip', () => {
  it('selectAllFiltered selects the whole filtered set across pages and marks across', () => {
    const filtered = ['t-1', 't-2', 't-3', 't-4'];
    const state = selectAllFiltered(filtered);
    expect(state.selectedIds).toEqual(filtered);
    expect(state.across).toBe(true);
    expect(state.anchorId).toBe('t-1');
    const summary = listSelectionSummary(state, ['t-1', 't-2']);
    expect(summary.allFilteredSelected).toBe(true);
    expect(summary.selectedCount).toBe(4);
    expect(summary.selectedInFiltered).toBe(2);
    expect(summary.offFilterCount).toBe(2);
    expect(summary.across).toBe(true);
  });

  it('across is cleared by any individual gesture', () => {
    const state = selectAllFiltered(ids);
    expect(updateListSelection(state, { id: 'a', additive: true }, ids).across).toBe(false);
    expect(updateListSelection(state, { id: 'a', shift: true }, ids).across).toBe(false);
    expect(updateListSelection(state, { id: 'a' }, ids).across).toBe(false);
  });

  it('flipAllFiltered clears when all filtered ids are selected', () => {
    const state = selectAllFiltered(['a', 'b']);
    expect(flipAllFiltered(state, ['a', 'b'])).toEqual({
      selectedIds: [], anchorId: null, across: false,
    });
  });

  it('flipAllFiltered selects all or inverts depending on mode', () => {
    const state = createListSelectionState(['b']);
    expect(flipAllFiltered(state, ids).selectedIds).toEqual(ids);
    expect(flipAllFiltered(state, ids).across).toBe(true);
    expect(flipAllFiltered(state, ids, 'invert').selectedIds).toEqual(['a', 'c', 'd', 'e']);
    expect(flipAllFiltered(state, ids, 'invert').across).toBe(true);
  });

  it('empty filtered set never sets across', () => {
    expect(selectAllFiltered([]).across).toBe(false);
    expect(createListSelectionState(['', '  bad '], true).across).toBe(false);
  });
});

describe('pruning and equality', () => {
  it('prunes unavailable ids, keeps retained collapsed ids and falls back anchor', () => {
    const state = createListSelectionState(['a', 'gone', 'c']);
    const withStaleAnchor = { ...state, anchorId: 'gone' };
    const pruned = pruneListSelection(withStaleAnchor, ['b', 'c'], ['gone'], ['z', 'b']);
    expect(pruned.selectedIds).toEqual(['gone', 'c']);
    expect(pruned.anchorId).toBe('b');
  });

  it('areListSelectionsEqual ignores duplicate/invalid raw ids', () => {
    expect(areListSelectionsEqual(createListSelectionState(['a', 'a', '']), createListSelectionState(['a']))).toBe(true);
    expect(areListSelectionsEqual(createListSelectionState(['a']), createListSelectionState(['b']))).toBe(false);
    expect(areListSelectionsEqual(selectAllFiltered(ids), createListSelectionState(ids, false))).toBe(false);
  });
});

describe('mixed narrowing and bulk action flip', () => {
  it('narrowMixedSelection narrows to actionable ids and reports partialCount', () => {
    const result = narrowMixedSelection(['a', 'b', 'c', 'b', ''], (id) => id !== 'b');
    expect(result.actionableIds).toEqual(['a', 'c']);
    expect(result.excludedIds).toEqual(['b']);
    expect(result.partialCount).toBe(1);
    expect(result.totalSelected).toBe(3);
    expect(result.mode).toBe('partial');
  });

  it('narrowMixedSelection reports all/none correctly', () => {
    expect(narrowMixedSelection(['a', 'b'], () => true).mode).toBe('all');
    expect(narrowMixedSelection(['a', 'b'], () => false).mode).toBe('none');
    expect(narrowMixedSelection(['a', 'b'], () => false).actionableIds).toEqual([]);
  });

  it('mixed selection never yields a dangerous bulk action', () => {
    const mixed = resolveBulkAction(['a', 'b'], (id) => id === 'a', () => false);
    expect(mixed.kind).toBe('mixed');
    expect(mixed.toward).toBe(false);
    expect(mixed.actionableIds).toEqual(['a']);
    expect(mixed.partialCount).toBe(1);
  });

  it('flips bulk action toward revert when all actionable rows already match target state', () => {
    const allPinned = resolveBulkAction(['a', 'b'], () => true, () => true);
    expect(allPinned.kind).toBe('revert');
    expect(allPinned.toward).toBe(true);
    expect(allPinned.partialCount).toBe(0);
    const mixedPinned = resolveBulkAction(['a', 'b'], () => true, (id) => id === 'a');
    expect(mixedPinned.kind).toBe('apply');
    expect(mixedPinned.toward).toBe(false);
  });

  it('empty or invalid selection resolves to empty action', () => {
    expect(resolveBulkAction(['', '  bad '], () => true, () => false).kind).toBe('empty');
    expect(resolveBulkAction([], () => true, () => false).kind).toBe('empty');
  });
});