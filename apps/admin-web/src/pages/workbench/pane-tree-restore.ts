/**
 * Fail-closed restore boundary for the persisted pane layout tree.
 *
 * Reads go through `sanitizePersistedPaneLayout` (version=2 full validation; ANY
 * violation falls back to the default single-pane tree, never a partial repair).
 * A failed or first-ever restore enters the `unvalidated` state via
 * `markRestoredUnvalidated`, and only clears once live session ids reconcile via
 * `confirmRestoredPaneSession`. Transient restore flags are stripped when writing.
 */
import {
  browserStorage,
  createTabPersistence,
  type TabPersistence,
  type TabPersistenceStorage,
} from '../../components/workbench/tab-persistence';
import {
  MAX_WORKBENCH_PANES,
  PANE_LAYOUT_VERSION,
  PRIMARY_PANE_ID,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  clampSplitRatio,
  collectPaneIds,
  confirmRestoredPaneSession,
  hasRestoredUnvalidated,
  insertBeside,
  isPaneTreeValid,
  makePrimaryTree,
  markRestoredUnvalidated,
  sanitizePersistedPaneLayout,
  snapshotOf,
  type PaneLayoutSnapshot,
  type PaneNode,
} from '../../components/workbench/pane-layout-tree';

export const PANE_TREE_STORAGE_KEY = 'acf-web-wb-pane-tree';
export const PANE_TREE_MODE_STORAGE_KEY = 'acf-web-wb-pane-tree-mode';
export const WORKBENCH_RAIL_PANE_ID = 'workspace-rail';
export const TWO_PANE_DEFAULT_RATIO = 0.28;

export type PaneTreeRestoreReason =
  | 'valid'
  | 'first-restore'
  | 'corrupt-json'
  | 'stale-version'
  | 'invalid-ratio'
  | 'too-many-panes'
  | 'invalid-tree';

export interface PaneTreeRestoreState {
  readonly snapshot: PaneLayoutSnapshot;
  readonly unvalidated: boolean;
  readonly reason: PaneTreeRestoreReason;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defaultSnapshot(): PaneLayoutSnapshot {
  return snapshotOf(makePrimaryTree()) ?? {
    version: PANE_LAYOUT_VERSION,
    tree: makePrimaryTree(),
    focusedPaneId: PRIMARY_PANE_ID,
  };
}

/** Diagnostic classification only; never used to accept or partially repair data. */
function hasTooManyLeaves(node: unknown): boolean {
  const stack: unknown[] = [node];
  let leaves = 0;
  let visited = 0;
  while (stack.length > 0 && visited < 512) {
    const current = stack.pop();
    visited += 1;
    if (!isRecord(current)) continue;
    if (current.type === 'leaf') {
      leaves += 1;
      if (leaves > MAX_WORKBENCH_PANES) return true;
    } else if (current.type === 'split') {
      stack.push(current.first, current.second);
    }
  }
  return false;
}

export function diagnosePaneTreeFailure(raw: unknown): PaneTreeRestoreReason {
  if (!isRecord(raw)) return 'invalid-tree';
  if (raw.version !== PANE_LAYOUT_VERSION) return 'stale-version';
  const stack: Array<{ node: unknown; depth: number }> = [{ node: raw.tree, depth: 0 }];
  const seen = new Set<string>();
  let nodeCount = 0;
  let leaves = 0;
  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry || entry.depth > MAX_WORKBENCH_PANES || !isRecord(entry.node)) {
      return hasTooManyLeaves(raw.tree) ? 'too-many-panes' : 'invalid-tree';
    }
    nodeCount += 1;
    if (nodeCount > MAX_WORKBENCH_PANES * 2 - 1) {
      return hasTooManyLeaves(raw.tree) ? 'too-many-panes' : 'invalid-tree';
    }
    const current = entry.node;
    if (current.type === 'leaf') {
      if (typeof current.id !== 'string' || seen.has(current.id)) return 'invalid-tree';
      seen.add(current.id);
      leaves += 1;
    } else if (current.type === 'split') {
      if (typeof current.ratio !== 'number' || !Number.isFinite(current.ratio)
        || current.ratio < SPLIT_RATIO_MIN || current.ratio > SPLIT_RATIO_MAX) return 'invalid-ratio';
      stack.push(
        { node: current.first, depth: entry.depth + 1 },
        { node: current.second, depth: entry.depth + 1 },
      );
    } else {
      return 'invalid-tree';
    }
  }
  return leaves > MAX_WORKBENCH_PANES ? 'too-many-panes' : 'invalid-tree';
}

function failedRestore(reason: PaneTreeRestoreReason): PaneTreeRestoreState {
  return { snapshot: markRestoredUnvalidated(defaultSnapshot()), unvalidated: true, reason };
}

