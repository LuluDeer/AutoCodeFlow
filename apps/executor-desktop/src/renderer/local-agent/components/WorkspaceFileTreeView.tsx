/** ALLOW: R33 展开态索引/懒加载补齐 effect 依赖收敛净增行；文件树展开、过滤、虚拟化与懒加载宿主接线集中在本组件，拆分属独立重构任务。 */
/**
 * 右侧多功能 Side Pane · 工作区文件目录树原语。
 * 将扁平路径组织为目录优先、字母排序的可折叠树，支持上下文勾选、Git 状态字母、
 * 目录折叠态后代变更聚合点、过滤搜索、当前预览高亮与 hover 快速预览/定位。
 * 行右键 / Shift+F10 打开只读上下文菜单（预览、复制路径、在文件夹中显示）。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  File,
  FileCode2,
  FileJson,
  FileText,
  Filter,
  Folder,
  FolderOpen,
  Search,
  X,
} from 'lucide-react';
import { Button, cn } from '../../ui';
import { FileTreeContextMenu, type FileTreeContextRequest } from '../file-tree-context';
import { buildWorkspaceFileDragPayload, WORKSPACE_FILE_DND_MIME } from '../file-tree-dnd';
import {
  aggregateDirStatus,
  gitStatusByPathOf,
  statusTitleOf,
  type GitStatusCode,
  type GitStatusEntryLike,
} from '../file-tree-status';
import { ftDnd } from '../file-tree-dnd-texts';
import { filterFileTreeEntries, normalizeFileTreePath } from '../file-tree-git-filter';
import { fileTreeLocale, ft } from '../file-tree-texts';
import {
  ensureRowVisible,
  resolveTreeKeyCommand,
  type TreeKeyboardRow,
} from '../file-tree-keyboard';
import {
  FILE_TREE_BASE_PADDING,
  FILE_TREE_INDENT,
  guideLineOffsets,
  stickyAncestors,
  type StickyAncestorBar,
} from '../file-tree-guide';
import {
  FILE_TREE_OVERSCAN,
  FILE_TREE_ROW_HEIGHT,
  compactDirectoryChains,
  flattenVisibleTree,
  sliceVisibleRows,
} from '../file-tree-virtual';
import {
  LAZY_TREE_DEMAND_TREE_FILTER,
  LAZY_TREE_DEMAND_INSPECTOR_CHANGED,
  collectDirChainAliases,
  collectUnloadedDirStatuses,
  getActiveLazyTreeHost,
  isDirExpandedWithAliases as dirExpanded,
  readLazyTreeFilterState,
  rememberLazyTreeFilterState,
  setLazyTreeFullListDemand,
} from '../workspace-lazy-tree';

export interface FileTreeEntry {
  path: string;
  /** R29：懒加载显式目录条目（含空目录）；缺省按文件处理（旧全量列表兼容）。 */
  type?: 'file' | 'dir';
  size?: number;
}

/**
 * R31：Inspector 外层「仅本次改动」筛选（fileFilter==='changed'）同样需要全量列表；
 * 从本模块转出，InspectorFilesContent 不必新增 workspace-lazy-tree 依赖。
 */
export function setInspectorChangedFullListDemand(needed: boolean): void {
  setLazyTreeFullListDemand(LAZY_TREE_DEMAND_INSPECTOR_CHANGED, needed === true);
}

export interface WorkspaceFileTreeViewProps {
  entries: readonly FileTreeEntry[];
  selectedPaths: readonly string[];
  changedPaths?: readonly string[];
  activePreviewPath?: string | null;
  filterQuery?: string;
  onFilterQueryChange?: (q: string) => void;
  onToggleSelect: (path: string) => void;
  onPreview: (path: string) => void;
  onReveal?: (path: string) => void;
  revealReady?: boolean;
  /** 只读 getWorkspaceGitStatus().entries；与 changedPaths 并用，真实状态优先。 */
  gitEntries?: readonly GitStatusEntryLike[];
  /** R20：隐藏文件开关状态；缺省关，渲染成 header 上的 `file-tree-hidden-toggle`。 */
  showHidden?: boolean;
  /** R20：缺省不渲染开关（旧调用方 / 既有 selftest 行为不变），传入即接线。 */
  onToggleHidden?: () => void;
}

interface TreeDirNode {
  type: 'dir';
  name: string;
  path: string;
  children: TreeNode[];
  hasChanged: boolean;
  status: GitStatusCode | null;
  changedCount: number;
}

interface TreeFileNode {
  type: 'file';
  name: string;
  path: string;
  size?: number;
  status: GitStatusCode | null;
}

