import React from 'react';
import { AtSign, Check, FileText, Folder, X } from 'lucide-react';
import { cn } from '../../ui';
import {
  filterMentionEntries,
  splitMentionPath,
  tComposer,
  type MentionFileEntry,
} from '../composer';

export type { MentionFileEntry } from '../composer';
export { filterMentionEntries as filterMentionFiles } from '../composer';
export {
  formatAttachmentSize,
  isLongPaste,
  tComposer,
  useComposerCore,
} from '../composer';

const DEFAULT_MENTION_LIMIT = 12;

export interface ComposerMentionPopoverProps {
  open: boolean;
  query: string;
  files: readonly MentionFileEntry[];
  selectedPaths: readonly string[];
  activeIndex: number;
  onSelect: (path: string) => void;
  onHoverIndex: (idx: number) => void;
  onClose: () => void;
  limit?: number;
}

export function ComposerMentionPopover({
  open,
  query,
  files,
  selectedPaths,
  activeIndex,
  onSelect,
  onHoverIndex,
  onClose,
  limit = DEFAULT_MENTION_LIMIT,
}: ComposerMentionPopoverProps): React.JSX.Element | null {
  if (!open) return null;

  const items = filterMentionEntries(files, query, limit);
  const selectedSet = new Set(selectedPaths);
  const clampedIndex = items.length > 0 ? Math.max(0, Math.min(activeIndex, items.length - 1)) : -1;
  const cleanQuery = query.trim().replace(/^@+/, '');
  const fileItems = items.filter((item) => item.kind === 'file');
  const dirItems = items.filter((item) => item.kind === 'dir');

  const renderRow = (entry: (typeof items)[number], index: number): React.JSX.Element => {
    const { name, dir } = splitMentionPath(entry.path);
    const isActive = index === clampedIndex;
    const isSelected = selectedSet.has(entry.path);
    return (
      <button
        key={entry.path}
        type="button"
        role="option"
        aria-selected={isActive}
        data-selected={isSelected ? 'true' : 'false'}
        data-path={entry.path}
        title={entry.path}
        className={cn(
          'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors duration-fast cursor-pointer',
          isActive
            ? 'bg-menu-hover text-fg-primary'
            : isSelected
              ? 'bg-card-selected/60 text-fg-primary hover:bg-menu-hover'
              : 'text-fg-secondary hover:bg-menu-hover hover:text-fg-primary',
        )}
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={() => onHoverIndex(index)}
        onClick={() => onSelect(entry.path)}
      >
        {entry.kind === 'dir'
          ? <Folder className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          : <FileText className={cn('size-3.5 shrink-0', isSelected || isActive ? 'text-fg-primary' : 'text-fg-muted')} aria-hidden="true" />}
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="truncate font-mono text-ui-sm font-medium text-fg-primary">{name}</span>
          {dir ? <span className="min-w-0 flex-1 truncate font-mono text-ui-xs text-fg-muted">{dir}</span> : null}
        </span>
        {isSelected ? <Check className="size-3.5 shrink-0 text-success" aria-label={tComposer('composer.mention.selectedMark')} /> : null}
      </button>
    );
  };

  let cursor = 0;
  const section = (key: 'files' | 'dirs', rows: typeof items): React.JSX.Element | null => {
    if (rows.length === 0) return null;
    const heading = (
      <div className="px-2.5 pb-0.5 pt-1 text-ui-xs font-medium text-fg-subtle">
        {tComposer(`composer.mention.group.${key}`)}
      </div>
    );
    const start = cursor;
    cursor += rows.length;
    return (
      <div key={key}>
        {heading}
        {rows.map((entry, idx) => renderRow(entry, start + idx))}
      </div>
    );
  };

  return (
    <div
      className="wb-mention-popover acf-fade-up absolute bottom-full left-0 z-40 mb-2 w-96 max-w-[min(420px,calc(100vw-3rem))] rounded-xl border border-border-default bg-popover p-1.5 shadow-[var(--shadow-lg)]"
      data-testid="wb-mention-popover"
      role="listbox"
      aria-label={tComposer('composer.mention.title')}
    >
      <div className="mb-1 flex items-center justify-between gap-2 border-b border-border-subtle px-2 pb-1.5 pt-0.5">
        <div className="flex items-center gap-1.5 text-ui-xs font-medium text-fg-muted">
          <AtSign className="size-3 text-fg-subtle" aria-hidden="true" />
          <span>{tComposer('composer.mention.title')}</span>
          {selectedPaths.length > 0 ? (
            <span className="rounded-sm bg-card-selected px-1.5 py-0.5 font-mono text-ui-xs text-fg-secondary tabular-nums">
              {tComposer('composer.mention.selected', selectedPaths.length)}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="inline-flex size-5 items-center justify-center rounded-sm text-fg-subtle transition-colors duration-fast hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
          aria-label={tComposer('composer.mention.close')}
          title={tComposer('composer.mention.closeHint')}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClose}
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      </div>

      {items.length === 0 ? (
        <div className="px-2.5 py-2.5 text-ui-xs text-fg-muted">
          {files.length === 0
            ? tComposer('composer.mention.empty')
            : tComposer('composer.mention.noMatch', cleanQuery)}
        </div>
      ) : (
        <div className="max-h-60 overflow-y-auto space-y-0.5">
          {section('files', fileItems)}
          {section('dirs', dirItems)}
        </div>
      )}

      <div className="mt-1 flex items-center justify-between border-t border-border-subtle px-2 pt-1 text-ui-xs text-fg-subtle">
        <span>{tComposer('composer.mention.hintNav')}</span>
        <span>{tComposer('composer.mention.hintClose')}</span>
      </div>
    </div>
  );
}

export default ComposerMentionPopover;
