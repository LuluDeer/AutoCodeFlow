/**
 * Console V5 —— 左栏「会话」。
 *
 * 结构：卡头（标题 + 数量 + 刷新/快速开始/筛选）→ 常驻搜索框 → 滚动分组
 * （进行中 / 最近，行 = 状态点 + 标题 + 类型/状态 + 相对时间 + 待审批徽标）
 * → 底部唯一新建入口；列表为空时由空态提供唯一的新建按钮。
 *
 * 筛选（搜索 / 状态 / 类型）是纯前端 useMemo 过滤；`filterActive && hasMore`
 * 时自动翻页，失败则保留已有结果、等待用户重试。
 */
import { memo, useEffect, useRef, useState } from 'react';
import type { InputRef } from 'antd';
import { useTranslation } from 'react-i18next';
import { useDebounce } from '../../hooks/useDebounce';
import type { ComposerCadence, WorkbenchSessionListItem } from '../../pages/workbench/types-public';
import WorkbenchEmployeeSection, { type WorkbenchEmployeeSectionProps } from './WorkbenchEmployeeSection';
import {
  loadSessionListPreferences,
  saveSessionListPreferences,
  type SessionListPreferences,
  type SessionRowDensity,
  type SessionSortMode,
} from './session-list-preferences';
import type { SessionKindFilter } from './session-rail-r31';
import { useSessionOverrides } from './session-prefs/useSessionOverrides';
import {
  EMPTY_SESSION_BOOKMARK_FILTER,
  SESSION_BOOKMARK_FILTER_PINNED_LABEL,
  SESSION_BOOKMARK_FILTER_STARRED_LABEL,
  SESSION_BOOKMARK_GROUP_PINNED_LABEL,
  sessionBookmarkStore,
  type SessionBookmarkFilterValue,
  type SessionBookmarksSnapshot,
} from '../../api/sessionBookmarks';
import {
  SessionRailHeader,
  SessionRailListContent,
  handleSessionRailKeyDown,
  revealSessionRow,
  type SessionRailStarter,
  type SessionRowContext,
} from './SessionRailRowGroup';
import {
  SessionRailToolband,
  toggleSessionArchiveWithUndo,
  toggleSessionBookmarkPin,
  useSessionRailGroups,
  type StatusFilter,
} from './SessionRailFilterPopover';
import { SessionRailOptimisticSlot } from './rail/SessionRailOptimisticSlot';
import { ChatGroupsRailEntry } from './rail/ChatGroupsRailEntry';
import './workbench-session-rail.css';

const NOOP = () => {};

/** R87-A3：把「跨会话检索 / 发现」两个可选回调的闭包与文案收成模块级纯函数，避免主组件函数体超 300 行。 */
function buildRailOverlayHandles(params: {
  isEn: boolean;
  setFilterOpen: (open: boolean) => void;
  onOpenCrossSessionSearch?: () => void;
  onOpenDiscover?: () => void;
}) {
  const { isEn, setFilterOpen, onOpenCrossSessionSearch, onOpenDiscover } = params;
  return {
    crossSearchTitle: isEn ? 'Search across all sessions' : '跨会话全文检索',
    crossSearchAriaLabel: isEn ? 'Search across all sessions' : '跨会话全文检索',
    handleCrossSearch: onOpenCrossSessionSearch
      ? () => {
          setFilterOpen(false);
          onOpenCrossSessionSearch();
        }
      : undefined,
    handleDiscoverFromPopover: onOpenDiscover
      ? () => {
          setFilterOpen(false);
          onOpenDiscover();
        }
      : undefined,
  };
}

type ForwardedEmployeeProps = Partial<
  Pick<
    WorkbenchEmployeeSectionProps,
    | 'employees'
    | 'employeeDeskStatus'
    | 'hasMoreEmployees'
    | 'onLoadMoreEmployees'
    | 'onRetryEmployees'
    | 'historySessions'
    | 'historyState'
    | 'historyPaging'
    | 'onRetryHistory'
    | 'onRestoreSession'
    | 'onOpenMemory'
    | 'onOpenDiscover'
    | 'onToggleFavorite'
  >
>;

