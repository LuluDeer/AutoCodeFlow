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
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Select, Tooltip, type InputRef } from 'antd';
import {
  BulbOutlined,
  CompassOutlined,
  FileTextOutlined,
  FilterOutlined,
  InboxOutlined,
  MessageOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { WorkbenchStatusDot } from '@autocodeflow/workbench-ui';
import type { ComposerCadence, WorkbenchSessionListItem } from '../../pages/workbench/types-public';
import { sessionFallbackTitle, statusTone } from '../../pages/workbench/format';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import WorkbenchEmployeeSection, { type WorkbenchEmployeeSectionProps } from './WorkbenchEmployeeSection';
import SessionRailPreferencesPanel from './SessionRailPreferencesPanel';
import {
  loadSessionListPreferences,
  saveSessionListPreferences,
  sortSessionListItems,
  type SessionListPreferences,
  type SessionRowDensity,
  type SessionSortMode,
} from './session-list-preferences';
import { SESSION_KIND_FILTERS, kindLabel, sessionKindOf, type SessionKindFilter } from './session-rail-r31';
import UnitBoundary from '../../i18n/UnitBoundary';
import { useSessionOverrides } from './session-prefs/useSessionOverrides';
import SessionRowMoreMenu from './session-prefs/SessionRowMoreMenu';
import ShowArchivedToggle from './session-prefs/ShowArchivedToggle';
import { applySessionOverrides, type SessionView } from './session-prefs/session-overrides';
import SessionRailLoadMore from './session-prefs/SessionRailLoadMore';
import SessionArchivedGroup from './session-prefs/SessionArchivedGroup';
import { SessionFoldersPanel, SessionMoveToFolderMenu } from './SessionFoldersPanel';
import { setSessionDragData } from '../../api/sessionFolders';
// 状态文案只此一份（statusLabel.ts 的 sessionStatusLabel 是事实标准）。
// C-12 D1：这里原先有一份私有副本，漂移出两处差异 —— ① 它独有 waiting_approval
// 分支（已补回模块）；② 未知状态兜底直接回显英文原值 status（现统一为
// statusLabel.status.unknown 本地化兜底，属**有意行为修正**，见 PR 说明）。
import { sessionStatusLabel } from './statusLabel';
import { showUndoToast } from '../feedback/undoToast';
import './workbench-session-rail.css';

interface Starter {
  key: string;
  labelKey: string;
  promptKey: string;
  kind: 'chat' | 'sop_authoring' | 'plan';
  cadence: ComposerCadence;
}

// Keys are literal strings so the i18n orphan detector sees them as used.
const STARTERS: Starter[] = [
  {
    key: 'summarize',
    labelKey: 'workbench.starter.summarize.label',
    promptKey: 'workbench.starter.summarize.prompt',
    kind: 'chat',
    cadence: 'once',
  },
  {
    key: 'sop',
    labelKey: 'workbench.starter.sop.label',
    promptKey: 'workbench.starter.sop.prompt',
    kind: 'sop_authoring',
    cadence: 'once',
  },
  {
    key: 'plan',
    labelKey: 'workbench.starter.plan.label',
    promptKey: 'workbench.starter.plan.prompt',
    kind: 'plan',
    cadence: 'once',
  },
];

const STATUS_FILTERS = ['all', 'running', 'waiting_input', 'succeeded', 'failed'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

// 行密度只做本地视图投影（内联样式；不改 workbench-v5.css）。
// 舒适 = 不覆盖既有 CSS（默认外观）；紧凑 = 压掉上下留白，两档肉眼可辨。
const COMPACT_ROW_STYLE = { padding: '2px 10px', minHeight: 0 };

/**
 * R33（AUDIT-UI §1.2）：statusTone 是 console-v5 的五值口径，共享原语
 * WorkbenchStatusDot 是四值语义 tone，两套 token 不同名 → 必须显式映射。
 * size=sm（6px）与 `.cxwb-dot` 在会话行/审批行的既有尺寸一致。
 */
function statusDotTone(tone: ReturnType<typeof statusTone>): 'success' | 'info' | 'warning' | 'danger' | 'neutral' {
  switch (tone) {
    case 'success':
      return 'success';
    case 'processing':
      return 'info';
    case 'warning':
      return 'warning';
    case 'error':
      return 'danger';
    default:
      return 'neutral';
  }
}

interface SessionRowContext {
  activeId: string | null;
  density: SessionRowDensity;
  selectedFolderId: string | null;
  onRestore: (id: string) => void;
  t: TFunction;
  onTogglePin: (id: string) => void;
  onToggleArchive: (id: string, title?: string) => void;
  onRename: (id: string, title: string) => void;
}

function SessionRailRow({
  view,
  activeId,
  density,
  selectedFolderId,
  onRestore,
  t,
  onTogglePin,
  onToggleArchive,
  onRename,
}: SessionRowContext & { view: SessionView<WorkbenchSessionListItem> }) {
  const { item, displayTitle, pinned, archived, customTitle } = view;
  const tone = statusTone(item.status);
  const active = item.sessionId === activeId;
  const awaiting = item.status === 'waiting_approval';
  // 行时间与「最近更新」排序同源：updatedAt 优先，旧数据缺省回退 createdAt。
  const rowTime = item.updatedAt ?? item.createdAt;
  return (
    <div
      className="cxwb-session-item"
      draggable
      onDragStart={(event) => {
        setSessionDragData(event.dataTransfer, {
          sessionId: item.sessionId,
          fromFolderId: selectedFolderId,
        });
      }}
    >
      <button
        type="button"
        data-testid="workbench-rail-session"
        aria-current={active ? 'true' : undefined}
        onClick={() => onRestore(item.sessionId)}
        className={`cxwb-session${active ? ' cxwb-session--active' : ''}`}
        title={displayTitle}
        style={density === 'compact' ? COMPACT_ROW_STYLE : undefined}
      >
        <span className="cxwb-session-main">
          <span className="cxwb-session-title" title={displayTitle}>
            {displayTitle}
          </span>
          <span className="cxwb-session-sub">
            <span className={`cxwb-session-state cxwb-session-state--${tone}`}>
              <WorkbenchStatusDot tone={statusDotTone(tone)} size="sm" />
              {kindLabel(t, sessionKindOf(item))}
            </span>
            <span className={awaiting ? 'cxwb-badge' : 'cxwb-session-status'}>{sessionStatusLabel(t, item.status)}</span>
            <span className="cxwb-session-time" title={formatDateTime(rowTime)}>
              {formatRelativeTime(rowTime, t)}
            </span>
          </span>
        </span>
      </button>
      <SessionRowMoreMenu
        sessionId={item.sessionId}
        displayTitle={displayTitle}
        pinned={pinned}
        archived={archived}
        customTitle={customTitle}
        onTogglePin={() => onTogglePin(item.sessionId)}
        onToggleArchive={() => onToggleArchive(item.sessionId, displayTitle)}
        onRename={(title) => onRename(item.sessionId, title)}
      />
      <SessionMoveToFolderMenu
        sessionId={item.sessionId}
        currentFolderId={selectedFolderId}
        size="small"
      />
    </div>
  );
}

function SessionRailGroup({
  label,
  items,
  activeId,
  density,
  selectedFolderId,
  onRestore,
  t,
  onTogglePin,
  onToggleArchive,
  onRename,
}: SessionRowContext & {
  label: string;
  items: SessionView<WorkbenchSessionListItem>[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="cxwb-session-group">
      <div className="cxwb-group-label">
        <span>{label}</span>
        <span className="cxwb-rail-count">{items.length}</span>
      </div>
      {items.map((view) => (
        <SessionRailRow
          key={view.item.sessionId}
          view={view}
          activeId={activeId}
          density={density}
          selectedFolderId={selectedFolderId}
          onRestore={onRestore}
          t={t}
          onTogglePin={onTogglePin}
          onToggleArchive={onToggleArchive}
          onRename={onRename}
        />
      ))}
    </div>
  );
}

export interface WorkbenchSessionRailProps {
  sessions: WorkbenchSessionListItem[];
  state: string;
  error: string | null;
  initialError?: boolean;
  activeId: string | null;
  onNew: () => void;
  onStarter: (starter: { prompt: string; kind: Starter['kind']; cadence: ComposerCadence }) => void;
  onRestore: (id: string) => void;
  onReload: () => void;
  total?: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  /** 我的可用员工分区（员工工位 v1）；空列表时整块不渲染。 */
  employees?: WorkbenchEmployeeSectionProps['employees'];
  employeeDeskStatus?: WorkbenchEmployeeSectionProps['employeeDeskStatus'];
  hasMoreEmployees?: WorkbenchEmployeeSectionProps['hasMoreEmployees'];
  onLoadMoreEmployees?: WorkbenchEmployeeSectionProps['onLoadMoreEmployees'];
  onRetryEmployees?: WorkbenchEmployeeSectionProps['onRetryEmployees'];
  activeEmployeeId?: string | null;
  onSelectEmployee?: WorkbenchEmployeeSectionProps['onSelect'];
  /** 当前草稿员工的历史会话（三态）；纯转发到员工分区，不在此持状态。 */
  historySessions?: WorkbenchEmployeeSectionProps['historySessions'];
  historyState?: WorkbenchEmployeeSectionProps['historyState'];
  onRetryHistory?: WorkbenchEmployeeSectionProps['onRetryHistory'];
  onRestoreSession?: WorkbenchEmployeeSectionProps['onRestoreSession'];
  /** 打开当前员工的「私人记忆」抽屉（员工记忆中心 v1）。 */
  onOpenMemory?: WorkbenchEmployeeSectionProps['onOpenMemory'];
  /** 打开「发现员工」抽屉（员工授权申请 v1）；纯透传，不在此持状态。 */
  onOpenDiscover?: WorkbenchEmployeeSectionProps['onOpenDiscover'];
  /** R353：员工收藏切换后的页面级刷新通知；纯透传，不在此持状态。 */
  onToggleFavorite?: WorkbenchEmployeeSectionProps['onToggleFavorite'];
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
  onRetryHistory,
  onRestoreSession,
  onOpenMemory,
  onOpenDiscover,
  onToggleFavorite,
}: WorkbenchSessionRailProps) { // ALLOW: R40 侧边栏会话筛选与记忆收藏入口集中在同一主组件，函数体略超 300 行阈值
  const { t } = useTranslation();
  const searchRef = useRef<InputRef>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [kind, setKind] = useState<SessionKindFilter>('all');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [folderSessionIds, setFolderSessionIds] = useState<string[] | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [startersOpen, setStartersOpen] = useState(false);
  // 本地视图偏好：初始值同步读 localStorage（坏值 / 不可用由 loader 安全回落默认）。
  const [preferences, setPreferences] = useState<SessionListPreferences>(() => loadSessionListPreferences());
  // R40-S8：置顶 / 归档 / 重命名覆盖态（纯本地 localStorage，纯函数层容错）。
  const prefs = useSessionOverrides();
  const folderSessionSet = useMemo(
    () => (folderSessionIds ? new Set(folderSessionIds) : null),
    [folderSessionIds],
  );

  // 工具带吸顶时可能已滚至列表深处；只在条件改变时回顶，续页不打断阅读。
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [query, status, kind, selectedFolderId]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return sessions.filter((item) => {
      if (folderSessionSet && !folderSessionSet.has(item.sessionId)) return false;
      if (status !== 'all' && item.status !== status) return false;
      if (kind !== 'all' && sessionKindOf(item) !== kind) return false;
      if (!needle) return true;
      return prefs.overrides[item.sessionId]?.customTitle?.toLowerCase().includes(needle)
        || sessionFallbackTitle(item).toLowerCase().includes(needle)
        || item.sessionId.toLowerCase().includes(needle);
    });
  }, [sessions, folderSessionSet, query, status, kind, prefs.overrides]);

  // 排序是纯本地派生：`recent` 按 updatedAt ?? createdAt 倒序（缺失回退 createdAt）；
  // 不改 sessions、不触发请求。
  const ordered = useMemo(() => sortSessionListItems(filtered, preferences.sort), [filtered, preferences.sort]);

  // R40-S8：覆盖态投影——置顶优先，归档项单独入 archived 桶由开关控制展示。
  const { visible, archived } = useMemo(
    () => applySessionOverrides(ordered, prefs.overrides),
    [ordered, prefs.overrides],
  );

  const filterActive = Boolean(query.trim()) || status !== 'all' || kind !== 'all' || selectedFolderId !== null;
  const loadingFiltered = filterActive && hasMore && !error && Boolean(onLoadMore);
  const pageFailed = state === 'ready' && hasMore && Boolean(error && onLoadMore);
  useEffect(() => {
    if (loadingFiltered && !loadingMore) onLoadMore?.();
  }, [loadingFiltered, loadingMore, onLoadMore]);

  const isActiveStatus = (value: string) =>
    value === 'running' || value === 'waiting_input' || value === 'waiting_approval';
  const activeItems = visible.filter((view) => isActiveStatus(view.item.status));
  const recentItems = visible.filter((view) => !isActiveStatus(view.item.status));
  const visibleCount = visible.length + (prefs.showArchived ? archived.length : 0);
  const archivedOnly = visibleCount === 0 && archived.length > 0;
  const isEmpty = !error && filtered.length === 0;
  const count = initialError ? t('workbench.session.countUnknown') : total > 0 ? total : sessions.length;

  const clearFilters = () => {
    setQuery('');
    setStatus('all');
    setKind('all');
    setSelectedFolderId(null);
    setFolderSessionIds(null);
    setFilterOpen(false);
    searchRef.current?.focus();
  };
  // 偏好是持久化的本地视图状态，不随「清除筛选」重置（只清搜索/状态/类型）。
  const applyPreferences = (next: SessionListPreferences) => {
    setPreferences(saveSessionListPreferences(next));
  };
  const changeSort = (sort: SessionSortMode) => applyPreferences({ ...preferences, sort });
  const changeDensity = (density: SessionRowDensity) => applyPreferences({ ...preferences, density });
  const overridesRef = useRef(prefs.overrides);
  overridesRef.current = prefs.overrides;
  const toggleArchiveRef = useRef(prefs.toggleArchive);
  toggleArchiveRef.current = prefs.toggleArchive;

  const handleToggleArchive = (sessionId: string, title?: string) => {
    const wasArchived = Boolean(overridesRef.current[sessionId]?.archived);
    prefs.toggleArchive(sessionId);
    if (!wasArchived) {
      showUndoToast({
        key: `wb-archive-${sessionId}`,
        content: title
          ? t('workbench.session.archivedWithTitle', { title })
          : t('workbench.session.archived'),
        undoLabel: t('common.undo'),
        onUndo: () => {
          if (overridesRef.current[sessionId]?.archived) {
            toggleArchiveRef.current(sessionId);
          }
        },
        onUndoSuccess: t('workbench.session.archiveRestored'),
      });
    }
  };

  const rowContext: SessionRowContext = {
    activeId,
    density: preferences.density,
    selectedFolderId,
    onRestore,
    t,
    onTogglePin: prefs.togglePin,
    onToggleArchive: handleToggleArchive,
    onRename: prefs.rename,
  };

  // 搜会话时结果先于员工区展示；保留同一个 key，避免重置员工收藏等局部状态。
  const employeeSection = (
    <WorkbenchEmployeeSection
      key="employees"
      employees={employees}
      employeeDeskStatus={employeeDeskStatus}
      hasMoreEmployees={hasMoreEmployees}
      onLoadMoreEmployees={onLoadMoreEmployees}
      onRetryEmployees={onRetryEmployees}
      activeEmployeeId={activeEmployeeId}
      onSelect={onSelectEmployee ?? (() => {})}
      historySessions={historySessions}
      historyState={historyState}
      onRetryHistory={onRetryHistory ?? (() => {})}
      onRestoreSession={onRestoreSession ?? (() => {})}
      onOpenMemory={onOpenMemory}
      onOpenDiscover={onOpenDiscover}
      onToggleFavorite={onToggleFavorite}
    />
  );

  return (
    <div
      className="cxwb-rail-body wb-ux-rail"
      data-testid="workbench-rail"
      data-rail-sort={preferences.sort}
      data-rail-density={preferences.density}
    >
      <div className="cxwb-rail-head">
        <div className="cxwb-rail-title-row">
          <span className="cxwb-rail-title">{t('console.wb.sessions')}</span>
          <div className="cxwb-rail-tools">
            <span className="cxwb-rail-count" data-testid="workbench-rail-count">
              {count}
            </span>
            <Button
              type="text"
              icon={<ReloadOutlined aria-hidden />}
              aria-label={t('workbench.session.reload')}
              onClick={onReload}
            />
            <Tooltip title={t('workbench.v2.quickStartCollapsed')} placement="bottom">
              <Button
                type="text"
                icon={<CompassOutlined aria-hidden />}
                aria-label={t('workbench.v2.quickStartCollapsed')}
                aria-expanded={startersOpen}
                onClick={() => setStartersOpen((v) => !v)}
              />
            </Tooltip>
            <Button
              type="text"
              icon={<FilterOutlined aria-hidden />}
              className="cxwb-rail-filter-toggle"
              disabled={initialError}
              title={t('workbench.v2.filterToggle')}
              data-active={status !== 'all' || kind !== 'all'}
              onClick={() => setFilterOpen((v) => !v)}
              aria-expanded={filterOpen}
              aria-label={t('workbench.v2.filterToggle')}
              data-testid="workbench-rail-filter-toggle"
            />
          </div>
        </div>
      </div>

      <div className="cxwb-rail-scroll" data-testid="workbench-session-list" ref={scrollRef}>
        {/* 搜索与筛选是工具带而不是栏头：三栏的滚动区必须在同一 y 起点开始，
            所以它们留在滚动容器里 sticky 吸顶，栏头只承担标题 + 工具。 */}
        {!initialError ? (
          <div className="cxwb-rail-toolband">
            <Input
              ref={searchRef}
              className="cxwb-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || (!query && !filterActive && !filterOpen)) return;
                event.stopPropagation();
                if (event.nativeEvent.isComposing) return;
                event.preventDefault();
                clearFilters();
              }}
              placeholder={t('workbench.session.search')}
              allowClear
              aria-label={t('workbench.session.search')}
            />

            {filterActive ? (
              <div className="cxwb-rail-active-filters" data-testid="workbench-rail-active-filters">
                <span className="cxwb-rail-filter-summary" role="status">
                  {selectedFolderId !== null && <span>{t('workbench.rail.folderFilterLabel')}</span>}
                  {status !== 'all' && <span>{sessionStatusLabel(t, status)}</span>}
                  {kind !== 'all' && <span>{kindLabel(t, kind)}</span>}
                  {!loadingFiltered && !error && !archivedOnly && (
                    <span>{t('console.wb.sessionCount', { count: visibleCount })}</span>
                  )}
                </span>
                <Button type="link" size="small" data-testid="workbench-rail-clear-filters" onClick={clearFilters}>
                  {t('workbench.session.clearFilters')}
                </Button>
              </div>
            ) : null}

            <UnitBoundary unit="workbenchPrefs">
              <ShowArchivedToggle checked={prefs.showArchived} count={archived.length} onChange={prefs.setShowArchived} />
            </UnitBoundary>

            <SessionFoldersPanel
              selectedFolderId={selectedFolderId}
              onSelectFolder={(folderId, sessionIds) => {
                setSelectedFolderId(folderId);
                setFolderSessionIds(sessionIds);
              }}
              totalSessionCount={typeof count === 'number' ? count : undefined}
              defaultCollapsed
            />

            {filterOpen ? (
              <div
                className="cxwb-filter-panel"
                data-testid="workbench-rail-filter-panel"
                onKeyDown={(event) => {
                  // 弹出的选项列表优先消费 Escape，下一次才收起面板，保留已选条件。
                  if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
                  if ((event.target as HTMLElement).getAttribute('aria-expanded') === 'true') return;
                  event.stopPropagation();
                  setFilterOpen(false);
                  searchRef.current?.focus();
                }}
              >
                <div className="cxwb-filter-row" title={t('workbench.filter.all')}>
                  <Select<StatusFilter>
                    data-testid="workbench-rail-status"
                    value={status}
                    onChange={setStatus}
                    aria-label={t('workbench.session.filter.status')}
                    options={STATUS_FILTERS.map((value) => ({
                      value,
                      label: value === 'all' ? t('workbench.filter.allStatus') : sessionStatusLabel(t, value),
                    }))}
                  />
                  <Select<SessionKindFilter>
                    data-testid="workbench-rail-kind"
                    value={kind}
                    onChange={setKind}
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
                  loadedCount={sessions.length}
                  onSortChange={changeSort}
                  onDensityChange={changeDensity}
                />
              </div>
            ) : null}
            {pageFailed ? (
              <div className="cxwb-rail-error" role="alert">
                <span>{error}</span>
                <Button data-testid="workbench-rail-retry" onClick={onLoadMore}>
                  {t('workbench.action.retry')}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
        {!filterActive && employeeSection}
        {error && !pageFailed ? (
          <div className="cxwb-rail-error">
            <span>{error}</span>
            <Button size="small" data-testid="workbench-rail-retry" onClick={onReload}>
              {t('workbench.session.reload')}
            </Button>
          </div>
        ) : isEmpty ? (
          <div className="cxwb-rail-empty">
            {state === 'idle' || state === 'loading' || loadingFiltered ? (
              <span className="cxwb-rail-empty-title" role="status">
                {t('workbench.session.loading')}
              </span>
            ) : filterActive ? (
              <>
                <span className="cxwb-rail-empty-icon" aria-hidden="true">
                  <InboxOutlined />
                </span>
                <span className="cxwb-rail-empty-title" role="status">{t('console.wb.searchEmpty')}</span>
                <span className="cxwb-rail-empty-desc">{t('console.wb.searchEmptyDesc')}</span>
              </>
            ) : (
              <>
                <span className="cxwb-rail-empty-icon" aria-hidden="true">
                  <InboxOutlined />
                </span>
                <span className="cxwb-rail-empty-title">{t('workbench.session.empty')}</span>
                <span className="cxwb-rail-empty-desc">{t('console.wb.desc')}</span>
                <Button
                  type="default"
                  size="small"
                  className="cxwb-rail-cta"
                  icon={<PlusOutlined aria-hidden />}
                  data-testid="workbench-rail-empty-new"
                  onClick={onNew}
                >
                  {t('workbench.session.new')}
                </Button>
              </>
            )}
          </div>
        ) : (
          <>
            {archivedOnly && !error ? (
              <div className="cxwb-rail-archived-only" role="status">
                <InboxOutlined aria-hidden />
                {loadingFiltered ? t('workbench.session.loading') : t('workbenchPrefs.session.archivedGroup')}
              </div>
            ) : null}
            {startersOpen && !activeEmployeeId ? (
              <div className="cxwb-starters">
                <div className="cxwb-group-label">
                  <span>{t('workbench.starter.title')}</span>
                </div>
                {STARTERS.map((starter) => {
                  const icon =
                    starter.kind === 'sop_authoring' ? (
                      <FileTextOutlined aria-hidden />
                    ) : starter.kind === 'plan' ? (
                      <BulbOutlined aria-hidden />
                    ) : (
                      <MessageOutlined aria-hidden />
                    );
                  return (
                    <Tooltip key={starter.key} title={t(starter.promptKey)} placement="right">
                      <Button
                        type="text"
                        block
                        className="cxwb-starter"
                        icon={icon}
                        data-testid={`workbench-starter-${starter.key}`}
                        onClick={() =>
                          onStarter({
                            prompt: t(starter.promptKey),
                            kind: starter.kind,
                            cadence: starter.cadence,
                          })
                        }
                      >
                        {t(starter.labelKey)}
                      </Button>
                    </Tooltip>
                  );
                })}
              </div>
            ) : null}

            <SessionRailGroup label={t('workbench.session.groupActive')} items={activeItems} {...rowContext} />
            <SessionRailGroup label={t('workbench.session.recent')} items={recentItems} {...rowContext} />
            <SessionArchivedGroup show={prefs.showArchived && archived.length > 0}>
              <SessionRailGroup label={t('workbenchPrefs.session.archivedGroup')} items={archived} {...rowContext} />
            </SessionArchivedGroup>

            <SessionRailLoadMore
              hasMore={hasMore}
              error={error}
              loadedCount={sessions.length}
              total={total}
              loadingMore={loadingMore}
              onLoadMore={onLoadMore}
            />
          </>
        )}
        {filterActive && employeeSection}
      </div>

      {isEmpty && !filterActive ? null : (
        <div className="cxwb-rail-foot">
          <Button
            type="text"
            block
            className="cxwb-rail-cta"
            icon={<PlusOutlined aria-hidden />}
            title={t('workbench.session.new')}
            aria-label={t('workbench.session.new')}
            data-testid="workbench-new-session"
            onClick={onNew}
          >
            <span className="cxwb-rail-cta-label">{t('workbench.session.new')}</span>
          </Button>
        </div>
      )}
    </div>
  );
}

const WorkbenchSessionRail = memo(WorkbenchSessionRailImpl);
WorkbenchSessionRail.displayName = 'WorkbenchSessionRail';

export default WorkbenchSessionRail;
