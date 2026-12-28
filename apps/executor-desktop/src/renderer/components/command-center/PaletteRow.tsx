import React from 'react';
import { Kbd, cn } from '../../ui';
import { highlightSegments } from './data';
import { tCC } from './texts';
import type { PaletteEntry } from './types';

interface PaletteRowProps {
  entry: PaletteEntry;
  selected: boolean;
  onHover: () => void;
}

function paletteOptionId(id: string): string {
  return `cc-opt-${id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

export function PaletteRow({ entry, selected, onHover }: PaletteRowProps): React.JSX.Element {
  const Icon = entry.icon;
  return (
    <button
      id={paletteOptionId(entry.id)}
      type="button"
      role="option"
      aria-selected={selected}
      data-selected={selected ? 'true' : undefined}
      data-testid={`cc-entry-${entry.id}`}
      onMouseEnter={onHover}
      onClick={entry.onSelect}
      className={cn(
        'flex min-h-[34px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-ui-sm transition-colors cursor-pointer',
        selected
          ? 'bg-accent-soft font-medium text-accent'
          : 'text-fg-secondary hover:bg-subtle/60 hover:text-fg-primary',
      )}
    >
      <Icon className={cn(
        'size-4 shrink-0',
        selected ? 'text-accent' : 'text-fg-muted',
      )} />
      <span className="min-w-0 flex-1 truncate" title={entry.label}>{entry.label}</span>
      {entry.detail && (
        <span className="min-w-0 max-w-[45%] truncate text-ui-xs text-fg-subtle" title={entry.detail}>
          {entry.detailQuery
            ? highlightSegments(entry.detail, entry.detailQuery).map((segment, index) => (
              segment.hit
                ? (
                  <mark
                    key={index}
                    data-testid="cc-snippet-hit"
                    className="rounded-xs bg-warning-soft px-0.5 font-medium text-warning"
                  >
                    {segment.text}
                  </mark>
                )
                : segment.text
            ))
            : entry.detail}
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
    <div role="group" aria-label={title} className="py-1.5">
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
    <div role="status" className="flex flex-col items-center gap-2 px-3 py-8 text-center [overflow-wrap:anywhere]">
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

/**
 * 正文检索状态行：仅用于 transcript 搜索，不改变本地兜底项的渲染。
 * 失败态保留「仅显示本地匹配」口径并给可点击重试，避免被误读成无匹配结果。
 */
export function TranscriptSearchNotice({
  status,
  onRetry,
}: {
  status: 'loading' | 'error';
  onRetry?: () => void;
}): React.JSX.Element {
  if (status === 'loading') {
    return (
      <div
        role="status"
        data-testid="cc-transcript-searching"
        className="px-3 py-2 text-ui-xs text-fg-muted"
      >
        {tCC('cc.search.loading')}
      </div>
    );
  }
  return (
    <div
      role="alert"
      data-testid="cc-transcript-error"
      className="flex items-center gap-2 px-3 py-2 text-ui-xs text-fg-muted"
    >
      <span className="min-w-0 flex-1">{tCC('cc.search.failed')}</span>
      {onRetry ? (
        <button
          type="button"
          data-testid="cc-transcript-retry"
          onClick={onRetry}
          className="shrink-0 rounded-md border border-border-subtle bg-subtle px-2 py-0.5 text-ui-xs font-medium text-accent transition-colors hover:bg-subtle/80 cursor-pointer"
        >
          {tCC('cc.search.retry')}
        </button>
      ) : null}
    </div>
  );
}