export interface WorkbenchSessionRailProps extends ForwardedEmployeeProps {
  sessions: WorkbenchSessionListItem[];
  state: string;
  error: string | null;
  initialError?: boolean;
  activeId: string | null;
  onNew: () => void;
  onStarter: (starter: { prompt: string; kind: SessionRailStarter['kind']; cadence: ComposerCadence }) => void;
  onRestore: (id: string) => void;
  onReload: () => void;
  total?: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  activeEmployeeId?: string | null;
  onSelectEmployee?: WorkbenchEmployeeSectionProps['onSelect'];
  /** 打开跨会话全文检索弹窗。 */
  onOpenCrossSessionSearch?: () => void;
  /** Compact V2 header: integrate page <h1> into rail Row 1 (eliminating redundant shell top bar). */
  pageTitle?: string;
  /** Accessible session count summary paired with compact header mode. */
  sessionCount?: number | string;
  activeCount?: number | string;
  /** Show "+ 新建会话" button in Row 1 (defaults to true when sessions exist or pageTitle is set). */
  showHeaderNew?: boolean;
}

function WorkbenchSessionRailImpl({
  sessions,
  state,
  error,
  initialError = false,
  activeId,
  onNew,
  onStarter,
  onRestore,
  onReload,
  total = 0,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  employees = [],
  employeeDeskStatus,
  hasMoreEmployees,
  onLoadMoreEmployees,
  onRetryEmployees,
  activeEmployeeId = null,
  onSelectEmployee,
  historySessions = [],
  historyState = 'loading',
  historyPaging,
  onRetryHistory,
  onRestoreSession,
  onOpenMemory,
  onOpenDiscover,
  onToggleFavorite,
  onOpenCrossSessionSearch,
  pageTitle,
  sessionCount,
  activeCount,
  showHeaderNew,
}: WorkbenchSessionRailProps) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const searchRef = useRef<InputRef>(null);
  const filterRef = useRef<HTMLButtonElement>(null);
  const firstActionRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [kind, setKind] = useState<SessionKindFilter>('all');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [folderSessionIds, setFolderSessionIds] = useState<string[] | null>(null);
  const [bookmarks, setBookmarks] = useState<SessionBookmarksSnapshot>(() =>
    sessionBookmarkStore.getSnapshot(),
  );
  const [bookmarkFilter, setBookmarkFilter] = useState<SessionBookmarkFilterValue>(() => ({
    ...EMPTY_SESSION_BOOKMARK_FILTER,
  }));
  const [filterOpen, setFilterOpen] = useState(false);
  const [startersOpen, setStartersOpen] = useState(false);
  const [preferences, setPreferences] = useState<SessionListPreferences>(() => loadSessionListPreferences());
  const prefs = useSessionOverrides();

  useEffect(() => sessionBookmarkStore.subscribe(setBookmarks), []);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [
    query,
    status,
    kind,
    selectedFolderId,
    bookmarkFilter.pinnedOnly,
    bookmarkFilter.starredOnly,
    bookmarkFilter.tag,
  ]);

  const {
    filtered,
    visible,
    archived,
    pinnedItems,
    activeItems,
    recentItems,
    visibleCount,
    archivedOnly,
    filterActive,
  } = useSessionRailGroups({
    sessions,
    folderSessionIds,
    selectedFolderId,
    bookmarkFilter,
    bookmarksBySessionId: bookmarks.bySessionId,
    status,
    kind,
    query,
    sort: preferences.sort,
    overrides: prefs.overrides,
    showArchived: prefs.showArchived,
  });

  const pagingQuerySettled = useDebounce(query) === query || !query.trim();
  const loadingFiltered = filterActive && hasMore && !error && Boolean(onLoadMore);
  const pageFailed = state === 'ready' && hasMore && Boolean(error && onLoadMore);
  useEffect(() => {
    if (pagingQuerySettled && loadingFiltered && !loadingMore && onLoadMore) onLoadMore();
  }, [pagingQuerySettled, loadingFiltered, loadingMore, onLoadMore]);

  const isEmpty = !error && filtered.length === 0;
  const count = initialError ? t('workbench.session.countUnknown') : total > 0 ? total : sessions.length;
  const activeListed = visible.some(({ item }) => item.sessionId === activeId);

  useEffect(() => {
    if (!activeListed || filterActive) return;
    const list = scrollRef.current;
    const current = list?.querySelector<HTMLElement>('.cxwb-session[aria-current="true"]');
    if (list && current) revealSessionRow(list, current);
  }, [activeId, activeListed, filterActive]);

  const clearFilters = () => {
    setQuery('');
    setStatus('all');
    setKind('all');
    setSelectedFolderId(null);
    setFolderSessionIds(null);
    setBookmarkFilter({ ...EMPTY_SESSION_BOOKMARK_FILTER });
    setFilterOpen(false);
    searchRef.current?.focus();
  };

  const applyPreferences = (next: SessionListPreferences) => setPreferences(saveSessionListPreferences(next));
  const changeSort = (sort: SessionSortMode) => applyPreferences({ ...preferences, sort });
  const changeDensity = (density: SessionRowDensity) => applyPreferences({ ...preferences, density });

  const overridesRef = useRef(prefs.overrides);
  overridesRef.current = prefs.overrides;
  const toggleArchiveRef = useRef(prefs.toggleArchive);
  toggleArchiveRef.current = prefs.toggleArchive;

  const handleTogglePin = (sessionId: string) => {
    const localPinned = Boolean(overridesRef.current[sessionId]?.pinned);
    toggleSessionBookmarkPin(sessionId, localPinned, prefs.togglePin);
  };

  const handleToggleTagFilter = (tag: string) => {
    setBookmarkFilter((prev) => ({
      ...prev,
      tag: prev.tag === tag ? null : tag,
    }));
  };

  const handleToggleArchive = (sessionId: string, title?: string) => {
    const wasArchived = Boolean(overridesRef.current[sessionId]?.archived);
    toggleSessionArchiveWithUndo(
      sessionId,
      title,
      wasArchived,
      (id) => toggleArchiveRef.current(id),
      () => Boolean(overridesRef.current[sessionId]?.archived),
      t,
    );
  };

  const localeKey = isEn ? 'en' : 'zh';
  const rowContext: SessionRowContext = {
    activeId,
    density: preferences.density,
    selectedFolderId,
    bookmarksBySessionId: bookmarks.bySessionId,
    activeTag: bookmarkFilter.tag,
    onRestore,
    t,
    onTogglePin: handleTogglePin,
    onToggleArchive: handleToggleArchive,
    onRename: prefs.rename,
    onToggleTagFilter: handleToggleTagFilter,
  };

  const employeeSection = (
    <WorkbenchEmployeeSection
      key="employees"
      employees={employees}
      employeeDeskStatus={employeeDeskStatus}
      hasMoreEmployees={hasMoreEmployees}
      onLoadMoreEmployees={onLoadMoreEmployees}
      onRetryEmployees={onRetryEmployees}
      activeEmployeeId={activeEmployeeId}
      onSelect={onSelectEmployee ?? NOOP}
      historySessions={historySessions}
      historyState={historyState}
      historyPaging={historyPaging}
      onRetryHistory={onRetryHistory ?? NOOP}
      onRestoreSession={onRestoreSession ?? NOOP}
      onOpenMemory={onOpenMemory}
      onOpenDiscover={onOpenDiscover}
      onToggleFavorite={onToggleFavorite}
      hideWhenEmpty
    />
  );

  const showTopNewButton = showHeaderNew ?? !(isEmpty && !filterActive);
  const { crossSearchTitle, crossSearchAriaLabel, handleCrossSearch, handleDiscoverFromPopover } =
    buildRailOverlayHandles({ isEn, setFilterOpen, onOpenCrossSessionSearch, onOpenDiscover });

  return (
    <div
      className="cxwb-rail-body wb-ux-rail"
      data-testid="workbench-rail"
      data-rail-sort={preferences.sort}
      data-rail-density={preferences.density}
    >
      <SessionRailHeader
        pageTitle={pageTitle}
        count={count}
        sessionCount={sessionCount}
        activeCount={activeCount}
        showTopNewButton={showTopNewButton}
        onNew={onNew}
        t={t}
      />

      <div
        className="cxwb-rail-scroll"
        data-testid="workbench-session-list"
        ref={scrollRef}
        onKeyDown={(event) =>
          handleSessionRailKeyDown(event, scrollRef.current, searchRef.current?.input, () =>
            searchRef.current?.focus({ preventScroll: true }),
          )
        }
        onFocus={(event) => {
          const row = event.target.closest<HTMLElement>('.cxwb-session-item');
          if (row && event.currentTarget.contains(row)) revealSessionRow(event.currentTarget, row);
        }}
      >
        {!initialError && (
          <SessionRailToolband
            key="toolband"
            t={t}
            searchRef={searchRef}
            filterRef={filterRef}
            firstActionRef={firstActionRef}
            query={query}
            onQueryChange={setQuery}
            filterOpen={filterOpen}
            onFilterOpenChange={setFilterOpen}
            filterActive={filterActive}
            initialError={initialError}
            pinnedFilterLabel={SESSION_BOOKMARK_FILTER_PINNED_LABEL[localeKey]}
            starredFilterLabel={SESSION_BOOKMARK_FILTER_STARRED_LABEL[localeKey]}
            showCount={!loadingFiltered && !error && !archivedOnly}
            visibleCount={visibleCount}
            onClearFilters={clearFilters}
            sessions={sessions}
            pageFailed={pageFailed}
            error={error}
            onLoadMore={onLoadMore}
            onCloseAndFocusSearch={() => {
              setFilterOpen(false);
              searchRef.current?.focus();
            }}
            onReload={onReload}
            onOpenCrossSessionSearch={handleCrossSearch}
            crossSearchTitle={crossSearchTitle}
            crossSearchAriaLabel={crossSearchAriaLabel}
            startersOpen={startersOpen}
            onToggleStarters={() => setStartersOpen((v) => !v)}
            showDiscoverAction={employees.length === 0}
            onOpenDiscover={handleDiscoverFromPopover}
            bookmarkFilter={bookmarkFilter}
            onBookmarkFilterChange={setBookmarkFilter}
            status={status}
            onStatusChange={setStatus}
            kind={kind}
            onKindChange={setKind}
            preferences={preferences}
            hasMore={hasMore}
            loadedCount={sessions.length}
            onSortChange={changeSort}
            onDensityChange={changeDensity}
            showArchived={prefs.showArchived}
            archivedCount={archived.length}
            onShowArchivedChange={prefs.setShowArchived}
            selectedFolderId={selectedFolderId}
            onSelectFolder={(folderId, sessionIds) => {
              setSelectedFolderId(folderId);
              setFolderSessionIds(sessionIds);
            }}
            totalSessionCount={typeof count === 'number' ? count : undefined}
          />
        )}

        {!filterActive && <ChatGroupsRailEntry key="chat-groups-entry" />}

        {!filterActive && employeeSection}

        <SessionRailOptimisticSlot key="optimistic-slot" activeId={activeId} sessions={sessions} state={state} onRetry={onReload} />

        <SessionRailListContent
          key="list-content"
          error={error}
          pageFailed={pageFailed}
          isEmpty={isEmpty}
          loadingEmpty={state === 'idle' || state === 'loading' || loadingFiltered}
          filterActive={filterActive}
          archivedOnly={archivedOnly}
          loadingFiltered={loadingFiltered}
          showStarters={startersOpen && !activeEmployeeId}
          pinnedGroupLabel={SESSION_BOOKMARK_GROUP_PINNED_LABEL[localeKey]}
          pinnedItems={pinnedItems}
          activeItems={activeItems}
          recentItems={recentItems}
          archivedItems={archived}
          showArchived={prefs.showArchived}
          hasMore={hasMore}
          loadedCount={sessions.length}
          total={total}
          loadingMore={loadingMore}
          onReload={onReload}
          onNew={onNew}
          onStarter={onStarter}
          onLoadMore={onLoadMore}
          rowContext={rowContext}
          t={t}
        />

        {filterActive && employeeSection}
      </div>
    </div>
  );
}

const WorkbenchSessionRail = memo(WorkbenchSessionRailImpl);
WorkbenchSessionRail.displayName = 'WorkbenchSessionRail';

export default WorkbenchSessionRail;
