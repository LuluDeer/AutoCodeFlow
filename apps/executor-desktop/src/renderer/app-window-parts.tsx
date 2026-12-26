import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  RefObject,
} from 'react';
import { ResizableHandle } from '@autocodeflow/workbench-ui';
import CommandPalette from './components/CommandPalette';
import PersonalNodeActivityBanner from './components/PersonalNodeActivityBanner';
import DesktopWorkstationOverlays from './components/shell/DesktopWorkstationOverlays';
import { ShellSidebar } from './components/shell/Sidebar';
import { ShellTitleBar } from './components/shell/TitleBar';
import { ShellContent } from './components/shell/ShellContent';
import {
  ShellChromeProvider,
  type ShellChromeValue,
} from './components/shell/ShellChromeContext';
import { createCfgTexts, resolveRendererLocale } from './i18n';
import {
  SIDEBAR_COLLAPSED_WIDTH,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  type NavItem,
  type Tab,
} from './components/shell/nav';
import type { ThemeMode } from './theme/theme-mode';
import type { WorkbenchAttentionBadge } from './local-agent/useWorkbenchAttention';
import type { PaletteSession } from './use-app-window-state';

const shellT = createCfgTexts(resolveRendererLocale(() => navigator.language));

/** 与工作台 rail 拖柄同款（两条侧栏共用同一套拖动交互与焦点样式）。 */
const SHELL_SIDEBAR_RESIZE_HANDLE_CLASS =
  'relative z-10 flex w-2 -mx-0.5 shrink-0 cursor-col-resize items-center justify-center self-stretch justify-self-center select-none touch-none focus-visible:outline-none [&>.wb-resize-handle-track]:block [&>.wb-resize-handle-track]:h-full [&>.wb-resize-handle-track]:w-px [&>.wb-resize-handle-track]:bg-transparent hover:[&>.wb-resize-handle-track]:w-0.5 hover:[&>.wb-resize-handle-track]:bg-border-strong focus-visible:[&>.wb-resize-handle-track]:w-0.5 focus-visible:[&>.wb-resize-handle-track]:bg-focus-ring data-[dragging=true]:[&>.wb-resize-handle-track]:w-0.5 data-[dragging=true]:[&>.wb-resize-handle-track]:bg-focus-ring';

export interface AppWindowShellProps {
  appRootRef: RefObject<HTMLDivElement | null>;
  chromeValue: ShellChromeValue;
  tab: Tab;
  collapsed: boolean;
  sidebarWidth: number;
  mainNavGroups: { key: NavItem['group']; items: NavItem[] }[];
  systemNavItems: NavItem[];
  activeNav?: NavItem;
  isWorkbench: boolean;
  isSettings: boolean;
  workbenchBadge: WorkbenchAttentionBadge;
  daemonOnline: boolean | null;
  themeMode: ThemeMode;
  selectTab: (next: Tab, focus?: boolean) => void;
  markSeen: (sessionId: string) => void;
  onNavKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
  onCycleTheme: () => void;
  onToggleSidebar: () => void;
  onTitlebarDoubleClick: (e: ReactMouseEvent) => void;
  onResizeSidebarWidth: (delta: number) => void;
  onResetSidebarWidth: () => void;
  paletteOpen: boolean;
  onPaletteOpenChange: (open: boolean) => void;
  paletteSessions: PaletteSession[];
  onOpenSession: (sessionId: string) => void;
  onOpenFile: (path: string) => void;
  onSelectTab: (next: Tab) => void;
  onNewWorkbenchSession: () => void;
}

