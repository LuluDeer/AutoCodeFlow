/**
 * Pure-function pane layout tree model (R16 / R12 patterns; model only, no UI wiring).
 *
 * Binary tree: leaf = pane id (+ optional session binding), split = orientation + ratio + 2 children.
 * Invariants:
 *   - split ratio is clamped to [0.25, 0.75] (NaN / non-finite -> 0.5);
 *   - share of the two children always sums to 1, with each side >= MIN_PANE_EXTENT_PX when
 *     the available extent can satisfy both minimums;
 *   - at most MAX_WORKBENCH_PANES leaves, unique non-empty ids, exactly one protected primary leaf;
 *   - persisted snapshots carry a version key and pass full validation (sanitize returns null on
 *     ANY violation; no partial repair), plus transient restoredUnvalidated tracking.
 */

export const PANE_LAYOUT_VERSION = 2;
export const MAX_WORKBENCH_PANES = 4;
export const SPLIT_RATIO_MIN = 0.25;
export const SPLIT_RATIO_MAX = 0.75;
export const SPLIT_RATIO_DEFAULT = 0.5;
export const MIN_PANE_EXTENT_PX = 160;
export const PRIMARY_PANE_ID = 'workspace-main';

const MAX_TREE_DEPTH = MAX_WORKBENCH_PANES - 1;
const MAX_TREE_NODES = MAX_WORKBENCH_PANES * 2 - 1;
const MAX_ID_LENGTH = 128;
const SHARE_TOTAL = 100;

export type PaneOrientation = 'horizontal' | 'vertical';

export interface PaneLeaf {
  readonly type: 'leaf';
  readonly id: string;
  readonly sessionRef?: string | null;
  readonly restoredUnvalidated?: boolean;
}

export interface PaneSplit {
  readonly type: 'split';
  readonly orientation: PaneOrientation;
  readonly ratio: number;
  readonly first: PaneNode;
  readonly second: PaneNode;
}

export type PaneNode = PaneLeaf | PaneSplit;

export interface PaneLayoutSnapshot {
  readonly version: number;
  readonly tree: PaneNode;
  readonly focusedPaneId: string;
}

export interface PaneExtent {
  readonly width: number;
  readonly height: number;
}

export function clampSplitRatio(value: number): number {
  if (!Number.isFinite(value)) return SPLIT_RATIO_DEFAULT;
  return Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, value));
}

/** Normalize integer shares so they sum to exactly 100 (first absorbs the remainder). */
export function normalizeShares(shares: readonly number[]): number[] {
  const len = shares.length >= 2 ? shares.length : 2;
  const even = Math.floor(SHARE_TOTAL / len);
  const normalized = Array.from({ length: len }, (_, idx) =>
    Number.isFinite(shares[idx]) ? Math.min(100, Math.max(0, Math.round(shares[idx]))) : even,
  );
  const total = normalized.reduce((sum, n) => sum + n, 0);
  if (total > SHARE_TOTAL) {
    for (let i = 0; i < normalized.length; i += 1) {
      normalized[i] = Math.floor((normalized[i] * SHARE_TOTAL) / total);
    }
  }
  normalized[0] = SHARE_TOTAL - normalized.slice(1).reduce((sum, n) => sum + n, 0);
  return normalized;
}

/** Ratio adjusted for the minimum pane extent along the split axis. */
export function effectiveSplitRatio(
  ratio: number,
  totalExtentPx: number,
  minExtent: number = MIN_PANE_EXTENT_PX,
): number {
  const base = clampSplitRatio(ratio);
  if (!Number.isFinite(totalExtentPx) || !Number.isFinite(minExtent) || minExtent < 0) return base;
  if (totalExtentPx < minExtent * 2) return base;
  const lower = minExtent / totalExtentPx;
  const upper = 1 - lower;
  if (lower > SPLIT_RATIO_MAX || upper < SPLIT_RATIO_MIN) return SPLIT_RATIO_DEFAULT;
  return Math.min(upper, Math.max(lower, base));
}

