/**
 * 本地 Agent 工作台（产品级重构）：业务人员零学习成本的对话式主界面。
 * 顶栏 ≤48px + 左会话栏 + 中央对话主区；Inspector 默认隐藏、按需停靠/抽屉；
 * 连接中台等高级能力收进顶栏状态 pill 的展开面板，主路径不再出现开发者工具带。
 * 状态与 IPC 全部留在 useLocalWorkbenchController；组合层状态机在 LocalWorkbenchShell。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Search } from 'lucide-react';
import { ResizableHandle } from '@autocodeflow/workbench-ui';
import * as api from '../local-agent/api';
import { useCommandCatalog } from '../local-agent/composer/use-command-catalog';
import type { RailLoadErrorKey } from '../local-agent/error-copy';
import type { Drawer } from '../local-agent/components/shared';
import { setWorkbenchPortal } from '../local-agent/components/shared';
import WorkbenchConversation from '../local-agent/components/WorkbenchConversation';
import { focusApprovalDock } from '../local-agent/components/WorkbenchDock';
import WorkbenchLanding from '../local-agent/components/WorkbenchLanding';
import SessionInspector from '../local-agent/components/SessionInspector';
import { useLocalWorkbenchController } from '../local-agent/components/useLocalWorkbenchController';
import FullViewSurface from '../local-agent/side-pane-full-view/FullViewSurface';
import {
  applyConversationWidth, initialAutoCollapseState, isAutoCollapsed, noteManualRestore,
  type AutoCollapseState, type AutoCollapseTarget,
} from '../local-agent/conversation/width-auto-collapse';
import {
  DOCK_CENTER_MIN_USABLE_WIDTH, DOCK_HYSTERESIS_PX, evaluateDockVisibility,
} from '../local-agent/state/dock-layout';
import { lt } from '../local-agent/texts';
import { Button, cn } from '../ui';
import { ConfigInvalidBanner, ConnectionPopover } from './LocalWorkbenchParts';
import {
  INSPECTOR_WIDTH_MAX, INSPECTOR_WIDTH_MIN, useWorkbenchShell,
} from './LocalWorkbenchShell';
import {
  buildConversationProps, buildHeaderSession, buildInspectorProps,
  renderRailSection, renderTerminalDock, renderWorkbenchHeader,
} from './LocalWorkbenchRender';

export {
  WORKBENCH_DOCK_QUERY, WORKBENCH_NARROW_QUERY, WORKBENCH_SHEET_QUERY, pendingApprovalSummary,
} from './LocalWorkbenchShell';

setWorkbenchPortal(createPortal);

export const RAIL_ID = 'localwb-session-rail';
export const INSPECTOR_ID = 'localwb-session-inspector';
export const CONNECTION_ID = 'wb-connection-popover';

const VERTICAL_RESIZE_HANDLE_CLASS =
  'relative z-10 flex w-2 -mx-0.5 shrink-0 cursor-col-resize items-center justify-center self-stretch justify-self-center select-none touch-none focus-visible:outline-none [&>.wb-resize-handle-track]:block [&>.wb-resize-handle-track]:h-full [&>.wb-resize-handle-track]:w-px [&>.wb-resize-handle-track]:bg-transparent hover:[&>.wb-resize-handle-track]:w-0.5 hover:[&>.wb-resize-handle-track]:bg-border-strong focus-visible:[&>.wb-resize-handle-track]:w-0.5 focus-visible:[&>.wb-resize-handle-track]:bg-focus-ring data-[dragging=true]:[&>.wb-resize-handle-track]:w-0.5 data-[dragging=true]:[&>.wb-resize-handle-track]:bg-focus-ring';

function workspaceNameOf(workspaceRoot: string | null | undefined): string | null {
  if (typeof workspaceRoot !== 'string') return null;
  const trimmed = workspaceRoot.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return null;
  const name = trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1).trim();
  return name || null;
}

export interface InspectorDockTarget {
  sessionId: string;
}

export function inspectorDockTargetOf(
  sessionId: string | null | undefined,
  drawer: Drawer,
): InspectorDockTarget | null {
  if (!sessionId || drawer !== 'inspector') return null;
  return { sessionId };
}

export type WorkbenchDockMode = 'two-column' | 'docked' | 'drawer' | 'sheet';

export interface WorkbenchDockLayout {
  mode: WorkbenchDockMode;
  columns: 'single' | 'two' | 'three';
  gridClass: string;
  docked: boolean;
  overlay: boolean;
  sheet: boolean;
  inertMain: boolean;
  backdrop: boolean;
  railDrawer: boolean;
}

export interface WorkbenchDockLayoutInput {
  inspectorTarget: InspectorDockTarget | null;
  /** 算术入口：当前 tab 宽度让位后 center 的剩余宽度（px）。提供时优先于 wideEnough。 */
  centerWidth?: number;
  /** 4px 迟滞：上一帧是否停靠（仅算术入口使用，缺省 false）。 */
  wasDocked?: boolean;
  /** 旧视口布尔（1280 等价的算术点）：无测量宽度/旧调用方的兼容回退。 */
  wideEnough?: boolean;
  narrow900: boolean;
  sheet560: boolean;
}

