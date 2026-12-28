// ALLOW: Wave 44–58 功能与测试集中本文件（CrossSessionSearchModal@L247 函数体 674 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 57 工作台「跨会话消息全文检索」弹窗（对接 `GET /api/agent/session-query/search`）。
 *
 * 能力边界：
 * - 关键词防抖检索，内置 `AbortController` + `useRaceGuard` 双重防乱序守卫；
 * - 角色筛选芯片（全部 / 用户 / 助手 / 工具）、工具名过滤、起止日期范围过滤（含倒置前置校验）；
 * - 键集游标分页「加载更多」（保留首页 `total`，按 `sessionId:seq` 去重追加）；
 * - XSS-safe 纯 React `<mark>` 关键词高亮（零 `dangerouslySetInnerHTML`）；
 * - 点击任意命中卡片调用 `onJumpToSessionStep(sessionId, stepSeq)` 并关闭弹窗。
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { Alert, Button, Input, Modal, Spin, type InputRef } from 'antd';
import {
  AppstoreOutlined,
  ArrowRightOutlined,
  CalendarOutlined,
  ClearOutlined,
  ClockCircleOutlined,
  ReloadOutlined,
  RobotOutlined,
  SearchOutlined,
  SettingOutlined,
  ToolOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import { searchSessionMessages } from '../../api/sessionQuery';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import {
  SESSION_QUERY_DEFAULT_LIMIT,
  SESSION_QUERY_FILTER_ROLES,
  SESSION_QUERY_MAX_LIMIT,
  SESSION_QUERY_MAX_QUERY_CHARS,
  SESSION_QUERY_MAX_TOOL_NAME_CHARS,
  dateInputToIsoBound,
  isDateRangeInverted,
  shortSessionId,
  splitHighlightedSnippet,
  type CrossSessionSearchModalProps,
  type SessionQueryItem,
  type SessionQueryRoleFilter,
} from './sessionQueryTypes';
import './cross-session-search.css';

export type { CrossSessionSearchModalProps };

const DEFAULT_DEBOUNCE_MS = 240;

interface SearchModalCopy {
  title: string;
  subtitle: string;
  queryPlaceholder: string;
  queryAriaLabel: string;
  searchNowBtn: string;
  roleGroupAria: string;
  roleLabels: Record<SessionQueryRoleFilter, string>;
  systemRoleLabel: string;
  toolLabel: string;
  toolPlaceholder: string;
  fromLabel: string;
  toLabel: string;
  clearFiltersBtn: string;
  dateInvertedWarning: string;
  summaryCounts: (shown: string, total: string | null) => string;
  idleTitle: string;
  idleDesc: string;
  loadingLabel: string;
  emptyTitle: string;
  emptyDesc: string;
  emptyFilteredDesc: string;
  searchErrorFallback: string;
  loadMoreErrorFallback: string;
  retryBtn: string;
  loadMoreBtn: string;
  loadMoreWithRemaining: (remaining: string) => string;
  loadingMoreBtn: string;
  currentSessionTag: string;
  stepBadge: (seq: number) => string;
  jumpHint: string;
  hitAriaLabel: (sessionLabel: string, seq: number, role: string) => string;
}

const ZH_COPY: SearchModalCopy = {
  title: '跨会话消息全文检索',
  subtitle: '检索本人可访问的全部会话消息，点击命中项直达对应步骤',
  queryPlaceholder: '输入关键词检索历史会话消息（按 Enter 立即检索）',
  queryAriaLabel: '跨会话检索关键词',
  searchNowBtn: '检索',
  roleGroupAria: '按消息角色筛选',
  roleLabels: {
    all: '全部角色',
    user: '用户',
    assistant: '助手',
    tool: '工具',
  },
  systemRoleLabel: '系统',
  toolLabel: '工具名过滤',
  toolPlaceholder: '精确匹配工具名，如 run_shell',
  fromLabel: '起始日期',
  toLabel: '截止日期',
  clearFiltersBtn: '重置筛选',
  dateInvertedWarning: '起始日期不能晚于截止日期，请调整后再检索。',
  summaryCounts: (shown, total) =>
    total !== null ? `已加载 ${shown} 条，共命中 ${total} 条` : `已加载 ${shown} 条命中`,
  idleTitle: '输入关键词开始跨会话检索',
  idleDesc: '支持按角色（用户 / 助手 / 工具）、工具名与时间区间组合过滤；所有片段以纯文本安全高亮展示。',
  loadingLabel: '正在检索会话消息…',
  emptyTitle: '未找到匹配的消息片段',
  emptyDesc: '换一个关键词，或缩短查询词再试一次。',
  emptyFilteredDesc: '当前筛选条件下暂无命中，可尝试清空角色、工具或日期过滤。',
  searchErrorFallback: '跨会话检索失败，请稍后重试',
  loadMoreErrorFallback: '加载更多检索结果失败',
  retryBtn: '重试',
  loadMoreBtn: '加载更多',
  loadMoreWithRemaining: (remaining) => `加载更多（剩余约 ${remaining} 条）`,
  loadingMoreBtn: '正在加载更多…',
  currentSessionTag: '当前会话',
  stepBadge: (seq) => `步骤 #${seq}`,
  jumpHint: '定位到此步骤',
  hitAriaLabel: (sessionLabel, seq, role) => `跳转到会话 ${sessionLabel} 第 ${seq} 步（${role}）`,
};

const EN_COPY: SearchModalCopy = {
  title: 'Cross-Session Message Search',
  subtitle: 'Search across all accessible sessions and jump directly to the matched step',
  queryPlaceholder: 'Search messages across sessions (press Enter to search immediately)',
  queryAriaLabel: 'Cross-session search query',
  searchNowBtn: 'Search',
  roleGroupAria: 'Filter by message role',
  roleLabels: {
    all: 'All roles',
    user: 'User',
    assistant: 'Assistant',
    tool: 'Tool',
  },
  systemRoleLabel: 'System',
  toolLabel: 'Tool name',
  toolPlaceholder: 'Exact tool name, e.g. run_shell',
  fromLabel: 'From date',
  toLabel: 'To date',
  clearFiltersBtn: 'Reset filters',
  dateInvertedWarning: 'Start date cannot be later than end date. Please adjust the range.',
  summaryCounts: (shown, total) =>
    total !== null ? `Showing ${shown} of ${total} matches` : `Showing ${shown} matches`,
  idleTitle: 'Enter keywords to search across sessions',
  idleDesc: 'Combine full-text query with role chips, tool name, and date range filters.',
  loadingLabel: 'Searching session messages...',
  emptyTitle: 'No matching messages found',
  emptyDesc: 'Try a different keyword or a shorter query.',
  emptyFilteredDesc: 'No matches under the current filters. Try clearing role, tool, or date filters.',
  searchErrorFallback: 'Cross-session search failed. Please try again.',
  loadMoreErrorFallback: 'Failed to load more search results.',
  retryBtn: 'Retry',
  loadMoreBtn: 'Load More',
  loadMoreWithRemaining: (remaining) => `Load More (${remaining} remaining)`,
  loadingMoreBtn: 'Loading more...',
  currentSessionTag: 'Current session',
  stepBadge: (seq) => `Step #${seq}`,
  jumpHint: 'Jump to step',
  hitAriaLabel: (sessionLabel, seq, role) => `Jump to session ${sessionLabel} step ${seq} (${role})`,
};

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const rec = err as { name?: unknown; code?: unknown };
  return (
    rec.name === 'AbortError' ||
    rec.name === 'CanceledError' ||
    rec.code === 'ERR_CANCELED'
  );
}

