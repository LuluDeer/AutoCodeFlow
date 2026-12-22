import React, { createContext, useContext } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { Button, cn } from '../../ui';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import type { ThemeMode } from '../../theme/theme-mode';
import type { WorkbenchAttentionBadge } from '../../local-agent/useWorkbenchAttention';
import type { Tab } from './nav';

const shellT = createCfgTexts(resolveRendererLocale(() => navigator.language));

export interface ShellChromeValue {
  tab: Tab;
  onSelectTab: (next: Tab) => void;
  daemonOnline: boolean | null;
  workbenchBadge: WorkbenchAttentionBadge;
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
  if (!chrome) return null;

  const { maximized, showCloseTip, onMinimize, onToggleMaximize, onRequestClose, onConfirmClose } =
    chrome;

  return (
    <div className={cn('relative flex items-center justify-end gap-0.5', className)}>
      <button
        type="button"
        onClick={onMinimize}
        title={shellT('shell.winMinTitle')}
        aria-label={shellT('shell.winMinAria')}
        className="app-no-drag flex h-7 w-8 items-center justify-center rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary transition-colors cursor-pointer"
      >
        <Minus className="size-3.5" />
      </button>
      <button
        type="button"
        onClick={onToggleMaximize}
        title={maximized ? shellT('shell.winRestoreTitle') : shellT('shell.winMaxTitle')}
        aria-label={maximized ? shellT('shell.winRestoreAria') : shellT('shell.winMaxAria')}
        className="app-no-drag flex h-7 w-8 items-center justify-center rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary transition-colors cursor-pointer"
      >
        {maximized ? <Copy className="size-3" /> : <Square className="size-3" />}
      </button>
      <button
        type="button"
        onClick={onRequestClose}
        title={shellT('shell.winCloseTitle')}
        aria-label={shellT('shell.winCloseAria')}
        className="app-no-drag flex h-7 w-8 items-center justify-center rounded-md text-fg-muted hover:bg-danger hover:text-on-danger transition-colors cursor-pointer"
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