export function workbenchDockLayoutOf(input: WorkbenchDockLayoutInput): WorkbenchDockLayout {
  const railDrawer = input.narrow900 || input.sheet560;
  if (!input.inspectorTarget) {
    return {
      mode: 'two-column', columns: 'two', gridClass: 'is-inspector-closed',
      docked: false, overlay: false, sheet: false,
      inertMain: false, backdrop: false, railDrawer,
    };
  }
  if (input.sheet560) {
    return {
      mode: 'sheet', columns: 'single', gridClass: 'is-inspector-sheet',
      docked: false, overlay: true, sheet: true,
      inertMain: true, backdrop: true, railDrawer,
    };
  }
  if (input.narrow900) {
    return {
      mode: 'drawer', columns: 'single', gridClass: 'is-inspector-drawer',
      docked: false, overlay: true, sheet: false,
      inertMain: true, backdrop: true, railDrawer,
    };
  }
  // 旧 wideEnough 布尔只作兼容：映射到 360 门限两侧的等价算术点，与真实测量同走一条判定。
  const centerWidth = typeof input.centerWidth === 'number'
    ? input.centerWidth
    : input.wideEnough === true
      ? DOCK_CENTER_MIN_USABLE_WIDTH + DOCK_HYSTERESIS_PX
      : DOCK_CENTER_MIN_USABLE_WIDTH - 1;
  const wasDocked = input.wasDocked ?? input.wideEnough === true;
  if (evaluateDockVisibility(centerWidth, wasDocked)) {
    return {
      mode: 'docked', columns: 'three', gridClass: 'is-inspector-docked',
      docked: true, overlay: false, sheet: false,
      inertMain: false, backdrop: false, railDrawer,
    };
  }
  return {
    mode: 'drawer', columns: 'two', gridClass: 'is-inspector-drawer',
    docked: false, overlay: true, sheet: false,
    inertMain: true, backdrop: true, railDrawer,
  };
}

export interface FilteredOutMainInput {
  loading: boolean;
  totalSessions: number;
  visibleCount: number;
  /** 兼容既有调用方保留；收敛后不再要求已选中会话。 */
  selectedId: string | null;
  /** 兼容既有调用方保留；收敛后不再要求会话详情在手。 */
  hasActiveSession: boolean;
  hasActiveFilter: boolean;
}

/**
 * 搜索/筛选零命中的唯一主反馈面判定。
 *
 * R4「每个场景只选一个共享反馈面」：左栏不再渲染第二份「没有匹配」
 * （`RailEmptyState` 的 filtered 分支直接不渲染），主区始终回答
 * 「有没有匹配」——无论当前是否选中会话。这样落地页搜索零命中也有反馈，
 * 且全页任何时刻最多只有一个空态块 + 一个清空 CTA。
 */
export function shouldShowFilteredOutMain(input: FilteredOutMainInput): boolean {
  return !input.loading
    && input.totalSessions > 0
    && input.hasActiveFilter
    && input.visibleCount === 0;
}

export function filteredOutMainOf(
  loading: boolean,
  totalSessions: number,
  visibleCount: number,
  selectedId: string | null,
  activeSession: unknown,
  query: string,
  statusFilter: api.SessionStatusFilter,
): boolean {
  return shouldShowFilteredOutMain({
    loading,
    totalSessions,
    visibleCount,
    selectedId,
    hasActiveSession: Boolean(activeSession),
    hasActiveFilter: query.trim() !== '' || statusFilter !== 'all',
  });
}

