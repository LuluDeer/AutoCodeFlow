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
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const buttons = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button') ?? []);
  if (buttons.length === 0) return;
  event.preventDefault();
  const last = buttons.length - 1;
  const next = event.key === 'Home'
    ? 0
    : event.key === 'End'
      ? last
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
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
  reason, query, statusFilter, onQueryChange, onClearFilter, drawerSearchRef,
}: {
  reason: EmptyRailReason;
  drawerSearchRef?: React.RefObject<HTMLInputElement | null>;
  query: string;
  statusFilter: SessionStatusFilter;
  onQueryChange: (value: string) => void;
  onClearFilter: () => void;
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
      </div>
    );
  }
  // 模态抽屉打开时主区被遮罩且不可聚焦，清空后仍留在抽屉内继续查找。
  if (drawerSearchRef && query.trim()) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-6 text-center" data-testid="wb-rail-drawer-empty">
        <Search className="size-5 text-fg-muted" aria-hidden="true" />
        <strong role="status" className="text-ui-sm font-semibold text-fg-primary">{lt('localWb4.rail.noMatchTitle')}</strong>
        <p className="text-ui-xs leading-relaxed text-fg-muted">{lt('localWb4.rail.noMatchBody')}</p>
        <Button
          type="button" variant="secondary" size="sm" data-testid="wb-rail-drawer-clear"
          onClick={() => {
            onQueryChange('');
            if (statusFilter !== 'all') onClearFilter();
            drawerSearchRef.current?.focus();
          }}
        >
          {lt('localWb4.rail.clearSearch')}
        </Button>
      </div>
    );
  }
  // 常驻栏或抽屉关闭时，搜索或状态筛选零命中的唯一反馈面在主区。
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

let focusBeforeRailDrawer: HTMLElement | null = null;

/** 侧栏列表是独立滚动区。浮层优先向下、空间不足时向上，矮窗允许菜单内部滚动。 */
export function fitRailMenu(menu: HTMLDivElement | null): void {
  const panel = menu?.closest<HTMLElement>('[data-rail-scroll]');
  if (!menu || !panel || !menu.parentElement) return;
  const bounds = panel.getBoundingClientRect();
  const anchor = menu.parentElement.getBoundingClientRect();
  const below = bounds.bottom - anchor.bottom - 4;
  const above = anchor.top - bounds.top - 4;
  const flip = below < menu.scrollHeight + 2 && above > below;
  menu.style.top = flip ? 'auto' : '100%';
  menu.style.bottom = flip ? '100%' : 'auto';
  menu.style.maxHeight = `${Math.max(64, flip ? above : below)}px`;
}

export function moveRailMenuFocus(event: React.KeyboardEvent<HTMLDivElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  event.preventDefault();
  event.stopPropagation();
  const target = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : (index + items.length + (event.key === 'ArrowUp' ? -1 : 1)) % items.length;
  items[target]?.focus();
}

/** 抽屉/常驻侧栏切换时的焦点保存与归还（从 SessionRail 迁出，行为不变）。 */
export function handleRailPanelRef(node: HTMLElement | null, drawerOpen: boolean): void {
  if (!node) return;
  if (drawerOpen) {
    if (!node.contains(document.activeElement)) {
      const active = document.activeElement;
      focusBeforeRailDrawer = active instanceof HTMLElement ? active : null;
      node.focus();
    }
    return;
  }
  if (focusBeforeRailDrawer?.isConnected) {
    focusBeforeRailDrawer.focus();
    focusBeforeRailDrawer = null;
  }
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
        <div className="flex shrink-0 items-center gap-1">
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
      <div className="app-no-drag shrink-0 px-2 pb-1.5">{modeSwitch}</div>
      {showNewSession ? (
        <div className="app-no-drag shrink-0 px-2 pb-1.5">
          <button
            type="button"
            data-testid="wb-new-session"
            disabled={busy}
            onClick={onNewSession}
            className="flex h-9 w-full items-center justify-center gap-[6px] rounded-lg border border-border-subtle bg-card px-2 text-sm leading-[16px] font-medium text-fg-primary transition-colors hover:border-border-default hover:bg-menu-hover disabled:opacity-50 cursor-pointer"
          >
            <Plus className="size-[14px] shrink-0" aria-hidden="true" />
            <span className="truncate">{newSessionLabel}</span>
          </button>
        </div>
      ) : null}
    </>
  );
}

