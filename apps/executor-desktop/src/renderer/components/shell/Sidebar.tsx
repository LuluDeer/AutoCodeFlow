import React from 'react';
import { Monitor, Moon, PanelLeftClose, PanelLeftOpen, Sun } from 'lucide-react';
import {
  StatusDot,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from '../../ui';
import foxImg from '../../assets/acf-fox.png';
import ModeSwitch from './ModeSwitch';
import ExecutorMetrics from '../../local-agent/components/ExecutorMetrics';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import type { ThemeMode } from '../../theme/theme-mode';
import type { WorkbenchAttentionBadge } from '../../local-agent/useWorkbenchAttention';
import { NAV_ITEMS, SIDEBAR_COLLAPSED_WIDTH, SIDEBAR_WIDTH, type NavItem, type Tab } from './nav';

const shellT = createCfgTexts(resolveRendererLocale(() => navigator.language));

interface NavButtonProps {
  meta: NavItem;
  active: boolean;
  collapsed: boolean;
  compact?: boolean;
  daemonOnline: boolean | null;
  workbenchBadge: WorkbenchAttentionBadge;
  onSelect: (next: Tab) => void;
}

function NavButton({
  meta,
  active,
  collapsed,
  compact = false,
  daemonOnline,
  workbenchBadge,
  onSelect,
}: NavButtonProps) {
  const IconComp = meta.icon;
  const idx = NAV_ITEMS.findIndex((n) => n.key === meta.key);
  const hasBadge = meta.key === 'workbench' && workbenchBadge.count > 0;
  const tooltipText = shellT('shell.tabTooltip', meta.label, idx + 1);
  const iconOnly = collapsed || compact;

  const buttonEl = (
    <button
      key={meta.key}
      id={meta.id}
      role="tab"
      type="button"
      aria-selected={active}
      aria-controls={meta.panel}
      aria-label={
        hasBadge
          ? shellT('shell.tabPendingAria', meta.label, workbenchBadge.count)
          : tooltipText
      }
      aria-keyshortcuts={`Control+${idx + 1} Meta+${idx + 1}`}
      tabIndex={active ? 0 : -1}
      title={iconOnly ? undefined : tooltipText}
      onClick={() => onSelect(meta.key)}
      className={cn(
        'app-no-drag group relative flex items-center rounded-lg text-sm leading-snug transition-colors duration-120 cursor-pointer select-none',
        compact
          ? 'size-7 justify-center'
          : collapsed
            ? 'h-8 w-8 mx-auto justify-center px-0'
            : 'h-8 w-full gap-2 px-2.5',
        active
          ? 'bg-card-selected text-fg-primary font-medium'
          : 'text-fg-secondary font-normal hover:bg-menu-hover hover:text-fg-primary',
      )}
    >
      <IconComp
        className={cn(
          compact ? 'size-3.5' : 'size-[15px]',
          'shrink-0 transition-colors',
          active ? 'text-fg-primary' : 'text-fg-muted group-hover:text-fg-primary',
        )}
      />
      {!iconOnly && <span className="truncate flex-1 text-left">{meta.label}</span>}
      {meta.key === 'status' && daemonOnline !== null && !iconOnly && (
        <StatusDot tone={daemonOnline ? 'success' : 'neutral'} className="size-1.5 shrink-0" />
      )}
      {!iconOnly && !hasBadge && meta.shortcutHint && (
        <span
          aria-hidden="true"
          data-shortcut-hint={meta.shortcutHint}
          className={cn(
            'shrink-0 font-mono text-ui-xs tabular-nums transition-opacity',
            'text-fg-subtle opacity-0 group-hover:opacity-75 group-focus-visible:opacity-75',
          )}
        >
          {meta.shortcutHint}
        </span>
      )}
      {hasBadge && (
        <span
          data-testid="workbench-tab-badge"
          aria-hidden="true"
          className={cn(
            'inline-flex items-center justify-center rounded-full font-semibold leading-none tabular-nums',
            iconOnly
              ? 'absolute -top-1 -right-1 min-w-[15px] h-[15px] px-1 text-ui-xs'
              : 'min-w-[18px] h-[18px] px-1.5 text-ui-xs',
            workbenchBadge.failed
              ? 'bg-danger text-on-danger'
              : 'bg-warning text-on-warning',
          )}
        >
          {workbenchBadge.count > 99 ? '99+' : workbenchBadge.count}
        </span>
      )}
    </button>
  );

  if (iconOnly) {
    return (
      <Tooltip key={meta.key}>
        <TooltipTrigger asChild>{buttonEl}</TooltipTrigger>
        <TooltipContent side="right">{tooltipText}</TooltipContent>
      </Tooltip>
    );
  }

  return buttonEl;
}

export interface ShellSidebarProps {
  collapsed: boolean;
  sidebarWidth?: number;
  tab: Tab;
  groups: { key: NavItem['group']; items: NavItem[] }[];
  systemNavItems: NavItem[];
  daemonOnline: boolean | null;
  workbenchBadge: WorkbenchAttentionBadge;
  themeMode: ThemeMode;
  onSelect: (next: Tab) => void;
  onNavKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onCycleTheme: () => void;
  onToggleSidebar: () => void;
  onTitlebarDoubleClick: (e: React.MouseEvent) => void;
}

export function ShellSidebar({
  collapsed,
  sidebarWidth = SIDEBAR_WIDTH,
  tab,
  groups,
  systemNavItems,
  daemonOnline,
  workbenchBadge,
  themeMode,
  onSelect,
  onNavKeyDown,
  onCycleTheme,
  onToggleSidebar,
  onTitlebarDoubleClick,
}: ShellSidebarProps) {
  const ThemeIcon = themeMode === 'light' ? Sun : themeMode === 'dark' ? Moon : Monitor;
  const themeLabel =
    themeMode === 'light'
      ? shellT('shell.theme.light')
      : themeMode === 'dark'
        ? shellT('shell.theme.dark')
        : shellT('shell.theme.system');
  const themeAria = shellT('shell.themeAria', themeLabel);
  return (
    <aside
      id="executor-sidebar"
      className={cn(
        'flex h-full shrink-0 flex-col bg-transparent transition-[width] duration-200 ease-out',
      )}
      style={{ width: collapsed ? SIDEBAR_COLLAPSED_WIDTH : sidebarWidth }}
    >
      {/* Brand Header (Draggable, aligned with floating panel TitleBar) */}
      <div
        className={cn(
          'app-drag flex h-11 shrink-0 items-center justify-between gap-2',
          collapsed ? 'justify-center px-1.5' : 'px-2.5',
        )}
        onDoubleClick={onTitlebarDoubleClick}
      >
        <div className="flex min-w-0 items-center gap-2">
          <img
            src={foxImg}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="size-5 shrink-0 rounded-md object-contain"
          />
          {!collapsed && (
            <div className="flex min-w-0 items-baseline gap-1.5">
              <span className="shrink-0 text-ui-sm font-semibold tracking-tight text-fg-primary">
                AutoCodeFlow
              </span>
              <span className="truncate text-ui-xs font-medium text-fg-subtle">
                {shellT('shell.edition')}
              </span>
            </div>
          )}
        </div>
      </div>

      <div className={cn('app-no-drag shrink-0 px-2 pb-1', collapsed && 'px-1.5')}>
        <ModeSwitch
          mode="executor"
          compact={collapsed}
          onSelect={(next) => { if (next === 'workbench') onSelect('workbench'); }}
        />
      </div>

      {/* Navigation Groups */}
      <nav
        role="tablist"
        aria-orientation="vertical"
        aria-label={shellT('shell.tablistAria')}
        onKeyDown={onNavKeyDown}
        className={cn(
          'flex flex-1 flex-col gap-3.5 overflow-y-auto py-2.5',
          collapsed ? 'px-1.5' : 'px-2',
        )}
      >
        {groups.map((group, gIdx) => (
          <div key={group.key} className="flex flex-col gap-0.5">
            {!collapsed ? (
              <div className="px-2 pb-1 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
                {shellT(`shell.group.${group.key}`)}
              </div>
            ) : (
              gIdx > 0 && <div className="mx-2 my-1 h-px bg-border-subtle" aria-hidden="true" />
            )}
            {group.items.map((meta) => (
              <NavButton
                key={meta.key}
                meta={meta}
                active={tab === meta.key}
                collapsed={collapsed}
                daemonOnline={daemonOnline}
                workbenchBadge={workbenchBadge}
                onSelect={onSelect}
              />
            ))}
          </div>
        ))}
      </nav>

      {/* Bottom Minimalist Action Dock: daemon pill + theme + settings + collapse */}
      <div
        onKeyDown={onNavKeyDown}
        className={cn(
          'flex shrink-0 flex-col gap-1.5 border-t border-border-subtle/70',
          collapsed ? 'items-center px-1.5 py-2' : 'px-2 py-2',
        )}
      >
        {/* 与工作台一致的「执行器状态 + 数值胶囊」，点击回到状态监控 */}
        <ExecutorMetrics collapsed={collapsed} onOpenExecutor={() => onSelect('status')} />

        {/* Action Row: theme toggle + system settings tab + sidebar collapse toggle */}
        <div
          className={cn(
            'flex w-full items-center gap-1',
            collapsed ? 'flex-col' : 'flex-row justify-between',
          )}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onCycleTheme}
                aria-label={themeAria}
                title={themeAria}
                className={cn(
                  'app-no-drag flex items-center gap-1.5 rounded-md text-ui-xs text-fg-muted hover:bg-menu-hover hover:text-fg-primary transition-colors cursor-pointer',
                  collapsed ? 'size-7 justify-center' : 'h-7 flex-1 px-2',
                )}
              >
                <ThemeIcon className="size-3.5 shrink-0" />
                {!collapsed && <span className="truncate">{themeLabel}</span>}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{themeAria}</TooltipContent>
          </Tooltip>

          <div className={cn('flex items-center gap-0.5', collapsed && 'flex-col gap-1')}>
            {systemNavItems.map((meta) => (
              <NavButton
                key={meta.key}
                meta={meta}
                active={tab === meta.key}
                collapsed={collapsed}
                compact
                daemonOnline={daemonOnline}
                workbenchBadge={workbenchBadge}
                onSelect={onSelect}
              />
            ))}

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-testid="sidebar-toggle"
                  onClick={onToggleSidebar}
                  aria-label={collapsed ? shellT('shell.expandSidebar') : shellT('shell.collapseSidebar')}
                  title={collapsed ? shellT('shell.expandSidebar') : shellT('shell.collapseSidebar')}
                  className="app-no-drag flex size-7 items-center justify-center rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary transition-colors cursor-pointer"
                >
                  {collapsed ? <PanelLeftOpen className="size-3.5" /> : <PanelLeftClose className="size-3.5" />}
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">
                {collapsed ? shellT('shell.expandSidebar') : shellT('shell.collapseSidebar')}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </div>
    </aside>
  );
}
