// ALLOW: Wave 44–58 功能与测试集中本文件（WorkbenchHeader@L337 函数体 305 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 工作台单层顶栏（桌面独立圆角面板顶部唯一顶栏）：
 * - 左侧：侧栏折叠钮 / 窄屏抽屉呼出钮 + 当前会话标题与状态点（落地页显示简洁标题）。
 * - 右侧：待审批铃铛、重新发起、新会话（仅左栏未托管时）、连接状态胶囊、⌘K 快捷命令、
 *   底部终端开关、右侧 Side Pane 开关、会话「更多」菜单，以及可选的原生风格窗控按钮。
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Command,
  GitBranch,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { Button, IconButton, StatusDot, cn, type StatusTone } from '../../ui';
import { ShellWindowButtons, useShellChrome } from '../../components/shell/ShellChromeContext';
import { WorkbenchHeaderHelpMenuButton } from './header-help-menu';
import { lt } from '../texts';
import type { LocalSessionStatus } from '../types';
import type { Drawer } from './shared';

function mapSessionDotTone(status: LocalSessionStatus | undefined): { tone: StatusTone; pulse?: boolean } | null {
  if (status === 'running' || status === 'queued') return { tone: 'info', pulse: true };
  if (status === 'waiting_approval') return { tone: 'warning', pulse: true };
  if (status === 'failed') return { tone: 'danger' };
  return null;
}

/** 把 ISO 时间投影为本地精确时间；脏时间返回 null，不把键名/原始串上屏。 */
function formatHeaderLocalTime(iso: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return null;
  }
}

/** 顶栏左侧会话态派生数据；由页面层从 activeSession 计算后传入。 */
export interface WorkbenchHeaderSession {
  title: string;
  status: LocalSessionStatus | undefined;
  statusText: string;
  stateText: string | null;
  relaunchable: boolean;
  /** 项目/工作区名称（workspaceRoot 的 basename）；null/缺省不显示。 */
  workspaceName?: string | null;
  /** 当前 Git 分支名；null/空不显示。 */
  branch?: string | null;
  /** 当前工作区会话最后活动的 ISO 时间；只用于精确本地时间提示。 */
  lastActiveAt?: string | null;
  /** 由 relativeSessionTime + lt() 预生成的相对时间文案；空则不渲染胶囊。 */
  lastActiveText?: string | null;
  /** 会话 ID；仅用于「复制会话 ID」，缺省时隐藏该项。 */
  id?: string;
  /** 工作区根名/路径；仅用于 openWorkspaceFolder 调用，不拿它假造日志路径。 */
  workspaceRoot?: string;
}

export interface WorkbenchHeaderProps {
  connectionText: string;
  connectionTone: 'ok' | 'local' | 'warn' | 'off';
  connectionOpen: boolean;
  hasSession: boolean;
  busy: boolean;
  newSessionInRail?: boolean;
  drawer: Drawer;
  railId: string;
  connectionId: string;
  pendingApprovals: number;
  pendingApprovalTitles?: readonly string[];
  session?: WorkbenchHeaderSession | null;
  onOpenPendingApprovals: () => void;
  onToggleConnection: () => void;
  onNewSession: () => void;
  onOpenConfig: () => void;
  onToggleRail: () => void;
  /** 窄窗抽屉模式下才显示会话栏呼出钮；宽屏常驻栏时隐藏。 */
  railToggleVisible?: boolean;
  onRelaunch?: () => void;
  onToggleInspector?: () => void;
  /** 打开右栏「运行态」标签；不传则不显示入口（旧外壳/测试桩保持兼容）。 */
  onOpenRuntime?: () => void;
  terminalOpen?: boolean;
  onToggleTerminal?: () => void;
  inspectorOpen?: boolean;
  showWindowControls?: boolean;
  sidebarCollapsed?: boolean;
  onToggleSidebarCollapse?: () => void;
  /** Wave 56 DESKTOP-2: optional multi-workspace layout preset switcher slot. */
  layoutPresetSlot?: React.ReactNode;
}