export function FilteredOutMain({ query, hasSession = true, onClear }: {
  query: string;
  onClear: () => void;
  /** 是否选中了会话：决定用「当前会话被筛选隐藏」还是「没有匹配的会话」文案。 */
  hasSession?: boolean;
}): React.JSX.Element {
  const titleKey = hasSession ? 'localWb4.main.filteredOutTitle' : 'localWb4.rail.noMatchTitle';
  const bodyKey = hasSession ? 'localWb4.main.filteredOutBody' : 'localWb4.rail.noMatchBody';
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-2.5 px-6 text-center"
      data-testid="wb-main-filtered-out"
      role="status"
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-subtle text-fg-muted">
        <Search className="size-5" />
      </span>
      <strong className="text-sm font-semibold text-fg-primary">{lt(titleKey)}</strong>
      <p className="max-w-sm text-xs text-fg-muted leading-relaxed">{lt(bodyKey)}</p>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="mt-1"
        data-testid="wb-empty-clear-filter"
        onClick={onClear}
      >
        {query.trim() ? lt('localWb4.rail.clearSearch') : lt('localWb4.rail.clearFilter')}
      </Button>
    </div>
  );
}

export function MainLoadError({ onRetry, messageKey = 'localWb4.rail.loadFailed' }: {
  onRetry: () => void;
  messageKey?: RailLoadErrorKey;
}): React.JSX.Element {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-2.5 px-6 text-center"
      data-testid="wb-main-load-error"
      role="alert"
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-danger-soft text-danger">
        <AlertTriangle className="size-5" />
      </span>
      <strong className="text-sm font-semibold text-fg-primary">{lt('localWb4.main.loadErrorTitle')}</strong>
      <p className="max-w-sm text-xs text-danger">{lt(messageKey)}</p>
      <p className="max-w-sm text-xs text-fg-muted leading-relaxed">{lt('localWb4.main.loadErrorBody')}</p>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="mt-1"
        data-testid="wb-main-load-error-retry"
        onClick={onRetry}
      >
        {lt('localWb4.action.retry')}
      </Button>
    </div>
  );
}

export interface RailPanelState {
  offscreen: boolean;
  inert: boolean;
  ariaHidden: boolean;
}

export function railPanelState(
  narrow900: boolean,
  railCollapsed: boolean,
  drawer: Drawer,
  inspectorOpen: boolean,
): RailPanelState {
  const offscreen = (narrow900 || railCollapsed) && drawer !== 'rail';
  return { offscreen, inert: offscreen || inspectorOpen, ariaHidden: offscreen };
}

function useWorkbenchConfigInvalid(): boolean {
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    const electronApi = (window as unknown as {
      electronAPI?: {
        onConfigChanged?: (cb: () => void) => () => void;
        getConfig?: () => Promise<Record<string, unknown>>;
      };
    }).electronAPI;
    if (typeof electronApi?.onConfigChanged !== 'function' || typeof electronApi.getConfig !== 'function') return;
    return electronApi.onConfigChanged(() => {
      void electronApi.getConfig!().then((cfg) => {
        const url = typeof cfg.adminApiUrl === 'string' ? cfg.adminApiUrl.trim() : '';
        setInvalid(url === '' || !/^https?:\/\//i.test(url));
      }).catch(() => setInvalid(true));
    });
  }, []);
  return invalid;
}

function focusInspectorEntry(): void {
  document.querySelector<HTMLElement>('[data-testid="wb-inspector-toggle"]')?.focus();
}

function focusApprovalsAfterSelect(attempt = 0): void {
  if (focusApprovalDock()) return;
  if (attempt < 12) {
    window.setTimeout(() => focusApprovalsAfterSelect(attempt + 1), 100);
    return;
  }
  focusInspectorEntry();
}

function focusApprovalsInDock(retried = false): void {
  if (focusApprovalDock()) return;
  if (!retried) {
    window.requestAnimationFrame(() => focusApprovalsInDock(true));
    return;
  }
  focusInspectorEntry();
}