export function isPrimaryPaneId(id: string): boolean {
  return id === PRIMARY_PANE_ID;
}

export function makePrimaryTree(): PaneLeaf {
  return { type: 'leaf', id: PRIMARY_PANE_ID, sessionRef: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_ID_LENGTH;
}

export function collectPaneIds(node: PaneNode): string[] {
  const ids: string[] = [];
  const stack: PaneNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    if (current.type === 'leaf') ids.push(current.id);
    else { stack.push(current.second, current.first); }
  }
  return ids;
}

export function countPanes(node: PaneNode): number {
  return collectPaneIds(node).length;
}

export function findPane(node: PaneNode, paneId: string): PaneLeaf | null {
  const stack: PaneNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    if (current.type === 'leaf') {
      if (current.id === paneId) return current;
    } else { stack.push(current.second, current.first); }
  }
  return null;
}

/** Full structural integrity check; iterative with node/depth caps for untrusted input. */
export function isPaneTreeValid(node: unknown): node is PaneNode {
  if (!isRecord(node)) return false;
  const stack: Array<{ node: unknown; depth: number }> = [{ node, depth: 0 }];
  const seen = new Set<string>();
  let nodeCount = 0;
  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry || entry.depth > MAX_TREE_DEPTH) return false;
    const current: unknown = entry.node;
    if (!isRecord(current)) return false;
    nodeCount += 1;
    if (nodeCount > MAX_TREE_NODES) return false;
    if (current.type === 'leaf') {
      if (!isValidId(current.id) || seen.has(current.id)) return false;
      if (current.sessionRef !== undefined && current.sessionRef !== null
        && typeof current.sessionRef !== 'string') return false;
      if (current.restoredUnvalidated !== undefined
        && typeof current.restoredUnvalidated !== 'boolean') return false;
      seen.add(current.id);
    } else if (current.type === 'split') {
      if (current.orientation !== 'horizontal' && current.orientation !== 'vertical') return false;
      if (typeof current.ratio !== 'number' || !Number.isFinite(current.ratio)
        || current.ratio < SPLIT_RATIO_MIN || current.ratio > SPLIT_RATIO_MAX) return false;
      stack.push(
        { node: current.first, depth: entry.depth + 1 },
        { node: current.second, depth: entry.depth + 1 },
      );
    } else {
      return false;
    }
  }
  if (seen.size < 1 || seen.size > MAX_WORKBENCH_PANES) return false;
  return seen.has(PRIMARY_PANE_ID);
}

/** Pixel extents for every leaf, honoring split ratios and minimum sizes. */
export function paneExtents(
  node: PaneNode,
  width: number,
  height: number,
  minExtent: number = MIN_PANE_EXTENT_PX,
): Record<string, PaneExtent> {
  const w = Number.isFinite(width) ? Math.max(0, width) : 0;
  const h = Number.isFinite(height) ? Math.max(0, height) : 0;
  const result: Record<string, PaneExtent> = {};
  const visit = (current: PaneNode, cw: number, ch: number): void => {
    if (current.type === 'leaf') {
      result[current.id] = { width: Math.round(cw), height: Math.round(ch) };
      return;
    }
    if (current.orientation === 'horizontal') {
      const r = effectiveSplitRatio(current.ratio, cw, minExtent);
      const firstW = Math.round(cw * r);
      visit(current.first, firstW, ch);
      visit(current.second, Math.max(0, cw - firstW), ch);
    } else {
      const r = effectiveSplitRatio(current.ratio, ch, minExtent);
      const firstH = Math.round(ch * r);
      visit(current.first, cw, firstH);
      visit(current.second, cw, Math.max(0, ch - firstH));
    }
  };
  visit(node, w, h);
  return result;
}

