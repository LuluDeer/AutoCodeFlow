/**
 * LocalWorkbench 的组合层渲染助手：会话栏、顶栏、底部终端与 Inspector props。
 * 从 LocalWorkbench.tsx 原样外提；所有 testid、aria、键盘 / 焦点 / 拖拽接线逐字保留。
 */
import React from 'react';
import { ResizableHandle } from '@autocodeflow/workbench-ui';
import SessionRail from '../local-agent/components/SessionRail';
import WorkbenchHeader from '../local-agent/components/WorkbenchHeader';
import type WorkbenchConversation from '../local-agent/components/WorkbenchConversation';
import SessionInspector, { type InspectorTab } from '../local-agent/components/SessionInspector';
import BottomTerminalPane from '../local-agent/components/BottomTerminalPane';
import TerminalSessionPane from '../local-agent/components/TerminalSessionPane';
import { canRelaunch, failureCardOf } from '../local-agent/view-model';
import { projectBackgroundWorks } from '../local-agent/conversation/background-works';
import { projectSubagentSessions } from '../local-agent/conversation/subagents';
import { conversationTurns, employeeStateText } from '../local-agent/components/ConversationStep';
import { t } from '../local-agent/components/shared';
import { useLocalWorkbenchController } from '../local-agent/components/useLocalWorkbenchController';
import { lt } from '../local-agent/texts';
import type { SessionStatusFilter } from '../local-agent/api';
import type { LocalSessionStatus } from '../local-agent/types';
import type { useWorkbenchShell } from './LocalWorkbenchShell';
import { TERMINAL_HEIGHT_MAX, TERMINAL_HEIGHT_MIN } from './LocalWorkbenchShell';

type Shell = ReturnType<typeof useWorkbenchShell>;
type Controller = ReturnType<typeof useLocalWorkbenchController>;

