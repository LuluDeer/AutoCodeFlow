// ALLOW: Wave 44–58 功能与测试集中本文件（useWorkbenchShell@L551 函数体 374 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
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
import {
  DOCK_PANE_KINDS, DOCK_WIDTH_PRESETS, clampDockWidth, dockWidthPresetOf,
  readStoredDockWidth, resolveDockGeometry, stepDockDrag, writeStoredDockWidth,
  type DockPaneKind, type DockWidthStorage,
} from '../local-agent/state/dock-layout';
import type { AutoCollapseState } from '../local-agent/conversation/width-auto-collapse';
import { requestConversationFind } from '../local-agent/conversation/conversation-find-request';
import {
  WORKBENCH_FOCUS_SESSION_EVENT, type WorkbenchFocusSessionDetail,
} from '../local-agent/useWorkbenchAttention';
import { lt } from '../local-agent/texts';
import { railLoadErrorKeyOf } from '../local-agent/error-copy';
import {
  buildWorkspaceLayoutSnapshot,
  clearWorkspaceLayoutPreset,
  inferWorkspaceLayoutPreset,
  loadWorkspaceLayoutPreset,
  saveWorkspaceLayoutPreset,
  WORKSPACE_LAYOUT_PRESET_EVENT,
  type WorkspaceLayoutPresetId,
  type WorkspaceLayoutSnapshot,
} from '../components/WorkspaceLayoutPresetBar';
import type {
  InspectorDockTarget, RailPanelState, WorkbenchDockLayout, WorkbenchDockLayoutInput,
} from './LocalWorkbench';

/** 旧视口断点：仅在容器宽度测量不可用（Node 替身 / 无 ResizeObserver）时回退，不再是停靠判据。 */
export const WORKBENCH_DOCK_QUERY = '(min-width: 1280px)';
export const WORKBENCH_NARROW_QUERY = '(max-width: 1100px)';
export const WORKBENCH_SHEET_QUERY = '(max-width: 560px)';

export const RAIL_WIDTH_MIN = 220;
export const RAIL_WIDTH_MAX = 340;
/** 所有 tab 预设的全局包络（ARIA value 语义；每 tab 具体 min/max 在 dock-layout.ts）。 */
export const INSPECTOR_WIDTH_MIN = Math.min(
  ...DOCK_PANE_KINDS.map((kind) => DOCK_WIDTH_PRESETS[kind].minWidth),
);
export const INSPECTOR_WIDTH_MAX = Math.max(
  ...DOCK_PANE_KINDS.map((kind) => DOCK_WIDTH_PRESETS[kind].maxWidth),
);
export const TERMINAL_HEIGHT_MIN = 150;
export const TERMINAL_HEIGHT_MAX = 420;

const RAIL_WIDTH_STORAGE_KEY = 'acf-wb-rail-width';
const RAIL_WIDTH_DEFAULT = 256;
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

/** 拖动面板边界时的落盘去抖窗口（毫秒）：拖动期只更新状态，停止/松手后统一写 localStorage。 */
export const PANE_WIDTH_PERSIST_DEBOUNCE_MS = 200;

export interface PaneWidthPersister {
  /** 记录某个存储 key 的最新宽度；同一 key 只保留最后一次写入。 */
  schedule(key: string, write: () => void): void;
  /** 立即写出全部待写值并取消计时器（拖动结束/失焦时调用）。 */
  flush(): void;
  /** 丢弃某个 key 的待写值（键盘/复位等即时写盘路径先取消拖动期遗留值）。 */
  cancel(key: string): void;
}

/**
 * 面板宽度落盘去抖器。
 * 拖动期每帧只会 schedule（纯内存），不会触碰 localStorage；mouseup/blur
 * 或停手超过去抖窗口才真正 setItem 一次。键盘 nudge 走 cancel + 即时写盘。
 */
export function createPaneWidthPersister(
  delayMs: number = PANE_WIDTH_PERSIST_DEBOUNCE_MS,
): PaneWidthPersister {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const pending = new Map<string, () => void>();
  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const flush = (): void => {
    clearTimer();
    if (pending.size === 0) return;
    const writes = Array.from(pending.values());
    pending.clear();
    for (const write of writes) write();
  };
  return {
    schedule(key: string, write: () => void): void {
      pending.set(key, write);
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        flush();
      }, delayMs);
    },
    flush,
    cancel(key: string): void {
      pending.delete(key);
      if (pending.size === 0) clearTimer();
    },
  };
}

