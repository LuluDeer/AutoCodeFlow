/**
 * 会话栏列表分组渲染：从 session-rail-parts.tsx 原样外提。
 * 分组 / 菜单 / 工作区重命名 / 时间线分组的 testid、aria、键盘行为全部保持不变。
 */
import React, { useEffect, useState } from 'react';
import {
  Archive, ChevronLeft, ChevronRight, Copy, Folder, FolderOpen, GripVertical, MoreHorizontal, Pencil, Plus, Trash2,
} from 'lucide-react';
import { Input, cn } from '../../ui';
import type { LocalSessionView } from '../api';
import { lt } from '../texts';
import type { RailGroup, RailListMode, RailSortMode, RailViewMode } from './rail-organization';
import {
  RailArchivePanel, RailGroupManager, RailTimelineGroup, fitRailMenu, moveRailMenuFocus, railLocaleOf, railText, useRailRuntime,
} from './session-rail-parts';
import {
  WORKSPACE_DRAG_MIME, applyWorkspaceOrder, moveWorkspaceByOffset, moveWorkspaceInOrder,
  moveWorkspaceToEdge, workspaceDropPosition, type WorkspaceDropPosition,
} from '../workspace-order';

function projectBucketsInline(
  sessions: LocalSessionView[],
  workspaceRoots: readonly string[] = [],
): Array<{ key: string; label: string; sessions: LocalSessionView[] }> {
  const buckets: Array<{ key: string; label: string; sessions: LocalSessionView[] }> = [];
  const byKey = new Map<string, { key: string; label: string; sessions: LocalSessionView[] }>();
  const normalizeRoot = (root: string): string => root.replace(/[\\/]+$/, '');
  const labelOfRoot = (raw: string): string => {
    if (!raw || raw === '__default_workspace__') return railText('rail.defaultWorkspace');
    const parts = raw.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || raw || railText('rail.view.all');
  };
  for (const root of workspaceRoots) {
    const raw = normalizeRoot(typeof root === 'string' ? root : '');
    if (!raw) continue;
    const key = raw;
    if (byKey.has(key)) continue;
    const bucket = { key, label: labelOfRoot(raw), sessions: [] as LocalSessionView[] };
    byKey.set(key, bucket);
    buckets.push(bucket);
  }
  for (const item of sessions) {
    const raw = normalizeRoot(item.workspaceRoot || '');
    const key = raw || '__default_workspace__';
    const label = labelOfRoot(raw);
    let bucket = byKey.get(key);
    if (!bucket) { bucket = { key, label, sessions: [] }; byKey.set(key, bucket); buckets.push(bucket); }
    bucket.sessions.push(item);
  }
  return buckets;
}

/** 只给同名目录补一个排重片段，不在列表摊开本地路径；同名上级也相同则用固定序号。 */
function workspaceHints(buckets: RailProjectGroupsProps['buckets'], names: RailListProps['workspaceNames']): Map<string, string> {
  const matches = new Map<string, string[]>();
  for (const { key, label } of buckets) {
    const name = names?.[key] || label;
    const group = matches.get(name) ?? [];
    group.push(key);
    matches.set(name, group);
  }
  const hints = new Map<string, string>();
  for (const group of matches.values()) {
    if (group.length < 2) continue;
    const sorted = group.slice().sort();
    const parents = sorted.map((key) => {
      const parts = key.split(/[\\/]/).filter(Boolean);
      const parent = parts[parts.length - 2];
      return /^(users|home)$/i.test(parts[parts.length - 3] ?? '') || /^[a-z]:$/i.test(parent) ? '' : parent;
    });
    const unique = new Set(parents).size === parents.length;
    sorted.forEach((key, index) => hints.set(key, unique && parents[index] ? parents[index] : `#${index + 1}`));
  }
  return hints;
}

