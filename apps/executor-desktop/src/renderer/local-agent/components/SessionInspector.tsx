/**
 * 会话详情抽屉/停靠面板（桌面工作台右侧 Side Pane）：默认不显示，按需打开。
 * 6 个 Tab：「概览 / 执行 / 文件与改动 / 产物 / 审批与回退 / 子会话」。
 *
 * 纯重构：状态编排在 useInspectorState，tab 头/内容切换在 InspectorShell，
 * 六个 Tab 的内容分别落在 files / static / 子会话 / 既有执行与产物组件中。
 */
import React, { useCallback } from 'react';
import { cn } from '../../ui';
import { useShellChrome } from '../../components/shell/ShellChromeContext';
import { changedPathsOf, completionCountsOf } from '../view-model';
import { countActiveSubagents, type SubagentSessionRef } from '../conversation/subagents';
import type { LocalApproval, LocalProviderView, LocalSession, LocalStep, WorkspaceFileEntry } from '../types';
import { lt, type LtKey } from '../texts';
import { useInjectedContextSnapshot } from './useWorkspaceFileContext';
import { sidePaneOwnerKey } from '../state/workbenchSidePane';
import { InspectorContent, InspectorHeader, useInspectorState } from './InspectorShell';

export { FilesContent } from './InspectorFilesContent';
export { OverviewContent, ApprovalsContent } from './InspectorStaticContent';

export const INSPECTOR_TAB_BASE = [
  { id: 'overview', label: 'localWb4.inspector.tab.overview' },
  { id: 'execution', label: 'localWb4.inspector.tab.execution' },
  { id: 'files', label: 'localWb4.inspector.tab.files' },
  { id: 'artifacts', label: 'localWb4.inspector.tab.artifacts' },
  { id: 'approvals', label: 'localWb4.inspector.tab.approvals' },
  { id: 'subagents', label: 'localWb4.inspector.tab.subagents' },
] as const;

export type InspectorTab = (typeof INSPECTOR_TAB_BASE)[number]['id'];

export interface InspectorTabConfig {
  id: InspectorTab;
  label: LtKey;
  count?: number;
  attention?: boolean;
}

export const INSPECTOR_TABS: readonly InspectorTabConfig[] = INSPECTOR_TAB_BASE;

export function inspectorTabsWithBadges(input: {
  approvals: readonly LocalApproval[];
  steps: readonly LocalStep[];
  subsessions?: readonly SubagentSessionRef[] | null;
}): InspectorTabConfig[] {
  const approvals = input.approvals ?? [];
  const steps = input.steps ?? [];
  const pending = approvals.filter((item) => item.status === 'pending').length;
  const changed = changedPathsOf(steps).length;
  const artifacts = completionCountsOf(steps).artifacts;
  const activeSubsessions = countActiveSubagents(input.subsessions);
  return INSPECTOR_TABS.map((entry) => {
    if (entry.id === 'approvals') return { ...entry, count: pending, attention: pending > 0 };
    if (entry.id === 'files') return { ...entry, count: changed };
    if (entry.id === 'artifacts') return { ...entry, count: artifacts };
    if (entry.id === 'subagents') {
      return { ...entry, count: activeSubsessions, attention: activeSubsessions > 0 };
    }
    return { ...entry };
  });
}

export interface SessionInspectorProps {
  activeSession: LocalSession | null;
  approvals: LocalApproval[];
  selectedProvider: LocalProviderView | null;
  relayReady: boolean;
  loading: boolean;
  panelId?: string;
  drawerOpen?: boolean;
  docked?: boolean;
  showWindowControls?: boolean;
  initialTab?: InspectorTab;
  requestId?: number;
  onClose?: () => void;
  onTabChange?: (tab: InspectorTab) => void;
  onFocusApprovals?: () => void;
  onOpenConfig: () => void;
  workspaceFiles: WorkspaceFileEntry[];
  selectedPaths: string[];
  filesError: string | null;
  filesLoading: boolean;
  filePreview: {
    path: string;
    content: string;
    size: number;
    binary?: boolean;
    truncated?: boolean;
    totalChars?: number;
  } | null;
  previewError: string | null;
  onToggleFile: (path: string) => void;
  onPreviewFile: (path: string) => void;
  onRefreshFiles: () => void;
  /** Git 写操作成功后刷新顶栏分支胶囊（由 LocalWorkbench 提供，缺省无影响）。 */
  onGitWritten?: () => void;
  /** R20：文件树「显示隐藏文件」开关状态与切换回调（缺省关闭，链路见 LocalWorkbenchRender）。 */
  showHidden?: boolean;
  onToggleShowHidden?: () => void;
  /** R17：当前会话的真实子会话目录与打开 / 取消回调。 */
  subsessions?: readonly SubagentSessionRef[] | null;
  onOpenSubagent?: (id: string) => void;
  onCancelSubagent?: (id: string) => void;
  busy?: boolean;
  bridgeReady?: boolean;
  /** 完整视图铺满中间对话区；入口只在 Electron 宿主显示。 */
  fullView?: boolean;
  fullViewEnabled?: boolean;
  onToggleFullView?: () => void;
}

