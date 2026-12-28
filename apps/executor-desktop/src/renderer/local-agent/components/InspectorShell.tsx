/**
 * SessionInspector 的状态编排、tab 头与内容切换。
 * 从 SessionInspector.tsx 原样拆出，DOM / data-testid / 行为保持不变。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Eye, FileDiff, LayoutGrid, MoreHorizontal, Package, ShieldCheck, Users, X } from 'lucide-react';
import { Badge, Button, IconButton, StatusDot, cn } from '../../ui';
import { ShellWindowButtons } from '../../components/shell/ShellChromeContext';
import type { useShellChrome } from '../../components/shell/ShellChromeContext';
import { buildMarkdownReport } from '../view-model';
import type { LocalApproval, LocalProviderView, LocalSession, LocalStep } from '../types';
import type { SubagentSessionRef } from '../conversation/subagents';
import { exportMarkdown, hasRevealBridge, revealWorkspacePath } from '../api';
import { t, useDialogFocus } from './shared';
import { lt } from '../texts';
import { tResult } from '../texts-result';
import { useInjectedContextSnapshot } from './useWorkspaceFileContext';
import { FilesContent, type FilesContentProps, type InspectorFeedback } from './InspectorFilesContent';
import { ApprovalsContent, OverviewContent } from './InspectorStaticContent';
import InspectorSubagentsContent from './InspectorSubagentsContent';
import SessionInspectorExecution from './SessionInspectorExecution';
import SessionInspectorArtifacts from './SessionInspectorArtifacts';
import FullViewToggle from '../side-pane-full-view/FullViewToggle';
import TabActionsMenu, { type TabActionItem } from '../side-pane-full-view/TabActionsMenu';
import { tSidePane } from '../side-pane-full-view/texts';
import {
  activateSidePaneTab,
  closeAllSidePaneTabs,
  closeOtherSidePaneTabs,
  closeSidePaneTab,
  createSidePaneTabState,
  ensureSidePaneTab,
  readSidePaneTabState,
  reorderSidePaneTab,
  reopenLastSidePaneTab,
  tabSourceKey,
  writeSidePaneTabState,
  type SidePaneTabState,
} from '../state/workbenchSidePane';
import type { InspectorTab, InspectorTabConfig } from './SessionInspector';

const INSPECTOR_TAB_ICONS: Record<InspectorTab, React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>> = {
  overview: LayoutGrid,
  execution: Activity,
  files: FileDiff,
  artifacts: Package,
  approvals: ShieldCheck,
  subagents: Users,
};

const INSPECTOR_PANEL_SELECTOR = '[data-testid="wb-inspector"]';
/** 关闭最后一个 tab 后的焦点落点：优先「重开最近」，禁用时退回菜单触发按钮（仍在 Inspector 内）。 */
const INSPECTOR_EMPTY_FOCUS_SELECTOR = '[data-testid="wb-inspector-tab-reopen"]:not([disabled]),[data-testid="wb-inspector-tab-menu-trigger"]';

/** 等一帧（setState 提交后）把焦点交给面板内第一个命中的控件。 */
function focusPanelTarget(panel: HTMLElement | null | undefined, selector: string): void {
  if (!panel) return;
  const focus = (): void => {
    panel.querySelector<HTMLElement>(selector)?.focus();
  };
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(focus);
  } else {
    focus();
  }
}

function panelFromEventTarget(target: Element | null | undefined): HTMLElement | null {
  return (target?.closest?.(INSPECTOR_PANEL_SELECTOR) as HTMLElement | null) ?? null;
}

export interface UseInspectorStateInput {
  activeSession: LocalSession | null;
  tabConfigs: readonly InspectorTabConfig[];
  initialTab: InspectorTab;
  requestId: number;
  drawerOpen: boolean;
  docked: boolean;
  baseId: string;
  ownerKey: string;
  onClose?: () => void;
  onTabChange?: (tab: InspectorTab) => void;
}

