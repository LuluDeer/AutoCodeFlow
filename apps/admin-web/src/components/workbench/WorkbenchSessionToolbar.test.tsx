// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import WorkbenchSessionToolbar, {
  dispatchWorkbenchToolbarAction,
} from './WorkbenchSessionToolbar';
import WorkbenchQuickMetricsStrip from './WorkbenchQuickMetricsStrip';
import WorkbenchCenter from '../../pages/workbench/WorkbenchCenter';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';

vi.mock('./SessionBranchBar', () => ({
  default: () => <div data-testid="mock-branch-bar">branch</div>,
}));
vi.mock('./SessionModelSelector', () => ({
  default: () => <div data-testid="mock-model-selector">model</div>,
}));
vi.mock('./ContextWindowMeter', () => ({
  default: () => <div data-testid="mock-context-meter">meter</div>,
}));
vi.mock('./SessionBookmarkControls', () => ({
  SessionBookmarkQuickActions: () => <div data-testid="mock-bookmarks">bm</div>,
}));
vi.mock('./SessionReportExportButton', () => ({
  default: () => <button type="button" data-testid="session-report-export-button">export</button>,
}));
vi.mock('./SideQuestionBtwPopover', () => ({
  default: () => <button type="button" data-testid="mock-btw-btn">/btw</button>,
}));
vi.mock('./PersonalNodeHandoffChip', () => ({
  default: () => <button type="button" data-testid="mock-handoff-btn">handoff</button>,
}));
vi.mock('./SessionLlmTraceDrawer', () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="mock-trace-drawer">trace</div> : null,
}));
vi.mock('./MultiModelArenaModal', () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="mock-arena-modal">arena</div> : null,
}));
vi.mock('./SessionWorkspaceCanvasDrawer', () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="mock-canvas-drawer">canvas</div> : null,
}));
vi.mock('./CrystallizeAssetModal', () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="mock-crystallize-modal">crystallize</div> : null,
}));

const DETAIL = {
  sessionId: 'sess-toolbar-1',
  title: 'Toolbar Test Session',
  kind: 'chat',
  status: 'completed',
  steps: [],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
} as unknown as WorkbenchSessionDetail;

