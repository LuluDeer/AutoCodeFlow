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
import { useEmployeeAttentionBadge } from './employee-attention';
import ExecutorMetrics from '../../local-agent/components/ExecutorMetrics';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { shortcutLabel } from '../../shortcuts/platform';
import type { ThemeMode } from '../../theme/theme-mode';
import type { WorkbenchAttentionBadge } from '../../local-agent/useWorkbenchAttention';
import { NAV_ITEMS, SIDEBAR_COLLAPSED_WIDTH, SIDEBAR_WIDTH, type NavItem, type Tab } from './nav';

const shellT = createCfgTexts(resolveRendererLocale(() => navigator.language));

interface NavButtonProps {
  meta: NavItem;
  active: boolean;
  tabIndex: number;
  collapsed: boolean;
  daemonOnline: boolean | null;
  onSelect: (next: Tab) => void;
}

function NavButton({
  meta,
  active,
  tabIndex,
  collapsed,
  daemonOnline,
  onSelect,
}: NavButtonProps) {
  const IconComp = meta.icon;
  const idx = NAV_ITEMS.findIndex((n) => n.key === meta.key);
  const settingsAction = meta.key === 'config';
  const label = settingsAction ? shellT('cfg.page.title') : meta.label;
  const shortcut = shortcutLabel(String(idx + 1));
  const tooltipText = `${label} · ${shortcut}`;

  const buttonEl = (
    <button
      key={meta.key}
      id={meta.id}
      role={settingsAction ? undefined : 'tab'}
      type="button"
      aria-selected={settingsAction ? undefined : active}
      aria-controls={meta.panel}
      aria-label={tooltipText}
      aria-keyshortcuts={`Control+${idx + 1} Meta+${idx + 1}`}
      tabIndex={settingsAction ? undefined : tabIndex}
      title={collapsed ? undefined : tooltipText}
      onClick={() => onSelect(meta.key)}
      className={cn(
        'app-no-drag group relative flex items-center rounded-lg text-sm leading-snug transition-colors duration-120 cursor-pointer select-none',
        collapsed ? 'size-10 mx-auto justify-center px-0' : 'h-10 w-full gap-3 px-3',
        active
          ? 'bg-focus-ring/10 text-fg-primary font-semibold before:absolute before:left-0 before:h-5 before:w-[3px] before:rounded-full before:bg-focus-ring'
          : 'text-fg-secondary font-normal hover:bg-menu-hover hover:text-fg-primary',
      )}
    >
      <IconComp
        className={cn(
          'size-[16px] shrink-0 transition-colors',
          active ? 'text-focus-ring' : 'text-fg-muted group-hover:text-fg-primary',
        )}
      />
      {!collapsed && <span className="truncate flex-1 text-left">{label}</span>}
      {meta.key === 'status' && daemonOnline !== null && !collapsed && (
        <StatusDot tone={daemonOnline ? 'success' : 'neutral'} className="size-1.5 shrink-0" />
      )}
      {!collapsed && meta.shortcutHint && (
        <span
          aria-hidden="true"
          data-shortcut-hint={meta.shortcutHint}
          className={cn(
            'shrink-0 font-mono text-ui-xs tabular-nums transition-opacity',
            'text-fg-primary opacity-0 group-hover:opacity-75 group-focus-visible:opacity-75',
          )}
        >
          {shortcut}
        </span>
      )}
    </button>
  );

  if (collapsed) {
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
  // C1：数字员工待办角标来自主进程推送的共享 store（null = 未知 → 隐藏）。
  const employeeBadge = useEmployeeAttentionBadge();
  const ThemeIcon = themeMode === 'light' ? Sun : themeMode === 'dark' ? Moon : Monitor;
  const themeLabel =
    themeMode === 'light'
      ? shellT('shell.theme.light')
      : themeMode === 'dark'
        ? shellT('shell.theme.dark')
        : shellT('shell.theme.system');
  const themeAria = shellT('shell.themeAria', themeLabel);
  // 当前页签不在执行器侧栏（如 employee / workbench）时，首个侧栏项保留 tabIndex=0，避免键盘 Tab 丢失整个导航列表。
  const firstSidebarKey = groups.flatMap((group) => group.items)[0]?.key ?? null;
  const hasActiveSidebarTab = groups.some((group) => group.items.some((item) => item.key === tab));
  const tabIndexFor = (key: Tab): number => (
    tab === key || (!hasActiveSidebarTab && key === firstSidebarKey) ? 0 : -1
  );
  return (
    <aside
      id="executor-sidebar"
      // 宽度必须与外层 grid 同帧变化，避免收起时导航覆盖主区、拖拽时反向留白。
      className="flex h-full shrink-0 flex-col bg-transparent"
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
            className="size-7 shrink-0 rounded-md object-contain"
          />
          {!collapsed && (
            <div className="flex min-w-0 items-baseline gap-1.5">
              <span className="shrink-0 text-sm font-semibold tracking-tight text-fg-primary">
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
          mode={tab === 'employee' ? 'employee' : 'executor'}
          compact={collapsed}
          workbenchBadge={workbenchBadge}
          employeeBadge={employeeBadge}
          onSelect={(next) => {
            if (next === 'workbench') onSelect('workbench');
            else if (next === 'employee') onSelect('employee');
            else if (tab === 'employee') onSelect('status');
          }}
        />
      </div>

      {/* Navigation Groups */}
      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto py-2.5 [@media(max-height:540px)]:gap-1.5',
          collapsed ? 'px-1.5' : 'px-2',
        )}
      >
        <nav
          role="tablist"
          aria-orientation="vertical"
          aria-label={shellT('shell.tablistAria')}
          onKeyDown={onNavKeyDown}
          className="flex flex-col gap-3.5 [@media(max-height:540px)]:gap-1.5"
        >
          {groups.map((group, gIdx) => (
            <div key={group.key} className="flex flex-col gap-1">
              {!collapsed ? (
                <div className="px-3 pb-1 text-ui-xs font-medium text-fg-muted">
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
                  tabIndex={tabIndexFor(meta.key)}
                  collapsed={collapsed}
                  daemonOnline={daemonOnline}
                  onSelect={onSelect}
                />
              ))}
            </div>
          ))}
        </nav>
        <div className="mt-auto flex flex-col gap-1">
          {systemNavItems.map((meta) => (
            <NavButton
              key={meta.key}
              meta={meta}
              active={tab === meta.key}
              tabIndex={tabIndexFor(meta.key)}
              collapsed={collapsed}
              daemonOnline={daemonOnline}
              onSelect={onSelect}
            />
          ))}
        </div>
      </div>

      {/* Dock: executor metrics + theme + collapse */}
      <div
        className={cn(
          'flex shrink-0 flex-col gap-1.5 border-t border-border-subtle/70',
          collapsed ? 'items-center px-1.5 py-2' : 'px-2 py-2',
        )}
      >
        {/* 已在状态监控时仅展示摘要；其他分区可从这里返回。 */}
        <ExecutorMetrics collapsed={collapsed} onOpenExecutor={tab === 'status' ? undefined : () => onSelect('status')} />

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
                  collapsed ? 'size-9 justify-center' : 'h-9 flex-1 px-2',
                )}
              >
                <ThemeIcon className="size-[15px] shrink-0" />
                {!collapsed && <span className="truncate">{themeLabel}</span>}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{themeAria}</TooltipContent>
          </Tooltip>

          <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-testid="sidebar-toggle"
                  onClick={onToggleSidebar}
                  aria-expanded={!collapsed}
                  aria-controls="executor-sidebar"
                  aria-label={collapsed ? shellT('shell.expandSidebar') : shellT('shell.collapseSidebar')}
                  title={collapsed ? shellT('shell.expandSidebar') : shellT('shell.collapseSidebar')}
                  className="app-no-drag flex size-9 items-center justify-center rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary transition-colors cursor-pointer"
                >
                  {collapsed ? <PanelLeftOpen className="size-[15px]" /> : <PanelLeftClose className="size-[15px]" />}
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">
                {collapsed ? shellT('shell.expandSidebar') : shellT('shell.collapseSidebar')}
              </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </aside>
  );
}
