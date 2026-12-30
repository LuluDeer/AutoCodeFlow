import { describe, expect, it } from 'vitest';
import {
  MAX_WORKBENCH_PANES,
  MIN_PANE_EXTENT_PX,
  PANE_LAYOUT_VERSION,
  PRIMARY_PANE_ID,
  SPLIT_RATIO_DEFAULT,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  clampSplitRatio,
  collectPaneIds,
  confirmRestoredPaneSession,
  countPanes,
  effectiveSplitRatio,
  findPane,
  focusPane,
  hasRestoredUnvalidated,
  insertBeside,
  isPaneTreeValid,
  isPrimaryPaneId,
  layoutFor,
  makePrimaryTree,
  markRestoredUnvalidated,
  normalizeShares,
  paneExtents,
  removePane,
  sanitizePersistedPaneLayout,
  snapshotOf,
  type PaneLayoutSnapshot,
  type PaneNode,
  type PaneSplit,
} from './pane-layout-tree';

function validSnapshot(): PaneLayoutSnapshot {
  const base = snapshotOf(makePrimaryTree())!;
  const withA = insertBeside(base.tree, PRIMARY_PANE_ID, 'pane-a', 'horizontal', 0.6)!;
  const withB = insertBeside(withA, 'pane-a', 'pane-b', 'vertical', 0.4)!;
  return snapshotOf(withB, 'pane-b')!;
}

