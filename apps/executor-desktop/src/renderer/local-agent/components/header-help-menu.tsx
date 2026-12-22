/**
 * 工作台顶栏「帮助与快捷键」入口（会话态与落地页共用，矩阵 C6）。
 *
 * 可配置项实时读 loadShortcutBindings()：设置页改键派发 SHORTCUT_CHANGED_EVENT、
 * 跨窗口写盘派发 storage，每次打开还会再读一次；平台修饰键走 primaryModifier()。
 * 只列当前实现真实存在的快捷键；没有可用的文档/反馈 URL 时不渲染假入口。
 * 交互契约：aria-expanded、Esc/外点关闭、Esc 焦点归还触发钮、菜单内方向键移动。
 */
import React, { useEffect, useRef, useState } from 'react';
import { HelpCircle } from 'lucide-react';
import { IconButton, Kbd, cn } from '../../ui';
import { primaryModifier } from '../../shortcuts/platform';
import {
  loadShortcutBindings,
  SHORTCUT_CHANGED_EVENT,
  type GlobalShortcutAction,
  type ShortcutBindings,
} from '../../shortcuts/shortcut-preferences';
import { headerHelpT, type HeaderHelpTextKey } from '../header-help-texts';

interface HelpShortcut {
  id: string;
  label: string;
  keys: readonly string[];
}

interface BoundShortcut {
  action: GlobalShortcutAction;
  id: string;
  labelKey: HeaderHelpTextKey;
}

/** 设置页可改的 12 个全局动作 → 帮助面板行（顺序：命令中心、tab 1–7、其余）。 */
const BOUND_SHORTCUTS: readonly BoundShortcut[] = [
  { action: 'command-palette', id: 'palette', labelKey: 'headerHelp.shortcut.palette' },
  { action: 'tab-1', id: 'tab-1', labelKey: 'headerHelp.shortcut.tab1' },
  { action: 'tab-2', id: 'tab-2', labelKey: 'headerHelp.shortcut.tab2' },
  { action: 'tab-3', id: 'tab-3', labelKey: 'headerHelp.shortcut.tab3' },
  { action: 'tab-4', id: 'tab-4', labelKey: 'headerHelp.shortcut.tab4' },
  { action: 'tab-5', id: 'tab-5', labelKey: 'headerHelp.shortcut.tab5' },
  { action: 'tab-6', id: 'tab-6', labelKey: 'headerHelp.shortcut.tab6' },
  { action: 'tab-7', id: 'tab-7', labelKey: 'headerHelp.shortcut.tab7' },
  { action: 'toggle-sidebar', id: 'sidebar', labelKey: 'headerHelp.shortcut.sidebar' },
  { action: 'toggle-terminal', id: 'terminal', labelKey: 'headerHelp.shortcut.terminal' },
  { action: 'open-settings', id: 'settings', labelKey: 'headerHelp.shortcut.settings' },
  { action: 'new-session', id: 'new-session', labelKey: 'headerHelp.shortcut.newSession' },
];

function displayBindingKey(binding: string): string {
  const clean = String(binding ?? '').trim();
  return /^[a-z]$/i.test(clean) ? clean.toUpperCase() : clean;
}

function helpShortcuts(bindings: ShortcutBindings): HelpShortcut[] {
  const mod = primaryModifier();
  const bound = (action: GlobalShortcutAction): readonly string[] => [
    mod,
    displayBindingKey(bindings[action]),
  ];
  return [
    ...BOUND_SHORTCUTS.map(({ action, id, labelKey }) => ({
      id,
      label: headerHelpT(labelKey),
      keys: bound(action),
    })),
    // Ctrl+` 由 LocalWorkbench 的 window keydown 接管，只认 ctrlKey（不认 metaKey）。
    { id: 'bottom-terminal', label: headerHelpT('headerHelp.shortcut.bottomTerminal'), keys: ['Ctrl', '`'] },
    // 对话 / 终端 / 差异查找：各自容器内 Ctrl 或 ⌘ + F（不接受 Alt）。
    { id: 'conversation-find', label: headerHelpT('headerHelp.shortcut.conversationFind'), keys: [mod, 'F'] },
    { id: 'terminal-find', label: headerHelpT('headerHelp.shortcut.terminalFind'), keys: [mod, 'F'] },
    { id: 'diff-find', label: headerHelpT('headerHelp.shortcut.diffFind'), keys: [mod, 'F'] },
    // 审批卡 Y/N 只在审批卡聚焦时生效（按 Y 允许，按 N 进入拒绝确认）。
    { id: 'approval', label: headerHelpT('headerHelp.shortcut.approval'), keys: ['Y / N'] },
  ];
}

function renderShortcutKeys(keys: readonly string[]): React.JSX.Element {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {keys.map((key, index) => (
        <React.Fragment key={`${key}-${index}`}>
          {index > 0 ? <span className="text-ui-xs text-fg-subtle" aria-hidden="true">+</span> : null}
          <Kbd>{key}</Kbd>
        </React.Fragment>
      ))}
    </span>
  );
}

/** 菜单内全部项：disabled 的静态快捷键行也留在 roving 里（WAI-ARIA menu 模式允许聚焦禁用项）。 */
const MENU_ITEM_SELECTOR = '[role="menuitem"]';
/** 初始焦点优先交给可操作项；全部都是静态行时回退到菜单容器。 */
const ENABLED_MENU_ITEM_SELECTOR = '[role="menuitem"]:not([aria-disabled="true"])';

