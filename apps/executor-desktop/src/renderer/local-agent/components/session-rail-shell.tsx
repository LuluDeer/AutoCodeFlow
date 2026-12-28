/**
 * 会话栏外壳部件：加载骨架与窗口按钮区，从 SessionRail.tsx 原样外提。
 * testid / aria / 图标 / 折叠按钮行为全部保持不变。
 */
import React from 'react';
import { Monitor, Moon, PanelLeftClose, PanelLeftOpen, Settings, Sun } from 'lucide-react';
import { cn } from '../../ui';
import type { ShellChromeValue } from '../../components/shell/ShellChromeContext';
import { createCfgTexts, getRendererLocale } from '../../i18n';
import { lt } from '../texts';

const t = createCfgTexts(getRendererLocale());

export function RailLoadingSkeleton({ panelProps, asideClasses }: {
  panelProps: Record<string, unknown>;
  asideClasses: string;
}): React.JSX.Element {
  return (
    <aside {...panelProps} className={asideClasses} style={{ width: 'var(--wb-rail-width, 256px)' }} data-testid="wb-rail" aria-busy="true">
      <div className="p-2.5 space-y-2 animate-pulse" data-testid="wb-loading-rail">
        <div className="h-8 rounded-md bg-subtle/80" />
        <div className="h-7 rounded-md bg-subtle/70" />
        <div className="h-5 w-2/3 rounded-md bg-subtle/50" />
      </div>
    </aside>
  );
}

export function RailChromeFooter({ chrome, collapsed, onToggleCollapse, settingsLabel }: {
  chrome: ShellChromeValue;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  settingsLabel: string;
}): React.JSX.Element {
  const ThemeIcon = chrome.themeMode === 'light' ? Sun : chrome.themeMode === 'dark' ? Moon : Monitor;
  const themeLabel = chrome.themeMode === 'light'
    ? t('cfg.gen.themeLight')
    : chrome.themeMode === 'dark'
      ? t('cfg.gen.themeDark')
      : t('cfg.gen.themeSystem');
  return (
    <div className="flex w-full items-center gap-1">
        <button
          type="button" onClick={chrome.onCycleTheme} aria-label={themeLabel} title={themeLabel}
          className="app-no-drag flex h-7 min-h-[28px] min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
        >
          <ThemeIcon className="size-3.5" />
          <span className="truncate">{themeLabel}</span>
        </button>
        <div className="app-no-drag flex shrink-0 items-center gap-0.5">
          <button
            id="config-tab" type="button" role="tab" aria-selected={chrome.tab === 'config'}
            aria-controls="config-panel" aria-label={settingsLabel} title={settingsLabel}
            onClick={() => chrome.onSelectTab('config')}
            className={cn(
              'flex size-7 min-h-[28px] min-w-[28px] items-center justify-center rounded-md transition-colors cursor-pointer',
              chrome.tab === 'config'
                ? 'bg-card-selected text-fg-primary'
                : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
            )}
          >
            <Settings className="size-3.5" />
          </button>
          {onToggleCollapse ? (
            <button
              type="button" data-testid="sidebar-toggle" onClick={onToggleCollapse}
              aria-label={collapsed ? lt('localWb4.rail.expandSidebar') : lt('localWb4.rail.collapseSidebar')}
              title={collapsed ? lt('localWb4.rail.expandSidebar') : lt('localWb4.rail.collapseSidebar')}
              className="flex size-7 min-h-[28px] min-w-[28px] items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
            >
              {collapsed ? <PanelLeftOpen className="size-3.5" /> : <PanelLeftClose className="size-3.5" />}
            </button>
          ) : null}
        </div>
    </div>
  );
}
