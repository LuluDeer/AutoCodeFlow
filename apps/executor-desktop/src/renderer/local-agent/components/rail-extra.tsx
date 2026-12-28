/**
 * S1 侧栏“高级组织区”懒加载部件：由 session-rail-parts 动态装载。
 *
 * 旧 selftest 用固定依赖表加载 SessionRail / session-row / session-rail-parts，
 * 新增静态依赖会红；这些新面板只在真实渲染运行时按 chunk 载入，缺失时回退为空。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive, Check, ChevronDown, FolderPlus, GripVertical, Palette, RotateCcw,
  Trash2, Upload,
} from 'lucide-react';
import { Button, Input, cn } from '../../ui';
import { rt } from '../rail-status-texts';
import {
  projectArchivedSessions,
  type RailArchiveSortMode, type RailGroup, type RailSession, type RailSortMode, type RailViewMode,
} from './rail-organization';

export const GROUP_COLORS = ['accent', 'success', 'warning', 'danger', 'info'] as const;
export type GroupColor = typeof GROUP_COLORS[number];

const COLOR_CLASS: Record<GroupColor, string> = {
  accent: 'bg-accent',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
};

export function UnreadChip({ active, count, onToggle }: {
  active: boolean;
  count: number;
  onToggle: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={cn(
        'flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-ui-xs transition-colors cursor-pointer select-none',
        active ? 'font-semibold text-fg-primary' : 'text-fg-subtle hover:bg-menu-hover hover:text-fg-secondary',
      )}
      data-testid="wb-status-filter-unread"
      aria-label={`${rt('rail.filter.unread')} ${count}`}
      aria-pressed={active}
      onClick={onToggle}
    >
      <span
        aria-hidden="true"
        className={cn(
          'flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border transition-colors',
          active ? 'border-accent/60 bg-accent-soft text-fg-primary' : 'border-border-default bg-transparent',
        )}
      >
        {active ? <Check className="size-2.5" /> : null}
      </span>
      <span className="flex-1 text-left">{rt('rail.filter.unread')}</span>
      <span className="wb-status-filter-count text-ui-xs text-fg-subtle tabular-nums" aria-hidden="true">{count}</span>
    </button>
  );
}

export function ViewSwitch({ view, onChange }: {
  view: RailViewMode;
  onChange: (next: RailViewMode) => void;
}): React.JSX.Element {
  const items: Array<{ key: RailViewMode; label: string; id: string }> = [
    { key: 'all', label: rt('rail.view.all'), id: 'all' },
    { key: 'archived', label: rt('rail.view.archived'), id: 'archived' },
    { key: 'groups', label: rt('rail.view.groups'), id: 'groups' },
  ];
  return (
    <div className="flex flex-col gap-0.5" role="group" aria-label={rt('rail.view.all')}>
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          data-testid={`wb-rail-view-${item.id}`}
          aria-pressed={view === item.key}
          onClick={() => onChange(item.key)}
          className={cn(
            'flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-ui-xs transition-colors cursor-pointer',
            view === item.key ? 'font-semibold text-fg-primary' : 'text-fg-subtle hover:bg-menu-hover hover:text-fg-secondary',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border transition-colors',
              view === item.key ? 'border-accent/60 bg-accent-soft text-fg-primary' : 'border-border-default bg-transparent',
            )}
          >
            {view === item.key ? <Check className="size-2.5" /> : null}
          </span>
          <span className="flex-1 text-left">{item.label}</span>
        </button>
      ))}
    </div>
  );
}

export function SortMenu({ mode, onChange, canReorder }: {
  mode: RailSortMode;
  onChange: (next: RailSortMode) => void;
  canReorder: boolean;
}): React.JSX.Element {
  const label = mode === 'created'
    ? rt('rail.sort.created')
    : mode === 'manual'
      ? rt('rail.sort.manual')
      : rt('rail.sort.updated');
  const options: Array<{ key: RailSortMode; label: string; disabled?: boolean }> = [
    { key: 'updated', label: rt('rail.sort.updated') },
    { key: 'created', label: rt('rail.sort.created') },
    { key: 'manual', label: rt('rail.sort.manual'), disabled: !canReorder },
  ];
  return (
    <details className="group relative shrink-0" data-testid="wb-rail-sort">
      <summary
        className="flex h-6 min-h-[var(--control-h-xs)] cursor-pointer list-none items-center gap-1 rounded-md px-1 text-ui-xs text-fg-subtle transition-colors hover:bg-menu-hover hover:text-fg-secondary [&::-webkit-details-marker]:hidden"
        aria-label={`${rt('rail.sort.label')}：${label}`}
      >
        <span className="max-w-16 truncate">{label}</span>
        <ChevronDown className="size-3" />
      </summary>
      <div className="hidden group-open:block absolute right-0 top-full z-40 mt-1 w-32 rounded-xl border border-border-default bg-popover p-1 shadow-lg">
        {options.map((option) => (
          <button
            key={option.key}
            type="button"
            disabled={option.disabled}
            title={option.disabled ? rt('rail.bridgeMissing') : undefined}
            aria-pressed={mode === option.key}
            className="flex w-full items-center rounded-lg px-2 py-1 text-left text-ui-xs text-fg-primary hover:bg-subtle disabled:opacity-40 cursor-pointer"
            onClick={() => onChange(option.key)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </details>
  );
}

export function ReorderHandle({ canReorder, onDragStart, onDrop, onKeyMove }: {
  canReorder: boolean;
  onDragStart: (event: React.DragEvent<HTMLButtonElement>) => void;
  onDrop: (event: React.DragEvent<HTMLButtonElement>) => void;
  onKeyMove: (direction: -1 | 1) => void;
}): React.JSX.Element | null {
  if (!canReorder) return null;
  return (
    <button
      type="button"
      draggable
      className="wb-row-reorder inline-flex size-6 shrink-0 cursor-grab items-center justify-center rounded-md text-fg-subtle opacity-0 transition-opacity hover:bg-menu-hover hover:text-fg-primary focus-visible:opacity-100 group-hover:opacity-100 active:cursor-grabbing"
      data-testid="wb-row-reorder"
      aria-label={rt('rail.move.handle')}
      title={rt('rail.move.handle')}
      onDragStart={onDragStart}
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        event.stopPropagation();
        onKeyMove(event.key === 'ArrowUp' ? -1 : 1);
      }}
    >
      <GripVertical className="size-3.5" />
    </button>
  );
}

export function GroupManager({ groups, activeGroupId, canGroup, onSelect, onCreate, onRename, onRecolor, onDelete }: {
  groups: RailGroup[];
  activeGroupId: string | null;
  canGroup: boolean;
  onSelect: (id: string | null) => void;
  onCreate: (name: string, color: GroupColor) => void;
  onRename: (id: string, name: string) => void;
  onRecolor: (id: string, color: GroupColor) => void;
  onDelete: (id: string) => void;
}): React.JSX.Element | null {
  const [name, setName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const editInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!editingId) return;
    editInputRef.current?.focus();
    editInputRef.current?.select?.();
  }, [editingId]);

  const beginRename = (group: RailGroup): void => {
    setEditingId(group.id);
    setEditingName(group.name);
  };
  const cancelRename = (): void => {
    setEditingId(null);
    setEditingName('');
  };
  const commitRename = (id: string): void => {
    const trimmed = editingName.trim().slice(0, 40);
    setEditingId(null);
    setEditingName('');
    if (trimmed) onRename(id, trimmed);
  };

  if (!canGroup) return null;
  return (
    <div className="space-y-1.5 rounded-lg border border-border-subtle bg-subtle/40 p-1.5" data-testid="wb-rail-groups">
      <div className="flex items-center gap-1">
        <input
          value={name}
          maxLength={40}
          placeholder={rt('rail.group.namePlaceholder')}
          aria-label={rt('rail.group.namePlaceholder')}
          className="h-6 min-h-[var(--control-h-xs)] min-w-0 flex-1 rounded-md border border-border-subtle bg-input px-1.5 text-ui-xs text-fg-primary"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key !== 'Enter' || name.trim() === '') return;
            onCreate(name.trim(), 'accent');
            setName('');
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={name.trim() === ''}
          aria-label={rt('rail.group.new')}
          title={rt('rail.group.new')}
          onClick={() => { onCreate(name.trim(), 'accent'); setName(''); }}
        >
          <FolderPlus className="size-3" />
        </Button>
      </div>
      <button
        type="button"
        aria-pressed={activeGroupId === null}
        onClick={() => onSelect(null)}
        className={cn(
          'flex w-full items-center rounded-md px-1.5 py-1 text-left text-ui-xs cursor-pointer',
          activeGroupId === null ? 'bg-card font-semibold text-fg-primary' : 'text-fg-secondary hover:bg-menu-hover',
        )}
      >
        {rt('rail.group.moveToTop')}
      </button>
      {groups.length === 0 ? (
        <p className="px-1.5 text-ui-xs text-fg-subtle">{rt('rail.group.empty')}</p>
      ) : groups.map((group) => (
        <div key={group.id} className="flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-menu-hover/60">
          <span className={cn('size-2 shrink-0 rounded-full', COLOR_CLASS[group.color as GroupColor] ?? COLOR_CLASS.accent)} aria-hidden="true" />
          {editingId === group.id ? (
            <Input
              ref={editInputRef}
              inputSize="sm"
              maxLength={40}
              value={editingName}
              aria-label={rt('rail.group.rename')}
              data-testid="wb-rail-group-rename-input"
              className="h-6 min-w-0 flex-1 rounded-md px-1.5 text-ui-xs"
              onChange={(event) => setEditingName(event.target.value)}
              onBlur={cancelRename}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitRename(group.id);
                  return;
                }
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  cancelRename();
                }
              }}
            />
          ) : (
            <button
              type="button"
              aria-pressed={activeGroupId === group.id}
              onClick={() => onSelect(group.id)}
              onDoubleClick={() => beginRename(group)}
              className={cn(
                'min-w-0 flex-1 truncate text-left text-ui-xs cursor-pointer',
                activeGroupId === group.id ? 'font-semibold text-fg-primary' : 'text-fg-secondary',
              )}
              title={`${group.name} · ${rt('rail.group.rename')}`}
            >
              {group.name || rt('rail.group.untitled')}
            </button>
          )}
          <button
            type="button"
            aria-label={rt('rail.group.color')}
            title={rt('rail.group.color')}
            className="inline-flex size-5 items-center justify-center rounded-sm text-fg-subtle hover:text-fg-primary cursor-pointer"
            onClick={() => {
              const index = GROUP_COLORS.indexOf(group.color as GroupColor);
              onRecolor(group.id, GROUP_COLORS[(index + 1) % GROUP_COLORS.length]);
            }}
          >
            <Palette className="size-3" />
          </button>
          <button
            type="button"
            aria-label={rt('rail.group.delete')}
            title={rt('rail.group.deleteHint')}
            className="inline-flex size-5 items-center justify-center rounded-sm text-fg-subtle hover:text-danger cursor-pointer"
            onClick={() => onDelete(group.id)}
          >
            <Trash2 className="size-3" />
          </button>
        </div>
      ))}
    </div>
  );
}

export function ArchivePanel({ sessions, selected, busy, onToggle, onRestore, onDeleteSelected }: {
  sessions: RailSession[];
  selected: Set<string>;
  busy: boolean;
  onToggle: (id: string) => void;
  onRestore: (id: string) => void;
  onDeleteSelected: (ids: string[]) => void;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<RailArchiveSortMode>('updated-desc');
  const visible = useMemo(() => projectArchivedSessions(sessions, query, sort), [sessions, query, sort]);
  /** 批量动作只认当前搜索/排序后仍可见的选中项：被筛掉的旧选中不能误删/误恢复。 */
  const visibleSelected = useMemo(
    () => visible.filter((item) => selected.has(item.id)).map((item) => item.id),
    [visible, selected],
  );
  const busyReason = busy ? rt('rail.busyReason') : null;
  const deleteReason = busyReason ?? (visibleSelected.length === 0 ? rt('rail.archive.deleteSelected.none') : null);
  const restoreReason = busyReason ?? (visibleSelected.length === 0 ? rt('rail.archive.restoreSelected.none') : null);
  return (
    <div className="space-y-1.5" data-testid="wb-rail-archive-panel">
      <div className="flex items-center gap-1">
        <input
          type="search"
          value={query}
          maxLength={120}
          placeholder={rt('rail.archive.searchPlaceholder')}
          aria-label={rt('rail.archive.searchPlaceholder')}
          title={rt('rail.archive.searchPlaceholder')}
          data-testid="wb-rail-archive-search"
          className="h-6 min-h-[var(--control-h-xs)] min-w-0 flex-1 rounded-md border border-border-subtle bg-input px-1.5 text-ui-xs text-fg-primary"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            setQuery('');
          }}
        />
        {query ? (
          <button
            type="button"
            aria-label={rt('rail.archive.searchClear')}
            title={rt('rail.archive.searchClear')}
            className="inline-flex size-5 items-center justify-center rounded-sm text-fg-subtle hover:text-fg-primary cursor-pointer"
            onClick={() => setQuery('')}
          >
            ×
          </button>
        ) : null}
        <select
          value={sort}
          aria-label={rt('rail.sort.label')}
          title={rt('rail.sort.label')}
          data-testid="wb-rail-archive-sort"
          className="h-6 min-h-[var(--control-h-xs)] max-w-32 rounded-md border border-border-subtle bg-input px-1 text-ui-xs text-fg-secondary"
          onChange={(event) => setSort(event.target.value as RailArchiveSortMode)}
        >
          <option value="updated-desc">{rt('rail.archive.sort.updatedDesc')}</option>
          <option value="updated-asc">{rt('rail.archive.sort.updatedAsc')}</option>
          <option value="title">{rt('rail.archive.sort.title')}</option>
        </select>
      </div>
      <div className="flex items-center gap-1.5 rounded-md border border-border-subtle bg-subtle/40 px-2 py-1">
        <span className="min-w-0 flex-1 text-ui-xs text-fg-muted">
          {rt('rail.archive.selected', visibleSelected.length)}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="wb-rail-archive-delete-selected"
          disabled={deleteReason !== null}
          title={deleteReason ?? undefined}
          aria-label={deleteReason ? `${rt('rail.archive.deleteSelected')}: ${deleteReason}` : undefined}
          onClick={() => onDeleteSelected(visibleSelected)}
        >
          <Trash2 className="size-3" />
          {rt('rail.archive.deleteSelected')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="wb-rail-archive-restore-selected"
          disabled={restoreReason !== null}
          title={restoreReason ?? undefined}
          aria-label={restoreReason ? `${rt('rail.archive.restoreSelected')}: ${restoreReason}` : undefined}
          onClick={() => { for (const id of visibleSelected) onRestore(id); }}
        >
          <RotateCcw className="size-3" />
          {rt('rail.archive.restoreSelected')}
        </Button>
      </div>
      {visible.length === 0 ? (
        <p className="px-1.5 py-2 text-ui-xs text-fg-subtle" role="status" data-testid="wb-rail-archive-empty">
          {sessions.length === 0 ? rt('rail.archive.empty') : rt('rail.archive.noMatch')}
        </p>
      ) : (
        <ul className="space-y-0.5">
          {visible.map((item) => (
            <li key={item.id} data-session-id={item.id} className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-ui-xs">
              <input
                type="checkbox"
                checked={selected.has(item.id)}
                aria-label={item.title || item.goal || rt('rail.view.all')}
                onChange={() => onToggle(item.id)}
              />
              <span className="min-w-0 flex-1 truncate text-fg-secondary">{item.title || item.goal}</span>
              <button
                type="button"
                disabled={busy}
                data-testid="wb-rail-archive-row-restore"
                aria-label={busy ? `${rt('rail.unarchive')}: ${rt('rail.busyReason')}` : rt('rail.unarchive')}
                title={busy ? rt('rail.busyReason') : rt('rail.unarchive')}
                className="inline-flex size-5 items-center justify-center rounded-sm text-fg-subtle hover:text-fg-primary cursor-pointer disabled:opacity-40"
                onClick={() => onRestore(item.id)}
              >
                <RotateCcw className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function DiagnosticsButton({ busy, supported, message, onExport }: {
  busy: boolean;
  supported: boolean;
  message: string | null;
  onExport: () => void;
}): React.JSX.Element {
  return (
    <div className="space-y-0.5">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="w-full justify-start rounded-md text-ui-xs text-fg-secondary hover:bg-menu-hover hover:text-fg-primary"
        data-testid="wb-rail-diagnostics"
        disabled={busy || !supported}
        title={!supported ? rt('rail.diagnostics.unsupported') : busy ? rt('rail.busyReason') : undefined}
        aria-label={!supported
          ? `${rt('rail.diagnostics')}: ${rt('rail.diagnostics.unsupported')}`
          : busy ? `${rt('rail.diagnostics')}: ${rt('rail.busyReason')}` : undefined}
        onClick={onExport}
      >
        {busy ? <Upload className="size-3" /> : <Archive className="size-3" />}
        {busy ? rt('rail.diagnostics.busy') : rt('rail.diagnostics')}
      </Button>
      {message ? <p className="px-2 text-ui-xs text-fg-subtle" role="status">{message}</p> : null}
    </div>
  );
}