export function useInspectorState({
  activeSession,
  tabConfigs,
  initialTab,
  requestId,
  drawerOpen,
  docked,
  baseId,
  ownerKey,
  onClose,
  onTabChange,
}: UseInspectorStateInput) {
  const [tabState, setTabState] = useState<SidePaneTabState>(() => (
    readSidePaneTabState(ownerKey) ?? createSidePaneTabState(initialTab, requestId)
  ));
  const [menuSourceKey, setMenuSourceKey] = useState<string | null>(null);
  const syncedTabState = tabState.requestId === requestId
    ? tabState
    : ensureSidePaneTab(tabState, tabSourceKey(initialTab), initialTab, requestId);
  const activeEntry = syncedTabState.open.find((entry) => entry.sourceKey === syncedTabState.activeSourceKey)
    ?? syncedTabState.open[0];
  // 最后一个 tab 关闭后 open=[]：tab 为 null，正文渲染「已全部关闭」空态而不是旧 tab 内容。
  const tab: InspectorTab | null = activeEntry?.tab ?? null;
  const tabConfigBySourceKey = new Map(tabConfigs.map((entry) => [tabSourceKey(entry.id), entry]));
  const visibleTabs = syncedTabState.open
    .map((entry) => tabConfigBySourceKey.get(entry.sourceKey))
    .filter((entry): entry is InspectorTabConfig => Boolean(entry));
  const [fileFilter, setFileFilter] = useState<'all' | 'changed'>('all');
  const [exportFeedback, setExportFeedback] = useState<InspectorFeedback>(null);
  const [revealFeedback, setRevealFeedback] = useState<InspectorFeedback>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const dragSourceRef = useRef<string | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const skipReturnFocusRef = useRef(false);
  const ownerRef = useRef(ownerKey);
  const revealReady = hasRevealBridge();

  function applyTabState(next: SidePaneTabState): void {
    const normalized = { ...next, requestId };
    setTabState(normalized);
    writeSidePaneTabState(ownerKey, normalized);
    const nextActive = next.open.find((entry) => entry.sourceKey === next.activeSourceKey);
    if (nextActive) onTabChange?.(nextActive.tab);
  }
  function setTab(next: InspectorTab): void {
    applyTabState(ensureSidePaneTab(syncedTabState, tabSourceKey(next), next, requestId));
  }
  function reorderTab(direction: -1 | 1): void {
    const index = syncedTabState.open.findIndex((entry) => entry.sourceKey === activeEntry?.sourceKey);
    if (index < 0) return;
    const source = syncedTabState.open[index];
    const neighbor = syncedTabState.open[index + direction];
    if (!source || !neighbor) return;
    const next = direction === -1
      ? reorderSidePaneTab(syncedTabState, source.sourceKey, neighbor.sourceKey)
      : reorderSidePaneTab(syncedTabState, neighbor.sourceKey, source.sourceKey);
    if (next === syncedTabState) return;
    applyTabState(next);
    const focusSource = source.sourceKey;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        panelRef.current?.querySelector<HTMLElement>(`[data-drag-source="${focusSource}"]`)?.focus();
      });
    }
  }
  function closeTabBySourceKey(sourceKey: string): void {
    if (!sourceKey) return;
    const next = closeSidePaneTab(syncedTabState, sourceKey);
    if (next === syncedTabState) return;
    applyTabState(next);
    const nextActive = next.open.find((entry) => entry.sourceKey === next.activeSourceKey) ?? next.open[0];
    const panel = panelRef.current
      ?? (typeof document !== 'undefined' ? document.getElementById(baseId) : null);
    focusPanelTarget(
      panel,
      nextActive ? `[data-testid="wb-inspector-tab-${nextActive.tab}"]` : INSPECTOR_EMPTY_FOCUS_SELECTOR,
    );
  }
  function closeCurrentTab(): void {
    closeTabBySourceKey(activeEntry?.sourceKey ?? (tab ? tabSourceKey(tab) : ''));
  }

  async function onExportMarkdown(): Promise<void> {
    if (!activeSession) return;
    setExportFeedback(null);
    const result = exportMarkdown(activeSession, buildMarkdownReport(activeSession));
    setExportFeedback(result.ok
      ? { tone: 'ok', text: tResult('result.md.ok') }
      : { tone: 'error', text: tResult('result.md.fail') });
  }

  async function onReveal(path: string): Promise<void> {
    if (!activeSession || !revealReady) return;
    setRevealFeedback(null);
    const result = await revealWorkspacePath({ sessionId: activeSession.id, relPath: path });
    setRevealFeedback(result.ok
      ? { tone: 'ok', text: `${tResult('result.files.revealOk')} · ${path}` }
      : { tone: 'error', text: `${tResult('result.files.openDirFail')}${result.error ? `：${result.error}` : ''}` });
  }

  const handlePanelRef = useCallback((node: HTMLElement | null): void => {
    if (node) {
      panelRef.current = node;
      const active = document.activeElement;
      if (returnFocusRef.current === null && active instanceof HTMLElement && !node.contains(active)) {
        returnFocusRef.current = active;
      }
      return;
    }
    panelRef.current = null;
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (skipReturnFocusRef.current) {
      skipReturnFocusRef.current = false;
      return;
    }
    if (target?.isConnected) {
      window.requestAnimationFrame(() => {
        if (target.isConnected) target.focus();
      });
    }
  }, []);

  useEffect(() => {
    if (!docked) return undefined;
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return undefined;
    const panel = panelRef.current;
    const trigger = panel?.ownerDocument.activeElement;
    if (panel && trigger instanceof HTMLElement && trigger !== panel.ownerDocument.body && !panel.contains(trigger)) {
      returnFocusRef.current = trigger;
    }
    const frame = window.requestAnimationFrame(() => {
      const container = panelRef.current
        ?? (typeof document !== 'undefined' ? document.getElementById(baseId) : null);
      const target = container?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      target?.focus();
    });
    return () => {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(frame);
      }
    };
  }, [docked, baseId, requestId]);

  useEffect(() => {
    if (ownerRef.current === ownerKey) return;
    ownerRef.current = ownerKey;
    const persisted = readSidePaneTabState(ownerKey);
    setTabState(persisted ?? createSidePaneTabState(initialTab, requestId));
    setMenuSourceKey(null);
  }, [ownerKey, initialTab, requestId]);

  useEffect(() => {
    if (tabState.requestId === requestId) return;
    const next = ensureSidePaneTab(tabState, tabSourceKey(initialTab), initialTab, requestId);
    setTabState(next);
    writeSidePaneTabState(ownerKey, next);
  }, [tabState, requestId, initialTab, ownerKey]);

  const dialogFocus = useDialogFocus({
    open: drawerOpen,
    onClose: () => onClose?.(),
    containerRef: panelRef,
    initialFocusSelector: '[role="tab"][aria-selected="true"]',
  });

  function onPanelKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
    if (docked) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose?.();
      }
      return;
    }
    if (drawerOpen) dialogFocus.onKeyDown(event);
  }

  function onTabKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'w') {
      event.preventDefault();
      event.stopPropagation();
      closeCurrentTab();
      return;
    }
    if (event.altKey && (event.metaKey || event.ctrlKey)
      && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      event.stopPropagation();
      reorderTab(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (visibleTabs.length === 0) return;
    const index = tab === null ? -1 : visibleTabs.findIndex((entry) => entry.id === tab);
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % visibleTabs.length;
    else if (event.key === 'ArrowLeft') next = (index + visibleTabs.length - 1) % visibleTabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = visibleTabs.length - 1;
    if (next < 0) return;
    event.preventDefault();
    setTab(visibleTabs[next].id);
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]');
    buttons?.[next]?.focus();
  }

  const menuTarget = menuSourceKey ?? activeEntry?.sourceKey ?? '';
  const menuItems: TabActionItem[] = [
    {
      id: 'close-others',
      label: tSidePane('tab.closeOthers'),
      disabled: syncedTabState.open.length <= 1,
      disabledReason: syncedTabState.open.length <= 1 ? lt('localWb4.inspector.tabDisabled.closeOthers') : undefined,
      onSelect: () => applyTabState(closeOtherSidePaneTabs(syncedTabState, menuTarget)),
    },
    {
      id: 'close-all',
      label: tSidePane('tab.closeAll'),
      disabled: syncedTabState.open.length === 0,
      disabledReason: syncedTabState.open.length === 0 ? lt('localWb4.inspector.tabDisabled.closeAll') : undefined,
      onSelect: () => applyTabState(closeAllSidePaneTabs(syncedTabState)),
    },
    {
      id: 'reopen-recent',
      label: tSidePane('tab.reopenRecent'),
      disabled: syncedTabState.recentlyClosed.length === 0,
      disabledReason: syncedTabState.recentlyClosed.length === 0
        ? lt('localWb4.inspector.tabDisabled.reopenRecent')
        : undefined,
      onSelect: () => applyTabState(reopenLastSidePaneTab(syncedTabState)),
    },
  ];

  return {
    syncedTabState,
    tab,
    visibleTabs,
    fileFilter,
    setFileFilter,
    exportFeedback,
    revealFeedback,
    panelRef,
    dragSourceRef,
    skipReturnFocusRef,
    menuSourceKey,
    setMenuSourceKey,
    menuItems,
    revealReady,
    applyTabState,
    setTab,
    onExportMarkdown,
    onReveal,
    handlePanelRef,
    onPanelKeyDown,
    onTabKeyDown,
  };
}