describe('Workbench Slice 3 — Single-Row Toolbar, Collapsible Strips & CSS Hygiene', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    if (!window.matchMedia) {
      window.matchMedia = ((q: string) => ({
        matches: false,
        media: q,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    }
  });

  beforeEach(async () => {
    await setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('houses secondary session tools in the Tools popover and supports programmatic dispatch while closed', async () => {
    render(
      <WorkbenchSessionToolbar
        sessionId="sess-toolbar-1"
        detail={DETAIL}
        running={false}
      />,
    );

    expect(screen.getByTestId('workbench-session-toolbar')).toBeTruthy();
    expect(screen.getByTestId('workbench-toolbar-tools-btn')).toBeTruthy();
    expect(screen.queryByTestId('session-llm-trace-button')).toBeNull();
    expect(screen.queryByTestId('session-arena-button')).toBeNull();

    // Programmatic shortcuts work even when Tools popover is closed
    let handled = false;
    act(() => {
      handled = dispatchWorkbenchToolbarAction('trace');
    });
    expect(handled).toBe(true);
    expect(await screen.findByTestId('mock-trace-drawer')).toBeTruthy();

    act(() => {
      handled = dispatchWorkbenchToolbarAction('arena');
    });
    expect(handled).toBe(true);
    expect(await screen.findByTestId('mock-arena-modal')).toBeTruthy();

    // Opening the Tools popover exposes all grouped secondary actions
    fireEvent.click(screen.getByTestId('workbench-toolbar-tools-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('workbench-toolbar-tools-popover')).toBeTruthy();
    });
    expect(screen.getByTestId('session-llm-trace-button')).toBeTruthy();
    expect(screen.getByTestId('session-arena-button')).toBeTruthy();
    expect(screen.getByTestId('session-workspace-canvas-button')).toBeTruthy();
    expect(screen.getByTestId('crystallize-asset-button')).toBeTruthy();
    expect(screen.getByTestId('session-share-button')).toBeTruthy();
    expect(screen.getByTestId('session-followup-todos-button')).toBeTruthy();
    expect(screen.getByTestId('session-context-pins-button')).toBeTruthy();
    expect(screen.getByTestId('session-tool-preflight-button')).toBeTruthy();
    expect(screen.getByTestId('session-ptc-modality-lab-button')).toBeTruthy();
    expect(screen.getByTestId('session-profiler-grounding-button')).toBeTruthy();
    expect(screen.getByTestId('mock-btw-btn')).toBeTruthy();
    expect(screen.getByTestId('mock-handoff-btn')).toBeTruthy();
  });

  it('returns keyboard focus to the inline tools button after Escape', async () => {
    render(<WorkbenchSessionToolbar sessionId={DETAIL.sessionId} detail={DETAIL} running inlineTrigger />);
    const trigger = screen.getByTestId('workbench-toolbar-tools-btn');
    trigger.focus();
    fireEvent.click(trigger);
    const panel = await screen.findByTestId('workbench-toolbar-tools-popover');
    expect(trigger.getAttribute('aria-controls')).toBe(panel.id);
    const action = screen.getByTestId('session-llm-trace-button');
    action.focus();
    fireEvent.keyDown(action, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('collapses WorkbenchQuickMetricsStrip when collapseWhenNoMetrics is set and idle with no telemetry', () => {
    const { container, rerender } = render(
      <WorkbenchQuickMetricsStrip
        detail={DETAIL}
        running={false}
        collapseWhenNoMetrics
        onOpenProfiler={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-testid="workbench-quick-metrics-strip"]')).toBeNull();

    rerender(
      <WorkbenchQuickMetricsStrip
        detail={DETAIL}
        running={true}
        collapseWhenNoMetrics
        onOpenProfiler={vi.fn()}
      />,
    );
    expect(screen.getByTestId('workbench-quick-metrics-strip')).toBeTruthy();
  });

  it('renders unified tabbed starter catalog in empty state instead of dual stacked galleries', async () => {
    render(
      <WorkbenchCenter
        detail={null}
        sessionId={null}
        live={false}
        running={false}
        sending={false}
        actingKey={null}
        starterPrompt=""
        starterCadence="once"
        seedToken={0}
        onSend={vi.fn()}
        onCancel={vi.fn()}
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByTestId('workbench-center-empty')).toBeTruthy();
    expect(screen.queryByTestId('workbench-starter-gallery')).toBeNull();
    const scenariosTab = screen.getByTestId('workbench-starter-tab-scenarios');
    expect(scenariosTab.textContent).not.toContain('skillHub.');
    expect(scenariosTab.textContent).toBe('Task templates');

    fireEvent.click(scenariosTab);
    expect(await screen.findByTestId('workbench-starter-gallery')).toBeTruthy();
    expect(screen.queryByTestId('workbench-center-empty')).toBeNull();
  });

  it('enforces workbench-v5.css hygiene and zero runtime <style> injection in WorkbenchInspector', () => {
    const css = readFileSync(resolve(__dirname, '../../styles/workbench-v5.css'), 'utf-8');
    const inspectorSrc = readFileSync(resolve(__dirname, './WorkbenchInspector.tsx'), 'utf-8');

    expect(css).not.toMatch(/border-radius:\s*var\(--wb-space-4\)/);
    expect(css).toMatch(/\.cxwb-center-body\s*>\s*\.cxwb-composer-dock\.wb-ux-composer-dock\s*\{[^}]*position:\s*relative/);
    expect(css).toMatch(/\.cxwb-session-toolbar\s*\{[^}]*height:\s*38px/);
    expect(css).toMatch(/\.cxwb-session-toolbar\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(inspectorSrc).not.toContain("document.createElement('style')");
  });
});
