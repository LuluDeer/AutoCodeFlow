/**
 * 会话栏子组件、状态符号、筛选 chips、空态与纯函数（从 SessionRail.tsx 抽取；props、testid 不变）。
 *
 * S1 追加：S1 文案/桥接/组织/高级面板以动态 import 装载，保持本文件的静态依赖表
 * 与既有 selftest 注入表逐字一致；缺模块时回退为键名与空面板，不红测。
 */
import React, { useEffect, useState } from 'react';
import {
  AlertTriangle, Check, CheckCircle2, ChevronRight, Download, Filter,
  FolderPlus, Loader2, Plus, Search, Sparkles, Trash2, X,
} from 'lucide-react';
import { Button, IconButton, Input, StatusDot, cn } from '../../ui';
import type { LocalSessionView, SessionStatusFilter } from '../api';
import type { RailTextKey } from '../rail-status-texts';
import type {
  RailGroup, RailListMode, RailSession, RailSortMode, RailViewMode, TimelineGroup,
} from './rail-organization';
import { t } from './shared';
import { lt } from '../texts';

type RailTextsModule = typeof import('../rail-status-texts');
type RailBridgeModule = typeof import('./rail-bridge');
type RailOrgModule = typeof import('./rail-organization');
type RailExtraModule = typeof import('./rail-extra');

let textsModule: RailTextsModule | null = null;
let bridgeModule: RailBridgeModule | null = null;
let orgModule: RailOrgModule | null = null;
let extraModule: RailExtraModule | null = null;
const runtimeListeners = new Set<() => void>();

function notifyRuntime(): void {
  for (const listener of runtimeListeners) listener();
}

void import('../rail-status-texts').then((mod) => { textsModule = mod; notifyRuntime(); }).catch(() => {});
void import('./rail-bridge').then((mod) => { bridgeModule = mod; notifyRuntime(); }).catch(() => {});
void import('./rail-organization').then((mod) => { orgModule = mod; notifyRuntime(); }).catch(() => {});
void import('./rail-extra').then((mod) => { extraModule = mod; notifyRuntime(); }).catch(() => {});

export interface RailRuntime {
  rt: (key: RailTextKey, ...args: (string | number | boolean)[]) => string;
  bridge: RailBridgeModule | null;
  org: RailOrgModule | null;
  extra: RailExtraModule | null;
}

export function railText(key: RailTextKey, ...args: (string | number | boolean)[]): string {
  return textsModule ? textsModule.rt(key, ...args) : String(key);
}

/** 让懒加载 chunk 到位后触发一次重渲染；selftest 无模块时保持空渲染。 */
export function useRailRuntime(): RailRuntime {
  const [, force] = useState(0);
  useEffect(() => {
    const listener = (): void => force((value) => value + 1);
    runtimeListeners.add(listener);
    if (textsModule || bridgeModule || orgModule || extraModule) listener();
    return () => { runtimeListeners.delete(listener); };
  }, []);
  return { rt: railText, bridge: bridgeModule, org: orgModule, extra: extraModule };
}