export interface InspectorHeaderProps {
  chrome: ReturnType<typeof useShellChrome>;
  visibleTabs: readonly InspectorTabConfig[];
  tab: InspectorTab | null;
  baseId: string;
  menuSourceKey: string | null;
  onMenuSourceKeyChange: (value: string | null) => void;
  menuItems: readonly TabActionItem[];
  dragSourceRef: React.RefObject<string | null>;
  syncedTabState: SidePaneTabState;
  onApplyTabState: (next: SidePaneTabState) => void;
  onTabKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  fullView: boolean;
  fullViewEnabled: boolean;
  onToggleFullView?: () => void;
  onClose?: () => void;
  showWindowControls: boolean;
}

export function InspectorHeader({
  chrome,
  visibleTabs,
  tab,
  baseId,
  menuSourceKey,
  onMenuSourceKeyChange,
  menuItems,
  dragSourceRef,
  syncedTabState,
  onApplyTabState,
  onTabKeyDown,
  fullView,
  fullViewEnabled,
  onToggleFullView,
  onClose,
  showWindowControls,
}: InspectorHeaderProps): React.JSX.Element {
  const activeSourceKey = syncedTabState.open.find((entry) => entry.sourceKey === syncedTabState.activeSourceKey)?.sourceKey
    ?? syncedTabState.open[0]?.sourceKey
    ?? '';
  const canReopenLast = syncedTabState.recentlyClosed.length > 0;
  const reopenDisabledReason = canReopenLast ? undefined : lt('localWb4.inspector.tabDisabled.reopenRecent');

  return (
    <div
      className="app-drag relative flex h-11 shrink-0 items-center justify-between gap-1 border-b border-border-subtle/80 bg-panel px-2"
      onDoubleClick={chrome?.onTitlebarDoubleClick}
    >
      {visibleTabs.length === 0 ? (
        <div
          className="app-no-drag flex min-w-0 flex-1 items-center gap-1.5 px-1 text-ui-xs"
          data-testid="wb-inspector-tabs-empty"
        >
          <span className="truncate text-fg-muted">{lt('localWb4.inspector.tabsEmpty')}</span>
          <span aria-hidden="true" className="text-fg-subtle">·</span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0 text-accent hover:text-accent-hover"
            data-testid="wb-inspector-tab-reopen"
            title={reopenDisabledReason ?? tSidePane('tab.reopenRecent')}
            aria-label={tSidePane('tab.reopenRecent')}
            aria-description={reopenDisabledReason}
            disabled={!canReopenLast}
            onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
              const next = reopenLastSidePaneTab(syncedTabState);
              if (next === syncedTabState) return;
              const panel = panelFromEventTarget(event.currentTarget);
              onApplyTabState(next);
              const reopened = next.open.find((entry) => entry.sourceKey === next.activeSourceKey) ?? next.open[0];
              if (reopened) focusPanelTarget(panel, `[data-testid="wb-inspector-tab-${reopened.tab}"]`);
            }}
          >
            {tSidePane('tab.reopenRecent')}
          </Button>
        </div>
      ) : (
        <div
          className="app-no-drag flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          role="tablist"
          aria-label={lt('localWb4.inspector.tabsLabel')}
        >
          {visibleTabs.map((entry) => {
          const count = typeof entry.count === 'number' && entry.count > 0 ? entry.count : null;
          const attention = entry.attention === true && count !== null;
          const isSelected = tab === entry.id;
          const TabIcon = INSPECTOR_TAB_ICONS[entry.id];
          const sourceKey = tabSourceKey(entry.id);
          return (
            <div
              key={entry.id}
              role="tab"
              draggable
              id={`${baseId}-tab-${entry.id}`}
              className={cn(
                'relative inline-flex h-7 min-h-[var(--control-h-sm)] shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-ui-xs transition-colors cursor-pointer select-none',
                isSelected
                  ? 'bg-card-selected text-fg-primary font-medium'
                  : 'text-fg-muted hover:bg-menu-hover/70 hover:text-fg-primary',
              )}
              data-testid={`wb-inspector-tab-${entry.id}`}
              data-drag-source={sourceKey}
              title={lt(entry.label)}
              aria-label={lt(entry.label)}
              aria-selected={isSelected}
              aria-controls={`${baseId}-panel-${entry.id}`}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => onApplyTabState(activateSidePaneTab(syncedTabState, sourceKey))}
              onKeyDown={onTabKeyDown}
              onDragStart={(event) => {
                dragSourceRef.current = sourceKey;
                if (event.dataTransfer) {
                  event.dataTransfer.setData('text/plain', sourceKey);
                  event.dataTransfer.effectAllowed = 'move';
                }
              }}
              onDragOver={(event) => {
                event.preventDefault();
                if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
              }}
              onDrop={(event) => {
                event.preventDefault();
                const source = event.dataTransfer?.getData('text/plain') || dragSourceRef.current;
                dragSourceRef.current = null;
                if (!source) return;
                const next = reorderSidePaneTab(syncedTabState, source, sourceKey);
                if (next !== syncedTabState) onApplyTabState(next);
              }}
              onDragEnd={() => { dragSourceRef.current = null; }}
              onContextMenu={(event) => {
                event.preventDefault();
                onMenuSourceKeyChange(sourceKey);
              }}
            >
              <TabIcon className="size-3 shrink-0 opacity-80" aria-hidden={true} />
              <span>{lt(entry.label)}</span>
              {count !== null ? (
                <span
                  data-testid="wb-inspector-tab-badge"
                  className={cn(
                    'rounded-full px-1.5 py-px text-ui-xs font-semibold leading-tight tabular-nums',
                    attention ? 'bg-warning-soft text-warning' : isSelected ? 'bg-accent-soft text-accent' : 'bg-subtle text-fg-muted',
                  )}
                  aria-hidden="true"
                >
                  {count}
                </span>
              ) : null}
              {attention ? <StatusDot data-testid="wb-inspector-tab-attention" tone="warning" pulse /> : null}
              <button
                type="button"
                className="app-no-drag ml-0.5 inline-flex min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] shrink-0 items-center justify-center rounded text-fg-subtle transition-colors cursor-pointer hover:bg-menu-hover/70 hover:text-fg-primary"
                aria-label={tSidePane('tab.closeAria')}
                title={tSidePane('tab.close')}
                data-testid={`wb-inspector-tab-close-${entry.id}`}
                onClick={(event) => {
                  event.stopPropagation();
                  const next = closeSidePaneTab(syncedTabState, sourceKey);
                  if (next === syncedTabState) return;
                  const panel = panelFromEventTarget(event.currentTarget);
                  onApplyTabState(next);
                  const nextActive = next.open.find((item) => item.sourceKey === next.activeSourceKey) ?? next.open[0];
                  focusPanelTarget(
                    panel,
                    nextActive ? `[data-testid="wb-inspector-tab-${nextActive.tab}"]` : INSPECTOR_EMPTY_FOCUS_SELECTOR,
                  );
                }}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <X className="size-3" />
              </button>
            </div>
          );
          })}
        </div>
      )}

      <div className="app-no-drag flex shrink-0 items-center gap-0.5 pl-1">
        {fullViewEnabled && onToggleFullView ? (
          <FullViewToggle active={fullView} onToggle={onToggleFullView} />
        ) : null}
        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          className="text-fg-muted hover:text-fg-primary"
          label={tSidePane('tab.menu')}
          title={tSidePane('tab.menu')}
          data-testid="wb-inspector-tab-menu-trigger"
          aria-haspopup="menu"
          aria-expanded={menuSourceKey !== null}
          onClick={() => onMenuSourceKeyChange(menuSourceKey === null ? activeSourceKey : null)}
        >
          <MoreHorizontal className="size-3.5" />
        </IconButton>
        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          className="text-fg-muted hover:text-fg-primary"
          label={lt('localWb4.inspector.close')}
          title={lt('localWb4.inspector.close')}
          onClick={onClose}
        >
          <X className="size-3.5" />
        </IconButton>
        {showWindowControls && chrome ? (
          <>
            <span className="mx-0.5 h-3.5 w-px bg-border-subtle/80" aria-hidden="true" />
            <ShellWindowButtons />
          </>
        ) : null}
      </div>
      <TabActionsMenu
        open={menuSourceKey !== null}
        items={menuItems}
        onClose={() => onMenuSourceKeyChange(null)}
      />
    </div>
  );
}