function roleIcon(role: string) {
  switch (role) {
    case 'user':
      return <UserOutlined aria-hidden="true" />;
    case 'assistant':
      return <RobotOutlined aria-hidden="true" />;
    case 'tool':
      return <ToolOutlined aria-hidden="true" />;
    case 'system':
      return <SettingOutlined aria-hidden="true" />;
    default:
      return <AppstoreOutlined aria-hidden="true" />;
  }
}

function roleBadgeClass(role: string): string {
  switch (role) {
    case 'user':
      return 'acf-css-role-pill acf-css-role-pill--user';
    case 'assistant':
      return 'acf-css-role-pill acf-css-role-pill--assistant';
    case 'tool':
      return 'acf-css-role-pill acf-css-role-pill--tool';
    default:
      return 'acf-css-role-pill acf-css-role-pill--system';
  }
}

function roleDisplayLabel(role: string, copy: SearchModalCopy): string {
  if (role === 'user') return copy.roleLabels.user;
  if (role === 'assistant') return copy.roleLabels.assistant;
  if (role === 'tool') return copy.roleLabels.tool;
  if (role === 'system') return copy.systemRoleLabel;
  return role;
}

function mergeUniqueHits(
  existing: readonly SessionQueryItem[],
  incoming: readonly SessionQueryItem[],
): SessionQueryItem[] {
  const seen = new Set(existing.map((item) => `${item.sessionId}:${item.seq}`));
  const merged = [...existing];
  for (const item of incoming) {
    const key = `${item.sessionId}:${item.seq}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

export function CrossSessionSearchModal({
  open,
  onClose,
  onJumpToSessionStep,
  initialQuery = '',
  activeSessionId = null,
  sessionTitlesById,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  pageSize = SESSION_QUERY_DEFAULT_LIMIT,
}: CrossSessionSearchModalProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const toolInputId = useId();
  const fromInputId = useId();
  const toInputId = useId();

  const [query, setQuery] = useState(initialQuery);
  const [role, setRole] = useState<SessionQueryRoleFilter>('all');
  const [tool, setTool] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [items, setItems] = useState<SessionQueryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [committedQuery, setCommittedQuery] = useState('');
  const [hasSearched, setHasSearched] = useState(false);

  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const queryInputRef = useRef<InputRef | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const prevOpenRef = useRef(false);
  const raceGuard = useRaceGuard();

  const effectiveLimit = useMemo(() => {
    if (!Number.isFinite(pageSize) || pageSize <= 0) {
      return SESSION_QUERY_DEFAULT_LIMIT;
    }
    return Math.min(Math.floor(pageSize), SESSION_QUERY_MAX_LIMIT);
  }, [pageSize]);

  const effectiveDebounceMs = Math.max(0, Math.floor(debounceMs));
  const dateRangeInverted = useMemo(
    () => isDateRangeInverted(fromDate, toDate),
    [fromDate, toDate],
  );
  const hasActiveFilters =
    role !== 'all' || tool.trim().length > 0 || fromDate.length > 0 || toDate.length > 0;

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const cancelInFlight = useCallback(() => {
    clearDebounce();
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, [clearDebounce]);

  const resetResults = useCallback(() => {
    setItems([]);
    setNextCursor(null);
    setTotal(null);
    setCommittedQuery('');
    setHasSearched(false);
    setLoading(false);
    setLoadingMore(false);
    setError(null);
    setLoadMoreError(null);
  }, []);

  const runSearch = useCallback(
    async (options: {
      rawQuery: string;
      roleFilter: SessionQueryRoleFilter;
      toolFilter: string;
      fromVal: string;
      toVal: string;
      cursor: string | null;
      append: boolean;
    }) => {
      const trimmedQ = options.rawQuery.trim().slice(0, SESSION_QUERY_MAX_QUERY_CHARS);
      if (!trimmedQ) {
        cancelInFlight();
        raceGuard.next();
        resetResults();
        return;
      }
      if (isDateRangeInverted(options.fromVal, options.toVal)) {
        cancelInFlight();
        raceGuard.next();
        setLoading(false);
        setLoadingMore(false);
        return;
      }

      cancelInFlight();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const seq = raceGuard.next();

      if (options.append) {
        setLoadingMore(true);
        setLoadMoreError(null);
      } else {
        setLoading(true);
        setLoadingMore(false);
        setError(null);
        setLoadMoreError(null);
      }

      try {
        const res = await searchSessionMessages(
          {
            q: trimmedQ,
            role: options.roleFilter,
            tool: options.toolFilter.trim() || undefined,
            from: dateInputToIsoBound(options.fromVal, 'start'),
            to: dateInputToIsoBound(options.toVal, 'end'),
            cursor: options.cursor,
            limit: effectiveLimit,
          },
          {
            signal: controller.signal,
            skipGlobalToast: true,
          },
        );
        if (!raceGuard.isLatest(seq)) return;

        if (options.append) {
          setItems((prev) => mergeUniqueHits(prev, res.items));
          setNextCursor(res.nextCursor);
          if (typeof res.total === 'number') {
            setTotal(res.total);
          }
          setLoadingMore(false);
        } else {
          setItems(res.items);
          setNextCursor(res.nextCursor);
          setTotal(typeof res.total === 'number' ? res.total : res.items.length);
          setCommittedQuery(trimmedQ);
          setHasSearched(true);
          setLoading(false);
        }
      } catch (err: unknown) {
        if (isAbortLikeError(err)) return;
        if (!raceGuard.isLatest(seq)) return;

        if (options.append) {
          setLoadMoreError(getErrMsg(err, copy.loadMoreErrorFallback));
          setLoadingMore(false);
        } else {
          setError(getErrMsg(err, copy.searchErrorFallback));
          setHasSearched(true);
          setLoading(false);
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [
      cancelInFlight,
      copy.loadMoreErrorFallback,
      copy.searchErrorFallback,
      effectiveLimit,
      raceGuard,
      resetResults,
    ],
  );

  // Sync open/close transitions: focus search box on open, abort in-flight on close.
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open && !wasOpen) {
      if (initialQuery.trim()) {
        setQuery(initialQuery);
      }
      const raf = requestAnimationFrame(() => {
        queryInputRef.current?.focus();
      });
      return () => cancelAnimationFrame(raf);
    }

    if (!open && wasOpen) {
      cancelInFlight();
      raceGuard.next();
      setLoading(false);
      setLoadingMore(false);
    }
    return undefined;
  }, [open, initialQuery, cancelInFlight, raceGuard]);

  // Cleanup on unmount.
  useEffect(
    () => () => {
      cancelInFlight();
      raceGuard.next();
    },
    [cancelInFlight, raceGuard],
  );

  // Debounced auto-search whenever query or filters change while open.
  useEffect(() => {
    if (!open) return undefined;

    clearDebounce();
    const trimmed = query.trim();
    if (!trimmed) {
      cancelInFlight();
      raceGuard.next();
      resetResults();
      return undefined;
    }

    if (dateRangeInverted) {
      cancelInFlight();
      raceGuard.next();
      setLoading(false);
      setLoadingMore(false);
      return undefined;
    }

    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void runSearch({
        rawQuery: query,
        roleFilter: role,
        toolFilter: tool,
        fromVal: fromDate,
        toVal: toDate,
        cursor: null,
        append: false,
      });
    }, effectiveDebounceMs);

    return clearDebounce;
  }, [
    open,
    query,
    role,
    tool,
    fromDate,
    toDate,
    dateRangeInverted,
    effectiveDebounceMs,
    clearDebounce,
    cancelInFlight,
    raceGuard,
    resetResults,
    runSearch,
  ]);

  const handleImmediateSearch = useCallback(() => {
    clearDebounce();
    void runSearch({
      rawQuery: query,
      roleFilter: role,
      toolFilter: tool,
      fromVal: fromDate,
      toVal: toDate,
      cursor: null,
      append: false,
    });
  }, [clearDebounce, runSearch, query, role, tool, fromDate, toDate]);

  const handleInputKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        handleImmediateSearch();
      }
    },
    [handleImmediateSearch],
  );

  const handleResetFilters = useCallback(() => {
    setRole('all');
    setTool('');
    setFromDate('');
    setToDate('');
  }, []);

  const handleLoadMore = useCallback(() => {
    if (!nextCursor || loading || loadingMore) return;
    void runSearch({
      rawQuery: committedQuery || query,
      roleFilter: role,
      toolFilter: tool,
      fromVal: fromDate,
      toVal: toDate,
      cursor: nextCursor,
      append: true,
    });
  }, [
    nextCursor,
    loading,
    loadingMore,
    runSearch,
    committedQuery,
    query,
    role,
    tool,
    fromDate,
    toDate,
  ]);

  const handleSelectHit = useCallback(
    (hit: SessionQueryItem) => {
      onJumpToSessionStep(hit.sessionId, hit.seq);
      onClose();
    },
    [onJumpToSessionStep, onClose],
  );

  const remainingCount =
    total !== null && total > items.length ? total - items.length : null;
  const trimmedQuery = query.trim();

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={760}
      centered
      className="acf-css-modal"
      title={
        <div className="acf-css-title-wrap">
          <span className="acf-css-title-row">
            <SearchOutlined aria-hidden="true" />
            <span>{copy.title}</span>
          </span>
          <span className="acf-css-subtitle">{copy.subtitle}</span>
        </div>
      }
    >
      <div
        className="acf-css-modal-body"
        data-testid="cross-session-search-modal"
      >
        <div className="acf-css-query-row" role="search">
          <Input
            ref={queryInputRef}
            size="large"
            allowClear
            prefix={<SearchOutlined aria-hidden="true" />}
            value={query}
            maxLength={SESSION_QUERY_MAX_QUERY_CHARS}
            placeholder={copy.queryPlaceholder}
            aria-label={copy.queryAriaLabel}
            data-testid="cross-session-search-input"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
          />
          <Button
            type="primary"
            size="large"
            icon={<SearchOutlined aria-hidden="true" />}
            loading={loading}
            disabled={!trimmedQuery || dateRangeInverted}
            data-testid="cross-session-search-submit"
            onClick={handleImmediateSearch}
          >
            {copy.searchNowBtn}
          </Button>
        </div>

        <div className="acf-css-controls-panel">
          <div className="acf-css-filter-row">
            <div
              className="acf-css-role-chips"
              role="radiogroup"
              aria-label={copy.roleGroupAria}
              data-testid="cross-session-search-role-chips"
            >
              {SESSION_QUERY_FILTER_ROLES.map((chipRole) => {
                const selected = role === chipRole;
                return (
                  <button
                    key={chipRole}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className="acf-css-role-chip"
                    data-testid={`cross-session-role-chip-${chipRole}`}
                    onClick={() => setRole(chipRole)}
                  >
                    {roleIcon(chipRole)}
                    <span>{copy.roleLabels[chipRole]}</span>
                  </button>
                );
              })}
            </div>

            {hasActiveFilters ? (
              <Button
                size="small"
                type="link"
                icon={<ClearOutlined aria-hidden="true" />}
                data-testid="cross-session-search-reset-filters"
                onClick={handleResetFilters}
              >
                {copy.clearFiltersBtn}
              </Button>
            ) : null}
          </div>

          <div className="acf-css-secondary-filters">
            <div className="acf-css-field">
              <label htmlFor={toolInputId} className="acf-css-field-label">
                {copy.toolLabel}
              </label>
              <Input
                id={toolInputId}
                size="small"
                allowClear
                prefix={<ToolOutlined aria-hidden="true" />}
                value={tool}
                maxLength={SESSION_QUERY_MAX_TOOL_NAME_CHARS}
                placeholder={copy.toolPlaceholder}
                data-testid="cross-session-search-tool-input"
                onChange={(e) => setTool(e.target.value)}
                onKeyDown={handleInputKeyDown}
              />
            </div>

            <div className="acf-css-field">
              <label htmlFor={fromInputId} className="acf-css-field-label">
                <CalendarOutlined aria-hidden="true" /> {copy.fromLabel}
              </label>
              <input
                id={fromInputId}
                type="date"
                className="acf-css-date-input"
                value={fromDate}
                data-testid="cross-session-search-from-input"
                onChange={(e) => setFromDate(e.target.value)}
              />
            </div>

            <div className="acf-css-field">
              <label htmlFor={toInputId} className="acf-css-field-label">
                <CalendarOutlined aria-hidden="true" /> {copy.toLabel}
              </label>
              <input
                id={toInputId}
                type="date"
                className="acf-css-date-input"
                value={toDate}
                data-testid="cross-session-search-to-input"
                onChange={(e) => setToDate(e.target.value)}
              />
            </div>
          </div>
        </div>

        {dateRangeInverted ? (
          <Alert
            type="warning"
            showIcon
            title={copy.dateInvertedWarning}
            data-testid="cross-session-search-date-error"
          />
        ) : null}

        {error ? (
          <Alert
            type="error"
            showIcon
            title={error}
            data-testid="cross-session-search-error"
            action={
              <Button
                size="small"
                icon={<ReloadOutlined aria-hidden="true" />}
                data-testid="cross-session-search-retry"
                onClick={handleImmediateSearch}
              >
                {copy.retryBtn}
              </Button>
            }
          />
        ) : null}

        {hasSearched && !loading && !error && !dateRangeInverted ? (
          <div
            className="acf-css-summary-bar"
            role="status"
            aria-live="polite"
            data-testid="cross-session-search-summary"
          >
            <span>
              {copy.summaryCounts(
                groupDigits(items.length),
                total !== null ? groupDigits(total) : null,
              )}
            </span>
          </div>
        ) : null}

        {!trimmedQuery ? (
          <div
            className="acf-css-state-box"
            data-testid="cross-session-search-idle"
          >
            <SearchOutlined style={{ fontSize: 22 }} aria-hidden="true" />
            <div className="acf-css-state-title">{copy.idleTitle}</div>
            <div className="acf-css-state-desc">{copy.idleDesc}</div>
          </div>
        ) : loading ? (
          <div
            className="acf-css-state-box"
            role="status"
            aria-live="polite"
            data-testid="cross-session-search-loading"
          >
            <Spin />
            <div className="acf-css-state-desc">{copy.loadingLabel}</div>
          </div>
        ) : !error && !dateRangeInverted && hasSearched && items.length === 0 ? (
          <div
            className="acf-css-state-box"
            role="status"
            data-testid="cross-session-search-empty"
          >
            <div className="acf-css-state-title">{copy.emptyTitle}</div>
            <div className="acf-css-state-desc">
              {hasActiveFilters ? copy.emptyFilteredDesc : copy.emptyDesc}
            </div>
            {hasActiveFilters ? (
              <Button
                size="small"
                onClick={handleResetFilters}
                data-testid="cross-session-search-empty-reset"
              >
                {copy.clearFiltersBtn}
              </Button>
            ) : null}
          </div>
        ) : items.length > 0 ? (
          <div
            className="acf-css-results-viewport"
            data-testid="cross-session-search-results"
          >
            {items.map((item) => {
              const segments = splitHighlightedSnippet(
                item.snippet,
                committedQuery || trimmedQuery,
              );
              const isCurrentSession =
                Boolean(activeSessionId) && item.sessionId === activeSessionId;
              const sessionTitle = sessionTitlesById?.[item.sessionId]?.trim() || '';
              const shortId = shortSessionId(item.sessionId);
              const roleLabel = roleDisplayLabel(item.role, copy);
              const exactTime = formatDateTime(item.createdAt);
              const relTime = formatRelativeTime(item.createdAt);

              return (
                <button
                  key={`${item.sessionId}:${item.seq}`}
                  type="button"
                  className={`acf-css-hit-card${isCurrentSession ? ' acf-css-hit-card--current' : ''}`}
                  data-testid="cross-session-search-hit"
                  data-session-id={item.sessionId}
                  data-step-seq={item.seq}
                  aria-label={copy.hitAriaLabel(sessionTitle || shortId, item.seq, roleLabel)}
                  onClick={() => handleSelectHit(item)}
                >
                  <div className="acf-css-hit-head">
                    <div className="acf-css-hit-badges">
                      <span className={roleBadgeClass(item.role)}>
                        {roleIcon(item.role)}
                        <span>{roleLabel}</span>
                      </span>
                      <span className="acf-css-meta-pill acf-css-mono">
                        {copy.stepBadge(item.seq)}
                      </span>
                      {item.toolName ? (
                        <span className="acf-css-meta-pill acf-css-mono">
                          <ToolOutlined aria-hidden="true" />
                          <span>{item.toolName}</span>
                        </span>
                      ) : null}
                      {sessionTitle ? (
                        <span className="acf-css-session-label" title={sessionTitle}>
                          {sessionTitle}
                        </span>
                      ) : null}
                      <span
                        className="acf-css-meta-pill acf-css-mono"
                        title={item.sessionId}
                      >
                        {shortId}
                      </span>
                      {isCurrentSession ? (
                        <span className="acf-css-meta-pill acf-css-meta-pill--accent">
                          {copy.currentSessionTag}
                        </span>
                      ) : null}
                    </div>
                    <span className="acf-css-hit-time" title={exactTime}>
                      <ClockCircleOutlined aria-hidden="true" /> {relTime}
                    </span>
                  </div>

                  <p className="acf-css-hit-snippet" data-testid="cross-session-search-snippet">
                    {segments.map((segment, index) =>
                      segment.highlighted ? (
                        <mark key={index} className="acf-css-mark">
                          {segment.text}
                        </mark>
                      ) : (
                        <span key={index}>{segment.text}</span>
                      ),
                    )}
                  </p>

                  <div className="acf-css-hit-footer">
                    <span>{exactTime}</span>
                    <span className="acf-css-jump-hint">
                      <span>{copy.jumpHint}</span>
                      <ArrowRightOutlined aria-hidden="true" />
                    </span>
                  </div>
                </button>
              );
            })}

            {loadMoreError ? (
              <Alert
                type="error"
                showIcon
                title={loadMoreError}
                data-testid="cross-session-search-load-more-error"
                action={
                  <Button size="small" onClick={handleLoadMore}>
                    {copy.retryBtn}
                  </Button>
                }
              />
            ) : null}

            {nextCursor ? (
              <div className="acf-css-load-more-row">
                <Button
                  loading={loadingMore}
                  disabled={loading}
                  data-testid="cross-session-search-load-more"
                  onClick={handleLoadMore}
                >
                  {loadingMore
                    ? copy.loadingMoreBtn
                    : remainingCount !== null
                      ? copy.loadMoreWithRemaining(groupDigits(remainingCount))
                      : copy.loadMoreBtn}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

export default CrossSessionSearchModal;