type TreeNode = TreeDirNode | TreeFileNode;

interface MutableDirNode {
  name: string;
  path: string;
  dirs: Map<string, MutableDirNode>;
  files: TreeFileNode[];
}

function buildFileTree(
  entries: readonly FileTreeEntry[],
  changedSet: ReadonlySet<string>,
  gitStatusByPath: ReadonlyMap<string, GitStatusCode>,
  includeUnloadedStatuses = false,
): TreeNode[] {
  const root: MutableDirNode = {
    name: '',
    path: '',
    dirs: new Map(),
    files: [],
  };
  const entryPaths = new Set<string>();
  const dirPaths = new Set<string>();

  const ensureDir = (dir: MutableDirNode, segments: readonly string[]): MutableDirNode => {
    let current = dir;
    for (const segment of segments) {
      const dirPath = current.path ? `${current.path}/${segment}` : segment;
      let next = current.dirs.get(segment);
      if (!next) {
        next = { name: segment, path: dirPath, dirs: new Map(), files: [] };
        current.dirs.set(segment, next);
      }
      dirPaths.add(dirPath);
      current = next;
    }
    return current;
  };

  for (const entry of entries) {
    const normalized = normalizeFileTreePath(entry.path);
    if (!normalized) continue;
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    if (entry.type === 'dir') {
      ensureDir(root, parts);
      continue;
    }
    const current = ensureDir(root, parts.slice(0, -1));
    const fileName = parts[parts.length - 1];
    const status = gitStatusByPath.get(normalized) ?? (changedSet.has(normalized) ? 'M' : null);
    entryPaths.add(normalized);
    current.files.push({
      type: 'file',
      name: fileName,
      path: entry.path,
      size: entry.size,
      status,
    });
  }

  const extraStatuses = includeUnloadedStatuses
    ? collectUnloadedDirStatuses(entryPaths, Array.from(changedSet), gitStatusByPath, dirPaths)
    : new Map<string, { statuses: string[]; count: number }>();

  function finalize(dir: MutableDirNode): { nodes: TreeNode[]; status: GitStatusCode | null; changedCount: number } {
    const sortedDirs = Array.from(dir.dirs.values()).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );
    const sortedFiles = [...dir.files].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );

    const nodes: TreeNode[] = [];
    const childStatuses: (GitStatusCode | null)[] = [];
    let changedCount = 0;

    for (const childDir of sortedDirs) {
      const sub = finalize(childDir);
      childStatuses.push(sub.status);
      changedCount += sub.changedCount;
      nodes.push({
        type: 'dir',
        name: childDir.name,
        path: childDir.path,
        children: sub.nodes,
        hasChanged: sub.status !== null,
        status: sub.status,
        changedCount: sub.changedCount,
      });
    }

    for (const file of sortedFiles) {
      if (file.status !== null) {
        childStatuses.push(file.status);
        changedCount += 1;
      }
      nodes.push(file);
    }

    const extra = extraStatuses.get(dir.path);
    if (extra) {
      childStatuses.push(...(extra.statuses as GitStatusCode[]));
      changedCount += extra.count;
    }

    return { nodes, status: aggregateDirStatus(childStatuses), changedCount };
  }

  return finalize(root).nodes;
}

/** 收集过滤态下可见的目录，关闭开关时保留其展开，避免刚恢复的文件被旧折叠态藏住。 */
function collectDirPaths(nodes: readonly TreeNode[], out: Record<string, boolean>): void {
  for (const node of nodes) {
    if (node.type !== 'dir') continue;
    out[node.path] = true;
    collectDirPaths(node.children, out);
  }
}

function renderFileIcon(fileName: string): React.JSX.Element {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.json')) {
    return <FileJson className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
  }
  if (
    lower.endsWith('.ts')
    || lower.endsWith('.tsx')
    || lower.endsWith('.js')
    || lower.endsWith('.jsx')
    || lower.endsWith('.mjs')
    || lower.endsWith('.cjs')
    || lower.endsWith('.py')
    || lower.endsWith('.go')
    || lower.endsWith('.rs')
    || lower.endsWith('.css')
    || lower.endsWith('.html')
  ) {
    return <FileCode2 className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
  }
  if (lower.endsWith('.md') || lower.endsWith('.txt') || lower.endsWith('.yml') || lower.endsWith('.yaml')) {
    return <FileText className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
  }
  return <File className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />;
}