interface InspectorFileInputProps {
  workspaceFiles: FilesContentProps['workspaceFiles'];
  selectedPaths: FilesContentProps['selectedPaths'];
  filesError: FilesContentProps['filesError'];
  filesLoading: FilesContentProps['filesLoading'];
  filePreview: FilesContentProps['filePreview'];
  previewError: FilesContentProps['previewError'];
  onToggleFile: FilesContentProps['onToggleFile'];
  onPreviewFile: FilesContentProps['onPreviewFile'];
  onRefreshFiles: FilesContentProps['onRefreshFiles'];
  onGitWritten?: FilesContentProps['onGitWritten'];
  showHidden: FilesContentProps['showHidden'];
  onToggleShowHidden: FilesContentProps['onToggleShowHidden'];
}

export interface InspectorContentProps {
  loading: boolean;
  activeSession: LocalSession | null;
  steps?: readonly LocalStep[];
  tab: InspectorTab | null;
  baseId: string;
  relayReady: boolean;
  selectedProvider: LocalProviderView | null;
  approvals: LocalApproval[];
  changedPaths: string[];
  onOpenConfig: () => void;
  onFocusApprovals?: () => void;
  injected: { files: readonly unknown[]; totalChars: number };
  fileFilter: 'all' | 'changed';
  onFileFilterChange: (value: 'all' | 'changed') => void;
  exportFeedback: InspectorFeedback;
  revealFeedback: InspectorFeedback;
  onExportMarkdown: () => Promise<void>;
  onReveal: (path: string) => Promise<void>;
  revealReady: boolean;
  fileProps: InspectorFileInputProps;
  subsessions?: readonly SubagentSessionRef[] | null;
  onOpenSubagent?: (id: string) => void;
  onCancelSubagent?: (id: string) => void;
  busy?: boolean;
  bridgeReady?: boolean;
}