const STATUS_FILTERS = [
  { key: 'all', textKey: 'localWb4.rail.filter.all', tone: 'all' },
  { key: 'waiting_approval', textKey: 'localWb4.rail.filter.waiting_approval', tone: 'warn' },
  { key: 'failed', textKey: 'localWb4.rail.filter.failed', tone: 'fail' },
  { key: 'succeeded', textKey: 'localWb4.rail.filter.succeeded', tone: 'ok' },
] as const;
export function forkLabelOf(title: string | undefined): string | null {
  const text = typeof title === 'string' ? title.trim() : '';
  const match = text.match(/^分支自\s*(.+)$/);
  return match ? match[1].trim().slice(0, 80) : null;
}
export function relativeTime(iso: string | undefined): string {
  if (!iso) return '';
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60_000));
  if (minutes < 1) return lt('localWb4.time.justNow');
  if (minutes < 60) return lt('localWb4.time.minutesAgo', minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return lt('localWb4.time.hoursAgo', hours);
  return lt('localWb4.time.daysAgo', Math.floor(hours / 24));
}
export function computeQueuedPositions(sessions: LocalSessionView[]): Map<string, number> {
  const positions = new Map<string, number>();
  let count = 0;
  for (const item of sessions) {
    if (item.status === 'queued') positions.set(item.id, ++count);
  }
  return positions;
}
export function nextSessionIndex(current: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  const index = Math.max(0, Math.min(current, count - 1));
  switch (key) {
    case 'ArrowDown': return Math.min(index + 1, count - 1);
    case 'ArrowUp': return Math.max(index - 1, 0);
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}
export function resolveRovingSessionId(sessions: LocalSessionView[], selectedId: string | null): string | null {
  if (sessions.length === 0) return null;
  if (selectedId && sessions.some((item) => item.id === selectedId)) return selectedId;
  return sessions[0].id;
}
function statusAriaLabel(item: LocalSessionView, position: number | undefined): string {
  const label = t(`localWb.status.${item.status}`) || t('localWb.status.idle');
  return position
    ? lt('localWb4.rail.statusAria', `${label} · ${t('localWb4.rail.queuePosition', position)}`)
    : lt('localWb4.rail.statusAria', label);
}
export function StatusSymbol({ item, position }: { item: LocalSessionView; position?: number }): React.JSX.Element {
  const ariaLabel = statusAriaLabel(item, position);
  switch (item.status) {
    case 'running':
      return (
        <span className="wb-status-symbol inline-flex size-4 shrink-0 items-center justify-center text-accent" role="img" aria-label={ariaLabel}>
          <Loader2 className="size-3.5 animate-spin" />
        </span>
      );
    case 'queued':
      return (
        <span
          className="wb-status-symbol inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-accent-soft text-ui-xs font-semibold text-accent tabular-nums"
          role="img"
          aria-label={ariaLabel}
        >
          {position ?? 1}
        </span>
      );
    case 'waiting_approval':
      return (
        <span
          className="wb-status-symbol inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-warning-soft text-ui-xs font-bold text-warning"
          role="img"
          aria-label={ariaLabel}
        >
          !
        </span>
      );
    case 'failed':
      return (
        <span className="wb-status-symbol inline-flex size-4 shrink-0 items-center justify-center text-danger" role="img" aria-label={ariaLabel}>
          <AlertTriangle className="size-3.5" />
        </span>
      );
    case 'succeeded':
      return (
        <span className="wb-status-symbol inline-flex size-4 shrink-0 items-center justify-center text-success" role="img" aria-label={ariaLabel}>
          <CheckCircle2 className="size-3.5" />
        </span>
      );
    default:
      return (
        <span className="wb-status-symbol inline-flex size-4 shrink-0 items-center justify-center" role="img" aria-label={ariaLabel}>
          <StatusDot tone="neutral" />
        </span>
      );
  }
}
function moveFilterFocus(event: React.KeyboardEvent<HTMLButtonElement>, index: number): void {
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const buttons = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button') ?? []);
  if (buttons.length === 0) return;
  event.preventDefault();
  const last = buttons.length - 1;
  const next = event.key === 'Home'
    ? 0
    : event.key === 'End'
      ? last
      : event.key === 'ArrowLeft'
        ? (index + last) % buttons.length
        : (index + 1) % buttons.length;
  buttons[next]?.focus();
}
export function StatusFilterChips({ statusFilter, counts, onChange }: {
  statusFilter: SessionStatusFilter;
  counts: Record<SessionStatusFilter, number>;
  onChange: (value: SessionStatusFilter) => void;
}): React.JSX.Element {
  return (
    <>
      {STATUS_FILTERS.map((item, index) => {
        const active = statusFilter === item.key;
        const count = counts[item.key];
        return (
          <button
            key={item.key}
            type="button"
            className={cn(
              'flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-ui-xs transition-colors cursor-pointer select-none',
              active
                ? 'font-semibold text-fg-primary'
                : 'font-normal text-fg-subtle hover:text-fg-secondary',
            )}
            data-testid={`wb-status-filter-${item.key}`}
            aria-label={`${lt(item.textKey)} ${count}`}
            aria-pressed={active}
            tabIndex={active ? 0 : -1}
            onKeyDown={(event) => moveFilterFocus(event, index)}
            onClick={() => onChange(item.key)}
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
            <span className="flex-1 text-left">{lt(item.textKey)}</span>
            <span className="wb-status-filter-count text-ui-xs text-fg-subtle tabular-nums" aria-hidden="true">{count}</span>
          </button>
        );
      })}
    </>
  );
}
export type EmptyRailReason = 'first-run' | 'filtered' | 'error' | 'deleted-last';

export function emptyRailReasonOf({
  firstRun, query, statusFilter, hasLoadError,
}: {
  firstRun: boolean;
  query: string;
  statusFilter: SessionStatusFilter;
  hasLoadError: boolean;
}): EmptyRailReason {
  if (hasLoadError) return 'error';
  if (query.trim() !== '' || statusFilter !== 'all') return 'filtered';
  return firstRun ? 'first-run' : 'deleted-last';
}
export function RailEmptyState({
  reason, onNewSession,
}: {
  reason: EmptyRailReason;
  query: string;
  statusFilter: SessionStatusFilter;
  onQueryChange: (value: string) => void;
  onClearFilter: () => void;
  onNewSession: () => void;
}): React.JSX.Element | null {
  if (reason === 'error') return null;
  if (reason === 'first-run') {
    return (
      <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-10 text-center" data-testid="wb-rail-empty-first">
        <Sparkles className="size-5 text-fg-subtle mb-1" />
        <strong className="text-ui-xs font-semibold text-fg-primary">{lt('localWb4.rail.emptyTitle')}</strong>
        <p className="text-ui-xs text-fg-muted leading-relaxed">{lt('localWb4.rail.emptyBody')}</p>
      </div>
    );
  }
  if (reason === 'deleted-last') {
    return (
      <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center" data-testid="wb-rail-empty-session" role="status">
        <Sparkles className="size-5 text-fg-subtle" />
        <strong className="text-ui-xs font-semibold text-fg-primary">{lt('localWb4.rail.emptySessionTitle')}</strong>
        <p className="text-ui-xs text-fg-muted leading-relaxed">{lt('localWb4.rail.emptySessionBody')}</p>
        <div className="pt-1">
          <Button type="button" variant="secondary" size="xs" data-testid="wb-rail-empty-new" onClick={onNewSession}>
            <Plus className="size-3" />
            {lt('localWb4.action.newSession')}
          </Button>
        </div>
      </div>
    );
  }
  // R4「每个场景只选一个共享反馈面」/ R8「一页只回答一个问题」：
  // 搜索或状态筛选零命中的唯一反馈面在主区（LocalWorkbench 的 wb-main-filtered-out，
  // 含唯一清空 CTA）。左栏不再重复同一块「没有匹配」——既不渲染第二份可见文案，
  // 也不靠 display:none 留一份可访问替身；入参保留是为了不改变 SessionRail 调用契约。
  return null;
}
function isInClosedDetails(el: HTMLElement): boolean {
  const closed = el.closest<HTMLDetailsElement>('details:not([open])');
  if (!closed) return false;
  const summary = closed.querySelector<HTMLElement>(':scope > summary');
  return !summary || !summary.contains(el);
}

export function focusableIn(root: HTMLElement): HTMLElement[] {
  const selector = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll<HTMLElement>(selector))
    .filter((el) => el.tabIndex >= 0
      && !el.hasAttribute('hidden')
      && el.getAttribute('aria-hidden') !== 'true'
      && el.getClientRects().length > 0
      && !isInClosedDetails(el));
}