/** MainWindow 的纯展示外壳：DOM、testid、aria、焦点与事件转发逐字保留。 */
export function AppWindowShell({
  appRootRef,
  chromeValue,
  tab,
  collapsed,
  sidebarWidth,
  mainNavGroups,
  systemNavItems,
  activeNav,
  isWorkbench,
  isSettings,
  workbenchBadge,
  daemonOnline,
  themeMode,
  selectTab,
  markSeen,
  onNavKeyDown,
  onCycleTheme,
  onToggleSidebar,
  onTitlebarDoubleClick,
  onResizeSidebarWidth,
  onResetSidebarWidth,
  paletteOpen,
  onPaletteOpenChange,
  paletteSessions,
  onOpenSession,
  onOpenFile,
  onSelectTab,
  onNewWorkbenchSession,
}: AppWindowShellProps) {
  return (
    <ShellChromeProvider value={chromeValue}>
      <div
        ref={appRootRef}
        className="app relative flex h-screen w-screen overflow-hidden bg-app p-1.5 text-fg-primary select-none"
      >
        {/* p-1.5 的四周边带是外框留白：补 app-drag 让窗口边缘也能拖，不留死区。 */}
        <div aria-hidden="true" className="app-drag absolute inset-x-0 top-0 z-50 h-1.5" />
        <div aria-hidden="true" className="app-drag absolute inset-x-0 bottom-0 z-50 h-1.5" />
        <div aria-hidden="true" className="app-drag absolute inset-y-0 left-0 z-50 w-1.5" />
        <div aria-hidden="true" className="app-drag absolute inset-y-0 right-0 z-50 w-1.5" />
        {/* 工作台与执行器共用同一套「侧栏 + 4px 拖动轨 + 主区」栅格，切换模式时边界完全重合。 */}
        <div
          className={isWorkbench || isSettings
            ? 'flex min-w-0 flex-1'
            : 'grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)] overflow-hidden'}
          style={isWorkbench || isSettings ? undefined : {
            gridTemplateColumns: collapsed
              ? `${SIDEBAR_COLLAPSED_WIDTH}px minmax(0,1fr)`
              : `${sidebarWidth}px 4px minmax(0,1fr)`,
          }}
        >
          {!isWorkbench && !isSettings && (
            <ShellSidebar
              sidebarWidth={sidebarWidth}
              collapsed={collapsed}
              tab={tab}
              groups={mainNavGroups}
              systemNavItems={systemNavItems}
              daemonOnline={daemonOnline}
              workbenchBadge={workbenchBadge}
              themeMode={themeMode}
              onSelect={selectTab}
              onNavKeyDown={onNavKeyDown}
              onCycleTheme={onCycleTheme}
              onToggleSidebar={onToggleSidebar}
              onTitlebarDoubleClick={onTitlebarDoubleClick}
            />
          )}
          {!isWorkbench && !isSettings && !collapsed && (
            <ResizableHandle
              orientation="vertical"
              onResize={onResizeSidebarWidth}
              onReset={onResetSidebarWidth}
              ariaLabel={shellT('shell.resizeSidebar')}
              ariaControls="executor-sidebar"
              ariaValueNow={sidebarWidth}
              ariaValueMin={SIDEBAR_WIDTH_MIN}
              ariaValueMax={SIDEBAR_WIDTH_MAX}
              testId="executor-sidebar-resize-handle"
              className={SHELL_SIDEBAR_RESIZE_HANDLE_CLASS}
            />
          )}

          {/* Right Main Stage: workbench owns its canvas; settings owns its own shell (nav + rounded panel); other tabs wrap here */}
          <div className={isWorkbench ? 'flex min-w-0 flex-1' : 'flex min-w-0 min-h-0 flex-1'}>
            <div
              className={
                isWorkbench || isSettings
                  ? 'flex min-w-0 flex-1 flex-col overflow-hidden'
                  : 'flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-subtle bg-panel'
              }
            >
              {!isWorkbench && !isSettings && (
                <ShellTitleBar
                  activeLabel={activeNav?.label}
                  onOpenPalette={() => onPaletteOpenChange(true)}
                  onDoubleClick={onTitlebarDoubleClick}
                />
              )}

              <DesktopWorkstationOverlays
                tab={tab}
                daemonOnline={daemonOnline}
                onSelectTab={onSelectTab}
                onCycleTheme={onCycleTheme}
              />

              <PersonalNodeActivityBanner />

              <main
                className={
                  isWorkbench
                    ? 'relative flex min-h-0 flex-1 overflow-hidden select-text'
                    : isSettings
                      ? 'relative flex min-h-0 flex-1 overflow-hidden bg-app select-text'
                      : 'relative flex min-h-0 flex-1 overflow-hidden bg-panel select-text'
                }
              >
                <ShellContent
                  tab={tab}
                  onFocusSessionSeen={markSeen}
                  sidebarWidth={sidebarWidth}
                  onSidebarWidthResize={onResizeSidebarWidth}
                  onSidebarWidthReset={onResetSidebarWidth}
                />
              </main>
            </div>
          </div>
        </div>

        <CommandPalette
          open={paletteOpen}
          onOpenChange={onPaletteOpenChange}
          activeTab={tab}
          sessions={paletteSessions}
          onOpenSession={onOpenSession}
          onOpenFile={onOpenFile}
          themeMode={themeMode}
          onSelectTab={onSelectTab}
          onNewWorkbenchSession={onNewWorkbenchSession}
          onCycleTheme={onCycleTheme}
          onToggleSidebar={onToggleSidebar}
        />
      </div>
    </ShellChromeProvider>
  );
}