function mapConnectionDotTone(tone: WorkbenchHeaderProps['connectionTone']): StatusTone {
  if (tone === 'ok') return 'success';
  if (tone === 'warn') return 'warning';
  if (tone === 'off') return 'danger';
  return 'neutral';
}

/** 优先走 Electron 剪贴板桥（与 SessionRail 同口径）；浏览器 API 仅作降级。 */
function writeHeaderClipboard(text: string): boolean {
  if (typeof window !== 'undefined' && typeof window.electronAPI?.writeClipboardText === 'function') {
    void Promise.resolve(window.electronAPI.writeClipboardText(text)).catch(() => undefined);
    return true;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
    void navigator.clipboard.writeText(text).catch(() => undefined);
    return true;
  }
  return false;
}

function openHeaderWorkspaceFolder(workspaceRoot: string): void {
  if (typeof window === 'undefined') return;
  const api = (window as unknown as {
    electronAPI?: { openWorkspaceFolder?: (input: { workspaceRoot: string }) => Promise<unknown> };
  }).electronAPI;
  if (typeof api?.openWorkspaceFolder !== 'function') return;
  void Promise.resolve(api.openWorkspaceFolder({ workspaceRoot })).catch(() => undefined);
}

type HeaderStateSetter<T> = (value: T | ((prev: T) => T)) => void;

/**
 * 真 React 下走标准 hooks；只提供 createElement 的内存替身（header-context.selftest）
 * 缺失 hooks 时降级成静态关闭态，保证旧调用方零扰动。
 */
function useHeaderState<T>(initial: T): [T, HeaderStateSetter<T>] {
  if (typeof useState !== 'function') return [initial, () => undefined];
  const tuple = useState(initial);
  if (Array.isArray(tuple) && tuple.length >= 2) {
    return [tuple[0] as T, tuple[1] as HeaderStateSetter<T>];
  }
  return [initial, () => undefined];
}

function useHeaderRef<T>(initial: T): { current: T } {
  if (typeof useRef === 'function') {
    const ref = useRef<T>(initial);
    if (ref && typeof ref === 'object' && 'current' in ref) return ref as { current: T };
  }
  return { current: initial };
}

function useHeaderEffect(effect: React.EffectCallback, deps: React.DependencyList): void {
  if (typeof useEffect === 'function') useEffect(effect, deps);
}