export interface RailListProps {
  pinned: LocalSessionView[];
  rest: LocalSessionView[];
  filtering?: boolean;
  workspaceRoots?: readonly string[];
  workspaceNames?: Record<string, string>;
  hiddenWorkspaces?: readonly string[];
  listMode: RailListMode;
  sort: RailSortMode;
  timelineNow?: Date;
  timelineLocale?: 'zh' | 'en';
  view: RailViewMode;
  groups: RailGroup[];
  activeGroupId: string | null;
  expanded: Record<string, boolean>;
  labels: { active: string; recent: string; pinned: string; top: string; showMore: (n: number) => string; collapse: string; count: (n: number) => string };
  renderRow: (item: LocalSessionView, tabStop?: string) => React.JSX.Element;
  rovingId?: string | null;
  onToggleGroup: (key: string) => void;
  onToggleExpand: (key: string) => void;
  onSelectGroup: (id: string | null) => void;
  onCreateGroup: (name: string, color: 'accent' | 'success' | 'warning' | 'danger' | 'info') => void;
  onRenameGroup: (id: string, name: string) => void;
  onRecolorGroup: (id: string, color: 'accent' | 'success' | 'warning' | 'danger' | 'info') => void;
  onDeleteGroup: (id: string) => void;
  canGroup: boolean;
  archived: LocalSessionView[];
  archiveSelected: Set<string>;
  busy: boolean;
  onToggleArchive: (id: string) => void;
  onRestore: (id: string) => void;
  onDeleteArchiveSelected: () => void;
  onNewSessionInWorkspace?: (root: string) => void;
  onRenameWorkspace?: (root: string, name: string) => void;
  onCopyWorkspacePath?: (root: string) => void;
  onOpenWorkspaceFolder?: (root: string) => void;
  onDeleteWorkspace?: (root: string) => void;
  onArchiveWorkspaceSessions?: (root: string) => void;
  /** 工作区分组顺序（本地持久化的 root 列表）；缺省按现有桶顺序。 */
  workspaceOrder?: readonly string[];
  onWorkspaceOrderChange?: (order: string[]) => void;
  emptyNode: React.JSX.Element | null;
}