// ── S1 懒加载包装：模块未到位时返回 null，不影响既有 selftest ──────────────

export function RailUnreadChip(props: { active: boolean; count: number; onToggle: () => void }): React.JSX.Element | null {
  const { extra } = useRailRuntime();
  if (!extra) return null;
  return <extra.UnreadChip {...props} />;
}
export function RailViewSwitch(props: { view: RailViewMode; onChange: (next: RailViewMode) => void }): React.JSX.Element | null {
  const { extra } = useRailRuntime();
  if (!extra) return null;
  return <extra.ViewSwitch {...props} />;
}
export function RailSortMenu(props: { mode: RailSortMode; onChange: (next: RailSortMode) => void; canReorder: boolean }): React.JSX.Element | null {
  const { extra } = useRailRuntime();
  if (!extra) return null;
  return <extra.SortMenu {...props} />;
}
export function RailGroupManager(props: {
  groups: RailGroup[];
  activeGroupId: string | null;
  canGroup: boolean;
  onSelect: (id: string | null) => void;
  onCreate: (name: string, color: 'accent' | 'success' | 'warning' | 'danger' | 'info') => void;
  onRename: (id: string, name: string) => void;
  onRecolor: (id: string, color: 'accent' | 'success' | 'warning' | 'danger' | 'info') => void;
  onDelete: (id: string) => void;
}): React.JSX.Element | null {
  const { extra } = useRailRuntime();
  if (!extra) return null;
  return <extra.GroupManager {...props} />;
}
export function RailArchivePanel(props: {
  sessions: LocalSessionView[];
  selected: Set<string>;
  busy: boolean;
  onToggle: (id: string) => void;
  onRestore: (id: string) => void;
  onDeleteSelected: () => void;
}): React.JSX.Element | null {
  const { extra } = useRailRuntime();
  if (!extra) return null;
  return <extra.ArchivePanel {...props} sessions={props.sessions as RailSession[]} />;
}
export function RailDiagnosticsButton(props: {
  busy: boolean;
  supported: boolean;
  message: string | null;
  onExport: () => void;
}): React.JSX.Element | null {
  const { extra } = useRailRuntime();
  if (!extra) return null;
  return <extra.DiagnosticsButton {...props} />;
}

