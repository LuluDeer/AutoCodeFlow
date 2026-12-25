/**
 * 数字员工模块状态与数据流（ADR-054）：登录态、左栏三页签数据、
 * 选中员工的会话/任务板与全部动作。面板常驻挂载：非 active 不发请求；
 * 切回本模块时复查登录态（console 登录后回来即生效）。
 * 视图拆分见 EmployeeModule（组装）/ EmployeeList / EmployeeCenter / EmployeeDrawer。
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
  const [taskBoard, setTaskBoard] = useState<LoadState<TaskBoardItemView[]>>(initialLoad);
  const [openSessionId, setOpenSessionId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [applyFor, setApplyFor] = useState<string | null>(null);
  const [applyReason, setApplyReason] = useState('');
  const aliveRef = useRef(true);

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

  const loadEmployeeSide = useCallback(async (employeeId: string) => {
    setSessions((prev) => ({ ...prev, loading: true, error: null }));
    setTaskBoard((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const page = await api.listSessions(employeeId);
      if (aliveRef.current) setSessions({ data: page.items, loading: false, error: null });
    } catch (err) {
      if (aliveRef.current) {
        setSessions((prev) => ({ ...prev, loading: false, error: api.employeeErrorMessage(err) }));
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
  }, []);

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
    setSessions((prev) => ({
      ...prev,
      data: (prev.data ?? []).map((s) => (s.sessionId === sessionId ? { ...s, status } : s)),
    }));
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