function gitStatusToneClass(code: GitStatusCode): string {
  switch (code) {
    case 'A':
      return 'bg-success-soft text-success';
    case 'D':
    case 'U':
      return 'bg-danger-soft text-danger';
    case 'R':
      return 'bg-info-soft text-info';
    case 'M':
      return 'bg-warning-soft text-warning';
    default:
      return 'bg-subtle text-fg-muted';
  }
}

const EMPTY_GIT_ENTRIES: readonly GitStatusEntryLike[] = [];
const EMPTY_CHANGED_PATHS: readonly string[] = [];

/** R20：路径任一段以 `.` 开头即隐藏（`.env`、`.github/config.yml` 都算）。 */
function isHiddenTreePath(path: string): boolean {
  return path.split('/').some((segment) => segment.startsWith('.'));
}

function contextRequestFromEvent(
  event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>,
  node: TreeNode,
  useClient: boolean,
): FileTreeContextRequest {
  const rect = event.currentTarget.getBoundingClientRect();
  const client = event as React.MouseEvent<HTMLElement>;
  const x = useClient && Number.isFinite(client.clientX) && client.clientX > 0 ? client.clientX : rect.left;
  const y = useClient && Number.isFinite(client.clientY) && client.clientY > 0 ? client.clientY : rect.bottom;
  return { path: node.path, kind: node.type, x: Math.round(x), y: Math.round(y) };
}

interface TreeRowCallbacks {
  onToggleDir: (path: string, depth: number) => void;
  onToggleSelect: (path: string) => void;
  onPreview: (path: string) => void;
  onReveal?: (path: string) => void;
  revealReady: boolean;
  onContextMenu: (event: React.MouseEvent<HTMLElement>, node: TreeNode) => void;
  onKeyDown: (
    event: React.KeyboardEvent<HTMLElement>,
    node: TreeNode,
    rowKey: string,
    depth: number,
  ) => void;
  onFocus: (rowKey: string) => void;
}

interface TreeRowState {
  depth: number;
  expanded: boolean;
  selected: boolean;
  activePreview: boolean;
}