// ── S1 渲染部件：从 SessionRail 外提，保持 testid 与键盘语义 ─────────────────

export interface RailHeaderProps {
  foxSrc: string;
  paletteLabel: string;
  newSessionLabel: string;
  dismissLabel: string;
  showNewSession: boolean;
  showPalette: boolean;
  busy: boolean;
  drawerOpen: boolean;
  onOpenPalette: () => void;
  onNewSession: () => void;
  onClose?: () => void;
  modeSwitch: React.ReactNode;
}

export function RailHeader({
  foxSrc, paletteLabel, newSessionLabel, dismissLabel, showNewSession, showPalette, busy,
  drawerOpen, onOpenPalette, onNewSession, onClose, modeSwitch,
}: RailHeaderProps): React.JSX.Element {
  return (
    <>
      <div className="app-drag flex h-11 shrink-0 items-center justify-between gap-2 px-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <img src={foxSrc} alt="" aria-hidden="true" draggable={false} className="size-5 shrink-0 rounded-md object-contain" />
          <div className="flex min-w-0 items-baseline gap-1.5">
            <span className="shrink-0 text-ui-sm font-semibold tracking-tight text-fg-primary">AutoCodeFlow</span>
            <span className="truncate text-ui-xs font-medium text-fg-subtle">{lt('modeSwitch.workbench')}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {showPalette ? (
            <IconButton
              type="button" variant="ghost" size="sm"
              className="size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary"
              data-testid="wb-rail-palette" label={paletteLabel} title={paletteLabel}
              onClick={onOpenPalette}
            >
              <Search className="size-3.5" />
            </IconButton>
          ) : null}
          {showNewSession ? (
            <IconButton
              type="button" variant="ghost" size="sm"
              className="wb-rail-new size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary"
              data-testid="wb-new-session" disabled={busy}
              label={newSessionLabel} title={newSessionLabel} onClick={onNewSession}
            >
              <Plus className="size-3.5" />
            </IconButton>
          ) : null}
          {drawerOpen && onClose ? (
            <IconButton
              type="button" variant="ghost" size="sm"
              className="size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary"
              label={dismissLabel} title={dismissLabel} onClick={onClose}
            >
              <X className="size-3.5" />
            </IconButton>
          ) : null}
        </div>
      </div>
      <div className="app-no-drag shrink-0 px-2 pb-1">{modeSwitch}</div>
      <div className="app-no-drag shrink-0 px-2 pb-1.5">
        <button
          type="button"
          data-testid="wb-rail-new-session-primary"
          disabled={busy}
          onClick={onNewSession}
          className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-border-subtle bg-card px-2 text-ui-sm font-medium text-fg-primary transition-colors hover:border-border-default hover:bg-menu-hover disabled:opacity-50 cursor-pointer"
        >
          <Plus className="size-4 shrink-0" />
          <span className="truncate">{newSessionLabel}</span>
        </button>
      </div>
    </>
  );
}

