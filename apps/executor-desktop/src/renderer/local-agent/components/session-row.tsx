/**
 * 会话列表行（SessionRow）及其稳定 handlers（从 SessionRail.tsx 抽取；props、testid 不变）。
 * S1 追加：未读点、Pin/Archive、分组移入移出、同项目内拖拽/键盘排序手柄。
 */
import React, { useMemo, useRef, useState } from 'react';
import {
  Archive, ArchiveRestore, Copy, Download, ExternalLink, FolderInput, MoreHorizontal,
  Pencil, Pin, PinOff, RotateCcw, Trash2,
} from 'lucide-react';
import { Badge, Button, Input, StatusDot, cn } from '../../ui';
import type { LocalSessionView } from '../api';
import type { RailGroup, RailSession } from './rail-organization';
import { t } from './shared';
import { lt } from '../texts';
import { tSession } from '../texts-session';
import {
  RailReorderHandle, StatusSymbol, relativeTime, useRailRuntime,
} from './session-rail-parts';

const SESSION_READ_ERROR_MARKER = 'local_agent_session_read_error';

/** 通知只展示末段目录名；完整路径只经用户主动的剪贴板桥流出，不进可见 UI。 */
export function workspaceDisplayName(workspaceRoot: unknown): string {
  if (typeof workspaceRoot !== 'string' || workspaceRoot.trim() === '') return '';
  const normalized = workspaceRoot.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/** 徽标唯一事实源：真实非空 parentId 才算子会话；旧数据缺字段不显示，不造数量/进度。 */
export function hasSubsessionParent(item: { parentId?: unknown } | null | undefined): boolean {
  return typeof item?.parentId === 'string' && item.parentId.trim() !== '';
}

interface SessionRowProps {
  item: RailSession;
  query?: string;
  selected: boolean;
  tabIndex: number;
  queuedPosition?: number;
  renaming: boolean;
  renameDraft: string;
  confirming: boolean;
  busy: boolean;
  unread?: boolean;
  pinned?: boolean;
  archived?: boolean;
  groups?: RailGroup[];
  groupId?: string | null;
  canPin?: boolean;
  canArchive?: boolean;
  canGroup?: boolean;
  canReorder?: boolean;
  onSelect: (id: string) => void;
  onBeginRename: (item: LocalSessionView) => void;
  onRenameDraftChange: (value: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onExport: (id: string) => void | Promise<string | null>;
  onAskDelete: (id: string) => void;
  onRemove: (id: string) => void;
  onRestore: (id: string) => void;
  onCancelDelete: () => void;
  onNavigate: (event: React.KeyboardEvent<HTMLButtonElement>, id: string) => void;
  onPin?: (id: string, pinned: boolean) => void;
  onArchive?: (id: string, archived: boolean) => void;
  onSetGroup?: (id: string, groupId: string | null) => void;
  onMove?: (fromId: string, beforeId: string | null) => void;
  onKeyboardMove?: (id: string, direction: -1 | 1) => void;
}
type RowHandlers = Pick<
  SessionRowProps,
  | 'onSelect' | 'onBeginRename' | 'onRenameDraftChange' | 'onCommitRename'
  | 'onCancelRename' | 'onExport' | 'onAskDelete' | 'onRemove' | 'onRestore'
  | 'onCancelDelete' | 'onNavigate' | 'onPin' | 'onArchive' | 'onSetGroup'
  | 'onMove' | 'onKeyboardMove'
>;

export function useStableRowHandlers(handlers: RowHandlers): RowHandlers {
  const latest = useRef(handlers);
  latest.current = handlers;
  return useMemo<RowHandlers>(() => ({
    onSelect: (id) => latest.current.onSelect(id),
    onBeginRename: (item) => latest.current.onBeginRename(item),
    onRenameDraftChange: (value) => latest.current.onRenameDraftChange(value),
    onCommitRename: () => latest.current.onCommitRename(),
    onCancelRename: () => latest.current.onCancelRename(),
    onExport: (id) => latest.current.onExport(id),
    onAskDelete: (id) => latest.current.onAskDelete(id),
    onRemove: (id) => latest.current.onRemove(id),
    onRestore: (id) => latest.current.onRestore(id),
    onCancelDelete: () => latest.current.onCancelDelete(),
    onNavigate: (event, id) => latest.current.onNavigate(event, id),
    onPin: (id, pinned) => latest.current.onPin?.(id, pinned),
    onArchive: (id, archived) => latest.current.onArchive?.(id, archived),
    onSetGroup: (id, groupId) => latest.current.onSetGroup?.(id, groupId),
    onMove: (fromId, beforeId) => latest.current.onMove?.(fromId, beforeId),
    onKeyboardMove: (id, direction) => latest.current.onKeyboardMove?.(id, direction),
  }), []);
}

/** 与标题/目标检索使用同一大小写口径。目标只摘录命中附近，不把整段提示词铺到侧栏。 */
function matchText(text: string, needle: string, excerpt = false): React.ReactNode {
  const index = text.toLocaleLowerCase().indexOf(needle);
  if (index < 0) return null;
  const start = excerpt ? Math.max(0, index - 5) : 0;
  const end = index + needle.length;
  return (
    <>
      {start > 0 && '…'}{text.slice(start, index)}
      <mark className="rounded-sm bg-accent-soft font-medium text-accent">{text.slice(index, end)}</mark>
      {text.slice(end, excerpt ? end + 32 : undefined)}
    </>
  );
}

export const SessionRow = React.memo(function SessionRow({
  item, query = '', selected, tabIndex, queuedPosition, renaming, renameDraft, confirming, busy,
  unread = false, pinned = false, archived = false, groups = [], groupId = null,
  canPin = false, canArchive = false, canGroup = false, canReorder = false,
  onSelect, onBeginRename, onRenameDraftChange, onCommitRename, onCancelRename,
  onExport, onAskDelete, onRemove, onRestore, onCancelDelete, onNavigate,
  onPin, onArchive, onSetGroup, onMove, onKeyboardMove,
}: SessionRowProps): React.JSX.Element {
  const { rt } = useRailRuntime();
  const title = item.title || item.goal || t('localWb.session.untitled');
  const needle = query.trim().toLocaleLowerCase();
  const titleMatch = needle ? matchText(title, needle) : null;
  const goalMatch = needle && !titleMatch && item.goal ? matchText(item.goal, needle, true) : null;
  const pending = item.status === 'waiting_approval';
  const readError = item.error === SESSION_READ_ERROR_MARKER;
  const [exportedName, setExportedName] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copyState, setCopyState] = useState<'copied' | 'failed' | null>(null);
  const [workspaceNotice, setWorkspaceNotice] = useState<
    { kind: 'copied' | 'opened' | 'failed'; name: string } | null
  >(null);
  const deleteTriggerRef = useRef<HTMLElement | null>(null);

  function handleMainKeyDown(event: React.KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === 'F10' || event.key === 'ContextMenu') {
      event.preventDefault();
      const details = event.currentTarget.closest('li')?.querySelector<HTMLDetailsElement>('details.wb-row-menu');
      if (!details) return;
      details.open = true;
      details.querySelector<HTMLElement>('.wb-row-menu-list button')?.focus();
      return;
    }
    onNavigate(event, item.id);
  }

  function handleMenuKeyDown(event: React.KeyboardEvent<HTMLDetailsElement>): void {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    if (!event.currentTarget.open) return;
    event.preventDefault();
    event.currentTarget.open = false;
    event.currentTarget.closest('li')?.querySelector<HTMLButtonElement>('.wb-session-main')?.focus();
  }

  function restoreRowFocus(li: Element | null): void {
    if (!li) return;
    const focus = (): void => { li.querySelector<HTMLButtonElement>('.wb-session-main')?.focus(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focus);
    else focus();
  }

  function cancelDeleteWithFocus(li: Element | null): void {
    const trigger = deleteTriggerRef.current;
    onCancelDelete();
    const focus = (): void => {
      const row = li;
      const menuVisible = Boolean(trigger?.isConnected && trigger?.getClientRects().length
        && !trigger?.closest('details:not([open])'));
      const rowMain = row?.querySelector<HTMLButtonElement>('.wb-session-main') ?? null;
      const target = menuVisible ? trigger : rowMain;
      target?.focus();
      if (menuVisible && document.activeElement !== trigger) rowMain?.focus();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focus);
    else focus();
  }

  function runMenuAction(event: React.MouseEvent<HTMLButtonElement>, action: () => void): void {
    const details = event.currentTarget.closest('details');
    if (details) details.open = false;
    action();
  }

  async function exportViaMenu(): Promise<void> {
    const name = await onExport(item.id);
    if (typeof name === 'string' && name) setExportedName(name);
  }

  /** 复用既有 writeClipboardText 桥复制真实 item.id；桥缺失/拒绝/异常一律失败反馈，不伪造成功。 */
  async function copyIdViaMenu(): Promise<void> {
    const id = item.id;
    try {
      const api = (globalThis as unknown as {
        electronAPI?: { writeClipboardText?: (text: string) => Promise<unknown> };
      }).electronAPI;
      const write = api?.writeClipboardText;
      if (typeof write !== 'function' || !id) {
        setCopyState('failed');
        return;
      }
      const result = await write.call(api, id);
      const ok = Boolean(result && typeof result === 'object'
        && (result as { ok?: unknown }).ok === true);
      setCopyState(ok ? 'copied' : 'failed');
    } catch {
      setCopyState('failed');
    }
  }

  /** 复用 writeClipboardText 桥复制真实工作区路径；通知只显示 basename。 */
  async function copyWorkspaceViaMenu(): Promise<void> {
    const root = typeof item.workspaceRoot === 'string' ? item.workspaceRoot : '';
    const name = workspaceDisplayName(root);
    if (!root || !name) {
      setWorkspaceNotice({ kind: 'failed', name: '' });
      return;
    }
    try {
      const api = (globalThis as unknown as {
        electronAPI?: { writeClipboardText?: (text: string) => Promise<unknown> };
      }).electronAPI;
      const write = api?.writeClipboardText;
      if (typeof write !== 'function') {
        setWorkspaceNotice({ kind: 'failed', name });
        return;
      }
      const result = await write.call(api, root);
      const ok = Boolean(result && typeof result === 'object'
        && (result as { ok?: unknown }).ok === true);
      setWorkspaceNotice(ok ? { kind: 'copied', name } : { kind: 'failed', name });
    } catch {
      setWorkspaceNotice({ kind: 'failed', name });
    }
  }

  /** 打开工作区文件夹；只有主进程回 ok 才提示成功，失败/缺桥/异常都给可见失败反馈。 */
  async function openWorkspaceViaMenu(): Promise<void> {
    const root = typeof item.workspaceRoot === 'string' ? item.workspaceRoot : '';
    const name = workspaceDisplayName(root);
    if (!root || !name) {
      setWorkspaceNotice({ kind: 'failed', name: '' });
      return;
    }
    try {
      const api = (globalThis as unknown as {
        electronAPI?: {
          openWorkspaceFolder?: (input: { workspaceRoot: string }) => Promise<unknown>;
        };
      }).electronAPI;
      const open = api?.openWorkspaceFolder;
      if (typeof open !== 'function') {
        setWorkspaceNotice({ kind: 'failed', name });
        return;
      }
      const result = await open.call(api, { workspaceRoot: root });
      const ok = Boolean(result && typeof result === 'object'
        && (result as { ok?: unknown }).ok === true
        && (result as { data?: unknown }).data
        && typeof (result as { data?: unknown }).data === 'object'
        && ((result as { data?: { ok?: unknown } }).data as { ok?: unknown }).ok === true);
      setWorkspaceNotice(ok ? { kind: 'opened', name } : { kind: 'failed', name });
    } catch {
      setWorkspaceNotice({ kind: 'failed', name });
    }
  }

  const workspaceRoot = typeof item.workspaceRoot === 'string' && item.workspaceRoot.trim() !== ''
    ? item.workspaceRoot
    : '';
  const workspaceActions = workspaceRoot ? (
    <>
      <button
        type="button"
        data-testid="wb-row-copy-workspace"
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs text-fg-primary hover:bg-subtle cursor-pointer"
        aria-label={rt('rail.copyWorkspace')}
        title={rt('rail.copyWorkspace')}
        onClick={(event) => runMenuAction(event, () => { void copyWorkspaceViaMenu(); })}
      >
        <Copy className="size-3.5 text-fg-muted" />
        {rt('rail.copyWorkspace')}
      </button>
      <button
        type="button"
        data-testid="wb-row-open-workspace"
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs text-fg-primary hover:bg-subtle cursor-pointer"
        aria-label={rt('rail.openWorkspace')}
        title={rt('rail.openWorkspace')}
        onClick={(event) => runMenuAction(event, () => { void openWorkspaceViaMenu(); })}
      >
        <ExternalLink className="size-3.5 text-fg-muted" />
        {rt('rail.openWorkspace')}
      </button>
    </>
  ) : null;

  const timeLabel = relativeTime(item.updatedAt);

  return (
    <li
      className={cn(
        'wb-session-row group relative rounded-lg border transition-colors',
        selected
          ? 'is-active bg-elevated border-border-subtle shadow-2xs text-fg-primary'
          : 'border-transparent hover:bg-subtle/60',
        item.deletedAt && 'is-deleted opacity-65',
        pinned && 'is-pinned',
        archived && 'is-archived',
        menuOpen && 'z-30',
      )}
      data-session-id={item.id}
      onMouseEnter={(event) => {
        const titleEl = event.currentTarget.querySelector<HTMLElement>('.wb-session-title');
        const textEl = titleEl?.firstElementChild as HTMLElement | null;
        if (!titleEl || !textEl) return;
        const overflow = textEl.scrollWidth - titleEl.clientWidth;
        if (overflow > 0) titleEl.style.setProperty('--wb-session-title-shift', `-${overflow}px`);
        else titleEl.style.removeProperty('--wb-session-title-shift');
      }}
    >
      {renaming ? (
        <form
          className="p-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            const li = event.currentTarget.closest('li');
            onCommitRename();
            restoreRowFocus(li);
          }}
        >
          <Input
            autoFocus inputSize="sm" value={renameDraft} maxLength={120}
            aria-label={t('localWb.session.rename')}
            onChange={(event) => onRenameDraftChange(event.target.value)}
            onBlur={onCommitRename}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.stopPropagation();
              const li = event.currentTarget.closest('li');
              onCancelRename();
              restoreRowFocus(li);
            }}
          />
        </form>
      ) : (
        <>
          <div className="flex items-center gap-0.5 pr-1">
            <button
              type="button"
              className="wb-session-main flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              tabIndex={tabIndex}
              aria-current={selected ? 'true' : undefined}
              onClick={() => onSelect(item.id)}
              onDoubleClick={() => onBeginRename(item)}
              onKeyDown={handleMainKeyDown}
            >
              <span className="mt-0.5 shrink-0">
                <StatusSymbol item={item} position={queuedPosition} />
              </span>
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span
                    className={cn(
                      'wb-session-title min-w-0 truncate whitespace-nowrap text-sm leading-snug',
                      selected ? 'font-medium text-fg-primary' : 'font-normal text-fg-secondary group-hover:text-fg-primary',
                    )}
                    data-testid="wb-session-title"
                    title={title}
                  >
                    <span className="wb-session-title-text">{titleMatch ?? title}</span>
                  </span>
                  {goalMatch && <span className="truncate text-ui-xs text-fg-muted" data-testid="wb-session-goal-match">{goalMatch}</span>}
                </span>
                  {unread ? (
                    <span
                      className="wb-unread-dot mt-1 size-1.5 shrink-0 rounded-full bg-accent"
                      role="img"
                      aria-label={rt('rail.unread')}
                      title={rt('rail.unread')}
                      data-testid="wb-session-unread"
                    />
                  ) : null}
                  {pinned ? <Pin className="size-3 shrink-0 text-fg-muted" aria-label={rt('rail.pinned')} /> : null}
                  {archived ? <Archive className="size-3 shrink-0 text-fg-muted" aria-label={rt('rail.archived')} /> : null}
                  {item.deletedAt ? (
                    <Badge tone="neutral" size="sm" className="shrink-0">{lt('localWb4.rail.deleted')}</Badge>
                  ) : null}
                  {readError ? (
                    <Badge tone="danger" size="sm" className="shrink-0" data-testid="wb-session-read-error-badge" title={lt('localWb4.rail.readErrorBody')}>
                      {lt('localWb4.rail.readError')}
                    </Badge>
                  ) : null}
                  {hasSubsessionParent(item) ? (
                    <Badge
                      tone="neutral"
                      size="sm"
                      className="shrink-0"
                      data-testid="wb-rail-subagent-badge"
                      title={rt('rail.subsession')}
                    >
                      {rt('rail.subsession')}
                    </Badge>
                  ) : null}
                  {pending ? (
                    <span
                      className="wb-pending-badge inline-flex shrink-0 text-[11px]"
                      title={lt('localWb4.rail.pending')}
                      aria-label={lt('localWb4.rail.pending')}
                    >
                      <StatusDot tone="warning" pulse />
                    </span>
                  ) : null}
              </span>
              {timeLabel ? (
                <span
                  className={cn(
                    'wb-session-time -mr-1 min-w-6 shrink-0 self-center text-right text-ui-xs leading-none text-fg-muted tabular-nums transition-opacity',
                    menuOpen ? 'opacity-0' : 'group-hover:opacity-0 group-focus-within:opacity-0',
                  )}
                  data-testid="wb-session-time"
                  title={item.updatedAt}
                >
                  {timeLabel}
                </span>
              ) : null}
            </button>

            <RailReorderHandle
              canReorder={canReorder}
              onDragStart={(event) => {
                event.dataTransfer.setData('text/plain', item.id);
                event.dataTransfer.effectAllowed = 'move';
              }}
              onDrop={(event) => {
                event.preventDefault();
                const from = event.dataTransfer.getData('text/plain');
                if (from && from !== item.id) onMove?.(from, item.id);
              }}
              onKeyMove={(direction) => onKeyboardMove?.(item.id, direction)}
            />

            <details
              className="wb-row-menu absolute right-1 top-1/2 z-20 -translate-y-1/2"
              onKeyDown={handleMenuKeyDown}
              onToggle={(event) => {
                const isOpen = event.currentTarget.open;
                setMenuOpen(isOpen);
                event.currentTarget.closest('li')?.classList.toggle('is-menu-open', isOpen);
              }}
            >
              <summary
                tabIndex={-1}
                aria-label={lt('localWb4.rail.more')}
                title={lt('localWb4.rail.more')}
                className={cn(
                  'flex h-6 w-6 cursor-pointer list-none items-center justify-center rounded-md text-fg-muted transition-opacity hover:bg-muted hover:text-fg-primary [&::-webkit-details-marker]:hidden',
                  menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100 group-focus-within:opacity-100',
                )}
              >
                <MoreHorizontal className="size-3.5" />
              </summary>
              <div className="wb-row-menu-list absolute right-0 top-full z-40 mt-1 w-40 rounded-xl border border-border-default bg-elevated p-1 shadow-md">
                <button
                  type="button"
                  data-testid="wb-row-copy-id"
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs text-fg-primary hover:bg-subtle cursor-pointer"
                  onClick={(event) => runMenuAction(event, () => { void copyIdViaMenu(); })}
                >
                  <Copy className="size-3.5 text-fg-muted" />
                  {rt('rail.copyId')}
                </button>
                {workspaceActions ? <div className="my-1 h-px bg-border-subtle" /> : null}
                {workspaceActions}
                <div className="my-1 h-px bg-border-subtle" />
                {item.deletedAt ? (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs text-fg-primary hover:bg-subtle cursor-pointer"
                    onClick={(event) => runMenuAction(event, () => onRestore(item.id))}
                  >
                    <ArchiveRestore className="size-3.5 text-fg-muted" />
                    {tSession('localWb3.session.restore')}
                  </button>
                ) : readError ? (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs text-danger hover:bg-danger-soft disabled:opacity-40 cursor-pointer"
                    disabled={busy}
                    onClick={(event) => {
                      deleteTriggerRef.current = event.currentTarget;
                      runMenuAction(event, () => onAskDelete(item.id));
                    }}
                  >
                    <Trash2 className="size-3.5" />
                    {t('localWb.session.delete')}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs text-fg-primary hover:bg-subtle cursor-pointer"
                      onClick={(event) => runMenuAction(event, () => onBeginRename(item))}
                    >
                      <Pencil className="size-3.5 text-fg-muted" />
                      {tSession('localWb3.session.rename')}
                    </button>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs text-fg-primary hover:bg-subtle cursor-pointer"
                      onClick={(event) => runMenuAction(event, () => { void exportViaMenu(); })}
                    >
                      <Download className="size-3.5 text-fg-muted" />
                      {tSession('localWb3.session.export')}
                    </button>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs text-fg-primary hover:bg-subtle disabled:opacity-40 cursor-pointer"
                      disabled={busy || !canPin}
                      title={canPin ? undefined : rt('rail.bridgeMissing')}
                      onClick={(event) => runMenuAction(event, () => onPin?.(item.id, !pinned))}
                    >
                      {pinned ? <PinOff className="size-3.5 text-fg-muted" /> : <Pin className="size-3.5 text-fg-muted" />}
                      {pinned ? rt('rail.unpin') : rt('rail.pin')}
                    </button>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs text-fg-primary hover:bg-subtle disabled:opacity-40 cursor-pointer"
                      disabled={busy || !canArchive}
                      title={canArchive ? undefined : rt('rail.bridgeMissing')}
                      onClick={(event) => runMenuAction(event, () => onArchive?.(item.id, !archived))}
                    >
                      {archived ? <RotateCcw className="size-3.5 text-fg-muted" /> : <Archive className="size-3.5 text-fg-muted" />}
                      {archived ? rt('rail.unarchive') : rt('rail.archive')}
                    </button>
                    {groups.length > 0 || groupId ? (
                      <>
                        <div className="my-1 h-px bg-border-subtle" />
                        <p className="px-2.5 pb-0.5 text-ui-xs text-fg-subtle">{rt('rail.group.moveTo')}</p>
                        <button
                          type="button"
                          className={cn(
                            'flex w-full items-center gap-2 rounded-lg px-2.5 py-1 text-left text-ui-xs hover:bg-subtle disabled:opacity-40 cursor-pointer',
                            groupId === null ? 'font-semibold text-accent' : 'text-fg-primary',
                          )}
                          disabled={busy || !canGroup}
                          title={canGroup ? undefined : rt('rail.bridgeMissing')}
                          onClick={(event) => runMenuAction(event, () => onSetGroup?.(item.id, null))}
                        >
                          <FolderInput className="size-3.5 text-fg-muted" />
                          {rt('rail.group.moveToTop')}
                        </button>
                        {groups.slice(0, 8).map((group) => (
                          <button
                            key={group.id}
                            type="button"
                            className={cn(
                              'flex w-full items-center gap-2 rounded-lg px-2.5 py-1 text-left text-ui-xs hover:bg-subtle disabled:opacity-40 cursor-pointer',
                              groupId === group.id ? 'font-semibold text-accent' : 'text-fg-primary',
                            )}
                            disabled={busy || !canGroup}
                            title={canGroup ? undefined : rt('rail.bridgeMissing')}
                            onClick={(event) => runMenuAction(event, () => onSetGroup?.(item.id, group.id))}
                          >
                            <FolderInputIcon />
                            <span className="truncate">{group.name || rt('rail.group.untitled')}</span>
                          </button>
                        ))}
                      </>
                    ) : null}
                    <div className="my-1 h-px bg-border-subtle" />
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-xs text-danger hover:bg-danger-soft disabled:opacity-40 cursor-pointer"
                      disabled={busy}
                      onClick={(event) => {
                        deleteTriggerRef.current = event.currentTarget;
                        runMenuAction(event, () => onAskDelete(item.id));
                      }}
                    >
                      <Trash2 className="size-3.5" />
                      {t('localWb.session.delete')}
                    </button>
                  </>
                )}
              </div>
            </details>
          </div>

          {exportedName ? (
            <div className="px-2.5 pb-1.5 text-ui-xs text-success" role="status" data-testid="wb-export-feedback">
              {lt('localWb4.export.done', exportedName)}
            </div>
          ) : null}

          {copyState ? (
            <div
              className={cn(
                'px-2.5 pb-1.5 text-ui-xs',
                copyState === 'copied' ? 'text-success' : 'text-danger',
              )}
              role="status"
              aria-live="polite"
              data-testid="wb-row-copy-notice"
            >
              {rt(copyState === 'copied' ? 'rail.copyId.done' : 'rail.copyId.fail')}
            </div>
          ) : null}

          {workspaceNotice ? (
            <div
              className={cn(
                'px-2.5 pb-1.5 text-ui-xs',
                workspaceNotice.kind === 'failed' ? 'text-danger' : 'text-success',
              )}
              role="status"
              aria-live="polite"
              data-testid="wb-row-workspace-notice"
            >
              {workspaceNotice.kind === 'copied'
                ? rt('rail.copyWorkspace.done', workspaceNotice.name)
                : workspaceNotice.kind === 'opened'
                  ? rt('rail.openWorkspace.done', workspaceNotice.name)
                  : rt('rail.workspace.fail')}
            </div>
          ) : null}

          {confirming ? (
            <div
              className="mx-1.5 mb-1.5 flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-danger/30 bg-danger-soft/40 px-2.5 py-2 text-ui-xs"
              role="group"
              aria-label={t('localWb.session.confirmDelete')}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.defaultPrevented) return;
                event.preventDefault();
                event.stopPropagation();
                cancelDeleteWithFocus(event.currentTarget.closest('li'));
              }}
            >
              <span id={`wb-delete-hint-${item.id}`} className="text-danger font-medium">
                {t('localWb.session.confirmDelete')}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button" variant="danger" size="xs" disabled={busy}
                  aria-describedby={`wb-delete-hint-${item.id}`}
                  onClick={() => onRemove(item.id)}
                >
                  {t('localWb.action.confirm')}
                </Button>
                <Button type="button" variant="secondary" size="xs" autoFocus onClick={onCancelDelete}>
                  {t('localWb.action.cancel')}
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </li>
  );
});

function FolderInputIcon(): React.JSX.Element {
  return <FolderInput className="size-3.5 text-fg-muted" />;
}