function useWorkbenchHeaderMoreMenu(
  session: WorkbenchHeaderSession | null | undefined,
  onOpenConfig: () => void,
): React.JSX.Element | null {
  const sessionId = session?.id?.trim() || null;
  const sessionWorkspaceRoot = session?.workspaceRoot?.trim() || null;
  const workspaceName = session?.workspaceName?.trim() || null;
  const [moreOpen, setMoreOpen] = useHeaderState(false);
  const [moreNotice, setMoreNotice] = useHeaderState<string | null>(null);
  const [moreActiveIndex, setMoreActiveIndex] = useHeaderState(0);
  const moreRef = useHeaderRef<HTMLDivElement | null>(null);
  const moreButtonRef = useHeaderRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useHeaderRef<HTMLDivElement | null>(null);

  useHeaderEffect(() => {
    if (!moreOpen || typeof document === 'undefined') return undefined;
    // 打开后焦点进入首个可用项；roving tabindex 同步归零。
    const items = moreMenuRef.current && typeof moreMenuRef.current.querySelectorAll === 'function'
      ? Array.from(moreMenuRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      : [];
    const first = items[0];
    if (first && typeof first.focus === 'function') {
      setMoreActiveIndex(0);
      first.focus();
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (typeof Node !== 'undefined' && event.target instanceof Node && moreRef.current?.contains(event.target)) return;
      setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setMoreOpen(false);
      moreButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen]);

  function copyHeaderValue(value: string): void {
    if (writeHeaderClipboard(value)) setMoreNotice(lt('localWb4.header.more.copied'));
  }

  function moreMenuItems(): HTMLElement[] {
    if (!moreMenuRef.current || typeof moreMenuRef.current.querySelectorAll !== 'function') return [];
    return Array.from(moreMenuRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  }

  function onMoreMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      setMoreOpen(false);
      moreButtonRef.current?.focus();
      return;
    }
    const items = moreMenuItems();
    if (items.length === 0) return;
    const index = items.indexOf(event.target as HTMLElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    if (next < 0) return;
    event.preventDefault();
    event.stopPropagation();
    setMoreActiveIndex(next);
    items[next]?.focus();
  }

  if (!session) return null;
  const moreItems: Array<{ id: string; label: string; run: () => void }> = [
    ...(sessionId ? [{
      id: 'copy-session',
      label: lt('localWb4.header.more.copySession'),
      run: () => copyHeaderValue(sessionId),
    }] : []),
    ...(workspaceName ? [{
      id: 'copy-workspace',
      label: lt('localWb4.header.more.copyWorkspace'),
      run: () => copyHeaderValue(workspaceName),
    }] : []),
    ...(sessionWorkspaceRoot && sessionWorkspaceRoot !== workspaceName ? [{
      id: 'copy-path',
      label: lt('localWb4.header.more.copyPath'),
      run: () => copyHeaderValue(sessionWorkspaceRoot),
    }] : []),
    ...(sessionWorkspaceRoot ? [{
      id: 'reveal',
      label: lt('localWb4.header.more.reveal'),
      run: () => openHeaderWorkspaceFolder(sessionWorkspaceRoot),
    }] : []),
    {
      id: 'settings',
      label: lt('localWb4.header.more.settings'),
      run: onOpenConfig,
    },
  ];
  return (
    <div ref={moreRef} className="app-no-drag relative">
      <IconButton
        ref={moreButtonRef}
        type="button"
        variant="ghost"
        size="sm"
        className={cn(
          'size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
          moreOpen && 'bg-card-selected text-fg-primary',
        )}
        data-testid="wb-header-more"
        tooltipSide="left"
        aria-label={lt('localWb4.header.more.aria')}
        label={lt('localWb4.header.more.aria')}
        title={lt('localWb4.header.more.aria')}
        aria-haspopup="menu"
        aria-expanded={moreOpen}
        onClick={() => {
          setMoreNotice(null);
          setMoreActiveIndex(0);
          setMoreOpen((prev) => !prev);
        }}
      >
        <MoreHorizontal className="size-3.5" />
      </IconButton>
      {moreOpen ? (
        <div
          ref={moreMenuRef}
          className="app-no-drag absolute right-0 top-full z-40 mt-1 max-h-[min(75vh,32rem)] w-[min(300px,60cqw)] overflow-y-auto overscroll-contain rounded-xl border border-border-default bg-popover p-1 shadow-lg"
          role="menu"
          data-testid="wb-header-more-menu"
          aria-label={lt('localWb4.header.more.aria')}
          onKeyDown={onMoreMenuKeyDown}
        >
          <div role="presentation" className="mb-1 space-y-1 border-b border-border-subtle p-2 text-ui-sm [overflow-wrap:anywhere]">
            <strong className="block font-semibold text-fg-primary">{session.title}</strong>
            {sessionWorkspaceRoot ? <div className="font-mono text-ui-xs text-fg-muted">{sessionWorkspaceRoot}</div> : null}
            {session.branch ? <div className="font-mono text-ui-xs text-fg-secondary">{session.branch}</div> : null}
          </div>
          {moreItems.map((item, index) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              tabIndex={index === moreActiveIndex ? 0 : -1}
              data-testid={`wb-header-more-${item.id}`}
              className="flex min-h-[30px] w-full items-center rounded-md px-2 py-1.5 text-left text-ui-sm text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/40 cursor-pointer"
              onFocus={() => setMoreActiveIndex(index)}
              onClick={() => { setMoreOpen(false); moreButtonRef.current?.focus(); item.run(); }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
      <span className="sr-only" role="status" aria-live="polite">{moreNotice ?? ''}</span>
    </div>
  );
}

export default function WorkbenchHeader({
  connectionText,
  connectionTone,
  connectionOpen,
  hasSession,
  busy,
  newSessionInRail = false,
  drawer,
  railId,
  connectionId,
  pendingApprovals = 0,
  pendingApprovalTitles = [],
  session,
  onOpenPendingApprovals,
  onToggleConnection,
  onNewSession,
  onOpenConfig,
  onToggleRail,
  railToggleVisible = false,
  onRelaunch,
  onToggleInspector,
  terminalOpen = false,
  onToggleTerminal,
  inspectorOpen,
  showWindowControls = false,
  sidebarCollapsed = false,
  onToggleSidebarCollapse,
  layoutPresetSlot,
}: WorkbenchHeaderProps): React.JSX.Element {
  const chrome = useShellChrome();
  const pendingAria = lt('localWb4.header.pendingApprovals.aria', pendingApprovals);
  const pendingTitles = pendingApprovals > 0 ? pendingApprovalTitles.slice(0, 3) : [];
  const pendingTitle = pendingTitles.length > 0
    ? lt('localWb4.header.pendingApprovals.title', pendingApprovals, pendingTitles.join(lt('localWb4.header.pendingApprovals.separator')))
    : pendingAria;

  const dotTone = mapConnectionDotTone(connectionTone);
  const sessionDot = session ? mapSessionDotTone(session.status) : null;
  const workspaceName = session?.workspaceName?.trim() || null;
  const branch = session?.branch?.trim() || null;
  const lastActiveText = session?.lastActiveText?.trim() || null;
  const lastActiveExact = session?.lastActiveAt ? formatHeaderLocalTime(session.lastActiveAt) : null;
  const lastActiveExactText = lastActiveText && lastActiveExact ? lastActiveExact : null;
  const isInspectorActive = inspectorOpen ?? drawer === 'inspector';
  const showInspectorToggle = Boolean(onToggleInspector && (session || inspectorOpen !== undefined));
  // 常驻栏或已展开的抽屉自带「新任务」主按钮。保留空态顶栏的 DOM 供快捷键触发。
  const railPrimaryVisible = drawer === 'rail' || (Boolean(onToggleSidebarCollapse) && !railToggleVisible && !sidebarCollapsed);
  const headerMoreMenu = useWorkbenchHeaderMoreMenu(session, onOpenConfig);

  const connectionButton = (
    <button
      type="button"
      className={cn(
        'wb-conn-pill inline-flex h-7 min-h-[var(--control-h-sm)] items-center gap-1.5 rounded-md border px-2 text-ui-sm text-fg-muted transition-colors cursor-pointer select-none',
        connectionOpen
          ? 'border-border-default bg-card text-fg-primary shadow-2xs'
          : 'border-transparent bg-transparent hover:bg-menu-hover hover:text-fg-primary',
        `is-${connectionTone}`,
      )}
      data-testid="wb-connection-status"
      aria-expanded={connectionOpen}
      aria-controls={connectionOpen ? connectionId : undefined}
      aria-label={`${lt('localWb4.connection.expand')}: ${connectionText}`}
      title={connectionText}
      onClick={onToggleConnection}
    >
      <StatusDot tone={dotTone} />
      <span className="hidden max-w-[14rem] truncate @min-[62rem]/head:inline-block">{connectionText}</span>
    </button>
  );

  return (
    <header
      className="wb-head app-drag @container/head flex h-[38px] shrink-0 items-center justify-between gap-2 border-b border-border-subtle/80 bg-panel px-3"
      onDoubleClick={chrome?.onTitlebarDoubleClick}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {onToggleSidebarCollapse && !railToggleVisible ? (
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              'size-7 shrink-0 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
              sidebarCollapsed && 'bg-card-selected text-fg-primary',
            )}
            data-testid="wb-sidebar-toggle"
            aria-expanded={!sidebarCollapsed}
            label={lt('localWb4.action.sessions')}
            title={lt('localWb4.action.sessions')}
            onClick={onToggleSidebarCollapse}
          >
            <PanelLeft className="size-4" />
          </IconButton>
        ) : null}

        {railToggleVisible ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              'wb-rail-toggle relative h-7 shrink-0 gap-1.5 rounded-md border px-1.5 text-ui-sm font-medium text-fg-secondary hover:bg-menu-hover hover:text-fg-primary',
              drawer === 'rail'
                ? 'border-border-default bg-card text-fg-primary shadow-2xs'
                : 'border-transparent',
            )}
            data-testid="wb-sidebar-toggle"
            aria-controls={railId}
            aria-expanded={drawer === 'rail'}
            aria-label={lt('localWb4.action.sessions')}
            title={lt('localWb4.action.sessions')}
            onClick={onToggleRail}
          >
            <PanelLeft className="size-4" />
            <span className="hidden @min-[46rem]/head:inline">{lt('localWb4.action.sessions')}</span>
          </Button>
        ) : null}

        {session ? (
          <div className="wb-session-head @container/session flex min-w-0 flex-1 items-center gap-2 overflow-hidden" data-testid="wb-session-head">
            <strong
              className="wb-session-title min-w-0 truncate text-ui-base font-semibold tracking-[-0.01em] text-fg-primary"
              title={session.title}
            >
              {session.title}
            </strong>
            {sessionDot ? (
              <span
                className="inline-flex shrink-0 items-center"
                title={session.statusText}
                aria-label={session.statusText}
              >
                <StatusDot tone={sessionDot.tone} pulse={sessionDot.pulse} />
              </span>
            ) : null}
            {workspaceName ? (
              <span
                className="wb-header-workspace hidden min-w-0 max-w-[24%] shrink-0 items-center gap-1 text-ui-xs text-fg-subtle @min-[22rem]/session:inline-flex"
                data-testid="wb-header-workspace"
                aria-label={lt('localWb4.header.workspaceContext.aria')}
                title={session.workspaceRoot || workspaceName}
              >
                <span aria-hidden="true">·</span>
                <span className="min-w-0 max-w-[16rem] truncate">{workspaceName}</span>
              </span>
            ) : null}
            {branch ? (
              <span
                className="wb-header-branch hidden min-w-0 max-w-[21%] shrink-0 items-center gap-1 rounded-md border border-border-subtle bg-subtle/60 px-1.5 py-0.5 text-ui-xs text-fg-secondary @min-[28rem]/session:inline-flex"
                data-testid="wb-header-branch"
                aria-label={lt('localWb4.header.branch.aria')}
                title={branch}
              >
                <GitBranch className="size-3 shrink-0" aria-hidden="true" />
                <span className="min-w-0 max-w-[12rem] truncate">{branch}</span>
              </span>
            ) : null}
            {lastActiveExactText ? (
              <span
                className="wb-header-last-active hidden min-w-0 max-w-[15%] shrink-0 items-center text-ui-xs text-fg-subtle tabular-nums @min-[34rem]/session:inline-flex"
                data-testid="wb-header-last-active"
                aria-label={lt('localWb4.header.lastActive.aria', lastActiveExactText)}
                title={lastActiveExactText}
              >
                <span className="min-w-0 max-w-[8rem] truncate">{lastActiveText}</span>
              </span>
            ) : null}
          </div>
        ) : (
          <div className="wb-head-brand flex min-w-0 items-center gap-2">
            <Sparkles className="hidden size-4 shrink-0 text-fg-subtle @min-[46rem]/head:block" aria-hidden="true" />
            <strong className="truncate text-ui-base font-semibold tracking-[-0.01em] text-fg-primary">
              {lt('localWb.title')}
            </strong>
          </div>
        )}
      </div>

      <div className="wb-head-actions flex shrink-0 items-center gap-1">
        {pendingApprovals > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="relative h-7 gap-1.5 rounded-full border border-warning/25 bg-warning-soft/80 px-2.5 text-ui-sm font-medium text-warning hover:bg-warning-soft hover:text-warning"
            data-testid="wb-pending-approvals"
            aria-label={pendingAria}
            title={pendingTitle}
            onClick={onOpenPendingApprovals}
          >
            <Bell className="size-3.5" />
            <span className="text-ui-xs font-semibold tabular-nums" aria-hidden="true">
              {pendingApprovals > 99 ? '99+' : pendingApprovals}
            </span>
          </Button>
        ) : null}

        {session?.relaunchable ? (
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            className="size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary"
            data-testid="timeline-relaunch"
            label={lt('localWb2.relaunch.button')}
            title={lt('localWb2.relaunch.button')}
            onClick={onRelaunch}
          >
            <RefreshCw className="size-3.5" />
          </IconButton>
        ) : null}

        {newSessionInRail ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              'h-7 gap-1.5 rounded-md px-1.5 text-ui-sm font-medium text-fg-secondary hover:bg-menu-hover hover:text-fg-primary',
              !hasSession && railPrimaryVisible && 'hidden',
            )}
            data-testid="wb-new-session"
            aria-label={lt('localWb4.action.newSession')}
            title={lt('localWb4.action.newSession')}
            disabled={busy}
            onClick={onNewSession}
          >
            <Plus className="size-3.5" />
            <span className="hidden @min-[46rem]/head:inline">{lt('localWb4.action.newSession')}</span>
          </Button>
        )}

        {connectionButton}
        <span className="mx-1 hidden h-4 w-px shrink-0 bg-border-default @min-[40rem]/head:block" aria-hidden="true" />

        {chrome ? (
          <button
            type="button"
            className="inline-flex h-7 min-h-[var(--control-h-sm)] items-center gap-1 rounded-md px-1.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer select-none"
            data-testid="wb-command-palette"
            aria-label="⌘K"
            title="⌘K"
            onClick={() => chrome.onOpenPalette()}
          >
            <Command className="size-3.5" />
            <span className="hidden font-mono text-ui-xs @min-[40rem]/head:inline">K</span>
          </button>
        ) : null}

        {layoutPresetSlot ? (
          <div
            className="hidden shrink-0 items-center @min-[44rem]/head:flex"
            data-testid="wb-header-layout-presets"
          >
            {layoutPresetSlot}
          </div>
        ) : null}

        {onToggleTerminal ? (
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              'size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
              terminalOpen && 'bg-card-selected text-fg-primary',
            )}
            data-testid="wb-terminal-toggle"
            aria-pressed={terminalOpen}
            label={lt('runtimeDock.tab.terminal')}
            title={lt('runtimeDock.tab.terminal')}
            onClick={onToggleTerminal}
          >
            <Terminal className="size-4" />
          </IconButton>
        ) : null}

        {showInspectorToggle ? (
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              'size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
              isInspectorActive && 'bg-card-selected text-fg-primary',
            )}
            data-testid="wb-inspector-toggle"
            aria-pressed={isInspectorActive}
            label={lt('localWb4.action.details')}
            title={lt('localWb4.action.details')}
            onClick={onToggleInspector}
          >
            <PanelRight className="size-4" />
          </IconButton>
        ) : null}

        {/* 落地页（无会话）也保留帮助入口：快捷键清单与有无会话无关。 */}
        <WorkbenchHeaderHelpMenuButton onOpenPalette={chrome?.onOpenPalette} />

        {headerMoreMenu}

        {!chrome ? (
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            className="size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary"
            label={lt('localWb4.action.settings')}
            title={lt('localWb4.action.settings')}
            onClick={onOpenConfig}
          >
            <Settings className="size-3.5" />
          </IconButton>
        ) : null}

        {showWindowControls && chrome ? (
          <>
            <span className="mx-1 h-4 w-px shrink-0 bg-border-subtle/80" aria-hidden="true" />
            <ShellWindowButtons />
          </>
        ) : null}
      </div>
    </header>
  );
}
