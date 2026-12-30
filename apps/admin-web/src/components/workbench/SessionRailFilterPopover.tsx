/**
 * WorkbenchSessionRail 筛选弹出层、已激活筛选摘要条与本地会话过滤纯函数。
 *
 * 从 WorkbenchSessionRail.tsx 外提，保持所有筛选交互、aria 与 data-testid 100% 等价。
 */
import { useMemo, type RefObject } from 'react';
import { Button, Input, Popover, Select, Tooltip, type InputRef } from 'antd';
import { CompassOutlined, FilterOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import type { WorkbenchSessionListItem } from '../../pages/workbench/types-public';
import { sessionFallbackTitle } from '../../pages/workbench/format';
import { SESSION_KIND_FILTERS, kindLabel, sessionKindOf, type SessionKindFilter } from './session-rail-r31';
import {
  sortSessionListItems,
  type SessionListPreferences,
  type SessionRowDensity,
  type SessionSortMode,
} from './session-list-preferences';
import {
  applySessionOverrides,
  type SessionOverride,
  type SessionView,
} from './session-prefs/session-overrides';
import SessionRailPreferencesPanel from './SessionRailPreferencesPanel';
import ShowArchivedToggle from './session-prefs/ShowArchivedToggle';
import UnitBoundary from '../../i18n/UnitBoundary';
import { SessionFoldersPanel } from './SessionFoldersPanel';
import { SessionBookmarkFilterBar } from './SessionBookmarkControls';
import {
  createEmptySessionBookmark,
  isBookmarkFilterActive,
  isSessionBookmarkEmpty,
  matchesSessionBookmarkFilter,
  sessionBookmarkStore,
  sortSessionsByBookmarkPin,
  upsertSessionBookmark,
  type SessionBookmarkFilterValue,
  type SessionBookmarkView,
} from '../../api/sessionBookmarks';
import { showApiError } from '../../utils/error';
import { showUndoToast } from '../feedback/undoToast';
import { sessionStatusLabel } from './statusLabel';
import {
  SessionRailFilterChips,
  type RailChipOption,
} from './rail/SessionRailFilterChips';

export const STATUS_FILTERS = [
  'all',
  'running',
  'waiting_approval',
  'waiting_input',
  'succeeded',
  'failed',
  'cancelled',
] as const;

export type StatusFilter = (typeof STATUS_FILTERS)[number];

const STATUS_ALIASES: Record<string, string> = {
  completed: 'succeeded',
  error: 'failed',
  canceled: 'cancelled',
};

export function matchesStatusFilter(filter: StatusFilter, value: string): boolean {
  if (filter === 'all') return true;
  const canonical = STATUS_ALIASES[value] ?? value;
  return canonical === filter;
}

export interface FilterWorkbenchSessionsArgs {
  sessions: WorkbenchSessionListItem[];
  folderSessionSet: ReadonlySet<string> | null;
  bookmarkFilter: SessionBookmarkFilterValue;
  bookmarksBySessionId: Readonly<Record<string, SessionBookmarkView>>;
  status: StatusFilter;
  kind: SessionKindFilter;
  query: string;
  overrides: Readonly<Record<string, SessionOverride>>;
}

export function filterWorkbenchSessions({
  sessions,
  folderSessionSet,
  bookmarkFilter,
  bookmarksBySessionId,
  status,
  kind,
  query,
  overrides,
}: FilterWorkbenchSessionsArgs): WorkbenchSessionListItem[] {
  const needle = query.trim().toLowerCase();
  return sessions.filter((item) => {
    if (folderSessionSet && !folderSessionSet.has(item.sessionId)) return false;
    if (!matchesSessionBookmarkFilter(item.sessionId, bookmarkFilter, bookmarksBySessionId)) {
      return false;
    }
    if (!matchesStatusFilter(status, item.status)) return false;
    if (kind !== 'all' && sessionKindOf(item) !== kind) return false;
    if (!needle) return true;
    const bookmark = bookmarksBySessionId[item.sessionId];
    const customTitle = overrides[item.sessionId]?.customTitle ?? '';
    const searchParts = [
      customTitle,
      sessionFallbackTitle(item),
      item.sessionId,
      bookmark ? bookmark.tags.join(' ') : '',
      bookmark?.note ?? '',
    ];
    return searchParts.some((part) => part.toLowerCase().includes(needle));
  });
}

const ACTIVE_SESSION_STATUSES = new Set(['running', 'waiting_input', 'waiting_approval']);

export interface UseSessionRailGroupsArgs {
  sessions: WorkbenchSessionListItem[];
  folderSessionIds: string[] | null;
  selectedFolderId: string | null;
  bookmarkFilter: SessionBookmarkFilterValue;
  bookmarksBySessionId: Readonly<Record<string, SessionBookmarkView>>;
  status: StatusFilter;
  kind: SessionKindFilter;
  query: string;
  sort: SessionSortMode;
  overrides: Readonly<Record<string, SessionOverride>>;
  showArchived: boolean;
}

export function useSessionRailGroups({
  sessions,
  folderSessionIds,
  selectedFolderId,
  bookmarkFilter,
  bookmarksBySessionId,
  status,
  kind,
  query,
  sort,
  overrides,
  showArchived,
}: UseSessionRailGroupsArgs) {
  const folderSessionSet = useMemo(
    () => (folderSessionIds ? new Set(folderSessionIds) : null),
    [folderSessionIds],
  );
  const filtered = useMemo(
    () =>
      filterWorkbenchSessions({
        sessions,
        folderSessionSet,
        bookmarkFilter,
        bookmarksBySessionId,
        status,
        kind,
        query,
        overrides,
      }),
    [sessions, folderSessionSet, bookmarkFilter, bookmarksBySessionId, status, kind, query, overrides],
  );
  const ordered = useMemo(() => sortSessionListItems(filtered, sort), [filtered, sort]);
  const pinOrdered = useMemo(
    () => sortSessionsByBookmarkPin(ordered, bookmarksBySessionId),
    [ordered, bookmarksBySessionId],
  );
  const { visible, archived } = useMemo(
    () => applySessionOverrides(pinOrdered, overrides),
    [pinOrdered, overrides],
  );
  const isPinnedView = (view: SessionView<WorkbenchSessionListItem>) =>
    Boolean(bookmarksBySessionId[view.item.sessionId]?.pinned) || view.pinned;
  const pinnedItems = visible.filter(isPinnedView);
  const unpinnedVisible = visible.filter((view) => !isPinnedView(view));
  const activeItems = unpinnedVisible.filter((view) => ACTIVE_SESSION_STATUSES.has(view.item.status));
  const recentItems = unpinnedVisible.filter((view) => !ACTIVE_SESSION_STATUSES.has(view.item.status));
  const visibleCount = visible.length + (showArchived ? archived.length : 0);
  const filterActive =
    Boolean(query.trim()) ||
    status !== 'all' ||
    kind !== 'all' ||
    selectedFolderId !== null ||
    isBookmarkFilterActive(bookmarkFilter);

  return {
    filtered,
    visible,
    archived,
    pinnedItems,
    activeItems,
    recentItems,
    visibleCount,
    archivedOnly: visibleCount === 0 && archived.length > 0,
    filterActive,
  };
}

export interface SessionRailFilterPopoverProps {
  t: TFunction;
  firstActionRef: RefObject<HTMLButtonElement | null>;
  onCloseAndFocusSearch: () => void;
  onReload: () => void;
  onOpenCrossSessionSearch?: () => void;
  crossSearchTitle: string;
  crossSearchAriaLabel: string;
  startersOpen: boolean;
  onToggleStarters: () => void;
  showDiscoverAction: boolean;
  onOpenDiscover?: () => void;
  bookmarkFilter: SessionBookmarkFilterValue;
  onBookmarkFilterChange: (next: SessionBookmarkFilterValue) => void;
  status: StatusFilter;
  onStatusChange: (next: StatusFilter) => void;
  kind: SessionKindFilter;
  onKindChange: (next: SessionKindFilter) => void;
  preferences: SessionListPreferences;
  hasMore: boolean;
  loadedCount: number;
  onSortChange: (sort: SessionSortMode) => void;
  onDensityChange: (density: SessionRowDensity) => void;
  showArchived: boolean;
  archivedCount: number;
  onShowArchivedChange: (checked: boolean) => void;
  selectedFolderId: string | null;
  onSelectFolder: (folderId: string | null, sessionIds: string[] | null) => void;
  totalSessionCount?: number;
}

export function SessionRailFilterPopover({
  t,
  firstActionRef,
  onCloseAndFocusSearch,
  onReload,
  onOpenCrossSessionSearch,
  crossSearchTitle,
  crossSearchAriaLabel,
  startersOpen,
  onToggleStarters,
  showDiscoverAction,
  onOpenDiscover,
  bookmarkFilter,
  onBookmarkFilterChange,
  status,
  onStatusChange,
  kind,
  onKindChange,
  preferences,
  hasMore,
  loadedCount,
  onSortChange,
  onDensityChange,
  showArchived,
  archivedCount,
  onShowArchivedChange,
  selectedFolderId,
  onSelectFolder,
  totalSessionCount,
}: SessionRailFilterPopoverProps) {
  return (
    <div
      className="cxwb-filter-panel cxwb-rail-filter-popover"
      data-testid="workbench-rail-filter-panel"
      onKeyDown={(event) => {
        // 弹出的选项列表优先消费 Escape，下一次才收起面板，保留已选条件。
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        if ((event.target as HTMLElement).getAttribute('aria-expanded') === 'true') return;
        event.stopPropagation();
        onCloseAndFocusSearch();
      }}
    >
      <div className="cxwb-rail-popover-actions">
        <Tooltip title={t('workbench.session.reload')} placement="bottom">
          <Button
            ref={firstActionRef}
            size="small"
            type="text"
            icon={<ReloadOutlined aria-hidden />}
            aria-label={t('workbench.session.reload')}
            onClick={onReload}
          />
        </Tooltip>
        {onOpenCrossSessionSearch ? (
          <Tooltip title={crossSearchTitle} placement="bottom">
            <Button
              size="small"
              type="text"
              icon={<SearchOutlined aria-hidden />}
              aria-label={crossSearchAriaLabel}
              data-testid="workbench-rail-cross-search-btn"
              onClick={onOpenCrossSessionSearch}
            />
          </Tooltip>
        ) : null}
        <Tooltip title={t('workbench.v2.quickStartCollapsed')} placement="bottom">
          <Button
            size="small"
            type="text"
            icon={<CompassOutlined aria-hidden />}
            aria-label={t('workbench.v2.quickStartCollapsed')}
            aria-expanded={startersOpen}
            onClick={onToggleStarters}
          />
        </Tooltip>
        {showDiscoverAction && onOpenDiscover ? (
          <Button
            size="small"
            type="text"
            data-testid="workbench-employee-discover"
            onClick={onOpenDiscover}
          >
            {t('workbench.employeeDiscover.trigger')}
          </Button>
        ) : null}
      </div>

      <SessionBookmarkFilterBar
        value={bookmarkFilter}
        onChange={onBookmarkFilterChange}
        hideClearButton
        silentLoadError
      />

      <div className="cxwb-filter-row" title={t('workbench.filter.all')}>
        <Select<StatusFilter>
          data-testid="workbench-rail-status"
          value={status}
          onChange={onStatusChange}
          aria-label={t('workbench.session.filter.status')}
          options={STATUS_FILTERS.map((value) => ({
            value,
            label: value === 'all' ? t('workbench.filter.allStatus') : sessionStatusLabel(t, value),
          }))}
        />
        <Select<SessionKindFilter>
          data-testid="workbench-rail-kind"
          value={kind}
          onChange={onKindChange}
          aria-label={t('workbench.session.filter.kind')}
          options={SESSION_KIND_FILTERS.map((value) => ({
            value,
            label: value === 'all' ? t('workbench.filter.allKind') : kindLabel(t, value),
          }))}
        />
      </div>

      <SessionRailPreferencesPanel
        sort={preferences.sort}
        density={preferences.density}
        hasMore={hasMore}
        loadedCount={loadedCount}
        onSortChange={onSortChange}
        onDensityChange={onDensityChange}
      />

      <UnitBoundary unit="workbenchPrefs">
        <ShowArchivedToggle
          checked={showArchived}
          count={archivedCount}
          onChange={onShowArchivedChange}
        />
      </UnitBoundary>

      <SessionFoldersPanel
        selectedFolderId={selectedFolderId}
        onSelectFolder={onSelectFolder}
        totalSessionCount={totalSessionCount}
        defaultCollapsed
      />
    </div>
  );
}

export interface SessionRailActiveFiltersProps {
  t: TFunction;
  selectedFolderId: string | null;
  bookmarkFilter: SessionBookmarkFilterValue;
  pinnedFilterLabel: string;
  starredFilterLabel: string;
  status: StatusFilter;
  kind: SessionKindFilter;
  showCount: boolean;
  visibleCount: number;
  onClear: () => void;
}

export function SessionRailActiveFilters({
  t,
  selectedFolderId,
  bookmarkFilter,
  pinnedFilterLabel,
  starredFilterLabel,
  status,
  kind,
  showCount,
  visibleCount,
  onClear,
}: SessionRailActiveFiltersProps) {
  return (
    <div className="cxwb-rail-active-filters" data-testid="workbench-rail-active-filters">
      <span className="cxwb-rail-filter-summary" role="status">
        {selectedFolderId !== null && <span>{t('workbench.rail.folderFilterLabel')}</span>}
        {bookmarkFilter.pinnedOnly && <span>{pinnedFilterLabel}</span>}
        {bookmarkFilter.starredOnly && <span>{starredFilterLabel}</span>}
        {bookmarkFilter.tag && <span>#{bookmarkFilter.tag}</span>}
        {status !== 'all' && <span>{sessionStatusLabel(t, status)}</span>}
        {kind !== 'all' && <span>{kindLabel(t, kind)}</span>}
        {showCount && <span>{t('console.wb.sessionCount', { count: visibleCount })}</span>}
      </span>
      <Button type="link" size="small" data-testid="workbench-rail-clear-filters" onClick={onClear}>
        {t('workbench.session.clearFilters')}
      </Button>
    </div>
  );
}

export function toggleSessionBookmarkPin(
  sessionId: string,
  localPinned: boolean,
  clearLocalPin: (id: string) => void,
) {
  const prev =
    sessionBookmarkStore.getSnapshot().bySessionId[sessionId] ??
    createEmptySessionBookmark(sessionId);
  const nextPinned = !(localPinned || prev.pinned);
  if (localPinned) clearLocalPin(sessionId);
  if (!nextPinned && !prev.pinned) return;
  const now = new Date().toISOString();
  const optimistic: SessionBookmarkView = {
    ...prev,
    pinned: nextPinned,
    pinnedAt: nextPinned ? now : null,
    updatedAt: now,
  };
  sessionBookmarkStore.upsert(optimistic, isSessionBookmarkEmpty(optimistic));
  void upsertSessionBookmark(sessionId, { pinned: nextPinned })
    .then((res) => sessionBookmarkStore.upsert(res, res.cleanedUp))
    .catch((err) => {
      sessionBookmarkStore.upsert(prev, isSessionBookmarkEmpty(prev));
      showApiError(err);
    });
}

export function toggleSessionArchiveWithUndo(
  sessionId: string,
  title: string | undefined,
  wasArchived: boolean,
  toggleArchive: (id: string) => void,
  isStillArchived: () => boolean,
  t: TFunction,
) {
  toggleArchive(sessionId);
  if (wasArchived) return;
  showUndoToast({
    key: `wb-archive-${sessionId}`,
    content: title
      ? t('workbench.session.archivedWithTitle', { title })
      : t('workbench.session.archived'),
    undoLabel: t('common.undo'),
    onUndo: () => {
      if (isStillArchived()) toggleArchive(sessionId);
    },
    onUndoSuccess: t('workbench.session.archiveRestored'),
    findAgain: { label: t('workbench.session.archiveFindAgain') },
  });
}

export interface SessionRailToolbandProps extends SessionRailFilterPopoverProps {
  searchRef: RefObject<InputRef | null>;
  filterRef: RefObject<HTMLButtonElement | null>;
  query: string;
  onQueryChange: (next: string) => void;
  filterOpen: boolean;
  onFilterOpenChange: (open: boolean) => void;
  filterActive: boolean;
  initialError: boolean;
  pinnedFilterLabel: string;
  starredFilterLabel: string;
  showCount: boolean;
  visibleCount: number;
  onClearFilters: () => void;
  pageFailed: boolean;
  error: string | null;
  onLoadMore?: () => void;
  /** 常驻正交筛选芯片的分面计数来源（筛选前的会话列表）。 */
  sessions?: readonly WorkbenchSessionListItem[];
}

/** 从 STATUS_FILTERS / SESSION_KIND_FILTERS 单一数据源派生常驻芯片选项。 */
export function buildRailChipOptions(
  t: TFunction,
  sessions: readonly WorkbenchSessionListItem[],
  status: StatusFilter,
  kind: SessionKindFilter,
  onStatusChange: (next: StatusFilter) => void,
  onKindChange: (next: SessionKindFilter) => void,
): {
  kinds: RailChipOption<SessionKindFilter>[];
  statuses: RailChipOption<StatusFilter>[];
} {
  const kinds = SESSION_KIND_FILTERS.map((value) => ({
    value,
    label: value === 'all' ? t('workbench.filter.allKind') : kindLabel(t, value),
    count: sessions.filter(
      (item) =>
        (status === 'all' || matchesStatusFilter(status, item.status)) &&
        (value === 'all' || sessionKindOf(item) === value),
    ).length,
    pressed: kind === value,
    onClick: () => onKindChange(kind === value ? 'all' : value),
  }));
  const statuses = STATUS_FILTERS.map((value) => ({
    value,
    label: value === 'all' ? t('workbench.filter.allStatus') : sessionStatusLabel(t, value),
    count: sessions.filter(
      (item) =>
        (kind === 'all' || sessionKindOf(item) === kind) &&
        (value === 'all' || matchesStatusFilter(value, item.status)),
    ).length,
    pressed: status === value,
    onClick: () => onStatusChange(status === value ? 'all' : value),
  }));
  return { kinds, statuses };
}

export function SessionRailToolband({
  searchRef,
  filterRef,
  firstActionRef,
  query,
  onQueryChange,
  filterOpen,
  onFilterOpenChange,
  filterActive,
  initialError,
  pinnedFilterLabel,
  starredFilterLabel,
  showCount,
  visibleCount,
  onClearFilters,
  pageFailed,
  error,
  onLoadMore,
  sessions = [],
  ...popoverProps
}: SessionRailToolbandProps) {
  const { t, selectedFolderId, bookmarkFilter, status, kind, onStatusChange, onKindChange } = popoverProps;
  const chipOptions = buildRailChipOptions(
    t,
    sessions,
    status,
    kind,
    onStatusChange,
    onKindChange,
  );
  return (
    <div className="cxwb-rail-toolband">
      <div className="cxwb-rail-search-row">
        <Input
          ref={searchRef}
          className="cxwb-search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || (!query && !filterActive && !filterOpen)) return;
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            onClearFilters();
          }}
          placeholder={t('workbench.session.search')}
          allowClear
          aria-label={t('workbench.session.search')}
        />
        <Popover
          open={filterOpen}
          onOpenChange={onFilterOpenChange}
          afterOpenChange={(open) => {
            if (open && document.activeElement === filterRef.current) firstActionRef.current?.focus();
          }}
          trigger="click"
          placement="bottomLeft"
          content={<SessionRailFilterPopover firstActionRef={firstActionRef} {...popoverProps} />}
        >
          <Button
            ref={filterRef}
            type="text"
            size="small"
            icon={<FilterOutlined aria-hidden />}
            className="cxwb-rail-filter-toggle"
            disabled={initialError}
            title={t('workbench.v2.filterToggle')}
            data-active={filterActive}
            aria-expanded={filterOpen}
            aria-label={t('workbench.v2.filterToggle')}
            data-testid="workbench-rail-filter-toggle"
          />
        </Popover>
      </div>

      <SessionRailFilterChips
        t={t}
        kindOptions={chipOptions.kinds}
        statusOptions={chipOptions.statuses}
      />

      {filterActive && (
        <SessionRailActiveFilters
          t={t}
          selectedFolderId={selectedFolderId}
          bookmarkFilter={bookmarkFilter}
          pinnedFilterLabel={pinnedFilterLabel}
          starredFilterLabel={starredFilterLabel}
          status={status}
          kind={kind}
          showCount={showCount}
          visibleCount={visibleCount}
          onClear={onClearFilters}
        />
      )}

      {pageFailed && (
        <div className="cxwb-rail-error" role="alert">
          <span>{error}</span>
          <Button data-testid="workbench-rail-retry" onClick={onLoadMore}>
            {t('workbench.action.retry')}
          </Button>
        </div>
      )}
    </div>
  );
}