function menuItems(menu: HTMLElement | null): HTMLElement[] {
  return Array.from(menu?.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR) ?? []);
}

function enabledMenuItems(menu: HTMLElement | null): HTMLElement[] {
  return Array.from(menu?.querySelectorAll<HTMLElement>(ENABLED_MENU_ITEM_SELECTOR) ?? []);
}

/** 顶栏同一时刻只留一个浮层：键盘打开帮助时，先把已打开的「更多」菜单关掉。 */
function closeOpenHeaderMoreMenu(): void {
  if (typeof document === 'undefined') return;
  if (!document.querySelector('[data-testid="wb-header-more-menu"]')) return;
  document.querySelector<HTMLElement>('[data-testid="wb-header-more"]')?.click();
}

export interface WorkbenchHeaderHelpMenuButtonProps {
  /** 现有命令中心能力；缺省时只展示快捷键清单，不渲染动作项。 */
  onOpenPalette?: () => void;
}

export function WorkbenchHeaderHelpMenuButton({
  onOpenPalette,
}: WorkbenchHeaderHelpMenuButtonProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [bindings, setBindings] = useState<ShortcutBindings>(() => loadShortcutBindings());
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // 设置页改键 / 跨窗口写盘后立即同步，面板打开时无需重新挂载。
  useEffect(() => {
    const sync = (): void => setBindings(loadShortcutBindings());
    sync();
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    window.addEventListener(SHORTCUT_CHANGED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(SHORTCUT_CHANGED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  // 每次打开重新读盘：即使事件丢失，也显示当前真实绑定。
  useEffect(() => {
    if (!open) return;
    setBindings(loadShortcutBindings());
  }, [open]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;

    // 打开后把焦点交给第一个可操作菜单项；没有动作项时落在菜单容器上。
    const firstItem = enabledMenuItems(menuRef.current)[0];
    (firstItem ?? menuRef.current)?.focus();

    const onPointerDown = (event: PointerEvent): void => {
      if (typeof Node !== 'undefined' && event.target instanceof Node && rootRef.current?.contains(event.target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  function closeAndFocus(): void {
    setOpen(false);
    buttonRef.current?.focus();
  }

  function handleMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocus();
      return;
    }
    // Tab 不困在菜单里：关闭浮层，让浏览器把焦点交给下一个可聚焦元素。
    if (event.key === 'Tab') {
      setOpen(false);
      return;
    }

    const items = menuItems(menuRef.current);
    if (items.length === 0) return;
    const active = typeof document === 'undefined' ? null : document.activeElement;
    const index = items.indexOf(active as HTMLElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    if (next < 0) return;
    event.preventDefault();
    items[next]?.focus();
  }

  const label = headerHelpT('headerHelp.button.aria');
  const shortcuts = helpShortcuts(bindings);
  const paletteKeys = shortcuts.find((item) => item.id === 'palette')?.keys ?? [];
  return (
    <div ref={rootRef} className="app-no-drag relative">
      <IconButton
        ref={buttonRef}
        type="button"
        variant="ghost"
        size="sm"
        className={cn(
          'size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
          open && 'bg-card-selected text-fg-primary',
        )}
        data-testid="wb-header-help"
        aria-label={label}
        label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? 'wb-header-help-menu' : undefined}
        onClick={() => {
          if (!open) closeOpenHeaderMoreMenu();
          setOpen((prev) => !prev);
        }}
      >
        <HelpCircle className="size-3.5" />
      </IconButton>

      {open ? (
        <div
          ref={menuRef}
          id="wb-header-help-menu"
          role="menu"
          aria-label={headerHelpT('headerHelp.menu.aria')}
          data-testid="wb-header-help-menu"
          tabIndex={-1}
          className="app-no-drag absolute right-0 top-full z-40 mt-1 max-h-[min(70vh,32rem)] w-80 overflow-y-auto overscroll-contain rounded-xl border border-border-default bg-popover p-1 shadow-lg"
          onKeyDown={handleMenuKeyDown}
        >
          <div className="px-2 py-1 text-ui-xs font-semibold text-fg-subtle" role="presentation">
            {headerHelpT('headerHelp.section.shortcuts')}
          </div>

          {shortcuts.map((item) => (
            <div
              key={item.id}
              role="menuitem"
              aria-disabled="true"
              tabIndex={-1}
              data-testid={`wb-header-help-shortcut-${item.id}`}
              className="flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-ui-sm text-fg-secondary focus-visible:bg-menu-hover focus-visible:text-fg-primary focus-visible:outline-none"
            >
              <span className="min-w-0 truncate">{item.label}</span>
              {renderShortcutKeys(item.keys)}
            </div>
          ))}

          {onOpenPalette ? (
            <>
              <div className="my-1 h-px bg-border-subtle" role="separator" />
              <button
                type="button"
                role="menuitem"
                data-testid="wb-header-help-open-palette"
                className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-ui-sm text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                onClick={() => {
                  closeAndFocus();
                  onOpenPalette();
                }}
              >
                <span className="min-w-0 truncate">{headerHelpT('headerHelp.action.openPalette')}</span>
                {renderShortcutKeys(paletteKeys)}
              </button>
            </>
          ) : null}

          <p
            data-testid="wb-header-help-note"
            className="px-2 pb-1 pt-2 text-ui-xs leading-relaxed text-fg-subtle"
          >
            {headerHelpT('headerHelp.note.customize')}
          </p>
        </div>
      ) : null}
    </div>
  );
}

export default WorkbenchHeaderHelpMenuButton;
