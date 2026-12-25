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
import { rememberEmployeeAttentionSessions } from '../components/shell/employee-attention';
import { tEmployee } from './texts';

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
  const [taskBoard, setTaskBoard] = useState<LoadState<TaskBoardItemView[]>>(initialLoad);
  const [openSessionId, setOpenSessionId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [applyFor, setApplyFor] = useState<string | null>(null);
  const [applyReason, setApplyReason] = useState('');
  const aliveRef = useRef(true);
  // 会话分页：seq 防先发后到（切员工/刷新即递增），items/page/hasMore 用 ref 镜像
  // 以便「加载更多」在闭包里读到最新值（state 会在两次渲染间落后）。
  const sessionsSeqRef = useRef(0);
  const sessionsPageRef = useRef(0);
  const sessionsHasMoreRef = useRef(false);
  const sessionsItemsRef = useRef<EmployeeSessionItemView[]>([]);
  const sessionsLoadingMoreRef = useRef(false);
  const sessionsEmployeeRef = useRef<string | null>(null);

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

  const loadEmployeeSide = useCallback(async (employeeId: string) => {
    sessionsEmployeeRef.current = employeeId;
    resetSessionPaging();
    const seq = sessionsSeqRef.current;
    setSessions({ data: null, loading: true, error: null });
    setTaskBoard((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const page = await api.listSessions(employeeId, { page: 1, pageSize: SESSION_PAGE_SIZE });
      if (aliveRef.current && sessionsSeqRef.current === seq) {
        sessionsPageRef.current = page.page;
        commitSessions(page.items, 0, page.total);
        setSessions({ data: page.items, loading: false, error: null });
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
  }, [commitSessions, resetSessionPaging]);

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
    } catch (err) {
      if (aliveRef.current && sessionsSeqRef.current === seq) {
        setSessionsLoadMoreError(api.employeeErrorMessage(err));
      }
    } finally {
      sessionsLoadingMoreRef.current = false;
      if (aliveRef.current) setSessionsLoadingMore(false);
    }
  }, [commitSessions]);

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

  const selectEmployee = (employeeId: string) => {
    setSelectedId(employeeId);
    setOpenSessionId(null);
    setDraft('');
  };

  const newSession = () => {
    setOpenSessionId(null);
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
  };
}