export default function LocalWorkbench({
  active, onFocusSessionSeen, sidebarWidth: controlledSidebarWidth,
  onSidebarWidthResize, onSidebarWidthReset,
}: {
  active: boolean;
  onFocusSessionSeen?: (sessionId: string) => void;
  /** 壳层持有的共享侧栏宽度；缺省时退回本页旧的本地宽度（单测/独立渲染）。 */
  sidebarWidth?: number;
  onSidebarWidthResize?: (delta: number) => void;
  onSidebarWidthReset?: () => void;
}): React.JSX.Element {
  const c = useLocalWorkbenchController(active);
  const slashCatalog = useCommandCatalog({ workspaceRoot: c.activeSession?.workspaceRoot, fallbackWorkspace: c.workspace, sessionId: c.activeSession?.id, active });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [autoCollapse, setAutoCollapse] = useState<AutoCollapseState>(() => initialAutoCollapseState());
  const autoCollapseRef = useRef(autoCollapse);
  autoCollapseRef.current = autoCollapse;
  const configInvalid = useWorkbenchConfigInvalid();
  // 顶栏分支胶囊：只在 activeSession 的 id / workspaceRoot 变化时读一次 Git 状态，丢弃过期响应。
  const [headerBranch, setHeaderBranch] = useState<string | null>(null);
  const headerBranchSeqRef = useRef(0);
  const activeSessionRef = useRef(c.activeSession);
  activeSessionRef.current = c.activeSession;
  /** 读当前会话的 Git 分支；seq 丢弃过期响应，branch 同值时不触发重渲染。 */
  const loadHeaderBranch = useCallback((clearOnError: boolean): void => {
    const activeSession = activeSessionRef.current;
    const seq = headerBranchSeqRef.current + 1;
    headerBranchSeqRef.current = seq;
    if (!activeSession) {
      setHeaderBranch(null);
      return;
    }
    if (typeof api.getWorkspaceGitStatus !== 'function') {
      setHeaderBranch(null);
      return;
    }
    void api.getWorkspaceGitStatus(activeSession.workspaceRoot, activeSession.id)
      .then((status) => {
        if (headerBranchSeqRef.current !== seq) return;
        const nextBranch = status?.isGitRepo ? (status.branch || null) : null;
        setHeaderBranch((prev) => (prev === nextBranch ? prev : nextBranch));
      })
      .catch(() => {
        if (headerBranchSeqRef.current !== seq || !clearOnError) return;
        setHeaderBranch((prev) => (prev === null ? prev : null));
      });
  }, []);
  useEffect(() => {
    loadHeaderBranch(true);
    return () => { headerBranchSeqRef.current += 1; };
  }, [c.activeSession?.id, c.activeSession?.workspaceRoot]);
  // Git 写操作成功后（onWritten）立即重读真实分支；失败保留上一次已知分支。
  const refreshHeaderBranch = useCallback((): void => {
    loadHeaderBranch(false);
  }, [loadHeaderBranch]);

  const restoreAutoCollapseLatch = useCallback((target: AutoCollapseTarget): void => {
    const previous = autoCollapseRef.current;
    const next = noteManualRestore(previous, target);
    if (next === previous) return;
    autoCollapseRef.current = next;
    setAutoCollapse(next);
  }, []);

  const toggleSidebarCollapse = useCallback((): void => {
    if (sidebarCollapsed) restoreAutoCollapseLatch('sidebar');
    setSidebarCollapsed((prev) => !prev);
  }, [sidebarCollapsed, restoreAutoCollapseLatch]);

  // Inspector 手动解锁入口转交 shell，保持 latch 判据只有一处实现。
  const restoreInspectorLatch = useCallback((): void => {
    restoreAutoCollapseLatch('inspector');
  }, [restoreAutoCollapseLatch]);

  const shell = useWorkbenchShell({
    active, c, onFocusSessionSeen, controlledSidebarWidth, onSidebarWidthResize, onSidebarWidthReset,
    sidebarCollapsed, setSidebarCollapsed, autoCollapseRef, restoreInspectorLatch, toggleSidebarCollapse,
    focusApprovalsAfterSelect, focusApprovalsInDock,
    filteredOutMainOf, inspectorDockTargetOf, workbenchDockLayoutOf, railPanelState,
  });
  const {
    lastTab, onInspectorTabChange, onDecide, onRelaunch, loading, firstRun,
    mainLoadErrorKey, railCollapsed, connectionOpen, centerRef, connectionPopoverRef,
    selectSessionAndMark, statusFilter, setStatusFilter,
    clearSearchAndFilter, toggleTerminal, closeTerminal, panes,
    sidebarWidth, fullViewEnabled, fullView, fullViewSurface, setFullViewSurface, effectiveDrawer,
    dock, inspectorDrawer, drawerOpen, railPanel, railInline, inspectorInline,
    gridStyle, closeDrawer, focusApprovals, startNewSession, toggleConnection, closeConnection,
    connectionFocus, connectionText, connectionTone,
  } = shell;
  const filteredOutMain = shell.filteredOutMain;

  // A4：conversation 实宽（ResizeObserver，非 window.matchMedia 断点）→ 自动收起 Inspector / 工作台会话栏。
  // 只缩不自动恢复（latch）；手动点 wb-sidebar-toggle / wb-inspector-toggle 才 noteManualRestore 解锁。
  useEffect(() => {
    if (!active || fullView.active) return undefined;
    const node = centerRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;

    const measure = (width: number): void => {
      const previous = autoCollapseRef.current;
      const next = applyConversationWidth(previous, width);
      if (next === previous) return;
      autoCollapseRef.current = next;
      setAutoCollapse(next);
      if (
        isAutoCollapsed(next, 'inspector')
        && !isAutoCollapsed(previous, 'inspector')
        && effectiveDrawer === 'inspector'
      ) {
        c.setDrawer('none');
      }
      if (isAutoCollapsed(next, 'sidebar') && !isAutoCollapsed(previous, 'sidebar')) {
        setSidebarCollapsed(true);
        if (effectiveDrawer === 'rail') c.setDrawer('none');
      }
    };

    measure(node.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, fullView.active, effectiveDrawer, c.setDrawer]);

  const headerSession = c.activeSession ? {
    ...buildHeaderSession(c.activeSession, c.busy),
    workspaceName: workspaceNameOf(c.activeSession.workspaceRoot),
    branch: headerBranch,
  } : null;
  const inspectorProps: React.ComponentProps<typeof SessionInspector> = buildInspectorProps({
    c, shell, lastTab, fullViewEnabled, inspectorInline, closeDrawer, focusApprovals, onInspectorTabChange,
    onGitWritten: refreshHeaderBranch,
  });
  const conversationProps: React.ComponentProps<typeof WorkbenchConversation> | null = c.activeSession ? {
    ...buildConversationProps(c, shell, onDecide, onRelaunch, slashCatalog),
    messageQueue: c.messageQueue,
    // R11：Full View 对话 surface 复用同一 composer，只切成浮动布局；普通态不带这个 prop。
    ...(fullView.active ? { composerMode: 'floating' as const } : {}),
  } : null;
  const autoCollapsedTargets = [
    isAutoCollapsed(autoCollapse, 'inspector') ? 'inspector' : '',
    isAutoCollapsed(autoCollapse, 'sidebar') ? 'sidebar' : '',
  ].filter(Boolean).join(' ') || undefined;

  return (
    <section
      className={cn(
        'localwb relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-transparent text-fg-primary',
        railCollapsed && 'is-rail-collapsed',
      )}
      aria-label={lt('localWb.title')}
      data-testid="wb-conversation-auto-collapse"
      data-auto-collapsed={autoCollapsedTargets}
    >
      {configInvalid ? <ConfigInvalidBanner /> : null}

      <ConnectionPopover
        open={connectionOpen}
        popoverRef={connectionPopoverRef}
        onClose={closeConnection}
        onKeyDown={connectionFocus.onKeyDown}
        regionId={CONNECTION_ID}
      />

      <div
        className={cn(
          'localwb-grid relative min-h-0 flex-1 overflow-hidden',
          railInline || inspectorInline ? 'grid grid-rows-[minmax(0,1fr)]' : 'flex',
          railInline && '[&>.wb-rail]:w-full [&>.wb-rail]:min-w-0 [&>.wb-rail]:border-r-0 [&>.wb-rail]:bg-transparent',
          `is-drawer-${effectiveDrawer}`,
          dock.gridClass,
        )}
        style={gridStyle}
        data-testid="wb-grid"
        aria-busy={loading ? true : undefined}
      >
        {loading ? <span className="sr-only" data-testid="wb-loading" /> : null}
        {drawerOpen ? (
          <div
            data-testid="wb-backdrop"
            className="fixed inset-0 z-30 bg-black/30 backdrop-blur-[1px]"
            aria-hidden="true"
            tabIndex={-1}
            onClick={closeDrawer}
          />
        ) : null}

        {renderRailSection({
          c, shell, sidebarWidth, sidebarCollapsed, statusFilter, onStatusFilterChange: setStatusFilter,
          onSidebarWidthResize, onSidebarWidthReset, startNewSession, closeDrawer,
        })}

        <div className="flex min-w-0 min-h-0 flex-1 flex-col">
          <div className="rounded-xl border border-border-subtle bg-panel flex flex-col flex-1 min-h-0 overflow-hidden shadow-2xs">
            {renderWorkbenchHeader({
              c, shell, connectionText, connectionTone, connectionOpen, headerSession, sidebarCollapsed,
              restoreAutoCollapseLatch, toggleConnection, toggleTerminal, startNewSession,
            })}

            <div
              ref={centerRef}
              className="wb-main flex min-w-0 flex-1 flex-col overflow-hidden bg-panel"
              role="region"
              data-testid="wb-timeline"
              aria-label={lt('localWb.title')}
            >
              {fullView.active && c.activeSession ? (
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <FullViewSurface value={fullViewSurface} onChange={setFullViewSurface} />
                  {fullViewSurface === 'conversation' && conversationProps ? (
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                      <WorkbenchConversation {...conversationProps} />
                    </div>
                  ) : (
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col [&>.wb-inspector]:h-full [&>.wb-inspector]:w-full [&>.wb-inspector]:min-w-0">
                      <SessionInspector {...inspectorProps} onTabChange={onInspectorTabChange} />
                    </div>
                  )}
                </div>
              ) : loading ? (
                <div className="mx-auto w-full max-w-2xl space-y-3 p-8 animate-pulse" data-testid="wb-loading-main">
                  <div className="h-6 w-2/3 rounded-lg bg-subtle" />
                  <div className="h-4 w-1/2 rounded-md bg-subtle/80" />
                  <div className="h-24 w-full rounded-2xl bg-subtle/60" />
                </div>
              ) : mainLoadErrorKey && !c.activeSession && (railPanel.offscreen || firstRun) ? (
                <MainLoadError onRetry={() => void c.bootstrap()} messageKey={mainLoadErrorKey} />
              ) : filteredOutMain ? (
                <FilteredOutMain
                  query={c.query}
                  hasSession={Boolean(c.activeSession)}
                  onClear={clearSearchAndFilter}
                />
              ) : conversationProps ? (
                <WorkbenchConversation {...conversationProps} />
              ) : (
                <WorkbenchLanding
                  busy={c.busy}
                  error={c.actionError}
                  onDismissError={() => c.setActionError(null)}
                  detailError={c.detailError}
                  onRetryDetail={() => { if (c.selectedId) void c.loadDetail(c.selectedId); }}
                  missingItems={c.actionMissing}
                  guide={c.guide}
                  firstRun={c.firstRun}
                  createHint={c.createHint}
                  onStart={(prompt) => void c.createFromPrompt(prompt)}
                  models={c.models}
                  model={c.model}
                  onModelChange={c.setModel}
                  workspace={c.workspace}
                  recentWorkspaces={c.recentWorkspaces}
                  onUseRecent={c.useRecentWorkspace}
                  onPick={() => void c.pick()}
                  execOff={c.execOff}
                  onEnableExec={() => void c.enableStandardExecution()}
                  permissionMode={c.draftPermissionMode}
                  onPermissionModeChange={c.setDraftPermissionMode}
                  relayReady={c.relayReady}
                  relayHint={c.relayHint}
                  advancedGoal={c.goal}
                  onAdvancedGoalChange={c.setGoal}
                  onAdvancedCreate={() => void c.create()}
                  canAdvancedCreate={Boolean(c.canCreate && !c.busy)}
                  onOpenConfig={c.openConfig}
                  recentSessions={c.sessions}
                  onSelectRecent={selectSessionAndMark}
                />
              )}
            </div>
          </div>

          {renderTerminalDock({ c, shell, closeTerminal })}
        </div>

        {inspectorInline ? (
          <ResizableHandle
            orientation="vertical"
            onResize={panes.onResizeInspector}
            onReset={panes.onResetInspector}
            ariaLabel={lt('localWb4.action.details')}
            ariaControls={INSPECTOR_ID}
            ariaValueNow={panes.inspectorWidth}
            ariaValueMin={INSPECTOR_WIDTH_MIN}
            ariaValueMax={INSPECTOR_WIDTH_MAX}
            className={VERTICAL_RESIZE_HANDLE_CLASS}
            testId="wb-inspector-resize-handle"
          />
        ) : null}

        {inspectorDrawer && !fullView.active ? (
          inspectorInline ? (
            <div className="rounded-xl border border-border-subtle bg-panel flex flex-col min-h-0 min-w-0 overflow-hidden shadow-2xs [&>.wb-inspector]:h-full [&>.wb-inspector]:w-full [&>.wb-inspector]:min-w-0 [&>.wb-inspector]:border-l-0 [&>.wb-inspector]:bg-panel">
              <SessionInspector {...inspectorProps} />
            </div>
          ) : (
            <SessionInspector {...inspectorProps} />
          )
        ) : null}
      </div>
    </section>
  );
}