export default function SessionInspector({
  activeSession,
  approvals,
  selectedProvider,
  relayReady,
  loading,
  panelId,
  drawerOpen = true,
  docked = false,
  showWindowControls = false,
  initialTab = 'overview',
  requestId = 0,
  onClose,
  onTabChange,
  onFocusApprovals,
  onOpenConfig,
  workspaceFiles,
  selectedPaths,
  filesError,
  filesLoading,
  filePreview,
  previewError,
  onToggleFile,
  onPreviewFile,
  onRefreshFiles,
  onGitWritten,
  showHidden = false,
  onToggleShowHidden,
  subsessions,
  onOpenSubagent,
  onCancelSubagent,
  busy = false,
  bridgeReady = true,
  fullView = false,
  fullViewEnabled = false,
  onToggleFullView,
}: SessionInspectorProps): React.JSX.Element {
  const chrome = useShellChrome();
  const injected = useInjectedContextSnapshot();
  const ownerKey = sidePaneOwnerKey({
    sessionId: activeSession?.id ?? '',
    workspaceRoot: activeSession?.workspaceRoot ?? '',
  });
  const changedPaths = changedPathsOf(activeSession?.steps ?? []);
  const tabConfigs = inspectorTabsWithBadges({ approvals, steps: activeSession?.steps ?? [], subsessions });
  const baseId = panelId ?? 'wb-inspector';
  const state = useInspectorState({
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
  });
  const {
    syncedTabState,
    tab,
    visibleTabs,
    fileFilter,
    setFileFilter,
    exportFeedback,
    revealFeedback,
    dragSourceRef,
    skipReturnFocusRef,
    menuSourceKey,
    setMenuSourceKey,
    menuItems,
    revealReady,
    onExportMarkdown,
    onReveal,
    handlePanelRef,
    onPanelKeyDown,
    onTabKeyDown,
  } = state;

  const handleFocusApprovals = useCallback((): void => {
    skipReturnFocusRef.current = true;
    onFocusApprovals?.();
  }, [onFocusApprovals, skipReturnFocusRef]);

  const panelProps = {
    id: panelId,
    ref: handlePanelRef,
    tabIndex: drawerOpen ? -1 : undefined,
    role: drawerOpen ? 'dialog' : undefined,
    'aria-modal': drawerOpen ? true : undefined,
    'aria-label': lt('localWb4.action.details'),
    onKeyDown: drawerOpen || docked ? onPanelKeyDown : undefined,
  } as const;

  return (
    <aside
      {...panelProps}
      className={cn(
        'wb-inspector flex flex-col overflow-hidden bg-panel text-fg-primary',
        fullView || docked
          ? 'h-full w-full min-w-0'
          : 'fixed inset-y-0 right-0 z-40 w-[340px] max-w-full border-l border-border-subtle shadow-lg',
      )}
      data-testid="wb-inspector"
      aria-busy={loading ? true : undefined}
    >
      <InspectorHeader
        chrome={chrome}
        visibleTabs={visibleTabs}
        tab={tab}
        baseId={baseId}
        menuSourceKey={menuSourceKey}
        onMenuSourceKeyChange={setMenuSourceKey}
        menuItems={menuItems}
        dragSourceRef={dragSourceRef}
        syncedTabState={syncedTabState}
        onApplyTabState={state.applyTabState}
        onTabKeyDown={onTabKeyDown}
        fullView={fullView}
        fullViewEnabled={fullViewEnabled}
        onToggleFullView={onToggleFullView}
        onClose={onClose}
        showWindowControls={showWindowControls}
      />
      <InspectorContent
        loading={loading}
        activeSession={activeSession}
        steps={activeSession?.steps ?? []}
        tab={tab}
        baseId={baseId}
        relayReady={relayReady}
        selectedProvider={selectedProvider}
        approvals={approvals}
        changedPaths={changedPaths}
        onOpenConfig={onOpenConfig}
        onFocusApprovals={onFocusApprovals ? handleFocusApprovals : undefined}
        subsessions={subsessions}
        onOpenSubagent={onOpenSubagent}
        onCancelSubagent={onCancelSubagent}
        busy={busy}
        bridgeReady={bridgeReady}
        injected={injected}
        fileFilter={fileFilter}
        onFileFilterChange={setFileFilter}
        exportFeedback={exportFeedback}
        revealFeedback={revealFeedback}
        onExportMarkdown={onExportMarkdown}
        onReveal={onReveal}
        revealReady={revealReady}
        fileProps={{
          workspaceFiles,
          selectedPaths,
          filesError,
          filesLoading,
          filePreview,
          previewError,
          onToggleFile,
          onPreviewFile,
          onRefreshFiles,
          onGitWritten,
          showHidden,
          onToggleShowHidden,
        }}
      />
    </aside>
  );
}
