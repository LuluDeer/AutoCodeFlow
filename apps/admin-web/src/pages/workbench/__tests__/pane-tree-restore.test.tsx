/**
 * R97-K1 — fail-closed pane tree restore on the WorkbenchShell runtime path (level 2 jsdom).
 *
 * Covers four corruption classes (broken JSON / stale version / invalid ratio / too many panes),
 * full-fallback semantics, unvalidated restore state, and live session reconciliation.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import {
  PANE_LAYOUT_VERSION,
  PRIMARY_PANE_ID,
  collectPaneIds,
  type PaneLayoutSnapshot,
  type PaneNode,
} from '../../../components/workbench/pane-layout-tree';
import {
  PANE_TREE_STORAGE_KEY,
  confirmPaneTreeSessions,
  createPaneTreePersistence,
  restorePaneTree,
} from '../pane-tree-restore';
import WorkbenchShell, { type WorkbenchShellProps } from '../WorkbenchShell';

function leaf(id: string, sessionRef?: string, restoredUnvalidated?: boolean): PaneNode {
  return { type: 'leaf', id, ...(sessionRef ? { sessionRef } : {}), ...(restoredUnvalidated === undefined ? {} : { restoredUnvalidated }) };
}

function split(first: PaneNode, second: PaneNode, ratio = 0.5): PaneNode {
  return { type: 'split', orientation: 'horizontal', ratio, first, second };
}

function validSnapshot(): PaneLayoutSnapshot {
  return {
    version: PANE_LAYOUT_VERSION,
    tree: split(leaf(PRIMARY_PANE_ID), leaf('pane-a', 'sess-1')),
    focusedPaneId: 'pane-a',
  };
}

function staleVersion(): string {
  return JSON.stringify({ ...validSnapshot(), version: PANE_LAYOUT_VERSION - 1 });
}

function invalidRatio(): string {
  return JSON.stringify({ ...validSnapshot(), tree: split(leaf(PRIMARY_PANE_ID), leaf('pane-a'), 0.9) });
}

function tooManyPanes(): string {
  let tree: PaneNode = leaf(PRIMARY_PANE_ID);
  for (let i = 0; i < 4; i += 1) tree = split(tree, leaf(`pane-${i}`));
  return JSON.stringify({ version: PANE_LAYOUT_VERSION, tree, focusedPaneId: PRIMARY_PANE_ID });
}

const originalMatchMedia = window.matchMedia;
const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;

function stubLargeViewport(): void {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList) as typeof window.matchMedia;
}

function shellProps(overrides: Partial<WorkbenchShellProps> = {}): WorkbenchShellProps {
  return {
    isMobile: false,
    railOpen: false,
    inspectorOpen: false,
    rail: <div>rail</div>,
    center: <div>center</div>,
    inspector: <div>inspector</div>,
    error: null,
    fallback: false,
    sessionCount: 1,
    activeCount: 0,
    onNewTask: vi.fn(),
    onOpenRail: vi.fn(),
    onCloseRail: vi.fn(),
    onToggleInspector: vi.fn(),
    onCloseInspector: vi.fn(),
    ...overrides,
  };
}

beforeEach(async () => {
  await setLanguage('en');
  stubLargeViewport();
  vi.stubGlobal('ResizeObserver', undefined);
  window.localStorage.clear();
  HTMLElement.prototype.getBoundingClientRect = function () {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect;
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.matchMedia = originalMatchMedia;
  HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
});

describe('restorePaneTree pure boundary', () => {
  it('falls back wholesale on first restore, broken JSON, stale version, invalid ratio and overflow', () => {
    const cases: Array<[string | null, string]> = [
      [null, 'first-restore'],
      ['{not-json', 'corrupt-json'],
      [staleVersion(), 'stale-version'],
      [invalidRatio(), 'invalid-ratio'],
      [tooManyPanes(), 'too-many-panes'],
    ];
    for (const [raw, reason] of cases) {
      const result = restorePaneTree(raw);
      expect(result.reason).toBe(reason);
      expect(result.unvalidated).toBe(true);
      expect(collectPaneIds(result.snapshot.tree)).toEqual([PRIMARY_PANE_ID]);
      expect(result.snapshot.version).toBe(PANE_LAYOUT_VERSION);
    }
  });

  it('marks non-primary session leaves unvalidated on a valid restore and clears them on reconciliation', () => {
    const restored = restorePaneTree(JSON.stringify(validSnapshot()));
    expect(restored.reason).toBe('valid');
    expect(restored.unvalidated).toBe(true);

    const unknown = confirmPaneTreeSessions(restored, ['sess-other']);
    expect(unknown.unvalidated).toBe(true);

    const confirmed = confirmPaneTreeSessions(restored, ['sess-1']);
    expect(confirmed.unvalidated).toBe(false);
    expect(confirmed.snapshot).not.toBe(restored.snapshot);
  });

  it('clears failed-restore unvalidated state only after live sessions arrive', () => {
    const failed = restorePaneTree('{broken');
    expect(confirmPaneTreeSessions(failed, []).unvalidated).toBe(true);
    expect(confirmPaneTreeSessions(failed, ['sess-1']).unvalidated).toBe(false);
  });

  it('strips transient restoredUnvalidated flags when serializing for storage', () => {
    const persistence = createPaneTreePersistence(null);
    const storage = { value: '', getItem: () => '', setItem: (_k: string, v: string) => { storage.value = v; } };
    const withStorage = createPaneTreePersistence(storage);
    withStorage.flush(() => restorePaneTree(JSON.stringify(validSnapshot())).snapshot);
    expect(storage.value).not.toContain('restoredUnvalidated');
    expect(restorePaneTree(storage.value).reason).toBe('valid');
    expect(persistence.key).toBe(PANE_TREE_STORAGE_KEY);
  });
});

describe('WorkbenchShell pane restore wiring', () => {
  it.each([
    ['corrupt json', '{broken', 'corrupt-json'],
    ['stale version', staleVersion(), 'stale-version'],
    ['invalid ratio', invalidRatio(), 'invalid-ratio'],
    ['more than MAX_WORKBENCH_PANES', tooManyPanes(), 'too-many-panes'],
  ])('enters unvalidated state on %s without changing three-column DOM', (_label, raw, reason) => {
    window.localStorage.setItem(PANE_TREE_STORAGE_KEY, raw);
    render(<WorkbenchShell {...shellProps()} />);
    const shell = screen.getByTestId('workbench-shell');
    expect(shell.getAttribute('data-pane-tree-version')).toBe(String(PANE_LAYOUT_VERSION));
    expect(shell.getAttribute('data-pane-restore-state')).toBe('unvalidated');
    expect(shell.getAttribute('data-pane-restore-reason')).toBe(reason);
    expect(window.localStorage.getItem(PANE_TREE_STORAGE_KEY)).toBe(raw);
  });

  it('reconciles restored session bindings against livePaneSessionIds', () => {
    window.localStorage.setItem(PANE_TREE_STORAGE_KEY, JSON.stringify(validSnapshot()));
    const { rerender } = render(<WorkbenchShell {...shellProps({ livePaneSessionIds: [] })} />);
    const shell = screen.getByTestId('workbench-shell');
    expect(shell.getAttribute('data-pane-restore-state')).toBe('unvalidated');

    rerender(<WorkbenchShell {...shellProps({ livePaneSessionIds: ['sess-1'] })} />);
    expect(shell.getAttribute('data-pane-restore-state')).toBe('valid');
    expect(shell.getAttribute('data-pane-restore-reason')).toBe('valid');
  });

  it('stays unvalidated when live session ids do not match restored refs', () => {
    window.localStorage.setItem(PANE_TREE_STORAGE_KEY, JSON.stringify(validSnapshot()));
    render(<WorkbenchShell {...shellProps({ livePaneSessionIds: ['sess-other'] })} />);
    expect(screen.getByTestId('workbench-shell').getAttribute('data-pane-restore-state')).toBe('unvalidated');
  });
});