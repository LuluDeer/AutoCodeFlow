/**
 * WorkbenchSessionRail 会话行、分组列表、快速开始卡片、空态与键盘列表导航。
 *
 * 从 WorkbenchSessionRail.tsx 外提，保持 DOM 结构、样式类、aria 与 data-testid 100% 等价。
 */
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { Button, Tooltip } from 'antd';
import {
  BulbOutlined,
  FileTextOutlined,
  InboxOutlined,
  MessageOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { WorkbenchStatusDot } from '@autocodeflow/workbench-ui';
import type { ComposerCadence, WorkbenchSessionListItem } from '../../pages/workbench/types-public';
import { statusTone } from '../../pages/workbench/format';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import { kindLabel, sessionKindOf } from './session-rail-r31';
import type { SessionRowDensity } from './session-list-preferences';
import type { SessionView } from './session-prefs/session-overrides';
import SessionRowMoreMenu from './session-prefs/SessionRowMoreMenu';
import SessionArchivedGroup from './session-prefs/SessionArchivedGroup';
import SessionRailLoadMore from './session-prefs/SessionRailLoadMore';
import { setSessionDragData } from '../../api/sessionFolders';
import { isSessionBookmarkEmpty, type SessionBookmarkView } from '../../api/sessionBookmarks';
import { sessionStatusLabel } from './statusLabel';
import SessionHoverPreviewCard from './SessionHoverPreviewCard';

export interface SessionRailStarter {
  key: string;
  label: string;
  prompt: string;
  kind: 'chat' | 'sop_authoring' | 'plan';
  cadence: ComposerCadence;
}

// Keys are literal strings so the i18n orphan detector sees them as used.
export function getSessionRailStarters(t: TFunction): SessionRailStarter[] {
  return [
    {
      key: 'summarize',
      label: t('workbench.starter.summarize.label'),
      prompt: t('workbench.starter.summarize.prompt'),
      kind: 'chat',
      cadence: 'once',
    },
    {
      key: 'sop',
      label: t('workbench.starter.sop.label'),
      prompt: t('workbench.starter.sop.prompt'),
      kind: 'sop_authoring',
      cadence: 'once',
    },
    {
      key: 'plan',
      label: t('workbench.starter.plan.label'),
      prompt: t('workbench.starter.plan.prompt'),
      kind: 'plan',
      cadence: 'once',
    },
  ];
}

// 行密度只做本地视图投影（内联样式；不改 workbench-v5.css）。
const COMPACT_ROW_STYLE = { padding: '2px 10px', minHeight: 0 };

const STATUS_DOT_TONE_MAP: Record<ReturnType<typeof statusTone>, 'success' | 'info' | 'warning' | 'danger' | 'neutral'> = {
  success: 'success',
  processing: 'info',
  warning: 'warning',
  error: 'danger',
  default: 'neutral',
};

const STARTER_ICON_MAP: Record<SessionRailStarter['kind'], ReactNode> = {
  sop_authoring: <FileTextOutlined aria-hidden />,
  plan: <BulbOutlined aria-hidden />,
  chat: <MessageOutlined aria-hidden />,
};

export function revealSessionRow(list: HTMLElement, row: HTMLElement) {
  const stickyEl = list.querySelector('.cxwb-rail-toolband');
  const stickyBottom = stickyEl ? stickyEl.getBoundingClientRect().bottom : 0;
  const edge = list.getBoundingClientRect();
  const top = Math.max(edge.top, stickyBottom) + 4;
  const bounds = row.getBoundingClientRect();
  if (!bounds.height || !edge.height) return;
  if (bounds.top < top) list.scrollTop += bounds.top - top;
  else if (bounds.bottom > edge.bottom - 4) list.scrollTop += bounds.bottom - edge.bottom + 4;
}

export function handleSessionRailKeyDown(
  event: ReactKeyboardEvent<HTMLDivElement>,
  list: HTMLElement | null,
  searchInput: HTMLInputElement | null | undefined,
  focusSearch: () => void,
) {
  const hasModifier = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
  if (!list || hasModifier || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) {
    return;
  }
  const target = event.target as HTMLElement;
  const atSearch = Boolean(searchInput && target === searchInput);
  if (!atSearch && !target.matches('button.cxwb-session')) return;
  if (event.key === 'Escape' && !atSearch) {
    event.stopPropagation();
    focusSearch();
    return;
  }
  const allowedKeys = atSearch
    ? ['ArrowDown', 'ArrowUp']
    : ['ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (!allowedKeys.includes(event.key)) return;
  const rows = Array.from(list.querySelectorAll<HTMLElement>('button.cxwb-session'));
  if (!rows.length) return;
  event.preventDefault();
  const idx = rows.indexOf(target);
  if (event.key === 'ArrowUp' && idx === 0) {
    focusSearch();
    return;
  }
  const lastIdx = rows.length - 1;
  const targetIndexByKey: Record<string, number> = {
    Home: 0,
    End: lastIdx,
    ArrowUp: atSearch ? lastIdx : idx - 1,
    ArrowDown: Math.min(idx + 1, lastIdx),
  };
  rows[targetIndexByKey[event.key]].focus({ preventScroll: true });
}

export interface SessionRowContext {
  activeId: string | null;
  density: SessionRowDensity;
  selectedFolderId: string | null;
  bookmarksBySessionId: Readonly<Record<string, SessionBookmarkView>>;
  activeTag: string | null;
  onRestore: (id: string) => void;
  t: TFunction;
  onTogglePin: (id: string) => void;
  onToggleArchive: (id: string, title?: string) => void;
  onRename: (id: string, title: string) => void;
  onToggleTagFilter: (tag: string) => void;
}

function SessionRailRow({
  view,
  activeId,
  density,
  selectedFolderId,
  bookmarksBySessionId,
  activeTag,
  onRestore,
  t,
  onTogglePin,
  onToggleArchive,
  onRename,
  onToggleTagFilter,
}: SessionRowContext & { view: SessionView<WorkbenchSessionListItem> }) {
  const { item, displayTitle, pinned, archived, customTitle } = view;
  const bookmark = bookmarksBySessionId[item.sessionId] ?? null;
  const effectivePinned = pinned || Boolean(bookmark?.pinned);
  const hasBookmark = Boolean(bookmark && !isSessionBookmarkEmpty(bookmark));
  const tone = statusTone(item.status);
  const active = item.sessionId === activeId;
  const awaiting = item.status === 'waiting_approval';
  const rowTime = item.updatedAt ?? item.createdAt;
  const borderStyle = bookmark?.color ? { boxShadow: `inset 2.5px 0 0 ${bookmark.color}` } : undefined;

  return (
    <div
      className="cxwb-session-item"
      data-bookmarked={hasBookmark ? 'true' : 'false'}
      data-active={active ? 'true' : 'false'}
      style={borderStyle}
      draggable
      onDragStart={(event) => {
        setSessionDragData(event.dataTransfer, {
          sessionId: item.sessionId,
          fromFolderId: selectedFolderId,
        });
      }}
    >
      <SessionHoverPreviewCard
        className="cxwb-session-preview-wrap"
        session={{
          sessionId: item.sessionId,
          title: displayTitle,
          status: item.status,
          statusLabel: sessionStatusLabel(t, item.status),
          updatedAt: rowTime,
          unread: awaiting,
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
                <WorkbenchStatusDot tone={STATUS_DOT_TONE_MAP[tone]} size="sm" />
                {kindLabel(t, sessionKindOf(item))}
              </span>
              <span className={awaiting ? 'cxwb-badge' : 'cxwb-session-status'}>
                {sessionStatusLabel(t, item.status)}
              </span>
              <span className="cxwb-session-time" title={formatDateTime(rowTime)}>
                {formatRelativeTime(rowTime, t)}
              </span>
            </span>
          </span>
        </button>
      </SessionHoverPreviewCard>
      <SessionRowMoreMenu
        sessionId={item.sessionId}
        displayTitle={displayTitle}
        pinned={effectivePinned}
        archived={archived}
        customTitle={customTitle}
        onTogglePin={() => onTogglePin(item.sessionId)}
        onToggleArchive={() => onToggleArchive(item.sessionId, displayTitle)}
        onRename={(title) => onRename(item.sessionId, title)}
      />
      {bookmark && bookmark.tags.length > 0 ? (
        <div className="cxwb-session-quickbar">
          <div className="cxwb-session-quickbar-tags" data-testid={`workbench-rail-tags-${item.sessionId}`}>
            {bookmark.tags.slice(0, 2).map((tag) => {
              const tagActive = activeTag === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  className="cxwb-session-tag-chip"
                  data-active={tagActive ? 'true' : 'false'}
                  aria-pressed={tagActive}
                  title={`#${tag}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleTagFilter(tag);
                  }}
                >
                  #{tag}
                </button>
              );
            })}
            {bookmark.tags.length > 2 ? (
              <span className="cxwb-session-tag-more">+{bookmark.tags.length - 2}</span>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function SessionRailGroup({
  label,
  items,
  testId,
  ...rowContext
}: SessionRowContext & {
  label: string;
  items: SessionView<WorkbenchSessionListItem>[];
  testId?: string;
}) {
  if (items.length === 0) return null;
  return (
    <div className="cxwb-session-group" data-testid={testId}>
      <div className="cxwb-group-label">
        <span>{label}</span>
        <span className="cxwb-rail-count">{items.length}</span>
      </div>
      {items.map((view) => (
        <SessionRailRow key={view.item.sessionId} view={view} {...rowContext} />
      ))}
    </div>
  );
}

export interface SessionRailStartersProps {
  t: TFunction;
  onStarter: (starter: { prompt: string; kind: SessionRailStarter['kind']; cadence: ComposerCadence }) => void;
}

export function SessionRailStarters({ t, onStarter }: SessionRailStartersProps) {
  const starters = getSessionRailStarters(t);
  return (
    <div className="cxwb-starters">
      <div className="cxwb-group-label">
        <span>{t('workbench.starter.title')}</span>
      </div>
      {starters.map((starter) => (
        <Tooltip key={starter.key} title={starter.prompt} placement="right">
          <Button
            type="text"
            block
            className="cxwb-starter"
            icon={STARTER_ICON_MAP[starter.kind]}
            data-testid={`workbench-starter-${starter.key}`}
            onClick={() =>
              onStarter({
                prompt: starter.prompt,
                kind: starter.kind,
                cadence: starter.cadence,
              })
            }
          >
            {starter.label}
          </Button>
        </Tooltip>
      ))}
    </div>
  );
}

export interface SessionRailEmptyStateProps {
  loading: boolean;
  filterActive: boolean;
  t: TFunction;
  onNew: () => void;
}

export function SessionRailEmptyState({
  loading,
  filterActive,
  t,
  onNew,
}: SessionRailEmptyStateProps) {
  if (loading) {
    return (
      <div className="cxwb-rail-empty">
        <span className="cxwb-rail-empty-title" role="status">
          {t('workbench.session.loading')}
        </span>
      </div>
    );
  }
  if (filterActive) {
    return (
      <div className="cxwb-rail-empty">
        <span className="cxwb-rail-empty-icon" aria-hidden="true">
          <InboxOutlined />
        </span>
        <span className="cxwb-rail-empty-title" role="status">
          {t('console.wb.searchEmpty')}
        </span>
        <span className="cxwb-rail-empty-desc">{t('console.wb.searchEmptyDesc')}</span>
      </div>
    );
  }
  return (
    <div className="cxwb-rail-empty">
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
    </div>
  );
}

export interface SessionRailHeaderProps {
  pageTitle?: string;
  count: number | string;
  sessionCount?: number | string;
  activeCount?: number | string;
  showTopNewButton: boolean;
  onNew: () => void;
  t: TFunction;
}

export function SessionRailHeader({
  pageTitle,
  count,
  sessionCount,
  activeCount,
  showTopNewButton,
  onNew,
  t,
}: SessionRailHeaderProps) {
  return (
    <div className="cxwb-rail-head">
      <div className="cxwb-rail-title-row">
        <div className="cxwb-rail-heading-group">
          {pageTitle ? (
            <h1 className="cxwb-rail-page-title">{pageTitle}</h1>
          ) : (
            <span className="cxwb-rail-title">{t('console.wb.sessions')}</span>
          )}
          <span className="cxwb-rail-count" data-testid="workbench-rail-count">
            {count}
          </span>
          {sessionCount !== undefined ? (
            <span className="cxwb-meta cxwb-sr-only" data-testid="workbench-shell-meta">
              {t('console.wb.sessionCount', { count: sessionCount })}
              <span aria-hidden="true"> · </span>
              {t('console.wb.activeCount', { count: activeCount ?? 0 })}
            </span>
          ) : null}
        </div>
        {showTopNewButton ? (
          <Button
            type="text"
            size="small"
            className="cxwb-rail-new-btn"
            icon={<PlusOutlined aria-hidden />}
            title={t('workbench.session.new')}
            aria-label={t('workbench.session.new')}
            data-testid={pageTitle ? 'workbench-start-task' : 'workbench-new-session'}
            onClick={onNew}
          >
            <span>{t('workbench.session.new')}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export interface SessionRailListContentProps {
  error: string | null;
  pageFailed: boolean;
  isEmpty: boolean;
  loadingEmpty: boolean;
  filterActive: boolean;
  archivedOnly: boolean;
  loadingFiltered: boolean;
  showStarters: boolean;
  pinnedGroupLabel: string;
  pinnedItems: SessionView<WorkbenchSessionListItem>[];
  activeItems: SessionView<WorkbenchSessionListItem>[];
  recentItems: SessionView<WorkbenchSessionListItem>[];
  archivedItems: SessionView<WorkbenchSessionListItem>[];
  showArchived: boolean;
  hasMore: boolean;
  loadedCount: number;
  total: number;
  loadingMore: boolean;
  onReload: () => void;
  onNew: () => void;
  onStarter: SessionRailStartersProps['onStarter'];
  onLoadMore?: () => void;
  rowContext: SessionRowContext;
  t: TFunction;
}

export function SessionRailListContent({
  error,
  pageFailed,
  isEmpty,
  loadingEmpty,
  filterActive,
  archivedOnly,
  loadingFiltered,
  showStarters,
  pinnedGroupLabel,
  pinnedItems,
  activeItems,
  recentItems,
  archivedItems,
  showArchived,
  hasMore,
  loadedCount,
  total,
  loadingMore,
  onReload,
  onNew,
  onStarter,
  onLoadMore,
  rowContext,
  t,
}: SessionRailListContentProps) {
  if (error && !pageFailed) {
    return (
      <div className="cxwb-rail-error">
        <span>{error}</span>
        <Button size="small" data-testid="workbench-rail-retry" onClick={onReload}>
          {t('workbench.session.reload')}
        </Button>
      </div>
    );
  }
  if (isEmpty) {
    return (
      <SessionRailEmptyState
        loading={loadingEmpty}
        filterActive={filterActive}
        t={t}
        onNew={onNew}
      />
    );
  }
  return (
    <>
      {archivedOnly && !error ? (
        <div className="cxwb-rail-archived-only" role="status">
          <InboxOutlined aria-hidden />
          {loadingFiltered ? t('workbench.session.loading') : t('workbenchPrefs.session.archivedGroup')}
        </div>
      ) : null}
      {showStarters ? <SessionRailStarters t={t} onStarter={onStarter} /> : null}

      <SessionRailGroup
        label={pinnedGroupLabel}
        items={pinnedItems}
        testId="workbench-rail-group-pinned"
        {...rowContext}
      />
      <SessionRailGroup label={t('workbench.session.groupActive')} items={activeItems} {...rowContext} />
      <SessionRailGroup label={t('workbench.session.recent')} items={recentItems} {...rowContext} />
      <SessionArchivedGroup show={showArchived && archivedItems.length > 0}>
        <SessionRailGroup label={t('workbenchPrefs.session.archivedGroup')} items={archivedItems} {...rowContext} />
      </SessionArchivedGroup>

      <SessionRailLoadMore
        hasMore={hasMore}
        error={error}
        loadedCount={loadedCount}
        total={total}
        loadingMore={loadingMore}
        onLoadMore={onLoadMore}
      />
    </>
  );
}