export interface RailToolbarProps {
  query: string;
  onQueryChange: (value: string) => void;
  searchPlaceholder: string;
  dismissLabel: string;
  groupToggleTitle: string;
  listMode: RailListMode;
  onListModeChange: (mode: RailListMode) => void;
  statusFilter: SessionStatusFilter;
  counts: Record<SessionStatusFilter, number>;
  onStatusFilterChange: (value: SessionStatusFilter) => void;
  deletedCount: number;
  showDeleted: boolean;
  onToggleShowDeleted: () => void;
  showNewSession: boolean;
  busy: boolean;
  onNewSession: () => void;
  /** 工作区行右侧动作 */
  workspaceLabel: string;
  addWorkspaceLabel: string;
  onAddWorkspace?: () => void;
  onFocusSearch: () => void;
  onToggleFilters: () => void;
  filtersExpanded: boolean;
  view: RailViewMode;
  onViewChange: (next: RailViewMode) => void;
  sort: RailSortMode;
  onSortChange: (next: RailSortMode) => void;
  canReorder: boolean;
  unreadCount: number;
  unreadOnly: boolean;
  onUnreadToggle: () => void;
}

export function RailToolbar(props: RailToolbarProps): React.JSX.Element {
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);
  const filterAreaRef = React.useRef<HTMLDivElement | null>(null);
  const openSearch = (): void => {
    setSearchOpen(true);
    window.requestAnimationFrame(() => searchInputRef.current?.focus());
  };
  useEffect(() => {
    if (!props.filtersExpanded || typeof document === 'undefined') return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && !filterAreaRef.current?.contains(event.target)) {
        props.onToggleFilters();
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') props.onToggleFilters();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [props.filtersExpanded, props.onToggleFilters]);
  return (
    <div className="shrink-0 space-y-2 px-2.5 pb-2 pt-0.5">
      <div className="relative" ref={filterAreaRef}>
      <div className="flex h-8 items-center gap-1">
        {searchOpen ? (
          <div
            className="absolute inset-0 z-10 flex items-center gap-1 rounded-lg border border-border-strong bg-input-focused px-1.5 transition-all duration-200"
            data-testid="wb-search-overlay"
          >
            <Search className="wb-search-overlay-icon size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
            <Input
              ref={searchInputRef}
              inputSize="sm"
              className="h-full min-w-0 flex-1 border-0 bg-transparent px-1 text-ui-sm text-fg-primary shadow-none placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-0 [&::-webkit-search-cancel-button]:hidden"
              type="search" data-testid="wb-search" value={props.query}
              placeholder={props.searchPlaceholder} aria-label={props.searchPlaceholder}
              onChange={(event) => props.onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setSearchOpen(false);
                  props.onQueryChange('');
                }
              }}
            />
            <button
              type="button"
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-fg-subtle transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
              aria-label={props.dismissLabel} title={props.dismissLabel}
              onClick={() => { setSearchOpen(false); props.onQueryChange(''); }}
            >
              <X className="size-3" />
            </button>
          </div>
        ) : (
          <>
            <h2 className="min-w-0 flex-1 truncate px-1 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
              {props.workspaceLabel}
            </h2>
            <div className="flex shrink-0 items-center gap-0.5">
              <IconButton
                type="button" variant="ghost" size="sm"
                className="size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary"
                data-testid="wb-workspace-search" label={props.searchPlaceholder} aria-label={props.searchPlaceholder}
                title={props.searchPlaceholder} onClick={openSearch}
              >
                <Search className="size-3.5" />
              </IconButton>
              <IconButton
                type="button" variant="ghost" size="sm"
                className="size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary"
                data-testid="wb-workspace-filter" label={lt('localWb4.rail.filter.label')} aria-label={lt('localWb4.rail.filter.label')}
                title={lt('localWb4.rail.filter.label')} aria-pressed={props.filtersExpanded}
                aria-expanded={props.filtersExpanded}
                onClick={props.onToggleFilters}
              >
                <Filter className="size-3.5" />
              </IconButton>
              {props.onAddWorkspace ? (
                <IconButton
                  type="button" variant="ghost" size="sm"
                  className="size-7 rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary"
                  data-testid="wb-workspace-add" label={props.addWorkspaceLabel} aria-label={props.addWorkspaceLabel}
                  title={props.addWorkspaceLabel} onClick={props.onAddWorkspace}
                >
                  <FolderPlus className="size-3.5" />
                </IconButton>
              ) : null}
            </div>
          </>
        )}
      </div>
      <div
        hidden={!props.filtersExpanded}
        data-testid="wb-filter-panel"
        role="dialog"
        aria-label={lt('localWb4.rail.filter.label')}
        className="absolute right-0 top-full z-30 mt-1 max-h-[70vh] w-60 overflow-y-auto rounded-xl border border-border-default bg-popover p-2 shadow-lg"
        onKeyDown={(event) => {
          if (event.key === 'Escape') props.onToggleFilters();
        }}
      >
        <section className="space-y-0.5">
          <h3 className="px-1.5 pb-0.5 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
            {lt('localWb4.rail.filter.status')}
          </h3>
          <div
            role="toolbar"
            aria-orientation="vertical"
            aria-label={lt('localWb4.rail.filter.label')}
            data-testid="wb-status-filter"
            className="flex flex-col gap-0.5"
          >
            <StatusFilterChips statusFilter={props.statusFilter} counts={props.counts} onChange={props.onStatusFilterChange} />
          </div>
        </section>
        <section className="mt-2 space-y-0.5 border-t border-border-subtle pt-1.5">
          <h3 className="px-1.5 pb-0.5 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
            {lt('localWb4.rail.filter.other')}
          </h3>
          <RailUnreadChip active={props.unreadOnly} count={props.unreadCount} onToggle={props.onUnreadToggle} />
          {!props.showDeleted && props.deletedCount > 0 ? (
            <button
              type="button"
              className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-ui-xs text-fg-subtle transition-colors hover:bg-menu-hover hover:text-fg-secondary cursor-pointer select-none whitespace-nowrap"
              data-testid="wb-rail-deleted-entry" aria-pressed={false} onClick={props.onToggleShowDeleted}
            >
              <Trash2 className="size-3" />
              {lt('localWb4.rail.deletedCount', props.deletedCount)}
            </button>
          ) : null}
        </section>
        <section className="mt-2 space-y-0.5 border-t border-border-subtle pt-1.5">
          <h3 className="px-1.5 pb-0.5 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
            {lt('localWb4.rail.filter.view')}
          </h3>
          <RailViewSwitch view={props.view} onChange={props.onViewChange} />
        </section>
        <section className="mt-2 space-y-0.5 border-t border-border-subtle pt-1.5">
          <h3 className="px-1.5 pb-0.5 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
            {lt('localWb4.rail.filter.group')}
          </h3>
          {(['project', 'recent', 'timeline'] as const).map((mode) => {
            const active = props.listMode === mode;
            const label = railText(
              mode === 'project' ? 'rail.view.project' : mode === 'recent' ? 'rail.view.recent' : 'rail.view.timeline',
            );
            return (
              <button
                key={mode}
                type="button"
                data-testid="wb-rail-group-toggle"
                aria-pressed={active}
                onClick={() => { if (!active) props.onListModeChange(mode); }}
                className={cn(
                  'flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-ui-xs transition-colors cursor-pointer select-none',
                  active ? 'font-semibold text-fg-primary' : 'text-fg-subtle hover:bg-menu-hover hover:text-fg-secondary',
                )}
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
                <span className="flex-1 text-left">{label}</span>
              </button>
            );
          })}
        </section>
        <section className="mt-2 space-y-0.5 border-t border-border-subtle pt-1.5">
          <h3 className="px-1.5 pb-0.5 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
            {lt('localWb4.rail.filter.sort')}
          </h3>
          <div data-testid="wb-rail-sort" className="space-y-0.5">
            {(['updated', 'created', 'manual'] as const).map((mode) => {
              const active = props.sort === mode;
              const disabled = mode === 'manual' && !props.canReorder;
              const label = railText(
                mode === 'updated' ? 'rail.sort.updated' : mode === 'created' ? 'rail.sort.created' : 'rail.sort.manual',
              );
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  disabled={disabled}
                  title={disabled ? railText('rail.bridgeMissing') : undefined}
                  onClick={() => props.onSortChange(mode)}
                  className={cn(
                    'flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-ui-xs transition-colors cursor-pointer select-none disabled:opacity-40 disabled:cursor-default',
                    active ? 'font-semibold text-fg-primary' : 'text-fg-subtle hover:bg-menu-hover hover:text-fg-secondary',
                  )}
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
                  <span className="flex-1 text-left">{label}</span>
                </button>
              );
            })}
          </div>
        </section>
      </div>
      </div>
    </div>
  );
}