/** Split the leaf holding targetId; returns the same reference on no-op. */
export function insertBeside(
  tree: PaneNode,
  targetId: string,
  newPaneId: string,
  orientation: PaneOrientation = 'horizontal',
  ratio: number = SPLIT_RATIO_DEFAULT,
): PaneNode {
  if (!isValidId(newPaneId) || !isValidId(targetId)) return tree;
  if (findPane(tree, newPaneId) || !findPane(tree, targetId)) return tree;
  if (countPanes(tree) >= MAX_WORKBENCH_PANES) return tree;
  const orient: PaneOrientation = orientation === 'vertical' ? 'vertical' : 'horizontal';
  const splitRatio = clampSplitRatio(ratio);
  const visit = (current: PaneNode): PaneNode => {
    if (current.type === 'leaf') {
      if (current.id !== targetId) return current;
      return {
        type: 'split',
        orientation: orient,
        ratio: splitRatio,
        first: current,
        second: { type: 'leaf', id: newPaneId, sessionRef: null },
      };
    }
    const first = visit(current.first);
    if (first !== current.first) return { ...current, first };
    const second = visit(current.second);
    if (second !== current.second) return { ...current, second };
    return current;
  };
  return visit(tree);
}

/** Collapse a removed split to its sibling; primary pane is protected. */
export function removePane(tree: PaneNode, paneId: string): PaneNode {
  if (isPrimaryPaneId(paneId) || countPanes(tree) <= 1 || !findPane(tree, paneId)) return tree;
  const visit = (current: PaneNode): PaneNode => {
    if (current.type === 'leaf') return current;
    if (current.first.type === 'leaf' && current.first.id === paneId) return current.second;
    if (current.second.type === 'leaf' && current.second.id === paneId) return current.first;
    const first = visit(current.first);
    if (first !== current.first) return { ...current, first };
    const second = visit(current.second);
    if (second !== current.second) return { ...current, second };
    return current;
  };
  return visit(tree);
}

/** Construct a persistable snapshot (strips transient restore flags). */
export function snapshotOf(tree: PaneNode, focusedPaneId: string = PRIMARY_PANE_ID): PaneLayoutSnapshot | null {
  if (!isPaneTreeValid(tree)) return null;
  const ids = collectPaneIds(tree);
  const focus = ids.includes(focusedPaneId) ? focusedPaneId : PRIMARY_PANE_ID;
  const strip = (current: PaneNode): PaneNode => {
    if (current.type === 'leaf') {
      return typeof current.sessionRef === 'string'
        ? { type: 'leaf', id: current.id, sessionRef: current.sessionRef }
        : { type: 'leaf', id: current.id };
    }
    return {
      type: 'split',
      orientation: current.orientation,
      ratio: current.ratio,
      first: strip(current.first),
      second: strip(current.second),
    };
  };
  return { version: PANE_LAYOUT_VERSION, tree: strip(tree), focusedPaneId: focus };
}

function hasTransientRestoreFlag(node: PaneNode): boolean {
  return findRestoredLeaf(node) !== null;
}

function findRestoredLeaf(node: PaneNode): PaneLeaf | null {
  const stack: PaneNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    if (current.type === 'leaf') {
      if (current.restoredUnvalidated === true) return current;
    } else { stack.push(current.second, current.first); }
  }
  return null;
}

/** Fail-closed full validation: any violation returns null, never a partial repair. */
export function sanitizePersistedPaneLayout(raw: unknown): PaneLayoutSnapshot | null {
  if (!isRecord(raw) || raw.version !== PANE_LAYOUT_VERSION) return null;
  if (!isValidId(raw.focusedPaneId)) return null;
  if (!isPaneTreeValid(raw.tree)) return null;
  if (hasTransientRestoreFlag(raw.tree)) return null;
  if (!collectPaneIds(raw.tree).includes(raw.focusedPaneId)) return null;
  return snapshotOf(raw.tree, raw.focusedPaneId);
}

