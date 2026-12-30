/**
 * R99-M1 — visible, non-blocking restore banner on WorkbenchShell (level 2 jsdom + real antd DOM).
 *
 * Covers: unvalidated banner visibility, manual reconciliation via confirmPaneTreeSessions
 * (unknown sessionRef stays flagged), dismiss/ignore without clearing fail-closed state, and
 * no banner in the normal validated state.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import {
  PANE_LAYOUT_VERSION,
  PRIMARY_PANE_ID,
  type PaneLayoutSnapshot,
  type PaneNode,
} from '../../../components/workbench/pane-layout-tree';
import { PANE_TREE_STORAGE_KEY } from '../pane-tree-restore';
import WorkbenchShell, { type WorkbenchShellProps } from '../WorkbenchShell';

function leaf(id: string, sessionRef?: string, restoredUnvalidated?: boolean): PaneNode {
  return {
    type: 'leaf',
    id,
    ...(sessionRef ? { sessionRef } : {}),
    ...(restoredUnvalidated === undefined ? {} : { restoredUnvalidated }),
  };
}

function validSnapshot(): PaneLayoutSnapshot {
  return {
    version: PANE_LAYOUT_VERSION,
    tree: {
      type: 'split',
      orientation: 'horizontal',
      ratio: 0.5,
      first: leaf(PRIMARY_PANE_ID),
      second: leaf('pane-a', 'sess-1'),
    },
    focusedPaneId: 'pane-a',
  };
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

describe('WorkbenchShell restore banner', () => {
  it('shows a non-blocking alert with reason, confirm and dismiss actions while unvalidated', () => {
    const raw = '{broken';
    window.localStorage.setItem(PANE_TREE_STORAGE_KEY, raw);
    render(<WorkbenchShell {...shellProps({ livePaneSessionIds: [] })} />);
    const banner = screen.getByTestId('workbench-pane-restore-banner');
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.getAttribute('data-reason')).toBe('corrupt-json');
    expect(screen.getByTestId('workbench-pane-restore-confirm').textContent).toBe('Confirm current layout');
    expect(screen.getByTestId('workbench-pane-restore-dismiss').textContent).toBe('Dismiss');
    expect(screen.getByTestId('workbench-shell').getAttribute('data-pane-restore-state')).toBe('unvalidated');
    // 三栏 DOM 不受提示条影响，已存原文不被覆盖。
    expect(screen.getByTestId('workbench-shell')).toBeTruthy();
    expect(window.localStorage.getItem(PANE_TREE_STORAGE_KEY)).toBe(raw);
  });

  it('reconciles on Confirm current layout when live session ids match', () => {
    const raw = JSON.stringify(validSnapshot());
    window.localStorage.setItem(PANE_TREE_STORAGE_KEY, raw);
    // 保持数组引用不变，跳过自动 effect，专门验证手动确认按钮走 confirmPaneTreeSessions。
    const livePaneSessionIds: string[] = [];
    render(<WorkbenchShell {...shellProps({ livePaneSessionIds: livePaneSessionIds })} />);
    expect(screen.getByTestId('workbench-pane-restore-banner')).toBeTruthy();
    livePaneSessionIds.push('sess-1');
    fireEvent.click(screen.getByTestId('workbench-pane-restore-confirm'));
    expect(screen.queryByTestId('workbench-pane-restore-banner')).toBeNull();
    expect(screen.getByTestId('workbench-shell').getAttribute('data-pane-restore-state')).toBe('valid');
    expect(window.localStorage.getItem(PANE_TREE_STORAGE_KEY)).toBe(raw);
  });

  it('keeps unknown sessionRefs flagged after Confirm current layout (fail-closed)', () => {
    const raw = JSON.stringify(validSnapshot());
    window.localStorage.setItem(PANE_TREE_STORAGE_KEY, raw);
    const livePaneSessionIds: string[] = ['sess-other'];
    render(<WorkbenchShell {...shellProps({ livePaneSessionIds: livePaneSessionIds })} />);
    expect(screen.getByTestId('workbench-pane-restore-banner')).toBeTruthy();
    fireEvent.click(screen.getByTestId('workbench-pane-restore-confirm'));
    expect(screen.getByTestId('workbench-pane-restore-banner').textContent).toContain('remain unverified');
    expect(screen.getByTestId('workbench-shell').getAttribute('data-pane-restore-state')).toBe('unvalidated');
    expect(window.localStorage.getItem(PANE_TREE_STORAGE_KEY)).toBe(raw);
  });

  it('dismisses the banner without clearing the unvalidated state', () => {
    window.localStorage.setItem(PANE_TREE_STORAGE_KEY, '{broken');
    render(<WorkbenchShell {...shellProps({ livePaneSessionIds: [] })} />);
    fireEvent.click(screen.getByTestId('workbench-pane-restore-dismiss'));
    expect(screen.queryByTestId('workbench-pane-restore-banner')).toBeNull();
    expect(screen.getByTestId('workbench-shell').getAttribute('data-pane-restore-state')).toBe('unvalidated');
  });

  it('does not render the banner once live sessions reconcile the restore', () => {
    window.localStorage.setItem(PANE_TREE_STORAGE_KEY, JSON.stringify(validSnapshot()));
    render(<WorkbenchShell {...shellProps({ livePaneSessionIds: ['sess-1'] })} />);
    expect(screen.getByTestId('workbench-shell').getAttribute('data-pane-restore-state')).toBe('valid');
    expect(screen.queryByTestId('workbench-pane-restore-banner')).toBeNull();
  });

  it('does not nag on first-ever restore (no stored layout) while keeping unvalidated state', () => {
    render(<WorkbenchShell {...shellProps({ livePaneSessionIds: [] })} />);
    expect(screen.queryByTestId('workbench-pane-restore-banner')).toBeNull();
    const shell = screen.getByTestId('workbench-shell');
    expect(shell.getAttribute('data-pane-restore-reason')).toBe('first-restore');
    expect(shell.getAttribute('data-pane-restore-state')).toBe('unvalidated');
  });
});