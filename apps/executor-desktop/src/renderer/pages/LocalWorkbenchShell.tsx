/**
 * LocalWorkbench 的组合层状态与副作用：面板宽度、连接弹层、抽屉/断点、
 * Full View 布局、resize/auto-collapse 收口。从 LocalWorkbench.tsx 原样外提，
 * hook 调用顺序与全部副作用、props 契约保持不变。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as api from '../local-agent/api';
import { relaunchRequest, usageTotalTokensOf } from '../local-agent/view-model';
import type { Decision, DecisionExtras, Drawer } from '../local-agent/components/shared';
import { t, useDialogFocus } from '../local-agent/components/shared';
import type { LocalSessionSummary } from '../local-agent/types';
import type { InspectorTab } from '../local-agent/components/SessionInspector';
import type { FullViewSurfaceValue } from '../local-agent/side-pane-full-view/FullViewSurface';
import { useLocalWorkbenchController } from '../local-agent/components/useLocalWorkbenchController';
import { useFullViewState, type FullViewDrawer, type FullViewLayout } from '../local-agent/side-pane-full-view/useFullView';
import { isElectronRenderer, type SidePaneOwner } from '../local-agent/state/workbenchSidePane';
import type { AutoCollapseState } from '../local-agent/conversation/width-auto-collapse';
import {
  WORKBENCH_FOCUS_SESSION_EVENT, type WorkbenchFocusSessionDetail,
} from '../local-agent/useWorkbenchAttention';
import { lt } from '../local-agent/texts';
import { railLoadErrorKeyOf } from '../local-agent/error-copy';
import type {
  InspectorDockTarget, RailPanelState, WorkbenchDockLayout,
} from './LocalWorkbench';

export const WORKBENCH_DOCK_QUERY = '(min-width: 1280px)';
export const WORKBENCH_NARROW_QUERY = '(max-width: 1100px)';
export const WORKBENCH_SHEET_QUERY = '(max-width: 560px)';

export const RAIL_WIDTH_MIN = 220;
export const RAIL_WIDTH_MAX = 340;
export const INSPECTOR_WIDTH_MIN = 300;
export const INSPECTOR_WIDTH_MAX = 680;
export const TERMINAL_HEIGHT_MIN = 150;
export const TERMINAL_HEIGHT_MAX = 420;

const RAIL_WIDTH_STORAGE_KEY = 'acf-wb-rail-width';
const RAIL_WIDTH_DEFAULT = 256;
const INSPECTOR_WIDTH_STORAGE_KEY = 'acf-wb-inspector-width';
const INSPECTOR_WIDTH_DEFAULT = 360;
const TERMINAL_HEIGHT_STORAGE_KEY = 'acf-wb-terminal-height';
const TERMINAL_HEIGHT_DEFAULT = 220;

function clampPaneWidth(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readStoredPaneWidth(key: string, fallback: number, min: number, max: number): number {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage?.getItem(key);
    if (raw === null || raw === '') return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampPaneWidth(parsed, min, max) : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredPaneWidth(key: string, value: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(key, String(value));
  } catch {
    // 忽略受限环境（隐私模式/Node 替身）下的持久化异常
  }
}

function useWorkbenchPaneWidths(): {
  railWidth: number;
  inspectorWidth: number;
  terminalHeight: number;
  onResizeRail: (deltaPx: number) => void;
  onResetRail: () => void;
  onResizeInspector: (deltaPx: number) => void;
  setInspectorWidth: (value: number) => void;
  onResetInspector: () => void;
  onResizeTerminal: (deltaPx: number) => void;
  onResetTerminal: () => void;
} {
  const [railWidth, setRailWidth] = useState<number>(() => (
    readStoredPaneWidth(RAIL_WIDTH_STORAGE_KEY, RAIL_WIDTH_DEFAULT, RAIL_WIDTH_MIN, RAIL_WIDTH_MAX)
  ));
  const [inspectorWidth, setInspectorWidth] = useState<number>(() => (
    readStoredPaneWidth(INSPECTOR_WIDTH_STORAGE_KEY, INSPECTOR_WIDTH_DEFAULT, INSPECTOR_WIDTH_MIN, INSPECTOR_WIDTH_MAX)
  ));
  const [terminalHeight, setTerminalHeight] = useState<number>(() => (
    readStoredPaneWidth(TERMINAL_HEIGHT_STORAGE_KEY, TERMINAL_HEIGHT_DEFAULT, TERMINAL_HEIGHT_MIN, TERMINAL_HEIGHT_MAX)
  ));

  const onResizeRail = useCallback((deltaPx: number): void => {
    setRailWidth((prev) => {
      const next = clampPaneWidth(prev + deltaPx, RAIL_WIDTH_MIN, RAIL_WIDTH_MAX);
      if (next !== prev) writeStoredPaneWidth(RAIL_WIDTH_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const onResetRail = useCallback((): void => {
    setRailWidth(RAIL_WIDTH_DEFAULT);
    writeStoredPaneWidth(RAIL_WIDTH_STORAGE_KEY, RAIL_WIDTH_DEFAULT);
  }, []);

  const onResizeInspector = useCallback((deltaPx: number): void => {
    setInspectorWidth((prev) => {
      const next = clampPaneWidth(prev - deltaPx, INSPECTOR_WIDTH_MIN, INSPECTOR_WIDTH_MAX);
      if (next !== prev) writeStoredPaneWidth(INSPECTOR_WIDTH_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const onResetInspector = useCallback((): void => {
    setInspectorWidth(INSPECTOR_WIDTH_DEFAULT);
    writeStoredPaneWidth(INSPECTOR_WIDTH_STORAGE_KEY, INSPECTOR_WIDTH_DEFAULT);
  }, []);

  const onResizeTerminal = useCallback((deltaPx: number): void => {
    setTerminalHeight((prev) => {
      const next = clampPaneWidth(prev - deltaPx, TERMINAL_HEIGHT_MIN, TERMINAL_HEIGHT_MAX);
      if (next !== prev) writeStoredPaneWidth(TERMINAL_HEIGHT_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const onResetTerminal = useCallback((): void => {
    setTerminalHeight(TERMINAL_HEIGHT_DEFAULT);
    writeStoredPaneWidth(TERMINAL_HEIGHT_STORAGE_KEY, TERMINAL_HEIGHT_DEFAULT);
  }, []);

  return {
    railWidth,
    inspectorWidth,
    terminalHeight,
    onResizeRail,
    onResetRail,
    onResizeInspector,
    setInspectorWidth,
    onResetInspector,
    onResizeTerminal,
    onResetTerminal,
  };
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false
  ));
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(query);
    const update = (): void => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function useFocusSessionRequest(
  selectedId: string | null,
  selectSession: (id: string) => void,
  onSeen?: (sessionId: string) => void,
): void {
  const requestRef = useRef<string | null>(null);
  useEffect(() => {
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<WorkbenchFocusSessionDetail | undefined>).detail;
      const sessionId = detail && typeof detail.sessionId === 'string' ? detail.sessionId.trim() : '';
      if (!sessionId) return;
      if (selectedId === sessionId) {
        requestRef.current = null;
        onSeen?.(sessionId);
        return;
      }
      requestRef.current = sessionId;
      selectSession(sessionId);
    };
    window.addEventListener(WORKBENCH_FOCUS_SESSION_EVENT, handler);
    return () => window.removeEventListener(WORKBENCH_FOCUS_SESSION_EVENT, handler);
  }, [selectedId, selectSession, onSeen]);
  useEffect(() => {
    const requested = requestRef.current;
    if (!requested || selectedId !== requested) return;
    requestRef.current = null;
    onSeen?.(requested);
  }, [selectedId, onSeen]);
}

function useSelectSessionAndMark(
  selectSession: (id: string) => void,
  onSeen?: (sessionId: string) => void,
): (id: string) => void {
  return useCallback((id: string): void => {
    selectSession(id);
    onSeen?.(id);
  }, [selectSession, onSeen]);
}

type InspectorOpenRequest = { initialTab: InspectorTab; requestId: number };

function useInspectorTabState(setDrawer: (value: 'none' | 'rail' | 'inspector') => void): {
  inspectorRequest: InspectorOpenRequest;
  lastTab: InspectorTab;
  openInspector: (tab?: InspectorTab) => void;
  toggleInspector: (open: boolean) => void;
  onInspectorTabChange: (tab: InspectorTab) => void;
} {
  const [inspectorRequest, setInspectorRequest] = useState<InspectorOpenRequest>({ initialTab: 'overview', requestId: 0 });
  const [lastTab, setLastTab] = useState<InspectorTab>('overview');
  const openInspector = useCallback((initialTab: InspectorTab = 'overview'): void => {
    setLastTab(initialTab);
    setInspectorRequest((previous) => ({ initialTab, requestId: previous.requestId + 1 }));
    setDrawer('inspector');
  }, [setDrawer]);
  const handleTabChange = useCallback((tab: InspectorTab): void => { setLastTab(tab); }, []);
  const toggleInspector = useCallback((open: boolean): void => {
    if (open) setDrawer('none');
    else openInspector(lastTab);
  }, [openInspector, setDrawer, lastTab]);
  return { inspectorRequest, lastTab, openInspector, toggleInspector, onInspectorTabChange: handleTabChange };
}

function useWorkbenchActions(c: ReturnType<typeof useLocalWorkbenchController>): {
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
  onRelaunch: () => void;
} {
  const onDecide = useCallback((key: string, decision: Decision, extras?: DecisionExtras): void => {
    void c.decide(key, decision, extras);
  }, [c.decide]);
  const onRelaunch = useCallback((): void => {
    const request = relaunchRequest(c.activeSession, c.bridgeOk);
    if (!request || c.busy) return;
    void (async () => {
      await api.sendMessage(request);
      await c.bootstrap();
    })().catch(() => c.setActionError(t('localWb.error.sendFailed')));
  }, [c.activeSession, c.bridgeOk, c.busy, c.bootstrap, c.setActionError]);
  return { onDecide, onRelaunch };
}

export function pendingApprovalSummary(sessions: readonly LocalSessionSummary[]): {
  count: number;
  titles: string[];
  firstId: string | null;
} {
  const pending = sessions.filter((item) => item.status === 'waiting_approval' && !item.deletedAt);
  return {
    count: pending.length,
    titles: pending.slice(0, 3).map((item) => item.title),
    firstId: pending[0]?.id ?? null,
  };
}

function usePendingApprovalEntry(
  sessions: readonly LocalSessionSummary[],
  selectSession: (id: string) => void,
  focusApprovalsAfterSelect: (attempt?: number) => void,
): { pendingApprovals: number; pendingApprovalTitles: string[]; onOpenPendingApprovals: () => void } {
  const summary = useMemo(() => pendingApprovalSummary(sessions), [sessions]);
  const onOpenPendingApprovals = useCallback((): void => {
    if (!summary.firstId) return;
    selectSession(summary.firstId);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => focusApprovalsAfterSelect()));
  }, [summary.firstId, selectSession, focusApprovalsAfterSelect]);
  return {
    pendingApprovals: summary.count,
    pendingApprovalTitles: summary.titles,
    onOpenPendingApprovals,
  };
}

export interface WorkbenchShellArgs {
  active: boolean;
  c: ReturnType<typeof useLocalWorkbenchController>;
  onFocusSessionSeen?: (sessionId: string) => void;
  controlledSidebarWidth?: number;
  onSidebarWidthResize?: (delta: number) => void;
  onSidebarWidthReset?: () => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  autoCollapseRef: React.MutableRefObject<AutoCollapseState>;
  restoreInspectorLatch: () => void;
  toggleSidebarCollapse: () => void;
  focusApprovalsAfterSelect: (attempt?: number) => void;
  focusApprovalsInDock: (retried?: boolean) => void;
  filteredOutMainOf: (
    loading: boolean, total: number, visible: number, selectedId: string | null,
    activeSession: unknown, query: string, statusFilter: api.SessionStatusFilter,
  ) => boolean;
  inspectorDockTargetOf: (sessionId: string | null | undefined, drawer: Drawer) => InspectorDockTarget | null;
  workbenchDockLayoutOf: (input: {
    inspectorTarget: InspectorDockTarget | null;
    wideEnough: boolean;
    narrow900: boolean;
    sheet560: boolean;
  }) => WorkbenchDockLayout;
  railPanelState: (narrow900: boolean, railCollapsed: boolean, drawer: Drawer, inspectorOpen: boolean) => RailPanelState;
}

/** 抽出组合层状态机；调用方仍按原顺序持有 controller / auto-collapse latch。 */
export function useWorkbenchShell(args: WorkbenchShellArgs) {
  const {
    c, onFocusSessionSeen, controlledSidebarWidth,
    sidebarCollapsed, setSidebarCollapsed, restoreInspectorLatch,
    toggleSidebarCollapse, focusApprovalsAfterSelect, focusApprovalsInDock,
    filteredOutMainOf, inspectorDockTargetOf, workbenchDockLayoutOf, railPanelState,
  } = args;
  const { inspectorRequest, lastTab, openInspector, toggleInspector, onInspectorTabChange } = useInspectorTabState(c.setDrawer);
  const { onDecide, onRelaunch } = useWorkbenchActions(c);
  const loading = Boolean(c.bootstrapLoading);
  const firstRun = Boolean(c.firstRun);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const mainLoadErrorKey = railLoadErrorKeyOf(c.listError, c.providerError);
  const narrow900 = useMediaQuery(WORKBENCH_NARROW_QUERY);
  const wide1280 = useMediaQuery(WORKBENCH_DOCK_QUERY);
  const sheet560 = useMediaQuery(WORKBENCH_SHEET_QUERY);
  // 首启无会话也保留会话栏本体，否则用户看不到模式切换/会话入口，也无法打开侧栏。
  const railCollapsed = !narrow900 && sidebarCollapsed;
  const [connectionOpen, setConnectionOpen] = useState(false);
  const centerRef = useRef<HTMLDivElement>(null);
  const connectionPopoverRef = useRef<HTMLDivElement>(null);
  useFocusSessionRequest(c.selectedId, c.selectSession, onFocusSessionSeen);
  const selectSessionAndMark = useSelectSessionAndMark(c.selectSession, onFocusSessionSeen);
  const pendingApprovalEntry = usePendingApprovalEntry(c.sessions, selectSessionAndMark, focusApprovalsAfterSelect);
  const [statusFilter, setStatusFilter] = useState<api.SessionStatusFilter>('all');
  const railVisibleSessions = api.filterSessionsByStatus(c.visibleSessions, statusFilter);
  const filteredOutMain = filteredOutMainOf(
    loading, c.sessions.length, railVisibleSessions.length, c.selectedId, c.activeSession, c.query, statusFilter,
  );

  const clearSearchAndFilter = useCallback((): void => {
    c.setQuery('');
    setStatusFilter('all');
  }, [c.setQuery]);

  const toggleInspectorManually = useCallback((open: boolean): void => {
    if (!open) restoreInspectorLatch();
    toggleInspector(open);
  }, [toggleInspector, restoreInspectorLatch]);

  const openInspectorManually = useCallback((tab?: InspectorTab): void => {
    restoreInspectorLatch();
    openInspector(tab);
  }, [openInspector, restoreInspectorLatch]);

  const toggleTerminal = useCallback((): void => {
    setTerminalOpen((prev) => !prev);
  }, []);
  const closeTerminal = useCallback((): void => {
    setTerminalOpen(false);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey && !event.metaKey && !event.altKey && (event.key === '`' || event.code === 'Backquote')) {
        event.preventDefault();
        setTerminalOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const panes = useWorkbenchPaneWidths();
  const sidebarWidth = controlledSidebarWidth ?? panes.railWidth;
  const fullViewEnabled = isElectronRenderer();
  const fullViewOwner: SidePaneOwner = useMemo(() => ({
    sessionId: c.activeSession?.id ?? '',
    workspaceRoot: c.activeSession?.workspaceRoot ?? '',
  }), [c.activeSession?.id, c.activeSession?.workspaceRoot]);
  const fullViewLayout: FullViewLayout = {
    inspectorWidth: panes.inspectorWidth,
    terminalOpen,
    sidebarCollapsed,
    drawer: c.drawer as FullViewDrawer,
  };
  const applyFullViewLayout = useCallback((patch: Partial<FullViewLayout>): void => {
    if (patch.inspectorWidth !== undefined) panes.setInspectorWidth(patch.inspectorWidth);
    if (patch.terminalOpen !== undefined) setTerminalOpen(patch.terminalOpen);
    if (patch.sidebarCollapsed !== undefined) setSidebarCollapsed(patch.sidebarCollapsed);
    if (patch.drawer !== undefined) c.setDrawer(patch.drawer);
  }, [panes.setInspectorWidth, c.setDrawer]);
  const fullView = useFullViewState(fullViewOwner, fullViewEnabled, lastTab, fullViewLayout, applyFullViewLayout);
  // F6：Full View 默认详情 surface；退出后保留当前选择，换会话/工作区回到默认。
  const [fullViewSurface, setFullViewSurface] = useState<FullViewSurfaceValue>('inspector');
  const fullViewSurfaceOwner = `${fullViewOwner.sessionId}\u0000${fullViewOwner.workspaceRoot}`;
  const fullViewSurfaceOwnerRef = useRef(fullViewSurfaceOwner);
  useEffect(() => {
    if (fullViewSurfaceOwnerRef.current === fullViewSurfaceOwner) return;
    fullViewSurfaceOwnerRef.current = fullViewSurfaceOwner;
    setFullViewSurface('inspector');
  }, [fullViewSurfaceOwner]);
  const effectiveDrawer: Drawer = fullView.active && c.activeSession ? 'inspector' : c.drawer as Drawer;
  const railDrawer = (narrow900 || railCollapsed) && effectiveDrawer === 'rail';
  // 无会话时右栏也允许打开：SessionInspector 自带空态，展示工作区/文件/设置入口。
  const inspectorTarget = inspectorDockTargetOf(c.activeSession?.id, effectiveDrawer)
    ?? (effectiveDrawer === 'inspector' ? { sessionId: '' } : null);
  const dock = workbenchDockLayoutOf({ inspectorTarget, wideEnough: wide1280, narrow900, sheet560 });
  const inspectorDrawer = Boolean(inspectorTarget);
  const drawerOpen = railDrawer || dock.overlay;
  const railPanel = railPanelState(narrow900, railCollapsed, effectiveDrawer, dock.overlay);
  const showNewSession = Boolean(c.activeSession);
  const railInline = !narrow900 && !railCollapsed;
  const inspectorInline = inspectorDrawer && dock.docked && !fullView.active;
  const gridStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!railInline && !inspectorInline) return undefined;
    const columns: string[] = [];
    if (railInline) columns.push(`${sidebarWidth}px`, '4px');
    columns.push('minmax(0, 1fr)');
    if (inspectorInline) columns.push('4px', `${panes.inspectorWidth}px`);
    return {
      gridTemplateColumns: columns.join(' '),
      '--wb-rail-width': `${sidebarWidth}px`,
      '--wb-inspector-width': `${panes.inspectorWidth}px`,
    } as React.CSSProperties;
  }, [railInline, inspectorInline, sidebarWidth, panes.inspectorWidth]);

  const closeDrawer = useCallback((): void => { c.setDrawer('none'); }, [c.setDrawer]);
  const focusApprovals = useCallback((): void => {
    closeDrawer();
    window.requestAnimationFrame(() => focusApprovalsInDock());
  }, [closeDrawer, focusApprovalsInDock]);

  const startNewSession = useCallback((workspaceRoot = ''): void => {
    // 全局「新任务/新建会话」不继承上一次工作的 workspace；工作区组头的新建会给 root。
    c.useRecentWorkspace(workspaceRoot === '__default_workspace__' ? '' : workspaceRoot);
    c.choose(null);
    c.setMessage('');
    c.setGoal('');
    c.setConfirmDeleteId(null);
    c.clearPreview();
    c.setDrawer('none');
    setConnectionOpen(false);
    window.requestAnimationFrame(() => {
      const input = document.querySelector<HTMLTextAreaElement>('[data-testid="wb-start-input"]');
      if (input) input.focus();
    });
  }, [c.choose, c.setMessage, c.setDrawer, c.useRecentWorkspace]);

  const connectionReturnFocusRef = useRef<HTMLElement | null>(null);
  const toggleConnection = useCallback((): void => {
    connectionReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConnectionOpen((value) => !value);
  }, []);
  const closeConnection = useCallback((): void => {
    setConnectionOpen(false);
  }, []);
  const connectionFocus = useDialogFocus({
    open: connectionOpen,
    onClose: closeConnection,
    containerRef: connectionPopoverRef,
    returnFocusRef: connectionReturnFocusRef,
  });

  useEffect(() => {
    const node = centerRef.current;
    if (node) node.inert = drawerOpen;
    return () => {
      if (node) node.inert = false;
    };
  }, [drawerOpen]);

  useEffect(() => {
    const onOpenFile = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail;
      const path = typeof detail === 'string'
        ? detail
        : detail && typeof detail === 'object' ? (detail as { path?: unknown }).path : null;
      if (typeof path !== 'string' || !path) return;
      void c.previewFile(path);
      openInspectorManually('files');
    };
    window.addEventListener('acf:wb-open-workspace-file', onOpenFile);
    return () => window.removeEventListener('acf:wb-open-workspace-file', onOpenFile);
  }, [c.previewFile, openInspectorManually]);

  const connectionText = c.relayReady
    ? lt('localWb4.connection.online')
    : c.bridgeOk ? lt('localWb4.connection.offline') : lt('localWb4.connection.degraded');
  const connectionTone: 'ok' | 'local' | 'warn' = c.relayReady ? 'ok' : c.bridgeOk ? 'local' : 'warn';
  const usageTotal = usageTotalTokensOf(c.activeSession?.steps ?? []);

  return {
    inspectorRequest, lastTab, openInspector, toggleInspector, onInspectorTabChange,
    onDecide, onRelaunch, loading, firstRun, terminalOpen, mainLoadErrorKey,
    narrow900, wide1280, sheet560, railCollapsed, connectionOpen, centerRef, connectionPopoverRef,
    selectSessionAndMark, pendingApprovalEntry, statusFilter, setStatusFilter, railVisibleSessions,
    filteredOutMain, clearSearchAndFilter, toggleSidebarCollapse, toggleInspectorManually,
    openInspectorManually, toggleTerminal, closeTerminal, panes, sidebarWidth, fullViewEnabled,
    fullViewOwner, fullViewLayout, applyFullViewLayout, fullView, fullViewSurface, setFullViewSurface,
    effectiveDrawer, railDrawer, inspectorTarget, dock, inspectorDrawer, drawerOpen, railPanel,
    showNewSession, railInline, inspectorInline, gridStyle, closeDrawer, focusApprovals,
    startNewSession, connectionReturnFocusRef, toggleConnection, closeConnection, connectionFocus,
    connectionText, connectionTone, usageTotal,
  };
}
