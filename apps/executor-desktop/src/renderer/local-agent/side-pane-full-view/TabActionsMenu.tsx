/**
 * Inspector tab 的右键 / 菜单动作：关闭其他、关闭全部、重开最近关闭。
 * 只负责呈现与派发，状态迁移在 state/workbenchSidePane.ts。
 */
import React from 'react';
import { tSidePane } from './texts';

export interface TabActionItem {
  id: string;
  label: string;
  disabled?: boolean;
  onSelect: () => void;
}

export interface TabActionsMenuProps {
  open: boolean;
  items: readonly TabActionItem[];
  onClose: () => void;
}

export default function TabActionsMenu({ open, items, onClose }: TabActionsMenuProps): React.JSX.Element | null {
  if (!open) return null;
  return (
    <div
      role="menu"
      aria-label={tSidePane('tab.menu')}
      data-testid="wb-inspector-tab-menu"
      className="absolute right-2 top-10 z-50 min-w-44 rounded-lg border border-border-subtle bg-menu p-1 text-ui-xs text-fg-primary shadow-lg"
      onKeyDown={(event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          data-testid={`wb-inspector-tab-menu-${item.id}`}
          className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-ui-xs text-fg-secondary transition-colors cursor-pointer hover:bg-menu-hover/70 hover:text-fg-primary disabled:cursor-not-allowed disabled:text-fg-subtle"
          onClick={() => {
            item.onSelect();
            onClose();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
