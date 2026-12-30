import React, { createContext, useContext, useEffect, useState } from 'react';
import { Copy, LayoutGrid, Minus, Square, X } from 'lucide-react';
import { Button, cn } from '../../ui';
import { createCfgTexts, getRendererLocale, resolveRendererLocale } from '../../i18n';
import type { ThemeMode } from '../../theme/theme-mode';
import {
  DESKTOP_WORKSTATION_TOOLKIT_STATE_EVENT,
  requestToggleWorkstationToolkit,
  type WorkstationToolkitStateDetail,
} from './desktop-workstation-events';
import type { Tab } from './nav';

const shellT = createCfgTexts(resolveRendererLocale(() => navigator.language));

export interface ShellChromeValue {
  tab: Tab;
  onSelectTab: (next: Tab) => void;
  settingsReturn?: { tab: Exclude<Tab, 'config'>; onReturn: () => void };
  daemonOnline: boolean | null;
  themeMode: ThemeMode;
  onCycleTheme: () => void;
  onOpenPalette: () => void;
  maximized: boolean;
  showCloseTip: boolean;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onRequestClose: () => void;
  onConfirmClose: () => void;
  onTitlebarDoubleClick: (e: React.MouseEvent) => void;
}

const ShellChromeContext = createContext<ShellChromeValue | null>(null);

export interface ShellChromeProviderProps {
  value: ShellChromeValue;
  children: React.ReactNode;
}

export const ShellChromeProvider: React.FC<ShellChromeProviderProps> = ({ value, children }) => (
  <ShellChromeContext.Provider value={value}>{children}</ShellChromeContext.Provider>
);

export function useShellChrome(): ShellChromeValue | null {
  return useContext(ShellChromeContext);
}

export interface ShellWindowButtonsProps {
  className?: string;
}

export function ShellWindowButtons({ className }: ShellWindowButtonsProps) {
  const chrome = useShellChrome();
  const [toolkitState, setToolkitState] = useState<WorkstationToolkitStateDetail>({
    open: false,
    hasAlert: false,
    alertCount: 0,
    alertKind: null,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onState = (event: Event): void => {
      const detail = (event as CustomEvent<WorkstationToolkitStateDetail | undefined>).detail;
      if (!detail || typeof detail.open !== 'boolean') return;
      setToolkitState({
        open: detail.open,
        hasAlert: Boolean(detail.hasAlert),
        alertCount: typeof detail.alertCount === 'number' ? detail.alertCount : 0,
        alertKind: detail.alertKind ?? null,
      });
    };
    window.addEventListener(DESKTOP_WORKSTATION_TOOLKIT_STATE_EVENT, onState);
    return () => window.removeEventListener(DESKTOP_WORKSTATION_TOOLKIT_STATE_EVENT, onState);
  }, []);

  if (!chrome) return null;

  const { maximized, showCloseTip, onMinimize, onToggleMaximize, onRequestClose, onConfirmClose } =
    chrome;
  const isEn = getRendererLocale() === 'en';
  const alertCount = toolkitState.alertCount ?? 0;
  const toolkitBaseLabel = isEn ? 'Workstation tools' : '工作站工具箱';
  const toolkitLabel = alertCount > 0
    ? (isEn ? `${toolkitBaseLabel} (${alertCount} ${alertCount === 1 ? 'alert' : 'alerts'})` : `${toolkitBaseLabel}（${alertCount} 条待关注提醒）`)
    : toolkitBaseLabel;

  return (
    <div className={cn('relative flex shrink-0 items-center justify-end gap-1', className)}>
      <button
        type="button"
        data-testid="desktop-workstation-trigger"
        data-alert-count={alertCount}
        onClick={() => requestToggleWorkstationToolkit()}
        title={toolkitLabel}
        aria-label={toolkitLabel}
        aria-haspopup="dialog"
        aria-expanded={toolkitState.open}
        aria-controls={toolkitState.open ? 'desktop-workstation-popover' : undefined}
        className={cn(
          'app-no-drag relative flex size-8 items-center justify-center rounded-md transition-colors cursor-pointer',
          toolkitState.open
            ? 'bg-card-selected text-fg-primary'
            : toolkitState.alertKind === 'error'
              ? 'bg-warning-soft/70 text-warning hover:bg-warning-soft'
              : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
        )}
      >
        <LayoutGrid className="size-[14px]" aria-hidden="true" />
        {toolkitState.hasAlert ? (
          <span
            aria-hidden="true"
            className={cn(
              'absolute right-1 top-1 size-1.5 rounded-full',
              toolkitState.alertKind === 'error' ? 'bg-danger' : 'bg-warning',
            )}
          />
        ) : null}
      </button>
      <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border-subtle/80" aria-hidden="true" />
      <button
        type="button"
        onClick={onMinimize}
        title={shellT('shell.winMinTitle')}
        aria-label={shellT('shell.winMinAria')}
        className="app-no-drag flex size-8 items-center justify-center rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary transition-colors cursor-pointer"
      >
        <Minus className="size-3.5" />
      </button>
      <button
        type="button"
        onClick={onToggleMaximize}
        title={maximized ? shellT('shell.winRestoreTitle') : shellT('shell.winMaxTitle')}
        aria-label={maximized ? shellT('shell.winRestoreAria') : shellT('shell.winMaxAria')}
        className="app-no-drag flex size-8 items-center justify-center rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary transition-colors cursor-pointer"
      >
        {maximized ? <Copy className="size-3" /> : <Square className="size-3" />}
      </button>
      <button
        type="button"
        onClick={onRequestClose}
        title={shellT('shell.winCloseTitle')}
        aria-label={shellT('shell.winCloseAria')}
        className="app-no-drag flex size-8 items-center justify-center rounded-md text-fg-muted hover:bg-danger hover:text-on-danger transition-colors cursor-pointer"
      >
        <X className="size-3.5" />
      </button>

      {showCloseTip && (
        <div
          role="status"
          aria-live="polite"
          className="app-no-drag close-tip absolute right-0 top-full mt-2 z-50 w-72 rounded-xl border border-border-default bg-popover p-3.5 shadow-[var(--shadow-lg)]"
        >
          <p className="text-ui-caption font-medium text-fg-primary">
            {shellT('shell.closeTipLine1')}
          </p>
          <p className="mt-1 text-ui-xs text-fg-muted">{shellT('shell.closeTipLine2')}</p>
          <div className="mt-3 flex justify-end">
            <Button variant="primary" size="sm" onClick={onConfirmClose}>
              {shellT('shell.closeTipGotIt')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
