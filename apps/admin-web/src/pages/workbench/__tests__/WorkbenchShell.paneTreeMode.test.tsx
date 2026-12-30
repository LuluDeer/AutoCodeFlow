/**
 * R101-O2 — switchable two-pane tree layout mode on WorkbenchShell (level 2 jsdom + real antd DOM).
 *
 * Default three-column chrome stays unchanged; opt-in mode renders PaneTreeView using the
 * fail-closed restore/persistence contract, focus layer and clamp/min-extent resize invariants.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import { PANE_LAYOUT_VERSION, PRIMARY_PANE_ID } from '../../../components/workbench/pane-layout-tree';
import {
  PANE_TREE_MODE_STORAGE_KEY,
  PANE_TREE_STORAGE_KEY,
  WORKBENCH_RAIL_PANE_ID,
} from '../pane-tree-restore';
import WorkbenchShell, { type WorkbenchShellProps } from '../WorkbenchShell';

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
    rail: <div>rail content</div>,
    center: <div>center content</div>,
    inspector: <div>inspector content</div>,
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

function storedTree(): { version: number; tree: unknown; focusedPaneId: string } | null {
  const raw = window.localStorage.getItem(PANE_TREE_STORAGE_KEY);
  return raw ? JSON.parse(raw) : null;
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

describe('WorkbenchShell two-pane tree mode', () => {
  it('keeps the default three-column layout unchanged until mode is toggled', () => {
    render(<WorkbenchShell {...shellProps()} />);
    const shell = screen.getByTestId('workbench-shell');
    expect(shell.getAttribute('data-workbench-layout-mode')).toBe('classic');
    expect(screen.queryByTestId('workbench-pane-tree-view')).toBeNull();
    expect(screen.getByTestId('workbench-rail-column')).toBeTruthy();
    expect(screen.getByTestId('workbench-pane-tree-mode-toggle').getAttribute('aria-pressed')).toBe('false');
    expect(window.localStorage.getItem(PANE_TREE_MODE_STORAGE_KEY)).toBeNull();
  });

  it('renders two panes with focus layer and clamped resize, and persists both snapshots', () => {
    render(<WorkbenchShell {...shellProps()} />);
    fireEvent.click(screen.getByTestId('workbench-pane-tree-mode-toggle'));
    const shell = screen.getByTestId('workbench-shell');
    expect(shell.getAttribute('data-workbench-layout-mode')).toBe('pane-tree');
    expect(screen.getByTestId('workbench-pane-tree-mode-toggle').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('workbench-rail-column')).toBeNull();
    const paneTree = screen.getByTestId('workbench-pane-tree-view');
    expect(within(paneTree).getByText('rail content')).toBeTruthy();
    expect(within(paneTree).getByText('center content')).toBeTruthy();
    const railPane = document.querySelector(`[data-pane-id="${WORKBENCH_RAIL_PANE_ID}"]`);
    const mainPane = document.querySelector(`[data-pane-id="${PRIMARY_PANE_ID}"]`);
    expect(railPane).toBeTruthy();
    expect(mainPane).toBeTruthy();
    expect(window.localStorage.getItem(PANE_TREE_MODE_STORAGE_KEY)).toBe('pane-tree');
    const initial = storedTree();
    expect(initial?.version).toBe(PANE_LAYOUT_VERSION);
    const divider = document.querySelector('[data-pane-divider-path="root"]') as HTMLElement | null;
    expect(divider).toBeTruthy();
    expect(Number(divider?.getAttribute('data-pane-ratio'))).toBeCloseTo(0.28, 5);
    for (let i = 0; i < 12; i += 1) fireEvent.keyDown(divider!, { key: 'ArrowRight' });
    const ratio = Number(document.querySelector('[data-pane-divider-path="root"]')?.getAttribute('data-pane-ratio'));
    expect(ratio).toBeLessThanOrEqual(0.75);
    expect(ratio).toBeGreaterThan(0.28);
    expect(storedTree()).not.toEqual(initial);
    fireEvent.mouseDown(mainPane!);
    expect(document.querySelectorAll('[data-pane-focused="true"]').length).toBe(1);
    expect(document.querySelector(`[data-pane-id="${PRIMARY_PANE_ID}"]`)?.getAttribute('data-pane-focused')).toBe('true');
    expect(paneTree.querySelector('[data-pane-focused-id]')?.getAttribute('data-pane-focused-id')).toBe(PRIMARY_PANE_ID);
  });

  it('restores persisted two-pane mode on reload', () => {
    window.localStorage.setItem(PANE_TREE_MODE_STORAGE_KEY, 'pane-tree');
    window.localStorage.setItem(PANE_TREE_STORAGE_KEY, JSON.stringify({
      version: PANE_LAYOUT_VERSION,
      tree: {
        type: 'split',
        orientation: 'horizontal',
        ratio: 0.4,
        first: { type: 'leaf', id: WORKBENCH_RAIL_PANE_ID },
        second: { type: 'leaf', id: PRIMARY_PANE_ID },
      },
      focusedPaneId: PRIMARY_PANE_ID,
    }));
    render(<WorkbenchShell {...shellProps({ livePaneSessionIds: ['sess-1'] })} />);
    expect(screen.getByTestId('workbench-shell').getAttribute('data-workbench-layout-mode')).toBe('pane-tree');
    expect(document.querySelector('[data-pane-divider-path="root"]')?.getAttribute('data-pane-ratio')).toBe('0.4');
    const paneTree = screen.getByTestId('workbench-pane-tree-view');
    expect(within(paneTree).getByText('rail content')).toBeTruthy();
    expect(within(paneTree).getByText('center content')).toBeTruthy();
  });

  it('falls back to default single pane with restore banner on corrupt snapshot and leaves stored text intact', () => {
    const raw = '{broken';
    window.localStorage.setItem(PANE_TREE_MODE_STORAGE_KEY, 'pane-tree');
    window.localStorage.setItem(PANE_TREE_STORAGE_KEY, raw);
    render(<WorkbenchShell {...shellProps({ livePaneSessionIds: [] })} />);
    expect(screen.getByTestId('workbench-pane-restore-banner').getAttribute('data-reason')).toBe('corrupt-json');
    expect(screen.getByTestId('workbench-shell').getAttribute('data-pane-restore-state')).toBe('unvalidated');
    expect(document.querySelector(`[data-pane-id="${PRIMARY_PANE_ID}"]`)).toBeTruthy();
    expect(document.querySelector(`[data-pane-id="${WORKBENCH_RAIL_PANE_ID}"]`)).toBeNull();
    expect(window.localStorage.getItem(PANE_TREE_STORAGE_KEY)).toBe(raw);
  });
});