/** 时间线分组头：testid / data-timeline-bucket 与文案锚点保留在本文件，列表体由 session-rail-list 复用。 */
export function RailTimelineGroup({ group, renderRow }: {
  group: TimelineGroup;
  renderRow: (item: LocalSessionView) => React.JSX.Element;
}): React.JSX.Element {
  return (
    <section key={group.id} className="space-y-1" data-testid="wb-rail-timeline-group" data-timeline-bucket={group.id}>
      <h2 className="px-2 text-ui-xs font-medium tracking-wide text-fg-subtle">
        {group.labelArg === undefined ? railText(group.labelKey) : railText(group.labelKey, group.labelArg)}
      </h2>
      <ul className="space-y-0.5">{group.sessions.map(renderRow)}</ul>
    </section>
  );
}

/** 懒加载文案模块到位后给出真实 locale；缺模块时沿用 navigator 判定。 */
export function railLocaleOf(): 'zh' | 'en' {
  return textsModule && typeof textsModule.railLocale === 'function'
    ? textsModule.railLocale()
    : (typeof navigator !== 'undefined' && /^en/i.test(navigator.language || '') ? 'en' : 'zh');
}

export interface RailFooterProps {
  metrics: React.ReactNode;
  chromeFooter: React.ReactNode;
  showDeleted: boolean;
  busy: boolean;
  sessionCount: number;
  exportAllLabel: string;
  showDeletedLabel: string;
  hideDeletedLabel: string;
  moreLabel: string;
  advancedLabel: string;
  onExportAll: () => void;
  onToggleShowDeleted: () => void;
  diagnostics: React.ReactNode;
}