describe('pane-layout-tree - pure binary layout model (R16/R12 patterns)', () => {
  it('exposes invariant constants', () => {
    expect(PANE_LAYOUT_VERSION).toBe(2);
    expect(MAX_WORKBENCH_PANES).toBe(4);
    expect(SPLIT_RATIO_MIN).toBe(0.25);
    expect(SPLIT_RATIO_MAX).toBe(0.75);
    expect(SPLIT_RATIO_DEFAULT).toBe(0.5);
    expect(MIN_PANE_EXTENT_PX).toBe(160);
    expect(PRIMARY_PANE_ID).toBe('workspace-main');
    expect(isPrimaryPaneId(PRIMARY_PANE_ID)).toBe(true);
    expect(isPrimaryPaneId('pane-a')).toBe(false);
  });

  it('clampSplitRatio clamps [0.25,0.75] and falls back on non-finite', () => {
    expect(clampSplitRatio(0.1)).toBe(0.25);
    expect(clampSplitRatio(0.9)).toBe(0.75);
    expect(clampSplitRatio(0.37)).toBe(0.37);
    expect(clampSplitRatio(Number.NaN)).toBe(0.5);
    expect(clampSplitRatio(Number.POSITIVE_INFINITY)).toBe(0.5);
  });

  it('normalizeShares always sums to 100 with safe bounds', () => {
    expect(normalizeShares([10, 20, 30])).toEqual([50, 20, 30]);
    expect(normalizeShares([Number.NaN, 20])).toEqual([80, 20]);
    expect(normalizeShares([999, 999, 999])).toEqual([34, 33, 33]);
    expect(normalizeShares([])).toEqual([50, 50]);
    for (const sample of [[10, 20, 30], [999, 999, 999], [0, 0]]) {
      expect(normalizeShares(sample).reduce((a, b) => a + b, 0)).toBe(100);
    }
  });

  it('effectiveSplitRatio respects minimum extent on both sides', () => {
    expect(effectiveSplitRatio(0.1, 1000)).toBe(0.25);
    expect(effectiveSplitRatio(0.9, 1000)).toBe(0.75);
    expect(effectiveSplitRatio(0.5, 400, 160)).toBe(0.5);
    expect(effectiveSplitRatio(0.25, 400, 160)).toBe(0.4);
    expect(effectiveSplitRatio(0.5, 200, 160)).toBe(0.5);
    expect(effectiveSplitRatio(0.75, Number.NaN)).toBe(0.75);
  });

  it('paneExtents splits horizontal/vertical axes and preserves total', () => {
    const tree = insertBeside(makePrimaryTree(), PRIMARY_PANE_ID, 'pane-a', 'horizontal', 0.75);
    const extents = paneExtents(tree, 800, 600);
    expect(extents[PRIMARY_PANE_ID]).toEqual({ width: 600, height: 600 });
    expect(extents['pane-a']).toEqual({ width: 200, height: 600 });
    const nested = insertBeside(tree, PRIMARY_PANE_ID, 'pane-b', 'vertical', 0.25);
    const nestedExtents = paneExtents(nested, 800, 600);
    // min extent lifts 0.25 to 160/600; primary keeps 600px width from the outer split.
    expect(nestedExtents[PRIMARY_PANE_ID]).toEqual({ width: 600, height: 160 });
    expect(nestedExtents['pane-b']).toEqual({ width: 600, height: 440 });
    expect(nestedExtents['pane-a'].width + nestedExtents[PRIMARY_PANE_ID].width).toBe(800);
  });

  it('isPaneTreeValid accepts valid trees and rejects every structural violation', () => {
    const valid = validSnapshot().tree;
    expect(isPaneTreeValid(valid)).toBe(true);
    expect(isPaneTreeValid(null)).toBe(false);
    expect(isPaneTreeValid({ type: 'leaf', id: '' })).toBe(false);
    expect(isPaneTreeValid({ type: 'leaf', id: 'pane-a' })).toBe(false);
    expect(isPaneTreeValid({ type: 'split', orientation: 'diagonal', ratio: 0.5, first: makePrimaryTree(), second: { type: 'leaf', id: 'a' } })).toBe(false);
    expect(isPaneTreeValid({ type: 'split', orientation: 'horizontal', ratio: 0.9, first: makePrimaryTree(), second: { type: 'leaf', id: 'a' } })).toBe(false);
    expect(isPaneTreeValid({ type: 'split', orientation: 'horizontal', ratio: Number.NaN, first: makePrimaryTree(), second: { type: 'leaf', id: 'a' } })).toBe(false);
    expect(isPaneTreeValid({ type: 'split', orientation: 'horizontal', ratio: 0.5, first: makePrimaryTree(), second: makePrimaryTree() })).toBe(false);
    expect(isPaneTreeValid({ type: 'leaf', id: PRIMARY_PANE_ID, restoredUnvalidated: 'yes' })).toBe(false);
    let tooMany: PaneNode = makePrimaryTree();
    for (let i = 0; i < MAX_WORKBENCH_PANES; i += 1) {
      tooMany = insertBeside(tooMany, PRIMARY_PANE_ID, `extra-${i}`, 'horizontal', 0.5);
    }
    expect(countPanes(tooMany)).toBe(MAX_WORKBENCH_PANES);
    expect(isPaneTreeValid(tooMany)).toBe(true);
    const overCap = insertBeside(tooMany, 'extra-0', 'overflow', 'vertical', 0.5);
    expect(overCap).toBe(tooMany);
    let deep: PaneNode = { type: 'leaf', id: 'x'.repeat(129) };
    for (let i = 0; i < 30; i += 1) {
      deep = { type: 'split', orientation: 'horizontal', ratio: 0.5, first: makePrimaryTree(), second: deep };
    }
    expect(isPaneTreeValid(deep)).toBe(false);
  });

  it('insertBeside / removePane are immutable and return same reference on no-op', () => {
    const primary = makePrimaryTree();
    const a = insertBeside(primary, PRIMARY_PANE_ID, 'pane-a', 'horizontal', 0.9);
    expect(countPanes(a)).toBe(2);
    expect((a as PaneSplit).ratio).toBe(0.75);
    expect(insertBeside(a, PRIMARY_PANE_ID, 'pane-a')).toBe(a);
    expect(insertBeside(a, 'missing', 'pane-b')).toBe(a);
    expect(insertBeside(a, PRIMARY_PANE_ID, '')).toBe(a);
    expect(findPane(a, 'pane-a')).not.toBeNull();
    const back = removePane(a, 'pane-a');
    expect(back).toBe(primary);
    expect(removePane(back, PRIMARY_PANE_ID)).toBe(back);
    expect(removePane(back, 'missing')).toBe(back);
  });

  it('snapshotOf strips transient flags and clamps invalid focus to primary', () => {
    const bound: PaneNode = {
      type: 'split',
      orientation: 'horizontal',
      ratio: 0.5,
      first: makePrimaryTree(),
      second: { type: 'leaf', id: 'pane-c', sessionRef: 'sess-c' },
    };
    const marked = markRestoredUnvalidated(snapshotOf(bound, 'pane-c')!);
    expect(findPane(marked.tree, 'pane-c')?.restoredUnvalidated).toBe(true);
    const snap = snapshotOf(marked.tree, 'not-in-tree')!;
    expect(snap.focusedPaneId).toBe(PRIMARY_PANE_ID);
    expect(findPane(snap.tree, 'pane-c')?.restoredUnvalidated).toBeUndefined();
    expect(snapshotOf({ type: 'leaf', id: 'no-primary' })).toBeNull();
  });

  it('sanitizePersistedPaneLayout is fail-closed: any violation returns null', () => {
    const valid = validSnapshot();
    expect(sanitizePersistedPaneLayout(valid)).toEqual(valid);
    expect(sanitizePersistedPaneLayout({ ...valid, version: 1 })).toBeNull();
    expect(sanitizePersistedPaneLayout({ ...valid, focusedPaneId: 'ghost' })).toBeNull();
    expect(sanitizePersistedPaneLayout({ ...valid, focusedPaneId: '' })).toBeNull();
    expect(sanitizePersistedPaneLayout({ ...valid, tree: { type: 'leaf', id: 'pane-a' } })).toBeNull();
    expect(sanitizePersistedPaneLayout({ ...valid, tree: { ...(valid.tree as PaneSplit), ratio: 0.99 } })).toBeNull();
    const bound: PaneNode = {
      type: 'split',
      orientation: 'horizontal',
      ratio: 0.5,
      first: makePrimaryTree(),
      second: { type: 'leaf', id: 'pane-c', sessionRef: 'sess-c' },
    };
    expect(sanitizePersistedPaneLayout(markRestoredUnvalidated(snapshotOf(bound)!))).toBeNull();
    expect(sanitizePersistedPaneLayout(undefined)).toBeNull();
  });

  it('focusPane only accepts leaves in the tree', () => {
    const snap = validSnapshot();
    expect(focusPane(snap, 'pane-a').focusedPaneId).toBe('pane-a');
    expect(focusPane(snap, 'ghost')).toBe(snap);
    expect(focusPane(snap, 'pane-b')).toBe(snap);
  });

  it('restoredUnvalidated marks only non-primary bound leaves and clears on confirmation', () => {
    let tree = insertBeside(makePrimaryTree(), PRIMARY_PANE_ID, 'pane-a', 'horizontal', 0.5);
    tree = insertBeside(tree, 'pane-a', 'pane-unbound', 'vertical', 0.5);
    const withRef = {
      type: 'split' as const,
      orientation: 'horizontal' as const,
      ratio: 0.5,
      first: makePrimaryTree(),
      second: { type: 'leaf' as const, id: 'pane-a', sessionRef: 'sess-1' },
    };
    const snap = snapshotOf(withRef, PRIMARY_PANE_ID)!;
    expect(tree).toBeDefined();
    const marked = markRestoredUnvalidated(snap);
    expect(hasRestoredUnvalidated(marked)).toBe(true);
    expect(findPane(marked.tree, 'pane-a')?.restoredUnvalidated).toBe(true);
    expect(findPane(marked.tree, PRIMARY_PANE_ID)?.restoredUnvalidated).toBeUndefined();
    expect(markRestoredUnvalidated(marked)).toBe(marked);
    const confirmed = confirmRestoredPaneSession(marked, 'pane-a');
    expect(hasRestoredUnvalidated(confirmed)).toBe(false);
    expect(confirmRestoredPaneSession(confirmed, 'pane-a')).toBe(confirmed);
  });

  it('layoutFor reconciles live pane ids, caps at 4, and falls back on corrupt saved state', () => {
    const saved = validSnapshot();
    const reconciled = layoutFor([PRIMARY_PANE_ID, 'pane-a', 'pane-new'], saved, [30, 70]);
    expect(new Set(collectPaneIds(reconciled.tree))).toEqual(new Set([PRIMARY_PANE_ID, 'pane-a', 'pane-new']));
    expect((reconciled.tree as PaneSplit).ratio).toBe(0.6); // preserved from saved root
    const inner = (reconciled.tree as PaneSplit).first as PaneSplit;
    expect(inner.ratio).toBe(0.3); // derived from legacySizes hint
    const capped = layoutFor([PRIMARY_PANE_ID, 'a', 'b', 'c', 'd', 'e'], null);
    expect(countPanes(capped.tree)).toBe(MAX_WORKBENCH_PANES);
    expect(findPane(capped.tree, PRIMARY_PANE_ID)).not.toBeNull();
    const fallback = layoutFor([PRIMARY_PANE_ID, 'a'], { version: 1, tree: 'broken' });
    expect(collectPaneIds(fallback.tree)).toContain(PRIMARY_PANE_ID);
    expect(collectPaneIds(fallback.tree)).toContain('a');
  });
});