/** 单行渲染留在组件外，虚拟窗口只负责定位，避免主函数体随虚拟化增长。 */
function renderTreeRow(
  node: TreeNode,
  state: TreeRowState,
  cb: TreeRowCallbacks,
): React.JSX.Element {
  const paddingLeft = state.depth * FILE_TREE_INDENT + FILE_TREE_BASE_PADDING;

  if (node.type === 'dir') {
    return (
      <button
        type="button"
        tabIndex={-1}
        draggable={false}
        aria-disabled="true"
        className="flex h-7 min-h-[var(--control-h-sm)] w-full items-center gap-1.5 rounded-md pr-2 text-left text-ui-sm text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer select-none"
        style={{ paddingLeft }}
        title={`${node.path} · ${ftDnd('fileTree.dnd.dirDisabled')}`}
        data-testid="file-tree-dir"
        data-path={node.path}
        data-hidden={isHiddenTreePath(node.path) ? 'true' : undefined}
        data-dnd-disabled="dir"
        onClick={() => cb.onToggleDir(node.path, state.depth)}
        onContextMenu={(event) => cb.onContextMenu(event, node)}
      >
        {state.expanded ? (
          <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
        )}
        {state.expanded ? (
          <FolderOpen className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
        ) : (
          <Folder className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium">{node.name}</span>
        {!state.expanded && node.status !== null ? (
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 font-mono text-ui-xs font-semibold leading-none',
              gitStatusToneClass(node.status),
            )}
            title={ft('fileTree.dirChanged', node.changedCount)}
            aria-label={ft('fileTree.dirChanged', node.changedCount)}
            data-testid="file-tree-dir-changed"
            data-status={node.status}
          >
            <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
            <span aria-hidden="true">{node.status}</span>
          </span>
        ) : null}
      </button>
    );
  }

  const isSelected = state.selected;
  const isActivePreview = state.activePreview;

  return (
    <div
      draggable
      className={cn(
        'group flex h-7 items-center gap-1.5 rounded-md pr-1.5 text-ui-sm transition-colors',
        isActivePreview
          ? 'bg-card-selected text-fg-primary font-medium'
          : 'text-fg-secondary hover:bg-menu-hover hover:text-fg-primary',
      )}
      style={{ paddingLeft }}
      data-testid="file-tree-file"
      data-path={node.path}
      data-active-preview={isActivePreview ? 'true' : undefined}
      data-hidden={isHiddenTreePath(node.path) ? 'true' : undefined}
      data-dnd-kind="file"
      onContextMenu={(event) => cb.onContextMenu(event, node)}
      onDragStart={(event) => {
        const payload = buildWorkspaceFileDragPayload(node.path, node.name);
        if (payload === null) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData(WORKSPACE_FILE_DND_MIME, payload);
      }}
    >
      <input
        type="checkbox"
        tabIndex={-1}
        className="size-3.5 shrink-0 rounded border-border-default accent-accent cursor-pointer"
        checked={isSelected}
        aria-label={ft('fileTree.select.aria', node.path)}
        title={ft('fileTree.select.title')}
        data-testid="file-tree-checkbox"
        onChange={() => cb.onToggleSelect(node.path)}
      />

      <button
        type="button"
        tabIndex={-1}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
        title={node.path}
        data-testid="file-tree-preview-trigger"
        onClick={() => cb.onPreview(node.path)}
      >
        {renderFileIcon(node.name)}
        <span className="min-w-0 truncate">{node.name}</span>
      </button>

      {node.status !== null ? (
        <span
          className={cn(
            'shrink-0 rounded px-1 py-0.5 font-mono text-ui-xs font-semibold leading-none',
            gitStatusToneClass(node.status),
          )}
          title={statusTitleOf(node.status, fileTreeLocale())}
          aria-label={statusTitleOf(node.status, fileTreeLocale())}
          data-testid="file-tree-git-status"
          data-status={node.status}
        >
          {node.status}
        </span>
      ) : null}

      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        <button
          type="button"
          tabIndex={-1}
          className="inline-flex size-5 items-center justify-center rounded text-fg-muted transition-colors hover:bg-card hover:text-fg-primary cursor-pointer"
          title={ft('fileTree.previewFile', node.name)}
          aria-label={ft('fileTree.previewFile', node.name)}
          onClick={() => cb.onPreview(node.path)}
        >
          <Eye className="size-3" aria-hidden="true" />
        </button>
        {cb.onReveal ? (
          <button
            type="button"
            tabIndex={-1}
            className="inline-flex size-5 items-center justify-center rounded text-fg-muted transition-colors hover:bg-card hover:text-fg-primary disabled:pointer-events-none disabled:opacity-45 cursor-pointer"
            disabled={!cb.revealReady}
            title={cb.revealReady ? ft('fileTree.revealInFolder') : ft('fileTree.revealUnavailable')}
            aria-label={ft('fileTree.revealAria', node.name)}
            onClick={() => cb.onReveal?.(node.path)}
          >
            <FolderOpen className="size-3" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

interface FileTreeHeaderProps {
  filterQuery: string;
  onFilterQueryChange?: (q: string) => void;
  onlyChanged: boolean;
  toggleChangedFilter: () => void;
  showHidden: boolean;
  onToggleHidden?: () => void;
}

/** 头部保持普通渲染函数（不是 React 组件）：旧 selftest 的最小 createElement 不展开函数组件。 */
function renderFileTreeHeader({
  filterQuery,
  onFilterQueryChange,
  onlyChanged,
  toggleChangedFilter,
  showHidden,
  onToggleHidden,
}: FileTreeHeaderProps): React.JSX.Element {
  return (
    <div className="shrink-0 space-y-2 border-b border-border-subtle bg-sidebar/60 p-2">
      {onFilterQueryChange ? (
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-2 size-3.5 text-fg-subtle"
            aria-hidden="true"
          />
          <input
            type="text"
            value={filterQuery}
            onChange={(event) => onFilterQueryChange(event.target.value)}
            aria-label={ft('fileTree.filter.aria')}
            placeholder={ft('fileTree.filter.placeholder')}
            className="h-7 min-h-[var(--control-h-sm)] w-full rounded-md border border-border-subtle bg-input pl-7 pr-6 text-ui-sm text-fg-primary placeholder:text-fg-subtle focus:border-border-strong focus:bg-input-focused focus:outline-none"
            data-testid="file-tree-filter-input"
          />
          {filterQuery ? (
            <button
              type="button"
              className="absolute right-1.5 inline-flex size-4 items-center justify-center rounded text-fg-subtle hover:text-fg-primary cursor-pointer"
              aria-label={ft('fileTree.filter.clear')}
              onClick={() => onFilterQueryChange('')}
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          variant={onlyChanged ? 'secondary' : 'ghost'}
          size="xs"
          className={cn(onlyChanged && 'bg-card shadow-2xs')}
          aria-pressed={onlyChanged}
          title={ft('fileTree.changed.title')}
          data-testid="file-tree-changed-toggle"
          onClick={toggleChangedFilter}
        >
          <Filter className="size-3" aria-hidden="true" />
          <span>{ft('fileTree.changed.toggle')}</span>
        </Button>
        {onToggleHidden ? (
          <Button
            type="button"
            variant={showHidden ? 'secondary' : 'ghost'}
            size="xs"
            className={cn(showHidden && 'bg-card shadow-2xs')}
            aria-pressed={showHidden === true}
            title={ft('fileTree.hidden.title')}
            data-testid="file-tree-hidden-toggle"
            onClick={onToggleHidden}
          >
            {showHidden ? (
              <Eye className="size-3" aria-hidden="true" />
            ) : (
              <EyeOff className="size-3" aria-hidden="true" />
            )}
            <span>{ft('fileTree.hidden.toggle')}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function renderAncestorBar(bar: StickyAncestorBar): React.JSX.Element | null {
  if (bar.ancestors.length === 0) return null;
  return (
    <div
      className="sticky top-0 z-10 flex h-6 shrink-0 items-center gap-1 overflow-hidden border-b border-border-subtle bg-sidebar/80 px-2 text-ui-xs text-fg-muted"
      data-testid="file-tree-ancestor-bar"
      data-ancestor-top-index={String(bar.rowIndex)}
      data-ancestor-count={String(bar.ancestors.length)}
      title={ft('fileTree.ancestor.label')}
      aria-hidden="true"
    >
      <Folder className="size-3 shrink-0" aria-hidden="true" />
      <span
        className="min-w-0 truncate"
        data-ancestor-path={bar.ancestors[bar.ancestors.length - 1]?.path ?? ''}
      >
        {bar.ancestors.map((ancestor) => ancestor.name).join(' / ')}
      </span>
    </div>
  );
}

interface TreeItemRenderProps {
  row: { key: string; depth: number; node: TreeNode };
  index: number;
  windowStart: number;
  rovingKey: string | null;
  activePreviewPath: string | null;
  selected: boolean;
  expanded: boolean;
  rowCallbacks: TreeRowCallbacks;
}

function renderTreeItem({
  row,
  index,
  windowStart,
  rovingKey,
  activePreviewPath,
  selected,
  expanded,
  rowCallbacks,
}: TreeItemRenderProps): React.JSX.Element {
  const node = row.node;
  const isRoving = rovingKey === row.key;
  return (
    <div
      key={row.key}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={node.type === 'dir' ? expanded : undefined}
      aria-selected={node.type === 'file' ? activePreviewPath === node.path : undefined}
      tabIndex={isRoving ? 0 : -1}
      data-tree-key={row.key}
      className="absolute inset-x-0 rounded-md outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
      style={{ top: (windowStart + index) * FILE_TREE_ROW_HEIGHT, height: FILE_TREE_ROW_HEIGHT }}
      onKeyDown={(event) => rowCallbacks.onKeyDown(event, node, row.key, row.depth)}
      onFocus={() => rowCallbacks.onFocus(row.key)}
    >
      {guideLineOffsets(row.depth).map((offset, level) => (
        <span
          key={`guide:${level}`}
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 top-0 w-px bg-border-subtle"
          data-testid="file-tree-guide"
          data-guide-level={String(level)}
          style={{ left: offset }}
        />
      ))}
      {renderTreeRow(node, {
        depth: row.depth,
        expanded,
        selected,
        activePreview: activePreviewPath === node.path,
      }, rowCallbacks)}
    </div>
  );
}

function buildKeyboardRows(
  treeRows: readonly { key: string; depth: number; node: TreeNode }[],
  isDirExpanded: (dirPath: string, depth: number) => boolean,
): TreeKeyboardRow[] {
  return treeRows.map((row) => ({
    key: row.key,
    depth: row.depth,
    type: row.node.type,
    childrenCount: row.node.type === 'dir' ? row.node.children.length : 0,
    expanded: row.node.type === 'dir' ? isDirExpanded(row.node.path, row.depth) : false,
  }));
}

function buildStickyRows(treeRows: readonly { key: string; depth: number; node: TreeNode }[]) {
  return treeRows.map((row) => ({
    key: row.key,
    depth: row.depth,
    path: row.node.path,
    name: row.node.name,
    type: row.node.type,
  }));
}

function resolveRovingKey(
  rows: readonly { key: string }[],
  activeKey: string | null,
): string | null {
  if (rows.length === 0) return null;
  if (activeKey && rows.some((row) => row.key === activeKey)) return activeKey;
  return rows[0].key;
}

function focusTreeRow(container: HTMLDivElement | null, rowKey: string): void {
  if (!container) return;
  const candidates = Array.from(container.querySelectorAll('[data-tree-key]'));
  for (const candidate of candidates) {
    if (candidate.getAttribute('data-tree-key') === rowKey) {
      (candidate as HTMLElement).focus({ preventScroll: true });
      return;
    }
  }
}

function useTreeViewportMeasurement(
  scrollRef: { current: HTMLDivElement | null },
  setViewportHeight: (height: number) => void,
): void {
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => setViewportHeight(element.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRef, setViewportHeight]);
}

export function WorkspaceFileTreeView({
  entries,
  selectedPaths,
  changedPaths = EMPTY_CHANGED_PATHS,
  activePreviewPath = null,
  filterQuery = '',
  onFilterQueryChange,
  onToggleSelect,
  onPreview,
  onReveal,
  revealReady = true,
  gitEntries = EMPTY_GIT_ENTRIES,
  showHidden = false,
  onToggleHidden,
}: WorkspaceFileTreeViewProps): React.JSX.Element {
  const lazyHost = getActiveLazyTreeHost();
  const persistedState = readLazyTreeFilterState(lazyHost);
  const [dirOverrides, setDirOverrides] = useState<Record<string, boolean>>(() => persistedState?.dirOverrides ?? {});
  const [onlyChanged, setOnlyChanged] = useState<boolean>(() => persistedState?.onlyChanged === true);
  const [contextMenu, setContextMenu] = useState<FileTreeContextRequest | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  // R28：roving tabindex 的当前行 key + 键盘移动后待聚焦的行 key。
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [pendingFocusKey, setPendingFocusKey] = useState<string | null>(null);
  const lazyMode = lazyHost !== null && lazyHost.isLazy();

  useEffect(() => { rememberLazyTreeFilterState(lazyHost, { onlyChanged }); }, [onlyChanged]);

  const selectedSet = useMemo(
    () => new Set(selectedPaths.map((path) => normalizeFileTreePath(path))),
    [selectedPaths],
  );
  const changedSet = useMemo(
    () => new Set(changedPaths.map((path) => normalizeFileTreePath(path))),
    [changedPaths],
  );
  const gitStatusByPath = useMemo(() => gitStatusByPathOf(gitEntries), [gitEntries]);
  const normalizedQuery = filterQuery.trim().toLowerCase();

  const filteredEntries = useMemo(
    () => filterFileTreeEntries({
      entries,
      gitEntries,
      changedPaths,
      onlyChanged,
      query: filterQuery,
    }),
    [entries, gitEntries, changedPaths, onlyChanged, filterQuery],
  );

  const emptyText = onlyChanged
    ? ft('fileTree.changed.empty')
    : normalizedQuery
      ? ft('fileTree.empty.filtered')
      : ft('fileTree.empty.noFiles');

  // R21：建树后先合并单子目录链（`src/core/utils` 一行显示）再交给虚拟化。
  // 合并行 path = 最深目录真实路径 ⇒ 展开折叠、右键、data-path 都沿用同一路径。
  const treeNodes = useMemo(
    () => compactDirectoryChains(buildFileTree(filteredEntries, changedSet, gitStatusByPath, lazyMode)),
    [filteredEntries, changedSet, gitStatusByPath, lazyMode],
  );
  const dirAliases = useMemo(() => collectDirChainAliases(treeNodes), [treeNodes]);

  function isDirExpanded(dirPath: string, depth: number): boolean {
    // R33 PERF：可见行的展开态在 expandedByPath 里一次算好（含别名来源判定），
    // 渲染期只做 O(1) 查表；不在表里的路径（理论上不存在）才退回原判定。
    const known = expandedByPath.get(dirPath);
    if (known !== undefined) return known;
    return dirExpanded(
      dirOverrides, dirPath, depth, Boolean(normalizedQuery || onlyChanged), lazyMode, dirAliases,
    );
  }

  function toggleDir(dirPath: string, depth: number): void {
    const current = isDirExpanded(dirPath, depth);
    const next = { ...dirOverrides, [dirPath]: !current };
    setDirOverrides(next);
    rememberLazyTreeFilterState(lazyHost, { dirOverrides: next });
    if (!current && lazyMode) lazyHost?.requestDir(dirPath);
  }

  function toggleChangedFilter(): void {
    if (onlyChanged) {
      const expanded: Record<string, boolean> = {};
      collectDirPaths(treeNodes, expanded);
      const next = { ...dirOverrides };
      for (const dirPath of Object.keys(expanded)) {
        if (!Object.prototype.hasOwnProperty.call(next, dirPath)) next[dirPath] = true;
      }
      setDirOverrides(next);
      rememberLazyTreeFilterState(lazyHost, { dirOverrides: next });
    }
    setOnlyChanged((value) => !value);
  }

  function openContextMenu(event: React.MouseEvent<HTMLElement>, node: TreeNode): void {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu(contextRequestFromEvent(event, node, true));
  }

  // Shift+F10（以及 ContextMenu 键）与右键等价：打开当前行的上下文菜单。
  // 其余按键交给纯函数 resolveTreeKeyCommand：方向键 / Home / End 移动焦点，
  // ArrowLeft/Right 折叠展开或入子回父，Enter 预览，Space 选择。
  function handleTreeItemKeyDown(
    event: React.KeyboardEvent<HTMLElement>,
    node: TreeNode,
    rowKey: string,
    depth: number,
  ): void {
    if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
      event.preventDefault();
      event.stopPropagation();
      setContextMenu(contextRequestFromEvent(event, node, false));
      return;
    }

    // 焦点若落在行内原生控件（鼠标点过 checkbox / 按钮），Enter/Space 由控件
    // 自己处理，避免冒泡到这里再触发一次同样的回调。
    const eventTarget = event.target as HTMLElement | null;
    if (
      (event.key === 'Enter' || event.key === ' ')
      && eventTarget
      && eventTarget !== event.currentTarget
    ) {
      return;
    }

    const resolution = resolveTreeKeyCommand(keyboardRows, rowKey, event.key);
    if (!resolution.handled) return;
    event.preventDefault();
    event.stopPropagation();

    switch (resolution.action) {
      case 'move': {
        const nextRow = treeRows[resolution.index];
        if (!nextRow) return;
        setActiveKey(nextRow.key);
        setPendingFocusKey(nextRow.key);
        const nextScroll = ensureRowVisible(
          resolution.index,
          scrollTop,
          viewportHeight,
          FILE_TREE_ROW_HEIGHT,
        );
        if (nextScroll !== scrollTop) {
          setScrollTop(nextScroll);
          if (scrollRef.current) scrollRef.current.scrollTop = nextScroll;
        }
        return;
      }
      case 'expand':
      case 'collapse':
      case 'toggleDir':
        toggleDir(node.path, depth);
        return;
      case 'preview':
        if (node.type === 'file') onPreview(node.path);
        return;
      case 'select':
        if (node.type === 'file') onToggleSelect(node.path);
        return;
      default:
        return;
    }
  }

  const treeRows = useMemo(
    () => flattenVisibleTree(
      treeNodes,
      (node, depth) => dirExpanded(dirOverrides, node.path, depth, Boolean(normalizedQuery || onlyChanged), lazyMode, dirAliases),
    ),
    [treeNodes, dirOverrides, normalizedQuery, onlyChanged, lazyMode, dirAliases],
  );
  // R33 PERF：把「可见目录行 → 是否展开」一次算好并记忆化。原来 isDirExpanded 在
  // 每次渲染里被 buildKeyboardRows / renderTreeItem / 懒加载补齐 effect 反复调用，
  // 每次都要扫一遍别名表（O(行数 × 别名数)）；现在渲染期只查表。
  const expandedByPath = useMemo(() => {
    const out = new Map<string, boolean>();
    const filtering = Boolean(normalizedQuery || onlyChanged);
    for (const row of treeRows) {
      if (row.node.type !== 'dir') continue;
      out.set(row.node.path, dirExpanded(dirOverrides, row.node.path, row.depth, filtering, lazyMode, dirAliases));
    }
    return out;
  }, [treeRows, dirOverrides, normalizedQuery, onlyChanged, lazyMode, dirAliases]);
  const windowRows = useMemo(
    () => sliceVisibleRows(treeRows, scrollTop, viewportHeight, FILE_TREE_ROW_HEIGHT, FILE_TREE_OVERSCAN),
    [treeRows, scrollTop, viewportHeight],
  );

  // 键盘导航只认可见行（折叠 / 过滤 / 仅变更 / 隐藏 / compact 已体现在 treeRows）。
  const keyboardRows = useMemo(
    () => buildKeyboardRows(treeRows, isDirExpanded),
    [treeRows, dirOverrides, normalizedQuery, onlyChanged, lazyMode, dirAliases],
  );

  // sticky 祖先条：当前可视首行的 root→parent 链，渲染在滚动视口之外，
  // 不占虚拟列表的行坐标、不覆盖行内容。
  const ancestorBar = useMemo(
    () => stickyAncestors(buildStickyRows(treeRows), scrollTop, FILE_TREE_ROW_HEIGHT),
    [treeRows, scrollTop],
  );

  // roving tabindex：虚拟窗口内恰好一行 tabIndex=0；activeKey 滚出窗口时
  // 退回窗口首行，保证 DOM 里始终有一个 Tab 入口。
  const rovingKey = useMemo(
    () => resolveRovingKey(windowRows.rows, activeKey),
    [activeKey, windowRows],
  );

  const rowCallbacks: TreeRowCallbacks = {
    onToggleDir: toggleDir,
    onToggleSelect,
    onPreview,
    onReveal,
    revealReady,
    onContextMenu: openContextMenu,
    onKeyDown: handleTreeItemKeyDown,
    onFocus: setActiveKey,
  };

  useTreeViewportMeasurement(scrollRef, setViewportHeight);

  // 切换搜索词 / 仅看变更属于新结果集，回顶；展开折叠保留滚动位置。
  useEffect(() => {
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [normalizedQuery, onlyChanged]);

  // R29：搜索 / 仅变更需要全量列表才能命中未加载目录 ⇒ 通知 hook 全量回退。
  const fullListNeeded = Boolean(normalizedQuery) || onlyChanged;
  useEffect(() => {
    getActiveLazyTreeHost()?.setFullListNeeded(fullListNeeded, LAZY_TREE_DEMAND_TREE_FILTER);
  }, [fullListNeeded]);

  // 懒加载展开态补齐：已展开目录若尚未加载（含子目录链合并后的最深 path）则触发。
  // R33 PERF：原实现没有依赖数组 ⇒ 每次渲染都全量扫一遍树行 + 展开判定。这里把
  // 「已展开目录」收敛成 primitive 稳定键（路径串）：值相同即不重跑 effect，
  // 与 useMemo 是否命中无关（ensureDirLoaded 本身对在途/失败目录 no-op）。
  const lazyExpandedKey = useMemo(() => {
    if (!lazyMode) return '';
    const paths: string[] = [];
    for (const row of treeRows) {
      if (row.node.type === 'dir' && expandedByPath.get(row.node.path) === true) paths.push(row.node.path);
    }
    // 分隔符用 NUL：目录名里可能含换行（POSIX 允许），不能让键被拆错。
    return paths.join('\u0000');
  }, [lazyMode, treeRows, expandedByPath]);

  useEffect(() => {
    if (!lazyExpandedKey) return;
    const host = getActiveLazyTreeHost();
    if (!host || !host.isLazy()) return;
    for (const dirPath of lazyExpandedKey.split('\u0000')) host.ensureDirLoaded(dirPath);
  }, [lazyHost, lazyExpandedKey]);

  // 键盘移动后，等虚拟窗口按新 scrollTop 重渲染，再把焦点交给目标 treeitem。
  useEffect(() => {
    if (pendingFocusKey === null) return;
    focusTreeRow(scrollRef.current, pendingFocusKey);
    setPendingFocusKey(null);
  }, [pendingFocusKey, windowRows.start]);

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden bg-panel text-fg-primary"
      data-testid="workspace-file-tree"
      style={{ maxHeight: 'inherit' }}
    >
      {renderFileTreeHeader({
        filterQuery,
        onFilterQueryChange,
        onlyChanged,
        toggleChangedFilter,
        showHidden,
        onToggleHidden,
      })}

      {renderAncestorBar(ancestorBar)}

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-1.5"
        role="tree"
        aria-label={ft('fileTree.tree.aria')}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      >
        {treeRows.length === 0 ? (
          <p
            className="px-2 py-6 text-center text-ui-sm text-fg-muted"
            data-testid="file-tree-empty"
            role="status"
          >
            {onlyChanged ? (
              <span data-testid="file-tree-changed-empty">{emptyText}</span>
            ) : (
              emptyText
            )}
          </p>
        ) : (
          <div
            className="relative w-full"
            role="presentation"
            style={{ height: treeRows.length * FILE_TREE_ROW_HEIGHT }}
          >
            {windowRows.rows.map((row, index) => renderTreeItem({
              row,
              index,
              windowStart: windowRows.start,
              rovingKey,
              activePreviewPath,
              selected: selectedSet.has(normalizeFileTreePath(row.node.path)),
              expanded: row.node.type === 'dir' ? isDirExpanded(row.node.path, row.depth) : false,
              rowCallbacks,
            }))}
          </div>
        )}
      </div>
      <FileTreeContextMenu
        request={contextMenu}
        onClose={() => setContextMenu(null)}
        onPreview={onPreview}
        onReveal={onReveal}
        revealReady={revealReady}
      />
    </div>
  );
}

export default WorkspaceFileTreeView;