/** 当前 provider/model 的真实上下文窗口；未知时返回 null，绝不猜数。 */
function contextWindowOf(c: Controller): number | null {
  const models = Array.isArray(c.models) ? c.models : [];
  const provider = models.find((item) => item.id === c.model);
  if (!provider) return null;
  const modelConfig = provider.model ? provider.modelConfigs?.[provider.model] : undefined;
  const value = modelConfig?.contextWindow ?? provider.contextWindow;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

export interface HeaderSessionView {
  id: string;
  workspaceRoot: string;
  title: string;
  status: LocalSessionStatus;
  statusText: string;
  stateText: string | null;
  relaunchable: boolean;
  workspaceName: string | null;
  branch: string | null;
}

/** 顶栏会话胶囊的派生字段；workspaceName / branch 由页面按原源码断言保留。 */
export function buildHeaderSession(
  session: NonNullable<Controller['activeSession']>,
  busy: boolean,
): Omit<HeaderSessionView, 'workspaceName' | 'branch'> {
  return {
    id: session.id,
    workspaceRoot: session.workspaceRoot || '',
    title: session.title || session.goal,
    status: session.status,
    statusText: t(`localWb.status.${session.status}`),
    stateText: employeeStateText(session, conversationTurns(session)),
    relaunchable: canRelaunch(session) && !busy && !failureCardOf(session),
  };
}

export interface InspectorPropsArgs {
  c: Controller;
  shell: Shell;
  lastTab: InspectorTab;
  fullViewEnabled: boolean;
  inspectorInline: boolean;
  closeDrawer: () => void;
  focusApprovals: () => void;
  onInspectorTabChange: (tab: InspectorTab) => void;
}

export function buildInspectorProps({
  c, shell, lastTab, fullViewEnabled, inspectorInline, closeDrawer, focusApprovals, onInspectorTabChange,
}: InspectorPropsArgs): React.ComponentProps<typeof SessionInspector> {
  return {
    activeSession: c.activeSession,
    approvals: c.approvals,
    selectedProvider: c.selectedProvider,
    relayReady: c.relayReady,
    loading: shell.loading,
    panelId: 'localwb-session-inspector',
    drawerOpen: shell.dock.overlay && !shell.fullView.active,
    docked: shell.dock.docked || shell.fullView.active,
    showWindowControls: !inspectorInline || shell.fullView.active,
    ...shell.inspectorRequest,
    initialTab: shell.inspectorRequest.initialTab ?? lastTab,
    onClose: shell.fullView.active ? shell.fullView.exit : closeDrawer,
    onTabChange: onInspectorTabChange,
    onFocusApprovals: focusApprovals,
    onOpenConfig: c.openConfig,
    workspaceFiles: c.workspaceFiles,
    selectedPaths: c.selectedPaths,
    filesError: c.filesError,
    filesLoading: c.filesLoading,
    filePreview: c.filePreview,
    previewError: c.previewError,
    onToggleFile: c.toggleFile,
    onPreviewFile: (path) => void c.previewFile(path),
    onRefreshFiles: () => void c.refreshFiles(),
    // R20：隐藏文件开关（状态与持久化都在 useWorkspaceFileContext，经 controller 展开透传）。
    showHidden: c.showHidden,
    onToggleShowHidden: () => c.setShowHidden(!c.showHidden),
    subsessions: c.activeSession ? projectSubagentSessions(c.sessions, c.activeSession.id) : [],
    busy: c.busy,
    bridgeReady: c.bridgeOk,
    onOpenSubagent: c.selectSession,
    onCancelSubagent: (id) => void c.cancelSession(id),
    fullView: shell.fullView.active,
    fullViewEnabled,
    onToggleFullView: shell.fullView.toggle,
  };
}

export interface RailSectionArgs {
  c: Controller;
  shell: Shell;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  statusFilter: SessionStatusFilter;
  onStatusFilterChange: (value: SessionStatusFilter) => void;
  onSidebarWidthResize?: (delta: number) => void;
  onSidebarWidthReset?: () => void;
  startNewSession: (workspaceRoot?: string) => void;
  closeDrawer: () => void;
}

export function renderRailSection({
  c, shell, sidebarWidth, sidebarCollapsed, statusFilter, onStatusFilterChange,
  onSidebarWidthResize, onSidebarWidthReset, startNewSession, closeDrawer,
}: RailSectionArgs): React.JSX.Element {
  return (
    <>
      <SessionRail
        sessions={c.visibleSessions}
        selectedId={c.selectedId}
        query={c.query}
        onQueryChange={c.setQuery}
        onSelect={shell.selectSessionAndMark}
        onNewSession={() => startNewSession()}
        onRename={(id, title) => void c.rename(id, title)}
        onExport={(id) => c.exportOne(id)}
        onAskDelete={c.setConfirmDeleteId}
        onCancelDelete={() => c.setConfirmDeleteId(null)}
        onRemove={(id) => void c.remove(id)}
        onRestore={(id) => void c.restore(id)}
        confirmDeleteId={c.confirmDeleteId}
        showDeleted={c.showDeleted}
        deletedCount={c.sessions.filter((item) => item.deletedAt).length}
        onToggleShowDeleted={() => void c.toggleShowDeleted()}
        onExportAll={() => void c.exportAll()}
        busy={c.busy}
        loading={shell.loading}
        listError={c.listError}
        providerError={c.providerError}
        onRetry={() => void c.bootstrap()}
        panelId="localwb-session-rail"
        drawerOpen={shell.railDrawer}
        panelInert={shell.railPanel.inert}
        panelAriaHidden={shell.railPanel.ariaHidden}
        emptyRail={shell.firstRun}
        showNewSession={shell.showNewSession}
        onClose={closeDrawer}
        statusFilter={statusFilter}
        onStatusFilterChange={onStatusFilterChange}
        collapsed={sidebarCollapsed}
        onToggleCollapse={shell.toggleSidebarCollapse}
        onAddWorkspace={() => void c.pick()}
        onNewSessionInWorkspace={(root) => startNewSession(root)}
        workspaceRoots={Array.from(new Set([
          ...(Array.isArray(c.recentWorkspaces) ? c.recentWorkspaces.filter((root) => typeof root === 'string') : []),
          ...(typeof c.workspace === 'string' && c.workspace.trim() ? [c.workspace.trim()] : []),
        ]))}
      />

      {shell.railInline ? (
        <ResizableHandle
          orientation="vertical"
          onResize={(delta) => {
            if (onSidebarWidthResize) {
              onSidebarWidthResize(delta);
            } else {
              shell.panes.onResizeRail(delta);
            }
          }}
          onReset={onSidebarWidthReset ?? shell.panes.onResetRail}
          ariaLabel={lt('localWb.title')}
          ariaControls="localwb-session-rail"
          ariaValueNow={sidebarWidth}
          ariaValueMin={220}
          ariaValueMax={340}
          className="relative z-10 flex w-2 -mx-0.5 shrink-0 cursor-col-resize items-center justify-center self-stretch justify-self-center select-none touch-none focus-visible:outline-none [&>.wb-resize-handle-track]:block [&>.wb-resize-handle-track]:h-full [&>.wb-resize-handle-track]:w-px [&>.wb-resize-handle-track]:bg-transparent hover:[&>.wb-resize-handle-track]:w-0.5 hover:[&>.wb-resize-handle-track]:bg-border-strong focus-visible:[&>.wb-resize-handle-track]:w-0.5 focus-visible:[&>.wb-resize-handle-track]:bg-focus-ring data-[dragging=true]:[&>.wb-resize-handle-track]:w-0.5 data-[dragging=true]:[&>.wb-resize-handle-track]:bg-focus-ring"
          testId="wb-rail-resize-handle"
        />
      ) : null}
    </>
  );
}

export interface HeaderSectionArgs {
  c: Controller;
  shell: Shell;
  connectionText: string;
  connectionTone: 'ok' | 'local' | 'warn';
  connectionOpen: boolean;
  headerSession: HeaderSessionView | null;
  sidebarCollapsed: boolean;
  restoreAutoCollapseLatch: (target: 'sidebar' | 'inspector') => void;
  toggleConnection: () => void;
  toggleTerminal: () => void;
  startNewSession: (workspaceRoot?: string) => void;
}

export function renderWorkbenchHeader({
  c, shell, connectionText, connectionTone, connectionOpen, headerSession, sidebarCollapsed, restoreAutoCollapseLatch,
  toggleConnection, toggleTerminal, startNewSession,
}: HeaderSectionArgs): React.JSX.Element {
  return (
    <WorkbenchHeader
      connectionText={connectionText}
      connectionTone={connectionTone}
      connectionOpen={connectionOpen}
      hasSession={Boolean(c.activeSession)}
      busy={c.busy}
      newSessionInRail={shell.showNewSession}
      drawer={shell.effectiveDrawer}
      railId="localwb-session-rail"
      connectionId="wb-connection-popover"
      session={headerSession}
      onToggleConnection={toggleConnection}
      onNewSession={() => startNewSession()}
      onOpenConfig={c.openConfig}
      onToggleRail={() => {
        if (shell.effectiveDrawer === 'rail') {
          c.setDrawer('none');
        } else {
          restoreAutoCollapseLatch('sidebar');
          c.setDrawer('rail');
        }
      }}
      // 收起态保留左侧图标按钮，不再显示带「会话」文字的重复按钮。
      railToggleVisible={shell.narrow900 && !shell.railCollapsed}
      onRelaunch={shell.onRelaunch}
      onToggleInspector={() => (shell.fullView.active ? shell.fullView.exit() : shell.toggleInspectorManually(shell.inspectorDrawer))}
      terminalOpen={shell.terminalOpen}
      onToggleTerminal={toggleTerminal}
      inspectorOpen={shell.inspectorDrawer}
      showWindowControls={!shell.inspectorInline}
      sidebarCollapsed={sidebarCollapsed}
      onToggleSidebarCollapse={shell.toggleSidebarCollapse}
      {...shell.pendingApprovalEntry}
    />
  );
}

export interface TerminalDockArgs {
  c: Controller;
  shell: Shell;
  closeTerminal: () => void;
}

/** 对话区 props 的主体；messageQueue 由页面按原源码锚点保留在组合层。 */
export function buildConversationProps(
  c: Controller,
  shell: Shell,
  onDecide: Shell['onDecide'],
  onRelaunch: Shell['onRelaunch'],
): Omit<NonNullable<React.ComponentProps<typeof WorkbenchConversation>>, 'messageQueue'> {
  const backgroundWorks = projectBackgroundWorks(c.sessions, c.selectedId);
  return {
    activeSession: c.activeSession!,
    steps: c.steps,
    approvals: c.approvals,
    detailError: c.detailError,
    error: c.actionError,
    onDismissError: () => c.setActionError(null),
    message: c.message,
    busy: c.busy,
    actingKey: c.actingKey,
    canSend: c.canSend,
    canCancel: c.canCancel,
    selectedPaths: c.selectedPaths,
    models: c.models,
    model: c.model,
    relayReady: c.relayReady,
    onModelChange: c.setModel,
    permissionMode: c.activeSession!.permissionMode ?? 'guarded',
    onPermissionModeChange: (mode) => { void c.setPermissionMode(mode); },
    usageTotal: shell.usageTotal,
    onDecide,
    onMessageChange: c.setMessage,
    onRemoveFile: c.removeFile,
    onSend: () => void c.send(),
    onCancel: () => void c.cancel(),
    onOpenConfig: c.openConfig,
    onRelaunch,
    onRetryDetail: () => { if (c.selectedId) void c.loadDetail(c.selectedId); },
    onToggleInspector: () => shell.toggleInspectorManually(shell.inspectorDrawer),
    onViewArtifacts: () => shell.openInspectorManually('artifacts'),
    onRewindComplete: (result) => {
      void (async () => {
        await c.bootstrap();
        if (result.sessionId) c.selectSession(result.sessionId);
      })();
    },
    contextWindow: contextWindowOf(c),
    onForkCreated: (fork) => {
      void (async () => {
        await c.bootstrap();
        c.selectSession(fork.id);
      })();
    },
    backgroundWorks,
    backgroundWorksBusy: c.busy,
    backgroundWorksBridgeReady: c.bridgeOk,
    onOpenBackgroundWork: c.selectSession,
    onCancelBackgroundWork: (id) => { void c.cancelSession(id); },
  };
}

export function renderTerminalDock({ c, shell, closeTerminal }: TerminalDockArgs): React.JSX.Element | null {
  if (!shell.terminalOpen || shell.fullView.active) return null;
  return (
    <>
      <div className="relative flex h-1 shrink-0 items-center justify-center">
        <ResizableHandle
          orientation="horizontal"
          onResize={shell.panes.onResizeTerminal}
          onReset={shell.panes.onResetTerminal}
          ariaLabel="调整终端面板高度"
          ariaControls="localwb-bottom-terminal"
          ariaValueNow={shell.panes.terminalHeight}
          ariaValueMin={TERMINAL_HEIGHT_MIN}
          ariaValueMax={TERMINAL_HEIGHT_MAX}
          className="relative z-10 flex h-2 -my-0.5 w-full shrink-0 cursor-row-resize items-center justify-center select-none touch-none focus-visible:outline-none [&>.wb-resize-handle-track]:block [&>.wb-resize-handle-track]:w-full [&>.wb-resize-handle-track]:h-px [&>.wb-resize-handle-track]:bg-transparent hover:[&>.wb-resize-handle-track]:h-0.5 hover:[&>.wb-resize-handle-track]:bg-border-strong focus-visible:[&>.wb-resize-handle-track]:h-0.5 focus-visible:[&>.wb-resize-handle-track]:bg-focus-ring data-[dragging=true]:[&>.wb-resize-handle-track]:h-0.5 data-[dragging=true]:[&>.wb-resize-handle-track]:bg-focus-ring"
          testId="wb-terminal-resize-handle"
        />
      </div>
      {c.activeSession ? (
        <TerminalSessionPane
          sessionId={c.activeSession.id}
          workspaceRoot={c.activeSession.workspaceRoot || c.workspace || ''}
          active={shell.terminalOpen}
          height={shell.panes.terminalHeight}
          onClose={closeTerminal}
        />
      ) : (
        <BottomTerminalPane
          open={shell.terminalOpen}
          height={shell.panes.terminalHeight}
          onClose={closeTerminal}
          sessionSteps={c.steps}
          panelId="localwb-bottom-terminal"
        />
      )}
    </>
  );
}