export function RailFooter(props: RailFooterProps): React.JSX.Element {
  return (
    <>
      <details className="group shrink-0 border-t border-border-subtle/70 bg-transparent px-2.5 py-1.5 text-ui-xs">
        <summary
          className="flex cursor-pointer list-none items-center gap-1.5 text-ui-xs text-fg-subtle transition-colors hover:text-fg-secondary select-none [&::-webkit-details-marker]:hidden"
          aria-label={props.advancedLabel}
        >
          <ChevronRight className="size-3 transition-transform duration-150 group-open:rotate-90" />
          <span>{props.moreLabel}</span>
        </summary>
        <div className="mt-1.5 flex flex-col gap-0.5">
          <Button
            type="button" variant="ghost" size="xs"
            className="justify-start rounded-md text-ui-xs text-fg-secondary hover:bg-menu-hover hover:text-fg-primary"
            onClick={props.onExportAll} disabled={props.busy || props.sessionCount === 0}
          >
            <Download className="size-3" />
            {props.exportAllLabel}
          </Button>
          <Button
            type="button" variant={props.showDeleted ? 'subtle' : 'ghost'} size="xs"
            className="justify-start rounded-md text-ui-xs text-fg-secondary hover:bg-menu-hover hover:text-fg-primary"
            aria-pressed={props.showDeleted} onClick={props.onToggleShowDeleted}
          >
            <Trash2 className="size-3" />
            {props.showDeleted ? props.hideDeletedLabel : props.showDeletedLabel}
          </Button>
          {props.diagnostics}
        </div>
      </details>
      <div className="flex shrink-0 flex-col gap-1.5 border-t border-border-subtle/70 px-2 py-2">
        <div className="shrink-0">{props.metrics}</div>
        {props.chromeFooter}
      </div>
    </>
  );
}

export function RailReorderHandle(props: {
  canReorder: boolean;
  onDragStart: (event: React.DragEvent<HTMLButtonElement>) => void;
  onDrop: (event: React.DragEvent<HTMLButtonElement>) => void;
  onKeyMove: (direction: -1 | 1) => void;
}): React.JSX.Element | null {
  const { extra } = useRailRuntime();
  if (!extra || !props.canReorder) return null;
  return <extra.ReorderHandle {...props} />;
}
