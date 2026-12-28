import React from 'react';
import { Search } from 'lucide-react';
import { Kbd } from '../../ui';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { shortcutLabel } from '../../shortcuts/platform';
import { loadShortcutBindings, SHORTCUT_CHANGED_EVENT } from '../../shortcuts/shortcut-preferences';
import { ShellWindowButtons, useShellChrome } from './ShellChromeContext';

const shellT = createCfgTexts(resolveRendererLocale(() => navigator.language));

function readPaletteShortcutLabel(): string {
  const binding = loadShortcutBindings()['command-palette'] || 'k';
  const key = /^[a-z]$/i.test(binding) ? binding.toUpperCase() : binding;
  return shortcutLabel(key);
}

export interface ShellTitleBarProps {
  /** 兼容旧调用：路由名只作地标 aria-label，不在标题栏重复显示（页内 h1 是唯一可见标题）。 */
  activeLabel?: string;
  /** 兼容旧调用：daemon 状态唯一入口是侧栏底部 ExecutorMetrics。 */
  daemonOnline?: boolean | null;
  /** 兼容旧调用：工作台待看数不属于执行器页。 */
  workbenchPendingCount?: number;
  onOpenPalette?: () => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
}

export function ShellTitleBar({
  activeLabel,
  onOpenPalette,
  onDoubleClick,
}: ShellTitleBarProps) {
  const chrome = useShellChrome();
  const handleOpenPalette = onOpenPalette ?? chrome?.onOpenPalette;
  const handleDoubleClick = onDoubleClick ?? chrome?.onTitlebarDoubleClick;
  const [paletteShortcut, setPaletteShortcut] = React.useState<string>(readPaletteShortcutLabel);

  React.useEffect(() => {
    const sync = (): void => setPaletteShortcut(readPaletteShortcutLabel());
    window.addEventListener(SHORTCUT_CHANGED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(SHORTCUT_CHANGED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return (
    <header
      aria-label={activeLabel}
      className="app-drag @container relative grid h-11 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(max-content,1fr)] items-center gap-2 border-b border-border-subtle/80 bg-panel px-3.5"
      onDoubleClick={handleDoubleClick}
    >
      {/* 左列留空：路由名只放在 header 的 aria-label（屏幕阅读器语义），可见标题交给页内唯一 h1。 */}
      <div className="flex min-w-0 items-center gap-2" aria-hidden="true" />

      {/* Center: Command Center Trigger Capsule */}
      <div className="app-no-drag flex items-center justify-center">
        <button
          type="button"
          onClick={handleOpenPalette}
          title={`${shellT('shell.quickJumpAria')} · ${paletteShortcut}`}
          aria-label={shellT('shell.quickJumpAria')}
          className="inline-flex h-8 w-9 items-center justify-center gap-3 rounded-lg border border-border-subtle bg-subtle/60 px-2.5 text-ui-caption text-fg-muted transition-colors hover:border-border-default hover:bg-subtle hover:text-fg-primary cursor-pointer @min-[310px]:w-[min(240px,100cqw-156px)] @min-[310px]:justify-between"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <Search className="size-[14px] shrink-0 text-fg-subtle" aria-hidden="true" />
            <span className="hidden truncate @min-[310px]:inline">{shellT('shell.quickJump')}</span>
          </span>
          <Kbd className="hidden h-[18px] min-w-0 px-1.5 text-ui-xs @min-[310px]:inline-flex">{paletteShortcut}</Kbd>
        </button>
      </div>

      {/* Right: Unified Window Controls */}
      <ShellWindowButtons />
    </header>
  );
}
