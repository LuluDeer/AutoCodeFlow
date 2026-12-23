import React from 'react';
import { Slash, X } from 'lucide-react';
import { cn } from '../../ui';
import {
  filterSlashCommands,
  slashCommandsFrom,
  tComposer,
  type SlashCatalogItem,
  type SlashCommandItem,
} from '../composer';

export type { SlashCatalogItem, SlashCommandItem } from '../composer';
export { filterSlashCommands, slashCommandsFrom } from '../composer';

/** 兼容旧调用方：仍可传完整 SlashCommandItem 数组。 */
export const DEFAULT_SLASH_COMMANDS = slashCommandsFrom();

export interface ComposerSlashPopoverProps {
  open: boolean;
  query: string;
  activeIndex: number;
  onSelect: (cmd: SlashCommandItem) => void;
  onHoverIndex: (idx: number) => void;
  onClose: () => void;
  commands?: readonly SlashCommandItem[];
  catalog?: readonly SlashCatalogItem[];
}

export function ComposerSlashPopover({
  open,
  query,
  activeIndex,
  onSelect,
  onHoverIndex,
  onClose,
  commands,
  catalog,
}: ComposerSlashPopoverProps): React.JSX.Element | null {
  if (!open) return null;

  const source = commands ?? slashCommandsFrom(catalog);
  const items = filterSlashCommands(query, source);
  const clampedIndex = items.length > 0 ? Math.max(0, Math.min(activeIndex, items.length - 1)) : -1;

  return (
    <div
      className="wb-slash-popover acf-fade-up absolute bottom-full left-0 z-40 mb-2 w-80 max-w-[min(360px,calc(100vw-3rem))] rounded-xl border border-border-default bg-popover p-1.5 shadow-[var(--shadow-lg)]"
      data-testid="wb-slash-popover"
      role="listbox"
      aria-label={tComposer('composer.slash.title')}
    >
      <div className="flex items-center justify-between gap-2 px-2 pb-1.5 pt-0.5 border-b border-border-subtle mb-1">
        <div className="flex items-center gap-1.5 text-ui-xs font-medium text-fg-muted">
          <Slash className="size-3 text-fg-subtle" aria-hidden="true" />
          <span>{tComposer('composer.slash.title')}</span>
        </div>
        <button
          type="button"
          className="inline-flex size-5 items-center justify-center rounded-sm text-fg-subtle transition-colors duration-fast hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
          aria-label={tComposer('composer.slash.close')}
          title={tComposer('composer.slash.closeHint')}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClose}
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      </div>

      {items.length === 0 ? (
        <div className="px-2.5 py-2.5 text-ui-xs text-fg-muted">
          {tComposer('composer.slash.empty')}
        </div>
      ) : (
        <div className="max-h-56 overflow-y-auto space-y-0.5">
          {items.map((item, idx) => {
            const isActive = idx === clampedIndex;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isActive}
                data-command={item.command}
                className={cn(
                  'flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-left transition-colors duration-fast cursor-pointer',
                  isActive
                    ? 'bg-menu-hover text-fg-primary'
                    : 'text-fg-secondary hover:bg-menu-hover hover:text-fg-primary',
                )}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => onHoverIndex(idx)}
                onClick={() => onSelect(item)}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="font-mono text-ui-sm font-medium text-fg-primary">{item.command}</span>
                  <span className="text-ui-xs text-fg-muted">{item.label}</span>
                </span>
                {item.description ? (
                  <span className="text-ui-xs text-fg-muted">{item.description}</span>
                ) : null}
                {item.hint ? (
                  <span className="truncate text-ui-xs text-fg-subtle">{item.hint}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-1 flex items-center justify-between border-t border-border-subtle px-2 pt-1 text-ui-xs text-fg-subtle">
        <span>{tComposer('composer.slash.hintNav')}</span>
        <span>{tComposer('composer.slash.hintClose')}</span>
      </div>
    </div>
  );
}

export default ComposerSlashPopover;