/** Focus only an existing leaf; returns the same snapshot on invalid input. */
export function focusPane(
  snapshot: PaneLayoutSnapshot,
  paneId: string,
): PaneLayoutSnapshot {
  if (!isPaneTreeValid(snapshot.tree) || !isValidId(paneId)) return snapshot;
  if (!collectPaneIds(snapshot.tree).includes(paneId)) return snapshot;
  if (snapshot.focusedPaneId === paneId) return snapshot;
  return { ...snapshot, focusedPaneId: paneId };
}

/** Mark restored session bindings as unverified; primary is never marked. */
export function markRestoredUnvalidated(snapshot: PaneLayoutSnapshot): PaneLayoutSnapshot {
  if (!isPaneTreeValid(snapshot.tree)) return snapshot;
  const mark = (current: PaneNode): PaneNode => {
    if (current.type === 'leaf') {
      if (isPrimaryPaneId(current.id) || typeof current.sessionRef !== 'string'
        || current.restoredUnvalidated === true) return current;
      return { ...current, restoredUnvalidated: true };
    }
    const first = mark(current.first);
    const second = mark(current.second);
    return first === current.first && second === current.second ? current : { ...current, first, second };
  };
  const tree = mark(snapshot.tree);
  return tree === snapshot.tree ? snapshot : { ...snapshot, tree };
}

/** Clear the unverified flag once a restored session is confirmed to exist. */
export function confirmRestoredPaneSession(
  snapshot: PaneLayoutSnapshot,
  paneId: string,
): PaneLayoutSnapshot {
  if (!isPaneTreeValid(snapshot.tree) || !isValidId(paneId)) return snapshot;
  const clear = (current: PaneNode): PaneNode => {
    if (current.type === 'leaf') {
      return current.id === paneId && current.restoredUnvalidated === true
        ? { ...current, restoredUnvalidated: false }
        : current;
    }
    const first = clear(current.first);
    const second = clear(current.second);
    return first === current.first && second === current.second ? current : { ...current, first, second };
  };
  const tree = clear(snapshot.tree);
  return tree === snapshot.tree ? snapshot : { ...snapshot, tree };
}

export function hasRestoredUnvalidated(snapshot: PaneLayoutSnapshot): boolean {
  return isPaneTreeValid(snapshot.tree) && findRestoredLeaf(snapshot.tree) !== null;
}

/** Reconcile a saved layout with the live pane set (drops stale leaves, appends new ones). */
export function layoutFor(
  paneIds: readonly string[],
  saved: unknown,
  legacySizes?: readonly number[],
): PaneLayoutSnapshot {
  const base = sanitizePersistedPaneLayout(saved) ?? snapshotOf(makePrimaryTree())!;
  const desired: string[] = [PRIMARY_PANE_ID];
  for (const id of paneIds) {
    if (isValidId(id) && !desired.includes(id)) desired.push(id);
    if (desired.length >= MAX_WORKBENCH_PANES) break;
  }
  const ratioHint = legacySizes && legacySizes.length >= 2
    ? normalizeShares(legacySizes)[0] / SHARE_TOTAL
    : SPLIT_RATIO_DEFAULT;
  let tree: PaneNode = base.tree;
  for (const id of collectPaneIds(tree)) {
    if (!desired.includes(id)) tree = removePane(tree, id);
  }
  const existing = new Set(collectPaneIds(tree));
  let extraIndex = 0;
  for (const id of desired) {
    if (existing.has(id)) continue;
    const orientation: PaneOrientation = extraIndex % 2 === 0 ? 'horizontal' : 'vertical';
    const next = insertBeside(tree, PRIMARY_PANE_ID, id, orientation, ratioHint);
    if (next === tree) break;
    tree = next;
    extraIndex += 1;
  }
  const focus = collectPaneIds(tree).includes(base.focusedPaneId)
    ? base.focusedPaneId
    : PRIMARY_PANE_ID;
  return snapshotOf(tree, focus)!;
}