/**
 * R121-I1 — WorkbenchShell consumes the startup-recovery decision published by
 * runStartupRecovery() (level 2 jsdom + real antd DOM).
 *
 * Only authoritative-recovery-required + mayInit=false suppresses new-session
 * initialization and authoritative layout snapshot overwrites; restore /
 * uncertain / missing dataset keep existing shell semantics and first-restore
 * no-banner behavior.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import { PANE_LAYOUT_VERSION, PRIMARY_PANE_ID, type PaneLayoutSnapshot } from '../components/workbench/pane-layout-tree';
import { PANE_TREE_MODE_STORAGE_KEY, PANE_TREE_STORAGE_KEY } from '../pages/workbench/pane-tree-restore';
import { isAuthoritativeRecoveryRequired } from '../pages/workbench/startupRecoveryGuard';
import WorkbenchShell, { type WorkbenchShellProps } from '../pages/workbench/WorkbenchShell';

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

function authoritativeSnapshot(): PaneLayoutSnapshot {
  return {
    version: PANE_LAYOUT_VERSION,
    tree: {
      type: 'split',
      orientation: 'horizontal',
      ratio: 0.3,
      first: { type: 'leaf', id: PRIMARY_PANE_ID },
      second: { type: 'leaf', id: 'pane-authoritative' },
    },
    focusedPaneId: PRIMARY_PANE_ID,
  };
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

function setStartupDecision(decision?: string, mayInit?: string): void {
  const ds = document.documentElement.dataset;
  delete ds.recoveryDecision;
  delete ds.recoveryMayInit;
  if (decision !== undefined) ds.recoveryDecision = decision;
  if (mayInit !== undefined) ds.recoveryMayInit = mayInit;
}

beforeEach(async () => {
  await setLanguage('en');
  stubLargeViewport();
  vi.stubGlobal('ResizeObserver', undefined);
  window.localStorage.clear();
  setStartupDecision();
  HTMLElement.prototype.getBoundingClientRect = function () {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect;
  };
});

afterEach(() => {
  cleanup();
  setStartupDecision();
  vi.unstubAllGlobals();
  window.matchMedia = originalMatchMedia;
  HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
});

describe('startup recovery guard reader', () => {
  it('requires both authoritative decision and explicit mayInit=false', () => {
    expect(isAuthoritativeRecoveryRequired(null)).toBe(false);
    expect(isAuthoritativeRecoveryRequired({ dataset: {} })).toBe(false);
    expect(isAuthoritativeRecoveryRequired({
      dataset: { recoveryDecision: 'authoritative-recovery-required' },
    })).toBe(false);
    expect(isAuthoritativeRecoveryRequired({
      dataset: { recoveryMayInit: 'false' },
    })).toBe(false);
    expect(isAuthoritativeRecoveryRequired({
      dataset: { recoveryDecision: 'restore', recoveryMayInit: 'false' },
    })).toBe(false);
    expect(isAuthoritativeRecoveryRequired({
      dataset: { recoveryDecision: 'authoritative-recovery-required', recoveryMayInit: 'true' },
    })).toBe(false);
    expect(isAuthoritativeRecoveryRequired({
      dataset: { recoveryDecision: 'authoritative-recovery-required', recoveryMayInit: 'false' },
    })).toBe(true);
  });
});

describe('WorkbenchShell startup recovery decision wiring', () => {
  it('suppresses new-session entry and authoritative layout snapshot overwrite', () => {
    setStartupDecision('authoritative-recovery-required', 'false');
    const authoritativeRaw = JSON.stringify(authoritativeSnapshot());
    window.localStorage.setItem(PANE_TREE_STORAGE_KEY, authoritativeRaw);
    const onNewTask = vi.fn();
    render(<WorkbenchShell {...shellProps({ onNewTask })} />);

    expect(screen.getByTestId('workbench-shell').getAttribute('data-startup-recovery-guard'))
      .toBe('authoritative-recovery-required');
    expect(screen.queryByTestId('workbench-start-task')).toBeNull();
    expect(onNewTask).not.toHaveBeenCalled();
    const toggle = screen.getByTestId('workbench-pane-tree-mode-toggle') as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(screen.getByTestId('workbench-shell').getAttribute('data-workbench-layout-mode')).toBe('classic');
    expect(window.localStorage.getItem(PANE_TREE_STORAGE_KEY)).toBe(authoritativeRaw);
    expect(window.localStorage.getItem(PANE_TREE_MODE_STORAGE_KEY)).toBeNull();
  });

  it('keeps first-restore no-banner semantics while the recovery guard is active', () => {
    setStartupDecision('authoritative-recovery-required', 'false');
    render(<WorkbenchShell {...shellProps()} />);
    expect(screen.queryByTestId('workbench-pane-restore-banner')).toBeNull();
    expect(screen.getByTestId('workbench-shell').getAttribute('data-pane-restore-reason')).toBe('first-restore');
    expect(screen.getByTestId('workbench-shell').getAttribute('data-startup-recovery-guard'))
      .toBe('authoritative-recovery-required');
    expect(window.localStorage.getItem(PANE_TREE_STORAGE_KEY)).toBeNull();
  });

  it('does not suppress normal shell behavior for restore decision with mayInit=false', () => {
    setStartupDecision('restore', 'false');
    const onNewTask = vi.fn();
    render(<WorkbenchShell {...shellProps({ onNewTask })} />);
    expect(screen.getByTestId('workbench-shell').getAttribute('data-startup-recovery-guard')).toBeNull();
    fireEvent.click(screen.getByTestId('workbench-start-task'));
    expect(onNewTask).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('workbench-pane-tree-mode-toggle'));
    expect(screen.getByTestId('workbench-shell').getAttribute('data-workbench-layout-mode')).toBe('pane-tree');
    expect(window.localStorage.getItem(PANE_TREE_MODE_STORAGE_KEY)).toBe('pane-tree');
  });

  it('fails closed on partial dataset without blocking the default shell', () => {
    setStartupDecision('authoritative-recovery-required', undefined);
    const onNewTask = vi.fn();
    render(<WorkbenchShell {...shellProps({ onNewTask })} />);
    expect(screen.getByTestId('workbench-start-task')).toBeTruthy();
    fireEvent.click(screen.getByTestId('workbench-start-task'));
    expect(onNewTask).toHaveBeenCalledTimes(1);
  });
});
