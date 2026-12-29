/**
 * 数字员工模块状态与数据流（ADR-054）：登录态、左栏三页签数据、
 * 选中员工的会话/任务板与全部动作。面板常驻挂载：非 active 不发请求；
 * 切回本模块时复查登录态（console 登录后回来即生效）。
 * 视图拆分见 EmployeeModule（组装）/ EmployeeList / EmployeeCenter / EmployeeDrawer。
 * ALLOW: 员工模块单一数据流 hook：登录态、左栏三页签、会话分页与动作编排同源，拆分属独立重构任务。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from './api';
import type {
  AccessRequestView,
  DirectoryEmployeeView,
  EmployeeSessionItemView,
  EmployeeView,
  TaskBoardItemView,
} from './model';
import { initialLoad, type LeftTab, type LoadState } from './shared';
import { pushPromptHistoryEntry } from './promptHistory';
import { mergeSessionPages, sessionPageSummary, SESSION_PAGE_SIZE } from './session-paging';
import { prepareSessionSearchInput, type EmployeeSessionSearchHitView } from './employee-session-search-view';
import {
  archivedSessionIdsOf,
  archivedThreadIdsOf,
  SESSION_ARCHIVE_PAGE_SIZE,
  type EmployeeSessionArchiveView,
} from './employee-session-archive-view';
import { tSessionSearch } from './employee-session-search-texts';
import { tSessionArchive } from './employee-session-archive-texts';
import { rememberEmployeeAttentionSessions } from '../components/shell/employee-attention';
import { tEmployee } from './texts';
import {
  applySessionTitleToItems,
  validateSessionTitleDraft,
} from './session-title';
import { tSessionTitle } from './session-title-texts';
import { mergeUnreadMap } from './employee-read-cursor';

export type AuthState = 'unknown' | 'authed' | 'unauthed';

export function useEmployeeDesk(active: boolean) {
  const [auth, setAuth] = useState<AuthState>('unknown');
  const [authError, setAuthError] = useState<string | null>(null);
  const [leftTab, setLeftTab] = useState<LeftTab>('mine');
  const [mine, setMine] = useState<LoadState<EmployeeView[]>>(initialLoad);
  const [directory, setDirectory] = useState<LoadState<DirectoryEmployeeView[]>>(initialLoad);
  const [requests, setRequests] = useState<LoadState<AccessRequestView[]>>(initialLoad);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<LoadState<EmployeeSessionItemView[]>>(initialLoad);
  // C9：会话历史分页游标与摘要。`sessions` 只存「已加载项」，下列状态与它同源更新。
  const [sessionsTotal, setSessionsTotal] = useState(0);
  const [sessionsHasMore, setSessionsHasMore] = useState(false);
  const [sessionsLoadingMore, setSessionsLoadingMore] = useState(false);
  const [sessionsLoadMoreError, setSessionsLoadMoreError] = useState<string | null>(null);
  /** R81-V1（D-8）：会话 id → 未读数（缺项 = 未知，不显示徽标）。 */
  const [unreadBySession, setUnreadBySession] = useState<Record<string, number>>({});
  const unreadSeqRef = useRef(0);
  const [taskBoard, setTaskBoard] = useState<LoadState<TaskBoardItemView[]>>(initialLoad);
  const [openSessionId, setOpenSessionId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [applyFor, setApplyFor] = useState<string | null>(null);
  const [applyReason, setApplyReason] = useState('');

  // ── C1 会话全文检索（跨员工）状态 ─────────────────────────────────────────
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchRole, setSearchRole] = useState('');
  const [searchItems, setSearchItems] = useState<EmployeeSessionSearchHitView[]>([]);
  const [searchNextCursor, setSearchNextCursor] = useState<string | null>(null);
  const [searchTotal, setSearchTotal] = useState<number | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchSearched, setSearchSearched] = useState(false);
  const [searchResolving, setSearchResolving] = useState(false);
  const [searchResolveError, setSearchResolveError] = useState<string | null>(null);
  /** 命中定位后的目标步骤：传给 SessionPane 滚动 + 短暂高亮。 */
  const [focusSeq, setFocusSeq] = useState<number | null>(null);

  // ── C2 会话归档状态（归档视图 + 单条取消归档） ────────────────────────────
  const [archivesOpen, setArchivesOpen] = useState(false);
  const [archives, setArchives] = useState<LoadState<EmployeeSessionArchiveView[]>>(initialLoad);
  const [archivesTotal, setArchivesTotal] = useState(0);
  const [archivesHasMore, setArchivesHasMore] = useState(false);
  const [archivesLoadingMore, setArchivesLoadingMore] = useState(false);
  const [archivesLoadMoreError, setArchivesLoadMoreError] = useState<string | null>(null);
  const [archivedThreadIds, setArchivedThreadIds] = useState<string[]>([]);
  const [archivedSessionIds, setArchivedSessionIds] = useState<string[]>([]);
  const [archivingThreadId, setArchivingThreadId] = useState<string | null>(null);
  const [unarchivingArchiveId, setUnarchivingArchiveId] = useState<string | null>(null);
  /** C3：正在改名的会话（UI 据此禁用「保存/取消」并显示提交中）。 */
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  /** C3：正在重新生成标题的会话（UI 据此禁用「重新生成」）。 */
  const [regeneratingSessionId, setRegeneratingSessionId] = useState<string | null>(null);

  const aliveRef = useRef(true);
  // 会话分页：seq 防先发后到（切员工/刷新即递增），items/page/hasMore 用 ref 镜像
  // 以便「加载更多」在闭包里读到最新值（state 会在两次渲染间落后）。
  const sessionsSeqRef = useRef(0);
  const sessionsPageRef = useRef(0);
  const sessionsHasMoreRef = useRef(false);
  const sessionsItemsRef = useRef<EmployeeSessionItemView[]>([]);
  const sessionsLoadingMoreRef = useRef(false);
  const sessionsEmployeeRef = useRef<string | null>(null);
  // C1 检索：seq 防先发后到（新检索作废旧响应）；并发/解析标记用 ref 镜像。
  const searchSeqRef = useRef(0);
  const searchLoadingMoreRef = useRef(false);
  const searchResolvingRef = useRef(false);
  const resolvedEmployeeIdsRef = useRef<Map<string, string>>(new Map());
  // C2 归档：seq + 员工游标 + 分页 + 归档中互斥。
  const archivesSeqRef = useRef(0);
  const archivesEmployeeRef = useRef<string | null>(null);
  const archivesPageRef = useRef(0);
  const archivesHasMoreRef = useRef(false);
  const archivesLoadingMoreRef = useRef(false);
  const archivedIdsEmployeeRef = useRef<string | null>(null);
  const archivingRef = useRef(false);
  const unarchivingRef = useRef(false);
  // C3（Wave 28）会话标题：改名/重新生成各自互斥（同一时刻只允许一条在飞）。
  const renamingRef = useRef(false);
  const regeneratingRef = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const flashNotice = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => {
      if (aliveRef.current) setNotice((prev) => (prev === message ? null : prev));
    }, 4000);
  }, []);

  const loadMine = useCallback(async () => {
    setMine((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const page = await api.listMyEmployees();
      if (aliveRef.current) setMine({ data: page.items, loading: false, error: null });
    } catch (err) {
      if (aliveRef.current) {
        setMine((prev) => ({ ...prev, loading: false, error: api.employeeErrorMessage(err) }));
      }
    }
  }, []);

  const loadDirectory = useCallback(async (q: string) => {
    setDirectory((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const page = await api.listDirectory(q);
      if (aliveRef.current) setDirectory({ data: page.items, loading: false, error: null });
    } catch (err) {
      if (aliveRef.current) {
        setDirectory((prev) => ({
          ...prev,
          loading: false,
          error: api.employeeErrorMessage(err),
        }));
      }
    }
  }, []);

  const loadRequests = useCallback(async () => {
    setRequests((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const page = await api.listAccessRequests();
      if (aliveRef.current) setRequests({ data: page.items, loading: false, error: null });
    } catch (err) {
      if (aliveRef.current) {
        setRequests((prev) => ({
          ...prev,
          loading: false,
          error: api.employeeErrorMessage(err),
        }));
      }
    }
  }, []);

  // 登录态确认：仅 active 时查；切回本模块时复查（console 登录后回来即生效）。
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void api
      .getEmployeeSession()
      .then((session) => {
        if (cancelled || !aliveRef.current) return;
        setAuth(session?.authenticated ? 'authed' : 'unauthed');
        setAuthError(null);
      })
      .catch((err: unknown) => {
        if (cancelled || !aliveRef.current) return;
        setAuth('unauthed');
        setAuthError(api.employeeErrorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [active]);

  useEffect(() => {
    if (!active || auth !== 'authed') return;
    if (leftTab === 'mine') void loadMine();
    if (leftTab === 'discover') void loadDirectory('');
    if (leftTab === 'requests') void loadRequests();
    // search 只在点搜索时触发，不随输入发请求。
  }, [active, auth, leftTab, loadMine, loadDirectory, loadRequests]);

  const selected = (mine.data ?? []).find((e) => e.employeeId === selectedId) ?? null;

  // C1（Wave 22）：把已加载的员工会话目录水合给主进程的 attention 服务
  // （只推会话 id + 员工名，不传标题/正文）。未水合时角标为未知（隐藏）。
  const selectedName = selected?.name ?? null;
  useEffect(() => {
    if (!selectedName || !sessions.data) return;
    rememberEmployeeAttentionSessions(
      selectedName,
      sessions.data.map((item) => item.sessionId),
    );
  }, [selectedName, sessions.data]);

  /**
   * 提交一页已加载项：写回 ref 镜像 + 「已加载 N / 共 M」摘要。
   * `previousCount` 用于判断这一页是否真的带来了新会话——没有新行就停掉
   * 「加载更多」，避免后端重复分页（游标被并发写入顶掉）时按钮无限循环。
   */
  const commitSessions = useCallback(
    (items: EmployeeSessionItemView[], previousCount: number, total: number) => {
      sessionsItemsRef.current = items;
      const summary = sessionPageSummary(items, total);
      const hasMore = summary.hasMore && items.length > previousCount;
      sessionsHasMoreRef.current = hasMore;
      setSessionsTotal(summary.total);
      setSessionsHasMore(hasMore);
    },
    [],
  );

  /** 切员工/刷新一律回到第一页：递进 seq 让在飞的请求作废，摘要归零。 */
  const resetSessionPaging = useCallback(() => {
    sessionsSeqRef.current += 1;
    sessionsPageRef.current = 0;
    sessionsHasMoreRef.current = false;
    sessionsItemsRef.current = [];
    sessionsLoadingMoreRef.current = false;
    setSessionsLoadingMore(false);
    setSessionsHasMore(false);
    setSessionsTotal(0);
    setSessionsLoadMoreError(null);
  }, []);

  /**
   * R81-V1（D-8）：给已加载会话拉一次读游标（有界并发 4；失败/未知不写 —— 缺项 = 未知）。
   * 不阻塞列表渲染；切员工/翻页时以最新 seq 为准丢弃过期响应。
   */
  const refreshUnread = useCallback(async (items: EmployeeSessionItemView[]) => {
    const ids = items.slice(0, 30).map((item) => item.sessionId);
    if (ids.length === 0) return;
    const seq = ++unreadSeqRef.current;
    const entries: { sessionId: string; unread: number | null }[] = [];
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < ids.length) {
        const id = ids[cursor++];
        try {
          const view = await api.getSessionReadCursor(id);
          entries.push({ sessionId: id, unread: view ? view.unread : null });
        } catch {
          entries.push({ sessionId: id, unread: null });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, () => worker()));
    if (!aliveRef.current || unreadSeqRef.current !== seq) return;
    setUnreadBySession((prev) => mergeUnreadMap(prev, entries));
  }, []);

  /** R81-V1（D-8）：已读游标确认成功 ⇒ 该会话未读清零（徽标消失）。 */
  const markSessionRead = useCallback((sessionId: string) => {
    setUnreadBySession((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
  }, []);

  const loadEmployeeSide = useCallback(async (employeeId: string) => {
    sessionsEmployeeRef.current = employeeId;
    resetSessionPaging();
    unreadSeqRef.current += 1;
    setUnreadBySession({});
    const seq = sessionsSeqRef.current;
    setSessions({ data: null, loading: true, error: null });
    setTaskBoard((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const page = await api.listSessions(employeeId, { page: 1, pageSize: SESSION_PAGE_SIZE });
      if (aliveRef.current && sessionsSeqRef.current === seq) {
        sessionsPageRef.current = page.page;
        commitSessions(page.items, 0, page.total);
        setSessions({ data: page.items, loading: false, error: null });
        void refreshUnread(page.items);
      }
    } catch (err) {
      if (aliveRef.current && sessionsSeqRef.current === seq) {
        sessionsItemsRef.current = [];
        setSessions({ data: null, loading: false, error: api.employeeErrorMessage(err) });
      }
    }
    try {
      const page = await api.getTaskBoard(employeeId);
      if (aliveRef.current) setTaskBoard({ data: page.items, loading: false, error: null });
    } catch (err) {
      if (aliveRef.current) {
        setTaskBoard((prev) => ({
          ...prev,
          loading: false,
          error: api.employeeErrorMessage(err),
        }));
      }
    }
  }, [commitSessions, resetSessionPaging, refreshUnread]);

  /**
   * 「加载更多」：向后端要下一页并合并去重，失败**保留旧列表**只置 loadMoreError
   * （主列表、已打开会话、任务板都不受影响）。并发/无下一页时不发请求。
   */
  const loadMoreSessions = useCallback(async () => {
    const employeeId = sessionsEmployeeRef.current;
    if (!employeeId || sessionsLoadingMoreRef.current || !sessionsHasMoreRef.current) return;
    const seq = sessionsSeqRef.current;
    const nextPage = sessionsPageRef.current + 1;
    sessionsLoadingMoreRef.current = true;
    setSessionsLoadingMore(true);
    setSessionsLoadMoreError(null);
    try {
      const page = await api.listSessions(employeeId, {
        page: nextPage,
        pageSize: SESSION_PAGE_SIZE,
      });
      if (!aliveRef.current || sessionsSeqRef.current !== seq) return;
      sessionsPageRef.current = Math.max(nextPage, page.page);
      const previous = sessionsItemsRef.current;
      const merged = mergeSessionPages(previous, page.items);
      commitSessions(merged, previous.length, page.total);
      setSessions((prev) => ({ ...prev, data: merged, error: null }));
      void refreshUnread(page.items);
    } catch (err) {
      if (aliveRef.current && sessionsSeqRef.current === seq) {
        setSessionsLoadMoreError(api.employeeErrorMessage(err));
      }
    } finally {
      sessionsLoadingMoreRef.current = false;
      if (aliveRef.current) setSessionsLoadingMore(false);
    }
  }, [commitSessions]);

  // ── C1：会话全文检索（跨员工）动作 ────────────────────────────────────────

  const openSearch = useCallback(() => {
    setSearchResolveError(null);
    setSearchOpen(true);
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchResolveError(null);
  }, []);

  /** 新检索：重置列表/游标，旧的在飞响应按 seq 丢弃；空 q 不发请求。 */
  const runSearch = useCallback(async () => {
    const prepared = prepareSessionSearchInput({
      q: searchQuery,
      role: searchRole || undefined,
      limit: 20,
    });
    if (!prepared) {
      searchSeqRef.current += 1;
      setSearchError(tSessionSearch('search.noQuery'));
      setSearchSearched(false);
      setSearchItems([]);
      setSearchNextCursor(null);
      setSearchTotal(null);
      return;
    }
    searchSeqRef.current += 1;
    const seq = searchSeqRef.current;
    setSearchLoading(true);
    setSearchError(null);
    setSearchResolveError(null);
    setSearchSearched(true);
    try {
      const page = await api.searchEmployeeSessionMessages(prepared);
      if (!aliveRef.current || searchSeqRef.current !== seq) return;
      setSearchItems(page.items);
      setSearchNextCursor(page.nextCursor);
      setSearchTotal(typeof page.total === 'number' ? page.total : null);
    } catch (err) {
      if (!aliveRef.current || searchSeqRef.current !== seq) return;
      setSearchError(api.employeeErrorMessage(err));
      setSearchItems([]);
      setSearchNextCursor(null);
      setSearchTotal(null);
    } finally {
      if (aliveRef.current && searchSeqRef.current === seq) setSearchLoading(false);
    }
  }, [searchQuery, searchRole]);

  /** 加载更多：nextCursor 原样透传，按 sessionId+seq 去重追加，失败保留旧列表。 */
  const loadMoreSearch = useCallback(async () => {
    const cursor = searchNextCursor;
    if (!cursor || searchLoadingMoreRef.current) return;
    const prepared = prepareSessionSearchInput({
      q: searchQuery,
      role: searchRole || undefined,
      cursor,
      limit: 20,
    });
    if (!prepared) return;
    const seq = searchSeqRef.current;
    searchLoadingMoreRef.current = true;
    setSearchLoadingMore(true);
    setSearchError(null);
    try {
      const page = await api.searchEmployeeSessionMessages(prepared);
      if (!aliveRef.current || searchSeqRef.current !== seq) return;
      setSearchItems((prev) => {
        const seen = new Set(prev.map((item) => `${item.sessionId}:${item.seq}`));
        const merged = [...prev];
        for (const item of page.items) {
          const key = `${item.sessionId}:${item.seq}`;
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(item);
        }
        return merged;
      });
      setSearchNextCursor(page.nextCursor);
      if (typeof page.total === 'number') setSearchTotal(page.total);
    } catch (err) {
      if (aliveRef.current && searchSeqRef.current === seq) {
        setSearchError(api.employeeErrorMessage(err));
      }
    } finally {
      searchLoadingMoreRef.current = false;
      if (aliveRef.current) setSearchLoadingMore(false);
    }
  }, [searchQuery, searchRole, searchNextCursor]);

  /**
   * 打开会话并（可选）定位到 seq：设置 selectedId / leftTab / openSessionId，
   * 并把 focusSeq 交给 SessionPane。搜索命中只有 sessionId，调用前必须先解析 employeeId。
   */
  const openSessionAt = useCallback(
    (employeeId: string, sessionId: string, seq?: number | null) => {
      if (!employeeId || !sessionId) return;
      setSelectedId(employeeId);
      setLeftTab('mine');
      setOpenSessionId(sessionId);
      setFocusSeq(typeof seq === 'number' && Number.isFinite(seq) && seq >= 0 ? seq : null);
      setDraft('');
    },
    [],
  );

  /** 普通打开历史会话：清掉上一次检索定位的 focusSeq，避免误滚。 */
  const openSession = useCallback((sessionId: string) => {
    setOpenSessionId(sessionId);
    setFocusSeq(null);
    setDraft('');
  }, []);

  /**
   * 点击搜索命中：先用会话详情原始响应解析 employeeId（session.contextJson.employeeId），
   * 拿不到 → 明确提示且不跳转；解析到但不在我的员工列表 → 刷新一次列表再判断。
   */
  const openSearchHit = useCallback(
    async (hit: EmployeeSessionSearchHitView): Promise<void> => {
      if (searchResolvingRef.current) return;
      searchResolvingRef.current = true;
      setSearchResolving(true);
      setSearchResolveError(null);
      try {
        let employeeId = resolvedEmployeeIdsRef.current.get(hit.sessionId) ?? null;
        if (!employeeId) {
          employeeId = await api.resolveEmployeeSessionEmployeeId(hit.sessionId);
          if (employeeId) resolvedEmployeeIdsRef.current.set(hit.sessionId, employeeId);
        }
        if (!aliveRef.current) return;
        if (!employeeId) {
          setSearchResolveError(tSessionSearch('search.resolveFailed'));
          return;
        }
        let mineItems = mine.data ?? [];
        if (!mineItems.some((employee) => employee.employeeId === employeeId)) {
          const page = await api.listMyEmployees();
          if (!aliveRef.current) return;
          setMine({ data: page.items, loading: false, error: null });
          mineItems = page.items;
        }
        if (!mineItems.some((employee) => employee.employeeId === employeeId)) {
          setSearchResolveError(tSessionSearch('search.resolveFailed'));
          return;
        }
        setSearchOpen(false);
        setSearchResolveError(null);
        openSessionAt(employeeId, hit.sessionId, hit.seq);
      } catch (err) {
        if (aliveRef.current) setSearchResolveError(api.employeeErrorMessage(err));
      } finally {
        searchResolvingRef.current = false;
        if (aliveRef.current) setSearchResolving(false);
      }
    },
    [mine.data, openSessionAt],
  );

  // ── C2：会话归档动作（create / list / get / delete） ──────────────────────

  /** 按当前员工加载归档列表第 1 页；切员工/刷新时旧响应按 seq 丢弃。 */
  const loadArchives = useCallback(
    async (employeeId?: string | null): Promise<void> => {
      const target = employeeId ?? selectedId;
      if (!target) return;
      archivesEmployeeRef.current = target;
      archivesSeqRef.current += 1;
      const seq = archivesSeqRef.current;
      archivesPageRef.current = 0;
      archivesHasMoreRef.current = false;
      archivesLoadingMoreRef.current = false;
      setArchivesHasMore(false);
      setArchivesLoadingMore(false);
      setArchivesLoadMoreError(null);
      setArchives({ data: null, loading: true, error: null });
      try {
        const page = await api.listEmployeeSessionArchives(
          target,
          1,
          SESSION_ARCHIVE_PAGE_SIZE,
        );
        if (!aliveRef.current || archivesSeqRef.current !== seq) return;
        archivesPageRef.current = page.page;
        const more = page.items.length > 0 && page.page * page.pageSize < page.total;
        archivesHasMoreRef.current = more;
        setArchives({ data: page.items, loading: false, error: null });
        setArchivesTotal(page.total);
        setArchivesHasMore(more);
      } catch (err) {
        if (aliveRef.current && archivesSeqRef.current === seq) {
          setArchives({ data: null, loading: false, error: api.employeeErrorMessage(err) });
        }
      }
    },
    [selectedId],
  );

  /** 归档列表「加载更多」：page+1，按归档 id 去重追加；失败保留旧列表只置错误。 */
  const loadMoreArchives = useCallback(async () => {
    const employeeId = archivesEmployeeRef.current;
    if (!employeeId || archivesLoadingMoreRef.current || !archivesHasMoreRef.current) return;
    const seq = archivesSeqRef.current;
    const nextPage = archivesPageRef.current + 1;
    archivesLoadingMoreRef.current = true;
    setArchivesLoadingMore(true);
    setArchivesLoadMoreError(null);
    try {
      const page = await api.listEmployeeSessionArchives(
        employeeId,
        nextPage,
        SESSION_ARCHIVE_PAGE_SIZE,
      );
      if (!aliveRef.current || archivesSeqRef.current !== seq) return;
      archivesPageRef.current = Math.max(nextPage, page.page);
      setArchives((prev) => {
        const prevItems = prev.data ?? [];
        const seen = new Set(prevItems.map((item) => item.id));
        const merged = [...prevItems];
        for (const item of page.items) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          merged.push(item);
        }
        return { ...prev, data: merged, error: null };
      });
      setArchivesTotal(page.total);
      const more = page.items.length > 0 && page.page * page.pageSize < page.total;
      archivesHasMoreRef.current = more;
      setArchivesHasMore(more);
    } catch (err) {
      if (aliveRef.current && archivesSeqRef.current === seq) {
        setArchivesLoadMoreError(api.employeeErrorMessage(err));
      }
    } finally {
      archivesLoadingMoreRef.current = false;
      if (aliveRef.current) setArchivesLoadingMore(false);
    }
  }, []);

  /**
   * 已归档徽标集合：按当前员工拉一页归档（最多 100 条）。徽标是增强信息，
   * 失败/旧 api 替身缺方法都静默，不打断会话列表。
   */
  const refreshArchivedIds = useCallback(
    async (
      employeeId: string,
      options?: { keepCurrentUntilLoaded?: boolean },
    ): Promise<void> => {
      if (typeof api.listEmployeeSessionArchives !== 'function') return;
      archivedIdsEmployeeRef.current = employeeId;
      if (!options?.keepCurrentUntilLoaded) {
        setArchivedThreadIds([]);
        setArchivedSessionIds([]);
      }
      try {
        const page = await api.listEmployeeSessionArchives(employeeId, 1, 100);
        if (!aliveRef.current || archivedIdsEmployeeRef.current !== employeeId) return;
        setArchivedThreadIds(archivedThreadIdsOf(page.items));
        setArchivedSessionIds(archivedSessionIdsOf(page.items));
      } catch {
        // 徽标失败静默：会话列表照常可用（取消归档已本地移除被删项）。
      }
    },
    [],
  );

  /** 归档一个会话线程（调用方已做二次确认）。成功后本地标记 + 刷新归档视图。 */
  const archiveSession = useCallback(
    async (session: EmployeeSessionItemView): Promise<boolean> => {
      const threadId = session.threadId;
      if (!threadId) {
        flashNotice(tSessionArchive('archive.missingThread'));
        return false;
      }
      if (archivingRef.current) return false;
      archivingRef.current = true;
      setArchivingThreadId(threadId);
      try {
        await api.archiveEmployeeSession(threadId);
        if (!aliveRef.current) return false;
        setArchivedThreadIds((prev) => (prev.includes(threadId) ? prev : [...prev, threadId]));
        setArchivedSessionIds((prev) =>
          prev.includes(session.sessionId) ? prev : [...prev, session.sessionId],
        );
        flashNotice(tSessionArchive('archive.success'));
        if (archivesOpen) void loadArchives(selectedId);
        return true;
      } catch (err) {
        flashNotice(api.employeeErrorMessage(err));
        return false;
      } finally {
        archivingRef.current = false;
        if (aliveRef.current) setArchivingThreadId(null);
      }
    },
    [archivesOpen, flashNotice, loadArchives, selectedId],
  );

  /**
   * 取消归档（调用方已做二次确认）：DELETE /:id 删除归档记录，线程回到未归档。
   *
   * 成功：先本地移除归档行并清理已归档集合（行立刻消失、徽标立刻更新），
   * 再从服务端刷新归档列表（`archives`，回到第 1 页避免删除后分页错位）与
   * 已归档集合（archivedThreadIds / archivedSessionIds）。
   * 失败：不改动 `archives` / 已归档集合（保留现状），返回可读错误给调用方；
   * 并发互斥，同一时刻只允许一条取消归档在飞。
   * 入参：归档行 id，或直接传归档行（`{id}`）。
   */
  const unarchiveSession = useCallback(
    async (
      target: string | Pick<EmployeeSessionArchiveView, 'id'>,
    ): Promise<{ ok: true } | { ok: false; error: string }> => {
      const archiveId = typeof target === 'string' ? target : target?.id;
      if (!archiveId) {
        return { ok: false, error: tSessionArchive('archive.unarchiveFailed') };
      }
      if (typeof api.deleteEmployeeSessionArchive !== 'function') {
        const error = tSessionArchive('archive.unarchiveUnavailable');
        flashNotice(error);
        return { ok: false, error };
      }
      if (unarchivingRef.current) {
        return { ok: false, error: tSessionArchive('archive.unarchiveFailed') };
      }
      unarchivingRef.current = true;
      setUnarchivingArchiveId(archiveId);
      try {
        const removed = await api.deleteEmployeeSessionArchive(archiveId);
        if (!aliveRef.current) return { ok: true };
        // 本地先移除（行立即消失）；只删这一条，不做批量。
        setArchives((prev) => {
          if (!prev.data) return prev;
          return { ...prev, data: prev.data.filter((row) => row.id !== archiveId) };
        });
        setArchivesTotal((prev) => Math.max(0, prev - 1));
        setArchivedThreadIds((prev) => prev.filter((id) => id !== removed.threadId));
        setArchivedSessionIds((prev) => prev.filter((id) => id !== removed.sessionId));
        const employeeId =
          removed.employeeId || archivesEmployeeRef.current || selectedId;
        if (employeeId) {
          // 已本地移除被删项：刷新失败也不清空其余徽标，成功则以服务端为准。
          await refreshArchivedIds(employeeId, { keepCurrentUntilLoaded: true });
          await loadArchives(employeeId);
        }
        if (aliveRef.current) flashNotice(tSessionArchive('archive.unarchiveSuccess'));
        return { ok: true };
      } catch (err) {
        const raw = api.employeeErrorMessage(err).trim();
        const error = raw || tSessionArchive('archive.unarchiveFailed');
        flashNotice(error);
        return { ok: false, error };
      } finally {
        unarchivingRef.current = false;
        if (aliveRef.current) setUnarchivingArchiveId(null);
      }
    },
    [flashNotice, loadArchives, refreshArchivedIds, selectedId],
  );

  const openArchives = useCallback(() => setArchivesOpen(true), []);
  const closeArchives = useCallback(() => setArchivesOpen(false), []);

  // 取消选中（返回左栏空态）时清空会话面，别让上一位员工的标题留在屏上。
  useEffect(() => {
    if (selectedId) return;
    sessionsEmployeeRef.current = null;
    resetSessionPaging();
    setSessions(initialLoad());
    setTaskBoard(initialLoad());
  }, [selectedId, resetSessionPaging]);

  useEffect(() => {
    if (!active || auth !== 'authed' || !selectedId) return;
    void loadEmployeeSide(selectedId);
  }, [active, auth, selectedId, loadEmployeeSide]);

  // C2：切员工时刷新「已归档」徽标集合（静默增强，不阻塞主列表）。
  useEffect(() => {
    if (!active || auth !== 'authed' || !selectedId) return;
    void refreshArchivedIds(selectedId);
  }, [active, auth, selectedId, refreshArchivedIds]);

  // 归档抽屉打开 / 当前员工变化 → 拉第 1 页（关闭时不请求）。
  useEffect(() => {
    if (!archivesOpen || !selectedId) return;
    void loadArchives(selectedId);
  }, [archivesOpen, selectedId, loadArchives]);

  const selectEmployee = (employeeId: string) => {
    setSelectedId(employeeId);
    setOpenSessionId(null);
    setFocusSeq(null);
    setDraft('');
  };

  const newSession = () => {
    setOpenSessionId(null);
    setFocusSeq(null);
    setDraft('');
  };

  const toggleFavorite = async (employee: EmployeeView) => {
    if (busy) return;
    setBusy(`fav-${employee.employeeId}`);
    try {
      await api.setFavorite(employee.employeeId, !employee.favorite);
      await loadMine();
    } catch (err) {
      flashNotice(api.employeeErrorMessage(err));
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const beginApply = (employeeId: string) => {
    setApplyFor(employeeId);
    setApplyReason('');
  };

  const submitApply = async (employeeId: string) => {
    if (busy) return;
    setBusy(`apply-${employeeId}`);
    try {
      await api.createAccessRequest(employeeId, applyReason);
      setApplyFor(null);
      setApplyReason('');
      flashNotice(tEmployee('employee.discover.applied'));
      await loadDirectory(search);
    } catch (err) {
      flashNotice(api.employeeErrorMessage(err));
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const cancelRequest = async (requestId: string) => {
    if (busy) return;
    setBusy(`cancel-${requestId}`);
    try {
      await api.cancelAccessRequest(requestId);
      flashNotice(tEmployee('employee.requests.cancelled'));
      await loadRequests();
    } catch (err) {
      flashNotice(api.employeeErrorMessage(err));
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const startDraft = async () => {
    if (!selected || !draft.trim() || busy) return;
    const prompt = draft.trim();
    setBusy('start');
    try {
      const sessionId = await api.startSession(selected.employeeId, prompt);
      pushPromptHistoryEntry(selected.employeeId, prompt);
      setDraft('');
      setOpenSessionId(sessionId);
      setFocusSeq(null);
      await loadEmployeeSide(selected.employeeId);
    } catch (err) {
      flashNotice(api.employeeErrorMessage(err));
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const onSessionStatus = useCallback((sessionId: string, status: string) => {
    const current = sessionsItemsRef.current;
    if (!current.some((s) => s.sessionId === sessionId)) return;
    const next = current.map((s) => (s.sessionId === sessionId ? { ...s, status } : s));
    // ref 与 state 同源更新：后续「加载更多」合并时不会把旧状态的行带回来。
    sessionsItemsRef.current = next;
    setSessions((prev) => ({ ...prev, data: next }));
  }, []);

  /**
   * C3：把一次标题操作的结果写回**已加载**的会话行（ref 与 state 同源，避免
   * 「加载更多」合并时把旧标题带回来）。只按 sessionId 命中，不新增行、不重排；
   * 列表尚未加载时不写（避免凭空造一行）。
   */
  const commitSessionTitle = useCallback(
    (sessionId: string, view: { title: string | null; titleSource: string | null }) => {
      if (!sessionsItemsRef.current.some((item) => item.sessionId === sessionId)) return;
      const next = applySessionTitleToItems(sessionsItemsRef.current, sessionId, {
        title: view.title,
        titleSource: view.titleSource,
      });
      sessionsItemsRef.current = next;
      setSessions((prev) => ({ ...prev, data: next }));
    },
    [],
  );

  /**
   * C3：重命名会话标题（用户手工命名 = 后端把 `titleSource` 置 `user` 钉住）。
   *
   * 纪律：
   *  - 标题先本地校验（trim 后 1..255，双向口径同主进程）：非法**零请求**，
   *    直接回可读错误；
   *  - 成功后只更新本地对应行的 title/titleSource（不整体刷新、不重排）；
   *  - **失败不改原值**：不写 sessions，只把可读错误回给调用方（UI 保留编辑态）；
   *  - 并发互斥：同一时刻只允许一条改名在飞，第二条原样回报失败文案。
   */
  const renameSession = useCallback(
    async (
      sessionId: string,
      title: string,
    ): Promise<{ ok: true } | { ok: false; error: string }> => {
      const draft = validateSessionTitleDraft(title);
      if (!draft.valid || !sessionId) {
        return { ok: false, error: draft.hint ?? tSessionTitle('title.renameFailed') };
      }
      if (typeof api.setEmployeeSessionTitle !== 'function') {
        return { ok: false, error: tSessionTitle('title.renameUnavailable') };
      }
      if (renamingRef.current) return { ok: false, error: tSessionTitle('title.renameFailed') };
      renamingRef.current = true;
      setRenamingSessionId(sessionId);
      try {
        const view = await api.setEmployeeSessionTitle(sessionId, draft.title);
        if (!aliveRef.current) return { ok: true };
        commitSessionTitle(sessionId, view);
        return { ok: true };
      } catch (err) {
        const raw = api.employeeErrorMessage(err).trim();
        return { ok: false, error: raw || tSessionTitle('title.renameFailed') };
      } finally {
        renamingRef.current = false;
        if (aliveRef.current) setRenamingSessionId(null);
      }
    },
    [commitSessionTitle],
  );

  /**
   * C3：重新生成自动标题（后端在 titleSource === 'user' 时原样返回，不覆盖 pin）。
   * 成功用返回视图更新本地行；失败不改原值，只回可读错误。
   */
  const regenerateSessionTitle = useCallback(
    async (sessionId: string): Promise<{ ok: true } | { ok: false; error: string }> => {
      if (!sessionId) return { ok: false, error: tSessionTitle('title.regenerateFailed') };
      if (typeof api.regenerateEmployeeSessionTitle !== 'function') {
        return { ok: false, error: tSessionTitle('title.regenerateUnavailable') };
      }
      if (regeneratingRef.current) {
        return { ok: false, error: tSessionTitle('title.regenerateFailed') };
      }
      regeneratingRef.current = true;
      setRegeneratingSessionId(sessionId);
      try {
        const view = await api.regenerateEmployeeSessionTitle(sessionId);
        if (!aliveRef.current) return { ok: true };
        commitSessionTitle(sessionId, view);
        return { ok: true };
      } catch (err) {
        const raw = api.employeeErrorMessage(err).trim();
        return { ok: false, error: raw || tSessionTitle('title.regenerateFailed') };
      } finally {
        regeneratingRef.current = false;
        if (aliveRef.current) setRegeneratingSessionId(null);
      }
    },
    [commitSessionTitle],
  );

  return {
    auth,
    authError,
    leftTab,
    setLeftTab,
    mine,
    directory,
    requests,
    search,
    setSearch,
    selected,
    selectedId,
    sessions,
    sessionsTotal,
    sessionsHasMore,
    sessionsLoadingMore,
    sessionsLoadMoreError,
    // R81-V1（D-8）：会话级未读（读游标）
    unreadBySession,
    markSessionRead,
    taskBoard,
    openSessionId,
    setOpenSessionId,
    draft,
    setDraft,
    busy,
    notice,
    applyFor,
    setApplyFor,
    applyReason,
    setApplyReason,
    loadMine,
    loadDirectory,
    loadRequests,
    loadEmployeeSide,
    loadMoreSessions,
    selectEmployee,
    newSession,
    toggleFavorite,
    beginApply,
    submitApply,
    cancelRequest,
    startDraft,
    onSessionStatus,
    // C1：会话检索 + 命中定位
    focusSeq,
    searchOpen,
    openSearch,
    closeSearch,
    searchQuery,
    setSearchQuery,
    searchRole,
    setSearchRole,
    searchItems,
    searchNextCursor,
    searchTotal,
    searchLoading,
    searchLoadingMore,
    searchError,
    searchSearched,
    searchResolving,
    searchResolveError,
    runSearch,
    loadMoreSearch,
    openSearchHit,
    openSessionAt,
    openSession,
    // C2：会话归档（归档视图 + 单条取消归档）
    archivesOpen,
    openArchives,
    closeArchives,
    archives,
    archivesTotal,
    archivesHasMore,
    archivesLoadingMore,
    archivesLoadMoreError,
    archivedThreadIds,
    archivedSessionIds,
    archivingThreadId,
    unarchivingArchiveId,
    loadArchives,
    loadMoreArchives,
    archiveSession,
    unarchiveSession,
    // C3：会话标题（重命名 = 钉住 / 重新生成）
    renamingSessionId,
    regeneratingSessionId,
    renameSession,
    regenerateSessionTitle,
  };
}