export function InspectorContent({
  loading,
  activeSession,
  steps,
  tab,
  baseId,
  relayReady,
  selectedProvider,
  approvals,
  changedPaths,
  onOpenConfig,
  onFocusApprovals,
  injected,
  fileFilter,
  onFileFilterChange,
  exportFeedback,
  revealFeedback,
  onExportMarkdown,
  onReveal,
  revealReady,
  fileProps,
  subsessions, onOpenSubagent,
  onCancelSubagent, busy, bridgeReady,
}: InspectorContentProps): React.JSX.Element {
  if (tab === null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5" data-testid="wb-inspector-panels">
        <div
          role="status"
          aria-live="polite"
          data-testid="wb-inspector-all-closed"
          className="flex flex-col items-center gap-1.5 rounded-lg border border-border-subtle bg-card px-4 py-8 text-center text-ui-xs"
        >
          <strong className="text-ui-sm font-semibold text-fg-primary">{lt('localWb4.inspector.tabsEmpty')}</strong>
          <p className="text-fg-muted">{lt('localWb4.inspector.tabsEmptyHint')}</p>
        </div>
      </div>
    );
  }

  const status = loading ? (
    <div className="space-y-2.5 animate-pulse" data-testid="wb-loading-inspector">
      <div className="h-20 rounded-lg border border-border-subtle bg-card/70" />
      <div className="h-16 rounded-lg border border-border-subtle bg-card/50" />
    </div>
  ) : !activeSession ? (
    <div className="flex flex-col items-center gap-1.5 rounded-lg border border-border-subtle bg-card px-4 py-8 text-center text-ui-xs">
      <Eye className="size-5 text-fg-subtle" />
      <strong className="text-ui-sm font-semibold text-fg-primary">{t('localWb.inspector.empty')}</strong>
      <p className="text-fg-muted">{t('localWb.subtitle')}</p>
    </div>
  ) : null;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5" data-testid="wb-inspector-panels">
      <div
        role="tabpanel"
        id={`${baseId}-panel-${tab}`}
        aria-labelledby={`${baseId}-tab-${tab}`}
        tabIndex={0}
        className="focus:outline-none"
      >
        {status ?? (tab === 'subagents' ? (
          <InspectorSubagentsContent subsessions={subsessions} steps={steps} busy={busy} bridgeReady={bridgeReady}
            onOpen={(id) => onOpenSubagent?.(id)} onCancel={(id) => onCancelSubagent?.(id)} />
        ) : (tab === 'overview' ? (
          <div className="space-y-2">
            <section className="rounded-lg border border-border-subtle/80 bg-card/60 px-2.5 py-2 space-y-1.5 text-ui-xs" aria-live="polite">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">{lt('localWb2.capability.title')}</h3>
                <Badge tone={relayReady ? 'success' : 'neutral'} size="sm">
                  {relayReady ? lt('localWb2.capability.connected') : lt('localWb2.capability.offline')}
                </Badge>
              </div>
              {relayReady ? (
                <p className="text-ui-xs text-fg-muted leading-snug">{lt('localWb2.capability.connectedDetail')}</p>
              ) : (
                <Button type="button" variant="secondary" size="xs" onClick={onOpenConfig}>
                  {lt('localWb2.capability.configure')}
                </Button>
              )}
            </section>
            {activeSession ? (
              <OverviewContent
                activeSession={activeSession}
                selectedProvider={selectedProvider}
                relayReady={relayReady}
                onOpenConfig={onOpenConfig}
              />
            ) : null}
          </div>
        ) : tab === 'execution' && activeSession ? (
          <SessionInspectorExecution activeSession={activeSession} />
        ) : tab === 'files' && activeSession ? (
          <FilesContent
            activeSession={activeSession}
            {...fileProps}
            onReveal={(path) => void onReveal(path)}
            revealReady={revealReady}
            fileFilter={fileFilter}
            onFileFilterChange={onFileFilterChange}
            exportFeedback={exportFeedback}
            revealFeedback={revealFeedback}
            onExportMarkdown={() => void onExportMarkdown()}
            injectedFiles={injected.files.length}
            injectedChars={injected.totalChars}
          />
        ) : tab === 'artifacts' && activeSession ? (
          <SessionInspectorArtifacts
            activeSession={activeSession}
            revealReady={revealReady}
            revealFeedback={revealFeedback}
            onReveal={(path) => void onReveal(path)}
          />
        ) : tab === 'approvals' ? (
          <ApprovalsContent approvals={approvals} changedPaths={changedPaths} onFocusApprovals={onFocusApprovals} />
        ) : null))}
      </div>
    </div>
  );
}

/** useWorkspaceFileContext 的快照形状（仅本文件消费 files / totalChars）。 */
export type InspectorInjectedSnapshot = ReturnType<typeof useInjectedContextSnapshot>;
