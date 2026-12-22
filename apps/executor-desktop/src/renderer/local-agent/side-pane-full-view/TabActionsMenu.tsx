/**
 * Inspector tab 的右键 / 菜单动作：关闭其他、关闭全部、重开最近关闭。
 * 只负责呈现与派发，状态迁移在 state/workbenchSidePane.ts。
 *
 * 键盘契约：打开后聚焦首个可用 menuitem；↑/↓ 循环、Home/End 跳转；
 * Esc/Tab 只关菜单并回焦菜单触发按钮；document pointerdown 点外关闭。
 */
import React from 'react';
import { tSidePane } from './texts';

export interface TabActionItem {
  id: string;
  label: string;
  disabled?: boolean;
  /** 禁用原因：同时写入 title 与 aria-description，供指针与屏幕阅读器读取。 */
  disabledReason?: string;
  onSelect: () => void;
}

export interface TabActionsMenuProps {
  open: boolean;
  items: readonly TabActionItem[];
  onClose: () => void;
}

const ENABLED_ITEM_SELECTOR = '[role="menuitem"]:not([disabled])';
const MENU_TRIGGER_SELECTOR = '[data-testid="wb-inspector-tab-menu-trigger"]';
const INSPECTOR_PANEL_SELECTOR = '[data-testid="wb-inspector"]';

function activeElementOf(ownerDocument: Document | null | undefined): Element | null {
  if (ownerDocument && 'activeElement' in ownerDocument) return ownerDocument.activeElement;
  return typeof document !== 'undefined' ? document.activeElement : null;
}

/** 把焦点还给菜单触发按钮（先在本 Inspector 面板内找，兼容同页多面板）。 */
function focusMenuTrigger(from: HTMLElement | null | undefined): void {
  if (!from) return;
  const scope = from.closest?.(INSPECTOR_PANEL_SELECTOR) ?? null;
  const trigger = scope?.querySelector<HTMLElement>(MENU_TRIGGER_SELECTOR)
    ?? (typeof document !== 'undefined' ? document.querySelector<HTMLElement>(MENU_TRIGGER_SELECTOR) : null);
  trigger?.focus();
}

export default function TabActionsMenu({ open, items, onClose }: TabActionsMenuProps): React.JSX.Element | null {
  if (!open) return null;
  const firstEnabledIndex = items.findIndex((item) => !item.disabled);

  const closeAndRestoreFocus = (from: HTMLElement | null | undefined): void => {
    onClose();
    focusMenuTrigger(from);
  };

  return (
    <div
      role="menu"
      aria-label={tSidePane('tab.menu')}
      aria-orientation="vertical"
      tabIndex={-1}
      data-testid="wb-inspector-tab-menu"
      className="app-no-drag absolute right-2 top-10 z-50 min-w-44 rounded-lg border border-border-subtle bg-menu p-1 text-ui-xs text-fg-primary shadow-lg focus:outline-none"
      ref={(node) => {
        if (!node) return undefined;
        const ownerDocument = node.ownerDocument;
        // 点外关闭：document 捕获阶段 pointerdown（不依赖额外遮罩 DOM）。
        const onPointerDown = (event: PointerEvent): void => {
          const target = event.target as Node | null;
          if (target && node.contains(target)) return;
          // 触发按钮自身的 toggle 由 onClick 负责；这里先关会让它再开一次。
          if (target && (target as Element).closest?.(MENU_TRIGGER_SELECTOR)) return;
          onClose();
        };
        ownerDocument.addEventListener('pointerdown', onPointerDown, true);
        // 没有可用项时把焦点留在菜单本身，Esc 仍可关闭并回焦 trigger。
        if (!node.querySelector(ENABLED_ITEM_SELECTOR)) {
          const active = activeElementOf(ownerDocument);
          if (!active || !node.contains(active)) node.focus();
        }
        return () => {
          ownerDocument.removeEventListener('pointerdown', onPointerDown, true);
        };
      }}
      onKeyDown={(event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          event.stopPropagation();
          closeAndRestoreFocus(event.currentTarget);
          return;
        }
        const menu = event.currentTarget;
        const enabled = Array.from(menu.querySelectorAll<HTMLElement>(ENABLED_ITEM_SELECTOR));
        if (enabled.length === 0) return;
        const active = activeElementOf(menu.ownerDocument);
        const current = active ? enabled.indexOf(active as HTMLElement) : -1;
        let next = -1;
        if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % enabled.length;
        else if (event.key === 'ArrowUp') next = current < 0 ? enabled.length - 1 : (current - 1 + enabled.length) % enabled.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = enabled.length - 1;
        if (next < 0) return;
        event.preventDefault();
        event.stopPropagation();
        enabled[next]?.focus();
      }}
    >
      {items.map((item, index) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          aria-disabled={item.disabled ? true : undefined}
          aria-description={item.disabled ? item.disabledReason : undefined}
          title={item.disabled ? item.disabledReason : undefined}
          data-testid={`wb-inspector-tab-menu-${item.id}`}
          className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-ui-xs text-fg-secondary transition-colors cursor-pointer hover:bg-menu-hover/70 hover:text-fg-primary disabled:cursor-not-allowed disabled:text-fg-subtle"
          ref={index === firstEnabledIndex ? (node) => {
            if (!node) return;
            const active = activeElementOf(node.ownerDocument);
            const menu = node.closest?.('[role="menu"]');
            // 重渲染时焦点已在菜单内（方向键移动过）就不要抢回第一项。
            if (active && active !== node && menu?.contains(active)) return;
            node.focus();
          } : undefined}
          onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
            item.onSelect();
            closeAndRestoreFocus(event.currentTarget);
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