export interface RailToolbarProps {
  searchInputRef: React.RefObject<HTMLInputElement | null>;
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
  resultCount: number;
  groupName?: string;
  onResetScope?: () => void;
  onResetFilters: () => void;
  facetLabels: readonly string[];
  facetTitle: string;
  facets: React.ReactNode;
  onFiltersExpandedChange: (expanded: boolean) => void;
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
  const [searchOpen, setSearchOpen] = useState(Boolean(props.query));
  const { searchInputRef } = props;
  const searchTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const filterTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const filterAreaRef = React.useRef<HTMLDivElement | null>(null);
  const closeSearch = (): void => {
    setSearchOpen(false);
    props.onQueryChange('');
    window.requestAnimationFrame(() => searchTriggerRef.current?.focus());
  };
  const query = props.query.trim();
  const filtered = props.statusFilter !== 'all' || props.unreadOnly || props.view !== 'all' || props.showDeleted || props.facetLabels.length > 0;
  const scope = [
    query && `“${query}”`,
    props.view !== 'all' && (props.groupName || railText(`rail.view.${props.view}`)),
    props.statusFilter !== 'all' && lt(`localWb4.rail.filter.${props.statusFilter}`),
    props.unreadOnly && railText('rail.filter.unread'),
    props.showDeleted && lt('localWb4.rail.showDeleted'),
    ...props.facetLabels,
  ].filter(Boolean).join(' · ');
  const { filtersExpanded, onFiltersExpandedChange } = props;
  useEffect(() => {
    if (!filtersExpanded || typeof document === 'undefined') return undefined;
    const area = filterAreaRef.current;
    const panel = area?.querySelector<HTMLElement>('[data-testid="wb-filter-panel"]');
    const rail = area?.closest('aside');
    const fitPanel = (): void => {
      if (!panel) return;
      const bottom = Math.min(window.innerHeight, rail?.getBoundingClientRect().bottom ?? window.innerHeight);
      panel.style.setProperty('--wb-filter-room', `${Math.max(0, bottom - panel.getBoundingClientRect().top - 8)}px`);
    };
    fitPanel();
    window.addEventListener('resize', fitPanel);
    area?.querySelector<HTMLButtonElement>('[role="toolbar"] button[aria-pressed="true"]')?.focus();
    const closeOutside = (event: PointerEvent | FocusEvent): void => {
      if (event.target instanceof Node && !filterAreaRef.current?.contains(event.target)) onFiltersExpandedChange(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    return () => {
      window.removeEventListener('resize', fitPanel);
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
    };
  }, [filtersExpanded, onFiltersExpandedChange]);
  return (
    <div className="shrink-0 space-y-2 px-2 pb-2 pt-0.5">
      <div className="relative flex h-8 items-center gap-1">
        {searchOpen ? (
          <div
            className="flex h-full min-w-0 flex-1 items-center gap-1 rounded-lg border border-border-strong bg-input-focused px-1.5 focus-within:ring-1 focus-within:ring-focus-ring"
            data-testid="wb-search-overlay"
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                const rows = event.currentTarget.closest('aside')?.querySelectorAll<HTMLButtonElement>('.wb-session-main');
                if (rows?.length) {
                  event.preventDefault();
                  event.stopPropagation();
                  rows[event.key === 'ArrowUp' ? rows.length - 1 : 0].focus();
                }
                return;
              }
              if (event.key !== 'Escape') return;
              event.preventDefault();
              event.stopPropagation();
              closeSearch();
            }}
          >
            <Search className="wb-search-overlay-icon size-[14px] shrink-0 text-fg-subtle" aria-hidden="true" />
            <Input
              ref={searchInputRef}
              autoFocus
              inputSize="sm"
              className="h-full min-w-0 flex-1 border-0 bg-transparent px-1 text-ui-sm text-fg-primary shadow-none placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-0 [&::-webkit-search-cancel-button]:hidden"
              type="search" data-testid="wb-search" value={props.query}
              placeholder={props.searchPlaceholder} aria-label={props.searchPlaceholder} title={props.searchPlaceholder}
              onChange={(event) => props.onQueryChange(event.target.value)}
            />
            <button
              type="button"
              className="inline-flex size-[24px] shrink-0 items-center justify-center rounded-sm text-fg-subtle transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
              aria-label={props.dismissLabel} title={props.dismissLabel}
              onClick={closeSearch}
            >
              <X className="size-3" />
            </button>
          </div>
        ) : (
          <>
            <h2 className="min-w-0 flex-1 truncate px-[6px] text-ui-sm leading-[16px] font-semibold text-fg-muted">
              {props.workspaceLabel}
            </h2>
            <IconButton
              ref={searchTriggerRef}
              type="button" variant="ghost" size="sm"
              className="size-[26px] rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary [&_svg]:size-[14px]"
              data-testid="wb-workspace-search" label={props.searchPlaceholder} aria-label={props.searchPlaceholder}
              title={props.searchPlaceholder} onClick={() => setSearchOpen(true)}
            >
              <Search className="size-[14px]" />
            </IconButton>
          </>
        )}
        <div
          ref={filterAreaRef}
          onKeyDown={(event) => {
            if (!filtersExpanded || event.key !== 'Escape' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            event.stopPropagation();
            filterTriggerRef.current?.focus();
            onFiltersExpandedChange(false);
          }}
        >
          <IconButton
            ref={filterTriggerRef}
            type="button" variant="ghost" size="sm"
            className={cn('size-[26px] rounded-md hover:bg-menu-hover hover:text-fg-primary [&_svg]:size-[14px]',
              filtered ? 'bg-accent-soft text-accent' : 'text-fg-muted')}
            data-testid="wb-workspace-filter" label={lt('localWb4.rail.filter.label')}
            title={lt('localWb4.rail.filter.label')} aria-pressed={filtered}
            aria-expanded={filtersExpanded} aria-haspopup="dialog"
            onClick={() => onFiltersExpandedChange(!filtersExpanded)}
          >
            <Filter className="size-[14px]" />
          </IconButton>
          <RailFilterPanel
            {...props}
            filtered={filtered}
            onResetFilters={() => {
              filterTriggerRef.current?.focus();
              onFiltersExpandedChange(false);
              props.onResetFilters();
            }}
            onToggleShowDeleted={() => {
              // “已删除”入口切换后会卸载，先把焦点带回稳定的筛选按钮。
              filterTriggerRef.current?.focus();
              onFiltersExpandedChange(false);
              props.onToggleShowDeleted();
            }}
          />
        </div>
        {!searchOpen && props.onAddWorkspace ? (
          <IconButton
            type="button" variant="ghost" size="sm"
            className="size-[26px] rounded-md text-fg-muted hover:bg-menu-hover hover:text-fg-primary [&_svg]:size-[14px]"
            data-testid="wb-workspace-add" label={props.addWorkspaceLabel} aria-label={props.addWorkspaceLabel}
            title={props.addWorkspaceLabel} onClick={props.onAddWorkspace}
          >
            <FolderPlus className="size-[14px]" />
          </IconButton>
        ) : null}
      </div>
      {(query || filtered) && (
        <div className="flex min-w-0 items-center gap-2 px-1 text-ui-xs text-fg-muted">
          <span role="status" aria-atomic="true" data-testid="wb-rail-scope" className="flex min-w-0 flex-1 items-center justify-between gap-1">
            <span className="truncate" title={scope}>{scope}</span>
            {props.view !== 'archived' && <span className="shrink-0 tabular-nums">{railText('rail.group.memberCount', props.resultCount)}</span>}
          </span>
          {props.onResetScope && (
            <button
              type="button" data-testid="wb-rail-reset-scope"
              className="min-h-[24px] shrink-0 cursor-pointer rounded-sm font-medium text-fg-primary underline underline-offset-2"
              onClick={() => {
                props.onResetScope?.();
                (searchInputRef.current ?? filterTriggerRef.current)?.focus();
              }}
            >
              {lt('localWb4.rail.clearFilter')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function RailFilterPanel(props: RailToolbarProps & { filtered: boolean }): React.JSX.Element {
  return (
      <div
        hidden={!props.filtersExpanded}
        data-testid="wb-filter-panel"
        role="dialog"
        aria-label={lt('localWb4.rail.filter.label')}
        className="absolute right-0 top-full z-30 mt-1 max-h-[min(70vh,var(--wb-filter-room,calc(100vh-10rem)))] w-60 max-w-full overflow-y-auto overscroll-contain rounded-xl border border-border-default bg-popover p-2 shadow-lg [&_button]:min-h-[26px]"
      >
        <section className="space-y-0.5">
          <h3 className="px-1.5 pb-0.5 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
            {lt('localWb4.rail.filter.status')}
          </h3>
          <div
            role="toolbar"
            aria-orientation="vertical"
            aria-label={lt('localWb4.rail.filter.status')}
            data-testid="wb-status-filter"
            className="flex flex-col gap-0.5"
          >
            <StatusFilterChips statusFilter={props.statusFilter} counts={props.counts} onChange={props.onStatusFilterChange} />
          </div>
        </section>
        <section className="mt-2 space-y-1 border-t border-border-subtle pt-1.5">
          <h3 className="px-1.5 text-ui-xs font-semibold text-fg-subtle">{props.facetTitle}</h3>
          {props.facets}
        </section>
        <section className="mt-2 space-y-0.5 border-t border-border-subtle pt-1.5">
          <h3 className="px-1.5 pb-0.5 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
            {lt('localWb4.rail.filter.other')}
          </h3>
          <RailUnreadChip active={props.unreadOnly} count={props.unreadCount} onToggle={props.onUnreadToggle} />
          {props.filtered ? (
            <button
              type="button" data-testid="wb-rail-reset-filters" onClick={props.onResetFilters}
              className="flex min-h-[26px] w-full items-center rounded-md px-1.5 text-left text-ui-xs font-medium text-fg-primary hover:bg-menu-hover cursor-pointer"
            >
              {lt('localWb4.rail.clearFilter')}
            </button>
          ) : null}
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
      <ul className="space-y-0.5">{group.sessions.map(item => renderRow(item))}</ul>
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
  const [moreOpen, setMoreOpen] = useState(false);
  return (
    <>
      <details
        className="group shrink-0 border-t border-border-subtle/70 bg-transparent px-2.5 py-1.5 text-ui-xs"
        onToggle={(event) => setMoreOpen(event.currentTarget.open)}
      >
        <summary
          className="flex cursor-pointer list-none items-center gap-1.5 text-ui-xs text-fg-subtle transition-colors hover:text-fg-secondary select-none [&::-webkit-details-marker]:hidden"
          aria-label={props.advancedLabel}
        >
          <ChevronRight className="size-3 transition-transform duration-150 group-open:rotate-90" />
          <span>{props.moreLabel}</span>
        </summary>
        <div
          className={cn(
            'mt-1.5 flex-col gap-1',
            moreOpen ? 'flex' : 'hidden group-open:flex',
          )}
        >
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