/** Parse and validate stored text; any failure falls back wholesale to the default tree. */
export function restorePaneTree(rawText: string | null | undefined): PaneTreeRestoreState {
  if (typeof rawText !== 'string' || rawText.trim() === '') return failedRestore('first-restore');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return failedRestore('corrupt-json');
  }
  const valid = sanitizePersistedPaneLayout(parsed);
  if (!valid) return failedRestore(diagnosePaneTreeFailure(parsed));
  const snapshot = markRestoredUnvalidated(valid);
  return { snapshot, unvalidated: hasRestoredUnvalidated(snapshot), reason: 'valid' };
}

export function loadPaneTreeRestore(
  storage: TabPersistenceStorage | null | undefined = browserStorage('localStorage'),
): PaneTreeRestoreState {
  if (!storage) return failedRestore('first-restore');
  let raw: string | null;
  try {
    raw = storage.getItem(PANE_TREE_STORAGE_KEY);
  } catch {
    return failedRestore('first-restore');
  }
  return restorePaneTree(raw);
}

function unvalidatedSessionPanes(node: PaneNode): string[] {
  const result: string[] = [];
  const stack: PaneNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    if (current.type === 'leaf') {
      if (current.restoredUnvalidated === true
        && typeof current.sessionRef === 'string'
        && current.sessionRef.length > 0) result.push(current.id);
    } else {
      stack.push(current.second, current.first);
    }
  }
  return result;
}

/** Reconcile restored session bindings against live session ids; unknown refs stay flagged. */
export function confirmPaneTreeSessions(
  state: PaneTreeRestoreState,
  liveSessionIds: readonly string[],
): PaneTreeRestoreState {
  const live = new Set(liveSessionIds.filter((id) => typeof id === 'string' && id.length > 0));
  if (live.size === 0) return state;
  let snapshot = state.snapshot;
  for (const paneId of unvalidatedSessionPanes(snapshot.tree)) {
    const sessionRef = findSessionRef(snapshot.tree, paneId);
    if (sessionRef !== null && live.has(sessionRef)) {
      snapshot = confirmRestoredPaneSession(snapshot, paneId);
    }
  }
  const stillUnvalidated = hasRestoredUnvalidated(snapshot);
  if (!stillUnvalidated && !state.unvalidated) return state;
  return { ...state, snapshot, unvalidated: stillUnvalidated };
}

function findSessionRef(node: PaneNode, paneId: string): string | null {
  const stack: PaneNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    if (current.type === 'leaf') {
      if (current.id === paneId) return typeof current.sessionRef === 'string' ? current.sessionRef : null;
    } else {
      stack.push(current.second, current.first);
    }
  }
  return null;
}

/** Persistence contract for the layout tree; transient restore flags never reach storage. */
export function createPaneTreePersistence(
  storage: TabPersistenceStorage | null | undefined = browserStorage('localStorage'),
): TabPersistence<PaneLayoutSnapshot> {
  return createTabPersistence<PaneLayoutSnapshot>({
    storage,
    key: PANE_TREE_STORAGE_KEY,
    serialize: (snapshot) => JSON.stringify(snapshotOf(snapshot.tree, snapshot.focusedPaneId) ?? defaultSnapshot()),
    parse: (raw) => restorePaneTree(raw).snapshot,
  });
}

/**
 * Two-pane entry layout for pane-tree mode: rail + protected primary pane.
 * Preserves an already-valid multi-pane snapshot; never repairs a corrupted one.
 */
export function ensureTwoPaneTree(snapshot: PaneLayoutSnapshot): PaneLayoutSnapshot {
  if (collectPaneIds(snapshot.tree).length >= 2) return snapshot;
  const tree = insertBeside(
    makePrimaryTree(),
    PRIMARY_PANE_ID,
    WORKBENCH_RAIL_PANE_ID,
    'horizontal',
    TWO_PANE_DEFAULT_RATIO,
  );
  return snapshotOf(tree, PRIMARY_PANE_ID) ?? snapshot;
}

/** Immutable split-ratio update along root-relative branch indices; clamped to model invariants. */
export function applyPaneSplitResize(
  snapshot: PaneLayoutSnapshot,
  path: readonly number[],
  rawRatio: number,
): PaneLayoutSnapshot {
  const ratio = clampSplitRatio(rawRatio);
  if (!isPaneTreeValid(snapshot.tree)) return snapshot;
  if (path.length === 0) {
    if (snapshot.tree.type !== 'split' || snapshot.tree.ratio === ratio) return snapshot;
    return { ...snapshot, tree: { ...snapshot.tree, ratio } };
  }
  const visit = (node: PaneNode, depth: number): PaneNode => {
    if (node.type === 'leaf' || depth >= path.length) return node;
    const branch = path[depth];
    if (branch !== 0 && branch !== 1) return node;
    if (depth === path.length - 1) {
      if (node.ratio === ratio) return node;
      return { ...node, ratio };
    }
    const child = branch === 0 ? node.first : node.second;
    const nextChild = visit(child, depth + 1);
    if (nextChild === child) return node;
    return branch === 0 ? { ...node, first: nextChild } : { ...node, second: nextChild };
  };
  const tree = visit(snapshot.tree, 0);
  return tree === snapshot.tree ? snapshot : { ...snapshot, tree };
}
