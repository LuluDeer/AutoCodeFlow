import React from 'react';
import { Kbd, cn } from '../../ui';
import { tCC } from './texts';
import type { PaletteEntry } from './types';

interface PaletteRowProps {
  entry: PaletteEntry;
  selected: boolean;
  onHover: () => void;
}

export function PaletteRow({ entry, selected, onHover }: PaletteRowProps): React.JSX.Element {
  const Icon = entry.icon;
  return (
    <button
      type="button"
      data-testid={`cc-entry-${entry.id}`}
      onMouseEnter={onHover}
      onClick={entry.onSelect}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-ui-sm transition-colors cursor-pointer',
        selected
          ? 'bg-accent-soft text-fg-primary'
          : 'text-fg-secondary hover:bg-subtle/60 hover:text-fg-primary',
      )}
    >
      <Icon className={cn(
        'size-4 shrink-0',
        selected ? 'text-accent' : 'text-fg-muted',
      )} />
      <span className="min-w-0 flex-1 truncate">{entry.label}</span>
      {entry.detail && (
        <span className="min-w-0 max-w-[45%] truncate text-ui-xs text-fg-subtle" title={entry.detail}>
          {entry.detail}
        </span>
      )}
      {entry.active && <span className="shrink-0 text-ui-xs text-fg-subtle">{tCC('palette.current')}</span>}
      {entry.shortcut && <Kbd className="text-ui-xs">{entry.shortcut}</Kbd>}
    </button>
  );
}

interface PaletteGroupProps {
  title: string;
  items: readonly PaletteEntry[];
  selectedId?: string;
  onHover: (id: string) => void;
}

export function PaletteGroup({ title, items, selectedId, onHover }: PaletteGroupProps): React.JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <div className="py-1.5">
      <div className="px-3 pb-2 text-ui-xs font-medium uppercase tracking-[0.06em] text-fg-subtle">
        {title}
      </div>
      {items.map((entry) => (
        <PaletteRow
          key={entry.id}
          entry={entry}
          selected={entry.id === selectedId}
          onHover={() => onHover(entry.id)}
        />
      ))}
    </div>
  );
}

export function EmptyState({ query, onClear }: { query: string; onClear: () => void }): React.JSX.Element {
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center">
      <span className="text-ui-sm font-medium text-fg-primary">{tCC('palette.emptyTitle')}</span>
      <span className="text-ui-xs text-fg-muted">{tCC('palette.emptyHint', query)}</span>
      {query ? (
        <button
          type="button"
          onClick={onClear}
          className="mt-1 rounded-lg border border-border-subtle bg-subtle px-2.5 py-1 text-ui-xs font-medium text-accent transition-colors hover:bg-subtle/80 cursor-pointer"
        >
          {tCC('palette.clearSearch')}
        </button>
      ) : null}
    </div>
  );
}