function workbenchStorage(): DockWidthStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function readInitialInspectorWidths(): Record<DockPaneKind, number> {
  const storage = workbenchStorage();
  const widths = {} as Record<DockPaneKind, number>;
  for (const kind of DOCK_PANE_KINDS) widths[kind] = readStoredDockWidth(kind, storage);
  return widths;
}

/** 用 ResizeObserver 实测工作台栅格宽度；测量不可用时返回 null（回退旧 wideEnough 兼容入口）。 */
function useWorkbenchContainerWidth(): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return undefined;
    const node = document.querySelector<HTMLElement>('[data-testid="wb-grid"]');
    if (!node) return undefined;
    const measure = (): void => {
      const next = Math.round(node.getBoundingClientRect().width);
      if (next <= 0) return;
      setWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return width;
}

export function useWorkbenchPaneWidths(
  activeTab: DockPaneKind,
  onCloseByDrag?: () => void,
): {
  railWidth: number;
  inspectorWidth: number;
  terminalHeight: number;
  onResizeRail: (deltaPx: number) => void;
  setRailWidth: (value: number) => void;
  onResetRail: () => void;
  onResizeInspector: (deltaPx: number) => void;
  setInspectorWidth: (value: number, targetTab?: DockPaneKind) => void;
  onResetInspector: () => void;
  onResizeTerminal: (deltaPx: number) => void;
  setTerminalHeight: (value: number) => void;
  onResetTerminal: () => void;
} {
  const [railWidth, setRailWidth] = useState<number>(() => (
    readStoredPaneWidth(RAIL_WIDTH_STORAGE_KEY, RAIL_WIDTH_DEFAULT, RAIL_WIDTH_MIN, RAIL_WIDTH_MAX)
  ));
  const [inspectorWidths, setInspectorWidths] = useState<Record<DockPaneKind, number>>(readInitialInspectorWidths);
  const [terminalHeight, setTerminalHeight] = useState<number>(() => (
    readStoredPaneWidth(TERMINAL_HEIGHT_STORAGE_KEY, TERMINAL_HEIGHT_DEFAULT, TERMINAL_HEIGHT_MIN, TERMINAL_HEIGHT_MAX)
  ));
  // 宽度以 ref 为权威值：拖动期间 rAF 会多次调用 onResize，ref 同步推进可避免
  // setState updater 里夹带 localStorage 之类的副作用。
  const railWidthRef = useRef(railWidth);
  railWidthRef.current = railWidth;
  const terminalHeightRef = useRef(terminalHeight);
  terminalHeightRef.current = terminalHeight;
  const inspectorWidthsRef = useRef(inspectorWidths);
  inspectorWidthsRef.current = inspectorWidths;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const closeByDragRef = useRef(onCloseByDrag);
  closeByDragRef.current = onCloseByDrag;
  const dragOvershootRef = useRef(0);
  const pointerDragRef = useRef(false);
  const panePersisterRef = useRef<PaneWidthPersister | null>(null);
  if (panePersisterRef.current === null) panePersisterRef.current = createPaneWidthPersister();

  useEffect(() => {
    dragOvershootRef.current = 0;
  }, [activeTab]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    let endDragTimer: ReturnType<typeof setTimeout> | null = null;
    const clearEndDragTimer = (): void => {
      if (endDragTimer !== null) {
        clearTimeout(endDragTimer);
        endDragTimer = null;
      }
    };
    const beginDrag = (): void => {
      clearEndDragTimer();
      pointerDragRef.current = true;
    };
    const finishPointerDrag = (): void => {
      clearEndDragTimer();
      pointerDragRef.current = false;
      dragOvershootRef.current = 0;
      panePersisterRef.current?.flush();
    };
    const endDrag = (): void => {
      if (!pointerDragRef.current) return;
      // ResizableHandle 在同一个 mouseup 事件里还会同步补发本帧尾差；把「结束拖动」
      // 推迟到当前事件分发之后，尾差仍按拖动路径入队，最终由一次 flush 落盘。
      clearEndDragTimer();
      endDragTimer = setTimeout(() => {
        endDragTimer = null;
        finishPointerDrag();
      }, 0);
    };
    const endDragNow = (): void => finishPointerDrag();
    window.addEventListener('mousedown', beginDrag);
    window.addEventListener('mouseup', endDrag);
    window.addEventListener('blur', endDragNow);
    return () => {
      clearEndDragTimer();
      window.removeEventListener('mousedown', beginDrag);
      window.removeEventListener('mouseup', endDrag);
      window.removeEventListener('blur', endDragNow);
      // 卸载前把尚未落盘的最终宽度写出去，避免拖完立刻关窗丢失。
      panePersisterRef.current?.flush();
    };
  }, []);

  const onResizeRail = useCallback((deltaPx: number): void => {
    const previous = railWidthRef.current;
    const next = clampPaneWidth(previous + deltaPx, RAIL_WIDTH_MIN, RAIL_WIDTH_MAX);
    if (next === previous) return;
    railWidthRef.current = next;
    setRailWidth(next);
    const write = (): void => { writeStoredPaneWidth(RAIL_WIDTH_STORAGE_KEY, next); };
    if (pointerDragRef.current) {
      panePersisterRef.current?.schedule(RAIL_WIDTH_STORAGE_KEY, write);
    } else {
      // 键盘方向键/Home 复位：不经过拖动，仍然即时写盘。
      panePersisterRef.current?.cancel(RAIL_WIDTH_STORAGE_KEY);
      write();
    }
  }, []);

  const setRailWidthDirect = useCallback((value: number): void => {
    const next = clampPaneWidth(value, RAIL_WIDTH_MIN, RAIL_WIDTH_MAX);
    railWidthRef.current = next;
    setRailWidth(next);
  }, []);

  const onResetRail = useCallback((): void => {
    railWidthRef.current = RAIL_WIDTH_DEFAULT;
    setRailWidth(RAIL_WIDTH_DEFAULT);
    panePersisterRef.current?.cancel(RAIL_WIDTH_STORAGE_KEY);
    writeStoredPaneWidth(RAIL_WIDTH_STORAGE_KEY, RAIL_WIDTH_DEFAULT);
  }, []);

  const onResizeInspector = useCallback((deltaPx: number): void => {
    const kind = activeTabRef.current;
    const preset = dockWidthPresetOf(kind);
    const current = inspectorWidthsRef.current[kind] ?? preset.defaultWidth;
    const pointerDrag = pointerDragRef.current;
    const step = stepDockDrag({
      width: current,
      deltaPx,
      minWidth: preset.minWidth,
      maxWidth: preset.maxWidth,
      overshootPx: pointerDrag ? dragOvershootRef.current : 0,
    });
    dragOvershootRef.current = pointerDrag ? step.overshootPx : 0;
    if (pointerDrag && step.close) {
      dragOvershootRef.current = 0;
      closeByDragRef.current?.();
      return;
    }
    if (step.width === current) return;
    const next = { ...inspectorWidthsRef.current, [kind]: step.width };
    inspectorWidthsRef.current = next;
    setInspectorWidths(next);
    const write = (): void => { writeStoredDockWidth(kind, step.width, workbenchStorage()); };
    if (pointerDrag) {
      panePersisterRef.current?.schedule(preset.storageKey, write);
    } else {
      panePersisterRef.current?.cancel(preset.storageKey);
      write();
    }
  }, []);

  const setInspectorWidth = useCallback((value: number, targetTab?: DockPaneKind): void => {
    const kind = targetTab ?? activeTabRef.current;
    const clamped = clampDockWidth(kind, value);
    const next = { ...inspectorWidthsRef.current, [kind]: clamped };
    inspectorWidthsRef.current = next;
    setInspectorWidths(next);
  }, []);

  const onResetInspector = useCallback((): void => {
    const kind = activeTabRef.current;
    const preset = dockWidthPresetOf(kind);
    dragOvershootRef.current = 0;
    const next = { ...inspectorWidthsRef.current, [kind]: preset.defaultWidth };
    inspectorWidthsRef.current = next;
    setInspectorWidths(next);
    panePersisterRef.current?.cancel(preset.storageKey);
    writeStoredDockWidth(kind, preset.defaultWidth, workbenchStorage());
  }, []);

  const onResizeTerminal = useCallback((deltaPx: number): void => {
    const previous = terminalHeightRef.current;
    const next = clampPaneWidth(previous - deltaPx, TERMINAL_HEIGHT_MIN, TERMINAL_HEIGHT_MAX);
    if (next === previous) return;
    terminalHeightRef.current = next;
    setTerminalHeight(next);
    const write = (): void => { writeStoredPaneWidth(TERMINAL_HEIGHT_STORAGE_KEY, next); };
    if (pointerDragRef.current) {
      panePersisterRef.current?.schedule(TERMINAL_HEIGHT_STORAGE_KEY, write);
    } else {
      panePersisterRef.current?.cancel(TERMINAL_HEIGHT_STORAGE_KEY);
      write();
    }
  }, []);

  const setTerminalHeightDirect = useCallback((value: number): void => {
    const next = clampPaneWidth(value, TERMINAL_HEIGHT_MIN, TERMINAL_HEIGHT_MAX);
    terminalHeightRef.current = next;
    setTerminalHeight(next);
  }, []);

  const onResetTerminal = useCallback((): void => {
    terminalHeightRef.current = TERMINAL_HEIGHT_DEFAULT;
    setTerminalHeight(TERMINAL_HEIGHT_DEFAULT);
    panePersisterRef.current?.cancel(TERMINAL_HEIGHT_STORAGE_KEY);
    writeStoredPaneWidth(TERMINAL_HEIGHT_STORAGE_KEY, TERMINAL_HEIGHT_DEFAULT);
  }, []);

  const inspectorWidth = inspectorWidths[activeTab] ?? dockWidthPresetOf(activeTab).defaultWidth;

  return {
    railWidth,
    inspectorWidth,
    terminalHeight,
    onResizeRail,
    setRailWidth: setRailWidthDirect,
    onResetRail,
    onResizeInspector,
    setInspectorWidth,
    onResetInspector,
    onResizeTerminal,
    setTerminalHeight: setTerminalHeightDirect,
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

type FocusSessionDetailWithFind = WorkbenchFocusSessionDetail & { query?: unknown };

function useFocusSessionRequest(
  selectedId: string | null,
  selectSession: (id: string) => void,
  onSeen?: (sessionId: string) => void,
): void {
  const requestRef = useRef<string | null>(null);
  useEffect(() => {
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<FocusSessionDetailWithFind | undefined>).detail;
      const sessionId = detail && typeof detail.sessionId === 'string' ? detail.sessionId.trim() : '';
      if (!sessionId) return;
      // R28：正文命中带 query 时先投递对话查找请求；已选中/切换中都要保留，由
      // ConversationPane 在 activeSession.id 匹配且查找就绪时单次消费。
      if (detail && typeof detail === 'object') requestConversationFind(sessionId, detail.query);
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
  workbenchDockLayoutOf: (input: WorkbenchDockLayoutInput) => WorkbenchDockLayout;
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
  const containerWidth = useWorkbenchContainerWidth();
  // 首启无会话也保留会话栏本体，否则用户看不到模式切换/会话入口，也无法打开侧栏。
  const railCollapsed = !narrow900 && sidebarCollapsed;
  const [connectionOpen, setConnectionOpen] = useState(false);
  const dockWasDockedRef = useRef(false);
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
    if (!args.active || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT'
          || tag === 'TEXTAREA'
          || tag === 'SELECT'
          || target.isContentEditable
          || Boolean(target.closest('[contenteditable="true"]'))
        ) {
          return;
        }
      }
      if (
        event.ctrlKey
        && !event.metaKey
        && !event.altKey
        && !event.shiftKey
        && (event.key === '`' || event.code === 'Backquote')
      ) {
        event.preventDefault();
        setTerminalOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [args.active]);

  const closeInspectorByDrag = useCallback((): void => { c.setDrawer('none'); }, [c.setDrawer]);
  const panes = useWorkbenchPaneWidths(lastTab, closeInspectorByDrag);
  const sidebarWidth = controlledSidebarWidth ?? panes.railWidth;
  const railInline = !narrow900 && !railCollapsed;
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
  const activeDockPreset = dockWidthPresetOf(lastTab);
  const dockGeometry = containerWidth === null ? null : resolveDockGeometry({
    containerWidth,
    railInline,
    railWidth: sidebarWidth,
    desiredWidth: panes.inspectorWidth,
    minWidth: activeDockPreset.minWidth,
    maxWidth: activeDockPreset.maxWidth,
  });
  const dock = workbenchDockLayoutOf({
    inspectorTarget,
    narrow900,
    sheet560,
    wideEnough: wide1280,
    centerWidth: dockGeometry?.centerWidth,
    wasDocked: dockWasDockedRef.current,
  });
  dockWasDockedRef.current = dock.docked;
  const inspectorDrawer = Boolean(inspectorTarget);
  const drawerOpen = railDrawer || dock.overlay;
  const railPanel = railPanelState(narrow900, railCollapsed, effectiveDrawer, dock.overlay);
  const showNewSession = Boolean(c.activeSession);
  const inspectorInline = inspectorDrawer && dock.docked && !fullView.active;
  const dockedPaneWidth = dock.docked && dockGeometry
    ? Math.max(1, Math.round(dockGeometry.paneWidth))
    : panes.inspectorWidth;
  const gridStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!railInline && !inspectorInline) return undefined;
    const columns: string[] = [];
    if (railInline) columns.push(`${sidebarWidth}px`, '4px');
    columns.push('minmax(0, 1fr)');
    if (inspectorInline) columns.push('4px', `${dockedPaneWidth}px`);
    return {
      gridTemplateColumns: columns.join(' '),
      '--wb-rail-width': `${sidebarWidth}px`,
      '--wb-inspector-width': `${dockedPaneWidth}px`,
    } as React.CSSProperties;
  }, [railInline, inspectorInline, sidebarWidth, dockedPaneWidth]);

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

  // Sync active workspace path (session workspaceRoot or selected workspace) to global workstation overlays.
  const rawWorkspaceRoot =
    typeof c.activeSession?.workspaceRoot === 'string' && c.activeSession.workspaceRoot.trim()
      ? c.activeSession.workspaceRoot
      : typeof c.workspace === 'string'
        ? c.workspace
        : '';
  const activeWorkspaceRoot = rawWorkspaceRoot.trim() || null;
  const activeSessionId = c.activeSession?.id ?? null;
  const activeSessionTitle = c.activeSession?.title ?? null;
  const activeSessionStatus = c.activeSession?.status;
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    const mruStatus =
      activeSessionStatus === 'running' || activeSessionStatus === 'queued'
        ? 'running'
        : activeSessionStatus === 'waiting_approval'
          ? 'waiting-approval'
          : activeSessionStatus === 'failed'
            ? 'error'
            : 'idle';
    try {
      window.dispatchEvent(
        new CustomEvent('acf:active-workspace-changed', {
          detail: {
            workspacePath: activeWorkspaceRoot,
            sessionId: activeSessionId,
            sessionTitle: activeSessionTitle,
            status: mruStatus,
          },
        }),
      );
    } catch {
      /* ignore in minimal test stubs */
    }
  }, [activeWorkspaceRoot, activeSessionId, activeSessionTitle, activeSessionStatus]);

  // Wave 56 DESKTOP-2: Multi-Workspace Layout Presets state, pin persistence & workspace auto-restore.
  const activeLayoutPreset = useMemo<WorkspaceLayoutPresetId | null>(
    () =>
      inferWorkspaceLayoutPreset({
        sidebarCollapsed,
        inspectorOpen: inspectorDrawer,
        inspectorTab: lastTab,
        terminalOpen,
      }),
    [sidebarCollapsed, inspectorDrawer, lastTab, terminalOpen],
  );
  const [pinnedLayoutPreset, setPinnedLayoutPreset] = useState<WorkspaceLayoutPresetId | null>(() =>
    loadWorkspaceLayoutPreset(activeWorkspaceRoot),
  );

  const applyLayoutSnapshot = useCallback(
    (snapshot: WorkspaceLayoutSnapshot): void => {
      if (fullView.active) {
        fullView.exit();
      }
      if (!snapshot.sidebarCollapsed || snapshot.inspectorOpen) {
        restoreInspectorLatch();
      }
      setSidebarCollapsed(snapshot.sidebarCollapsed);
      panes.setRailWidth(snapshot.railWidth);
      panes.setTerminalHeight(snapshot.terminalHeight);
      setTerminalOpen(snapshot.terminalOpen);
      if (snapshot.inspectorOpen) {
        const targetTab = (snapshot.inspectorTab ?? 'overview') as InspectorTab;
        panes.setInspectorWidth(snapshot.inspectorWidth, targetTab);
        openInspector(targetTab);
      } else {
        c.setDrawer('none');
      }
    },
    [c.setDrawer, fullView, openInspector, panes, restoreInspectorLatch, setSidebarCollapsed],
  );

  const applyLayoutPreset = useCallback(
    (presetId: WorkspaceLayoutPresetId, incomingSnapshot?: WorkspaceLayoutSnapshot): void => {
      const snapshot = incomingSnapshot ?? buildWorkspaceLayoutSnapshot(presetId);
      applyLayoutSnapshot(snapshot);
      if (pinnedLayoutPreset !== null) {
        saveWorkspaceLayoutPreset(activeWorkspaceRoot, snapshot.presetId);
        setPinnedLayoutPreset(snapshot.presetId);
      }
    },
    [activeWorkspaceRoot, applyLayoutSnapshot, pinnedLayoutPreset],
  );

  const toggleLayoutPresetPin = useCallback(
    (presetId: WorkspaceLayoutPresetId, nextPinned: boolean, workspacePath?: string | null): void => {
      const targetWorkspace = workspacePath !== undefined ? workspacePath : activeWorkspaceRoot;
      if (nextPinned) {
        saveWorkspaceLayoutPreset(targetWorkspace, presetId);
        setPinnedLayoutPreset(presetId);
      } else {
        clearWorkspaceLayoutPreset(targetWorkspace);
        setPinnedLayoutPreset(null);
      }
    },
    [activeWorkspaceRoot],
  );

  const lastRestoredWorkspaceRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (lastRestoredWorkspaceRef.current === activeWorkspaceRoot) return;
    lastRestoredWorkspaceRef.current = activeWorkspaceRoot;
    const saved = loadWorkspaceLayoutPreset(activeWorkspaceRoot);
    setPinnedLayoutPreset(saved);
    if (saved) {
      applyLayoutSnapshot(buildWorkspaceLayoutSnapshot(saved));
    }
  }, [activeWorkspaceRoot, applyLayoutSnapshot]);

  useEffect(() => {
    if (!args.active || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return undefined;
    }
    const onPresetEvent = (event: Event): void => {
      const detail = (event as CustomEvent<{ presetId?: unknown } | undefined>).detail;
      const presetId = detail?.presetId;
      if (
        presetId === 'focus_chat'
        || presetId === 'code_diff'
        || presetId === 'terminal_ops'
        || presetId === 'full_monitor'
      ) {
        applyLayoutPreset(presetId);
      }
    };
    window.addEventListener(WORKSPACE_LAYOUT_PRESET_EVENT, onPresetEvent);
    return () => window.removeEventListener(WORKSPACE_LAYOUT_PRESET_EVENT, onPresetEvent);
  }, [args.active, applyLayoutPreset]);

  const connectionText = c.relayReady
    ? lt('localWb4.connection.online')
    : c.bridgeOk ? lt('localWb4.connection.offline') : lt('localWb4.connection.degraded');
  const connectionTone: 'ok' | 'local' | 'warn' = c.relayReady ? 'ok' : c.bridgeOk ? 'local' : 'warn';
  const usageTotal = usageTotalTokensOf(c.activeSession?.steps ?? []);

  return {
    active: args.active,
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
    activeWorkspaceRoot, activeLayoutPreset, pinnedLayoutPreset, applyLayoutPreset, toggleLayoutPresetPin,
    connectionText, connectionTone, usageTotal,
  };
}