export function RailListBody(props: RailListProps): React.JSX.Element {
  const { pinned, rest, labels } = props;
  const runtime = useRailRuntime();
  const [workspaceMenu, setWorkspaceMenu] = useState<string | null>(null);
  const [renamingWorkspace, setRenamingWorkspace] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [draggingWorkspace, setDraggingWorkspace] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ key: string; position: WorkspaceDropPosition } | null>(null);
  const [pendingFocusRoot, setPendingFocusRoot] = useState<string | null>(null);

  // 排序提交后把焦点还给同一个分组头（keyed 节点被搬移后部分浏览器会丢焦点）。
  useEffect(() => {
    if (!pendingFocusRoot) return;
    focusWorkspaceDrag(pendingFocusRoot);
    setPendingFocusRoot(null);
  }, [pendingFocusRoot]);

  useEffect(() => {
    if (!workspaceMenu || typeof document === 'undefined') return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest('[data-workspace-menu-root]')) return;
      setWorkspaceMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setWorkspaceMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [workspaceMenu]);

  function commitWorkspaceRename(root: string): void {
    const name = renameDraft.trim();
    if (name) props.onRenameWorkspace?.(root, name);
    setRenamingWorkspace(null);
  }

  // 已排序的完整工作区桶（含隐藏工作区，写回时保留它们的位置）；渲染再过滤隐藏项。
  const bucketOrder = applyWorkspaceOrder(
    projectBucketsInline(rest, props.workspaceRoots),
    props.workspaceOrder ?? [],
  );
  // 仅收起无命中的工作区，保留完整 bucketOrder，避免搜索时写坏拖动顺序。
  const visibleBuckets = bucketOrder.filter((bucket) => !(props.hiddenWorkspaces ?? []).includes(bucket.key)
    && (!props.filtering || bucket.sessions.length > 0));
  const hints = workspaceHints(bucketOrder, props.workspaceNames);

  function commitWorkspaceOrder(next: string[]): void {
    if (next.length === 0) return;
    props.onWorkspaceOrderChange?.(next);
  }
  function moveWorkspaceTo(root: string, position: WorkspaceDropPosition, targetRoot: string): void {
    const base = bucketOrder.map((bucket) => bucket.key);
    const next = moveWorkspaceInOrder(base, root, targetRoot, position);
    if (next.join('\n') === base.join('\n')) return;
    commitWorkspaceOrder(next);
  }
  function focusWorkspaceDrag(root: string): void {
    if (typeof document === 'undefined') return;
    const escaped = root.replace(/["\\]/g, '\\$&');
    document.querySelector<HTMLButtonElement>(
      `[data-testid="wb-workspace-drag"][data-workspace-root="${escaped}"]`,
    )?.focus();
  }
  function handleWorkspaceKey(event: React.KeyboardEvent<HTMLButtonElement>, root: string): void {
    const withModifier = (event.ctrlKey || event.metaKey) && event.altKey;
    const base = bucketOrder.map((bucket) => bucket.key);
    let next: string[] | null = null;
    if (withModifier && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      next = moveWorkspaceByOffset(base, root, event.key === 'ArrowUp' ? -1 : 1);
    } else if (event.key === 'Home' || event.key === 'End') {
      next = moveWorkspaceToEdge(base, root, event.key === 'Home' ? 'start' : 'end');
    }
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    if (next.join('\n') === base.join('\n')) return;
    commitWorkspaceOrder(next);
    // 排序后把焦点还给同一个分组头（节点被 React 复用/搬移，仍显式兜底）。
    focusWorkspaceDrag(root);
    setPendingFocusRoot(root);
  }

  const timelineLocale: 'zh' | 'en' = props.timelineLocale ?? railLocaleOf();
  const timelineGroups = props.view === 'all' && props.listMode === 'timeline' && runtime.org
    ? runtime.org.groupTimelineSessions(rest, props.sort, props.timelineNow ?? new Date(), timelineLocale)
    : [];

  return (
    <div data-rail-scroll="" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-1.5 space-y-3">
      {props.view === 'groups' ? (
        <>
          <RailGroupManager
            groups={props.groups} activeGroupId={props.activeGroupId} canGroup={props.canGroup}
            onSelect={props.onSelectGroup} onCreate={props.onCreateGroup} onRename={props.onRenameGroup}
            onRecolor={props.onRecolorGroup} onDelete={props.onDeleteGroup}
          />
          <section className="space-y-0.5">
            <h2 className="px-2 text-ui-xs font-medium tracking-wide text-fg-subtle">
              {props.activeGroupId
                ? props.groups.find((group) => group.id === props.activeGroupId)?.name || labels.top
                : labels.top}
            </h2>
            <ul className="space-y-0.5">{pinned.map(item => props.renderRow(item))}{rest.map(item => props.renderRow(item))}</ul>
          </section>
        </>
      ) : props.view === 'archived' ? (
        <RailArchivePanel
          sessions={props.archived} selected={props.archiveSelected} busy={props.busy}
          onToggle={props.onToggleArchive} onRestore={props.onRestore}
          onDeleteSelected={props.onDeleteArchiveSelected}
        />
      ) : (
        <>
          {pinned.length > 0 ? (
            <section className="space-y-1" data-testid="wb-pinned-group">
              <h2 className="px-2 text-ui-xs font-medium tracking-wide text-fg-subtle">{labels.pinned}</h2>
              <ul className="space-y-0.5">{pinned.map(item => props.renderRow(item))}</ul>
            </section>
          ) : null}
          {props.listMode === 'project' ? (
            <RailProjectGroups
              props={props}
              buckets={visibleBuckets}
              hints={hints}
              workspaceMenu={workspaceMenu}
              renamingWorkspace={renamingWorkspace}
              renameDraft={renameDraft}
              draggingWorkspace={draggingWorkspace}
              dropTarget={dropTarget}
              setWorkspaceMenu={setWorkspaceMenu}
              setPendingFocusRoot={setPendingFocusRoot}
              setRenamingWorkspace={setRenamingWorkspace}
              setRenameDraft={setRenameDraft}
              setDraggingWorkspace={setDraggingWorkspace}
              setDropTarget={setDropTarget}
              commitWorkspaceRename={commitWorkspaceRename}
              moveWorkspaceTo={moveWorkspaceTo}
              handleWorkspaceKey={handleWorkspaceKey}
            />
          ) : props.listMode === 'timeline' ? (
            <div className="space-y-2" data-testid="wb-rail-timeline">
              {timelineGroups.map((group) => (
                <RailTimelineGroup key={group.id} group={group} renderRow={props.renderRow} />
              ))}
            </div>
          ) : (
            <>
              <section className="space-y-1">
                <h2 className="px-2 text-ui-xs font-medium tracking-wide text-fg-subtle">{labels.active}</h2>
                <ul className="space-y-0.5">{rest.filter((item) => item.status === 'running' || item.status === 'queued' || item.status === 'waiting_approval').map(item => props.renderRow(item))}</ul>
              </section>
              <section className="space-y-1">
                <h2 className="px-2 text-ui-xs font-medium tracking-wide text-fg-subtle">{labels.recent}</h2>
                <ul className="space-y-0.5">{rest.filter((item) => item.status !== 'running' && item.status !== 'queued' && item.status !== 'waiting_approval').map(item => props.renderRow(item))}</ul>
              </section>
            </>
          )}
        </>
      )}
      {props.emptyNode}
    </div>
  );
}


interface RailProjectGroupsProps {
  props: RailListProps;
  hints: Map<string, string>;
  buckets: Array<{ key: string; label: string; sessions: LocalSessionView[] }>;
  workspaceMenu: string | null;
  renamingWorkspace: string | null;
  renameDraft: string;
  draggingWorkspace: string | null;
  dropTarget: { key: string; position: WorkspaceDropPosition } | null;
  setWorkspaceMenu: React.Dispatch<React.SetStateAction<string | null>>;
  setPendingFocusRoot: (key: string) => void;
  setRenamingWorkspace: React.Dispatch<React.SetStateAction<string | null>>;
  setRenameDraft: React.Dispatch<React.SetStateAction<string>>;
  setDraggingWorkspace: React.Dispatch<React.SetStateAction<string | null>>;
  setDropTarget: React.Dispatch<React.SetStateAction<{ key: string; position: WorkspaceDropPosition } | null>>;
  commitWorkspaceRename: (root: string) => void;
  moveWorkspaceTo: (root: string, position: WorkspaceDropPosition, targetRoot: string) => void;
  handleWorkspaceKey: (event: React.KeyboardEvent<HTMLButtonElement>, root: string) => void;
}

/** 工作区行首图标：静置显示文件夹，悬停整行时原地换成折叠箭头（收起朝右、展开朝左），不另占箭头列。 */
function WorkspaceFolderGlyph({ collapsed }: { collapsed: boolean }): React.JSX.Element {
  return (
    <span
      className="relative flex size-[14px] shrink-0 items-center justify-center text-fg-muted"
      data-testid="wb-workspace-glyph"
      data-state={collapsed ? 'collapsed' : 'expanded'}
      aria-hidden="true"
    >
      {collapsed
        ? <Folder className="size-[14px] group-hover/proj:hidden group-focus-within/proj:hidden" />
        : <FolderOpen className="size-[14px] group-hover/proj:hidden group-focus-within/proj:hidden" />}
      {collapsed
        ? <ChevronRight className="hidden size-[14px] group-hover/proj:block group-focus-within/proj:block" />
        : <ChevronLeft className="hidden size-[14px] group-hover/proj:block group-focus-within/proj:block" />}
    </span>
  );
}

/** 工作区分组块：拖拽排序 / 菜单 / 重命名 / 折叠分页（从 RailListBody 原样外提以守住函数体上限）。 */
function RailProjectGroups(p: RailProjectGroupsProps): React.JSX.Element {
  const { props, buckets: visibleBuckets } = p;
  const { labels } = props;
  const {
    workspaceMenu, renamingWorkspace, renameDraft, draggingWorkspace, dropTarget,
    setWorkspaceMenu, setRenamingWorkspace, setRenameDraft, setDraggingWorkspace, setDropTarget, setPendingFocusRoot,
    commitWorkspaceRename, moveWorkspaceTo, handleWorkspaceKey,
  } = p;
  const shownRows = visibleBuckets.flatMap(({ key, sessions }) => props.expanded[`collapsed:${key}`]
    ? [] : props.expanded[key] ? sessions : sessions.slice(0, 5));
  const tabStop = shownRows.some(item => item.id === props.rovingId) || props.pinned.some(item => item.id === props.rovingId)
    ? props.rovingId : shownRows[0]?.id;
  return (
    <div className={props.filtering ? 'space-y-0.5' : 'space-y-2'}>
              {visibleBuckets.map((bucket) => {
                const collapsed = props.expanded[`collapsed:${bucket.key}`] === true;
                const open = props.expanded[bucket.key] === true;
                const shown = open ? bucket.sessions : bucket.sessions.slice(0, 5);
                const hidden = bucket.sessions.length - shown.length;
                const menuOpen = workspaceMenu === bucket.key;
                const displayLabel = props.workspaceNames?.[bucket.key] || bucket.label;
                const hint = p.hints.get(bucket.key);
                return (
                  <section
                    key={bucket.key}
                    className="relative space-y-0.5"
                    data-testid="wb-project-group"
                    data-project-key={bucket.key}
                    data-workspace-root={bucket.key}
                  >
                    {dropTarget?.key === bucket.key && dropTarget.position === 'before' ? (
                      <div
                        aria-hidden="true"
                        data-testid="wb-workspace-drop-indicator"
                        data-drop-position="before"
                        className="pointer-events-none absolute -top-1 left-1.5 right-1.5 h-0.5 rounded-full bg-accent"
                      />
                    ) : null}
                    <div
                      className="group/proj flex items-center gap-0.5 rounded-md pr-0.5 transition-colors hover:bg-menu-hover/60"
                      onDragOver={(event) => {
                        if (renamingWorkspace === bucket.key) return;
                        const types = event.dataTransfer?.types;
                        if (types && !Array.from(types).includes(WORKSPACE_DRAG_MIME)) return;
                        if ((draggingWorkspace ?? '') === bucket.key) {
                          setDropTarget(null);
                          return;
                        }
                        event.preventDefault();
                        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
                        const rect = event.currentTarget.getBoundingClientRect();
                        const position = workspaceDropPosition(event.clientY, rect.top, rect.height);
                        setDropTarget((prev) => (
                          prev && prev.key === bucket.key && prev.position === position
                            ? prev
                            : { key: bucket.key, position }
                        ));
                      }}
                      onDragLeave={(event) => {
                        const related = event.relatedTarget;
                        if (related && typeof event.currentTarget.contains === 'function'
                          && event.currentTarget.contains(related as Node)) return;
                        setDropTarget((prev) => (prev?.key === bucket.key ? null : prev));
                      }}
                      onDrop={(event) => {
                        const source = event.dataTransfer?.getData(WORKSPACE_DRAG_MIME) || draggingWorkspace || '';
                        setDropTarget(null);
                        setDraggingWorkspace(null);
                        if (!source || source === bucket.key) return;
                        event.preventDefault();
                        const rect = event.currentTarget.getBoundingClientRect();
                        const position = dropTarget?.key === bucket.key
                          ? dropTarget.position
                          : workspaceDropPosition(event.clientY, rect.top, rect.height);
                        moveWorkspaceTo(source, position, bucket.key);
                      }}
                    >
                      {renamingWorkspace === bucket.key ? (
                         <div className="flex min-w-0 flex-1 items-center gap-[6px] rounded-md px-[6px] py-1">
                           <WorkspaceFolderGlyph collapsed={collapsed} />
                          <Input
                            inputSize="sm"
                            autoFocus
                            className="h-6 min-h-[var(--control-h-xs)] min-w-0 flex-1 text-ui-xs"
                            aria-label={lt('localWb4.rail.workspace.renameLabel')}
                            value={renameDraft}
                            onChange={(event) => setRenameDraft(event.target.value)}
                            onBlur={() => commitWorkspaceRename(bucket.key)}
                            onKeyDown={(event) => {
                              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                              if (event.key === 'Enter') { event.preventDefault(); commitWorkspaceRename(bucket.key); setPendingFocusRoot(bucket.key); }
                              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setRenamingWorkspace(null); setPendingFocusRoot(bucket.key); }
                            }}
                          />
                        </div>
                      ) : (
                        <button
                          type="button"
                          data-testid="wb-workspace-drag"
                          data-workspace-root={bucket.key}
                          draggable
                           className={cn('flex min-w-0 flex-1 items-center gap-[6px] rounded-md px-[6px] py-1 text-left cursor-grab active:cursor-grabbing',
                            props.filtering ? 'min-h-[26px]' : 'min-h-[28px]')}
                          aria-expanded={!collapsed} title={bucket.key}
                          aria-keyshortcuts="Control+Alt+ArrowUp Control+Alt+ArrowDown Home End"
                          onDragStart={(event) => {
                            setDraggingWorkspace(bucket.key);
                            if (event.dataTransfer) {
                              event.dataTransfer.setData(WORKSPACE_DRAG_MIME, bucket.key);
                              event.dataTransfer.effectAllowed = 'move';
                            }
                          }}
                          onDragEnd={() => {
                            setDraggingWorkspace(null);
                            setDropTarget(null);
                          }}
                          onKeyDown={(event) => handleWorkspaceKey(event, bucket.key)}
                          onClick={() => props.onToggleGroup(bucket.key)}
                        >
                          <WorkspaceFolderGlyph collapsed={collapsed} />
                           <span className="min-w-0 truncate text-sm leading-[16px] font-medium text-fg-secondary">{displayLabel}</span>
                          {hint && <span className="max-w-[46%] shrink-0 truncate rounded bg-subtle px-1 text-ui-xs font-normal text-fg-muted" data-testid="wb-workspace-hint">{hint}</span>}
                          <GripVertical className="ml-auto size-3 shrink-0 text-fg-subtle opacity-0 group-hover/proj:opacity-100 group-focus-within/proj:opacity-100" aria-hidden="true" />
                        </button>
                      )}
                      <div
                        data-workspace-menu-root={menuOpen ? '1' : undefined}
                        className="relative flex h-[26px] w-[52px] shrink-0 items-center justify-end"
                        onKeyDown={(event) => {
                          if (!menuOpen || event.key !== 'Escape') return;
                          event.preventDefault();
                          event.stopPropagation();
                          event.currentTarget.querySelector<HTMLButtonElement>('[data-testid="wb-workspace-menu-trigger"]')?.focus();
                          setWorkspaceMenu(null);
                        }}
                        onBlur={(event) => {
                          if (menuOpen && !event.currentTarget.contains(event.relatedTarget)) setWorkspaceMenu(null);
                        }}
                      >
                        <span className={cn(
                          'shrink-0 rounded-full bg-subtle/80 px-1.5 text-ui-xs tabular-nums text-fg-subtle',
                          menuOpen ? 'hidden' : 'group-hover/proj:hidden group-focus-within/proj:hidden',
                        )}>{bucket.sessions.length}</span>
                        <div className={cn(
                          'absolute inset-0 items-center justify-end gap-0.5',
                          menuOpen ? 'flex' : 'hidden group-hover/proj:flex group-focus-within/proj:flex',
                        )}>
                          <button
                            type="button"
                            data-testid="wb-workspace-new-session"
                            aria-label={lt('localWb4.rail.workspace.newSession')}
                            title={lt('localWb4.rail.workspace.newSession')}
                            onClick={() => props.onNewSessionInWorkspace?.(bucket.key)}
                            className="flex size-[25px] items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
                          >
                            <Plus className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            data-testid="wb-workspace-menu-trigger"
                            aria-haspopup="menu"
                            aria-expanded={menuOpen}
                            aria-label={lt('localWb4.rail.workspace.more')}
                            title={lt('localWb4.rail.workspace.more')}
                            onClick={() => setWorkspaceMenu(menuOpen ? null : bucket.key)}
                            className="flex size-[25px] items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
                          >
                            <MoreHorizontal className="size-3.5" />
                          </button>
                          {menuOpen ? (
                          <div
                            role="menu"
                            aria-label={lt('localWb4.rail.workspace.more')}
                            ref={fitRailMenu}
                            onKeyDown={moveRailMenuFocus}
                            className="absolute right-0 top-full z-40 w-[184px] overflow-y-auto overscroll-contain rounded-xl border border-border-default bg-popover p-1 shadow-lg [&>button]:min-h-[27px]"
                          >
                            <button
                              autoFocus
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ui-xs text-fg-primary hover:bg-menu-hover cursor-pointer"
                              onClick={() => {
                                setRenamingWorkspace(bucket.key);
                                setRenameDraft(displayLabel);
                                setWorkspaceMenu(null);
                              }}
                            >
                              <Pencil className="size-3.5 shrink-0 text-fg-muted" />
                              {lt('localWb4.rail.workspace.rename')}
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ui-xs text-fg-primary hover:bg-menu-hover cursor-pointer"
                              onClick={() => { props.onCopyWorkspacePath?.(bucket.key); setWorkspaceMenu(null); }}
                            >
                              <Copy className="size-3.5 shrink-0 text-fg-muted" />
                              {lt('localWb4.rail.workspace.copyPath')}
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ui-xs text-fg-primary hover:bg-menu-hover cursor-pointer"
                              onClick={() => { props.onOpenWorkspaceFolder?.(bucket.key); setWorkspaceMenu(null); }}
                            >
                              <FolderOpen className="size-3.5 shrink-0 text-fg-muted" />
                              {lt('localWb4.rail.workspace.openFolder')}
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ui-xs text-fg-primary hover:bg-menu-hover cursor-pointer disabled:opacity-40"
                              disabled={bucket.sessions.length === 0}
                              onClick={() => { props.onArchiveWorkspaceSessions?.(bucket.key); setWorkspaceMenu(null); }}
                            >
                              <Archive className="size-3.5 shrink-0 text-fg-muted" />
                              {lt('localWb4.rail.workspace.archiveAll')}
                            </button>
                            <div className="my-1 border-t border-border-subtle" />
                            <button
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ui-xs text-danger hover:bg-danger-soft cursor-pointer"
                              onClick={() => { props.onDeleteWorkspace?.(bucket.key); setWorkspaceMenu(null); }}
                            >
                              <Trash2 className="size-3.5 shrink-0" />
                              {lt('localWb4.rail.workspace.delete')}
                            </button>
                          </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                    {dropTarget?.key === bucket.key && dropTarget.position === 'after' ? (
                      <div
                        aria-hidden="true"
                        data-testid="wb-workspace-drop-indicator"
                        data-drop-position="after"
                        className="pointer-events-none absolute bottom-0 left-1.5 right-1.5 h-0.5 rounded-full bg-accent"
                      />
                    ) : null}
                    {!collapsed ? (
                      <>
                        <ul className="space-y-0.5 pl-[18px]">{shown.map(item => props.renderRow(item, tabStop ?? undefined))}</ul>
                        {hidden > 0 ? (
                          <button
                            type="button" className="ml-[18px] rounded-md px-1.5 py-0.5 text-ui-xs text-accent hover:bg-menu-hover cursor-pointer"
                            onClick={() => props.onToggleExpand(bucket.key)}
                          >{labels.showMore(hidden)}</button>
                        ) : open && bucket.sessions.length > 5 ? (
                          <button
                            type="button" className="ml-3 rounded-md px-1.5 py-0.5 text-ui-xs text-fg-subtle hover:bg-menu-hover cursor-pointer"
                            onClick={() => props.onToggleExpand(bucket.key)}
                          >{labels.collapse}</button>
                        ) : null}
                      </>
                    ) : null}
                  </section>
                );
              })}
    </div>
  );
}
