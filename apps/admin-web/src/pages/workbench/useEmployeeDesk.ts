import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComposerDraft } from '../../components/workbench/WorkbenchComposer';
import {
  fetchEmployeeDesk,
  fetchEmployeeSessions,
  startEmployeeSession,
  type EmployeeDeskItem,
  type EmployeeDeskSessionItem,
  type EmployeeDeskSessionList,
} from '../../api/employee-desk';
import { translateEmployeeQuotaError } from '../../utils/error';

/**
 * 员工工位 v1：工作台「我的员工」状态与行为，从 WorkbenchPage 抽出的独立 hook。
 *
 * 职责：
 *  · 一次性加载我的可用员工列表（失败不挡通用会话路径，空态整块不渲染）；
 *  · 持有 `employees` / `draft`（员工会话草稿）/ `error` 三个状态；
 *  · `selectEmployee` 只进草稿态、不发建会话请求；
 *  · 草稿态并行拉取「我与该员工的历史会话」（三态：loading / ready / empty /
 *    error）；历史加载失败只影响历史面板，不阻塞「提交建会话」主路径；
 *  · `startEmployee` 走员工工位闸门（POST /employee-desk/:id/sessions），
 *    成功后回调页面把回执 sessionId 设为当前会话，并刷新会话列表。
 *
 * i18n 失败文案由页面层解析后经 `failureMessage` 注入，hook 不直接依赖 i18n。
 */
export interface UseEmployeeDeskOptions {
  /** 会话创建成功：页面把回执 sessionId 设为当前会话（restore）。 */
  onStarted: (sessionId: string) => void;
  /** 创建成功后刷新左侧会话列表；可选。 */
  onRefresh?: () => void;
  /** 本地解析后的提交失败文案（错误码取不到本地化词条时回落）。 */
  failureMessage: string;
  /** URL 中待定位的已校验员工 ID。 */
  employeeId?: string | null;
}

/** 历史会话面板三态（error 态自带重试入口）。 */
export type EmployeeHistoryState = 'loading' | 'ready' | 'empty' | 'error';

export interface EmployeeHistoryPaging {
  hasMore: boolean;
  loading: boolean;
  error: boolean;
  onLoadMore: () => void;
}

interface HistoryAccess {
  employeeId: string;
  page: number;
  hasMore: boolean;
  inFlight: boolean;
}

const DESK_PAGE_SIZE = 100;
const DESK_MAX_PAGE = 10_000;
const HISTORY_PAGE_SIZE = 20;
const HISTORY_MAX_PAGE = 10_000;
const INITIAL_HISTORY_PAGING = { hasMore: false, loading: false, error: false };
const UNAVAILABLE_EMPLOYEE_CODES = new Set([
  'EMPLOYEE_GRANT_MISSING', 'EMPLOYEE_NOT_FOUND', 'EMPLOYEE_NOT_PUBLISHED', 'EMPLOYEE_NO_EFFECTIVE_CAPABILITY',
]);

function isHistoryPage(list: EmployeeDeskSessionList, page: number): boolean {
  return list?.page === page && list.pageSize === HISTORY_PAGE_SIZE &&
    Number.isSafeInteger(list.total) && list.total >= 0 && Array.isArray(list.data);
}

function hasNextHistoryPage(page: number, total: number): boolean {
  return page < HISTORY_MAX_PAGE && page * HISTORY_PAGE_SIZE < total;
}

/** 只校验实际渲染/恢复消费的字段；不把分页读面变成完整 DTO 校验。 */
function hasRenderableHistoryRows(rows: EmployeeDeskSessionItem[] | undefined): rows is EmployeeDeskSessionItem[] {
  if (!Array.isArray(rows)) return false;
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        typeof row.sessionId !== 'string' || !row.sessionId.trim()) return false;
    if ((row.title != null && typeof row.title !== 'string') ||
        (row.status != null && typeof row.status !== 'string')) return false;
    const time = row.lastActiveAt ?? row.createdAt;
    if (time != null && typeof time !== 'string') return false;
  }
  return true;
}

function appendHistoryRows(previous: EmployeeDeskSessionItem[], rows: EmployeeDeskSessionItem[]) {
  const seen = new Set(previous.map((item) => item.sessionId));
  const merged = [...previous];
  for (const row of rows) {
    if (seen.has(row.sessionId)) continue;
    seen.add(row.sessionId);
    merged.push(row);
  }
  return merged;
}

/**
 * 从 catch 值里抽出错误体：client 拦截器 reject 的是 `err.response?.data`
 * （信封对象，带 `errorCode`/`params`）；直连 axios 原始 error 时码在
 * `response.data.errorCode`。两种形态都兼容，取不到返回 null。
 */
function extractErrorData(err: unknown): { errorCode?: unknown; params?: unknown } | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as Record<string, unknown>;
  const data = (e.response as { data?: Record<string, unknown> } | undefined)?.data;
  return (data && typeof data === 'object' ? data : e) as {
    errorCode?: unknown;
    params?: unknown;
  };
}

export function useEmployeeDesk({ employeeId, onStarted, onRefresh, failureMessage }: UseEmployeeDeskOptions) {
  const [employees, setEmployees] = useState<EmployeeDeskItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [unavailableEmployeeId, setUnavailableEmployeeId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [deskStatus, setDeskStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [hasMoreEmployees, setHasMoreEmployees] = useState(false);
  const [historySessions, setHistorySessions] = useState<EmployeeDeskSessionItem[]>([]);
  const [historyState, setHistoryState] = useState<EmployeeHistoryState>('loading');
  const [historyEmployeeId, setHistoryEmployeeId] = useState<string | null>(null);
  const [historyPagingState, setHistoryPagingState] = useState(INITIAL_HISTORY_PAGING);
  // 每次首读/重试使用新对象；旧响应不能提交数据或释放新访问的单飞锁。
  const historyAccessRef = useRef<HistoryAccess | null>(null);

  // 工位行数据源：初次加载与「开会话成功后重拉」共用一条出口。seq 保证先发后到的
  // 两个响应不会互相覆盖（v2 §2.2 B-4：remainingDailyRuns 必须即时反映新配额）。
  const deskSeqRef = useRef(0);
  const deskPageRef = useRef(0);
  const mountedRef = useRef(true);
  const fetchDesk = useCallback(async (page: number) => {
    const seq = ++deskSeqRef.current;
    setDeskStatus('loading');
    try {
      const desk = await fetchEmployeeDesk({ page, pageSize: DESK_PAGE_SIZE });
      if (!mountedRef.current || deskSeqRef.current !== seq) return;
      const rows = desk.data ?? [];
      setEmployees((previous) => {
        if (page === 1) return rows;
        const merged = new Map(previous.map((item) => [item.employeeId, item]));
        rows.forEach((item) => merged.set(item.employeeId, item));
        return [...merged.values()];
      });
      deskPageRef.current = page;
      setHasMoreEmployees(page < DESK_MAX_PAGE && page * desk.pageSize < desk.total);
      setDeskStatus('ready');
    } catch {
      if (!mountedRef.current || deskSeqRef.current !== seq) return;
      setDeskStatus('error');
    }
  }, []);
  const refreshDesk = useCallback(() => fetchDesk(1), [fetchDesk]);
  const loadMoreEmployees = useCallback(() => fetchDesk(deskPageRef.current + 1), [fetchDesk]);

  useEffect(() => {
    mountedRef.current = true;
    void refreshDesk();
    return () => {
      mountedRef.current = false;
    };
  }, [refreshDesk]);

  const busy = deskStatus === 'loading';
  const blocked = Boolean(employeeId && unavailableEmployeeId === employeeId);
  const draft = (deskStatus !== 'error' && employeeId && !blocked)
    ? employees.find((item) => item.employeeId === employeeId) ?? null
    : null;
  const draftId = draft?.employeeId ?? null;
  useEffect(() => {
    if (employeeId && !draftId && !blocked && hasMoreEmployees && deskStatus === 'ready') void loadMoreEmployees();
  }, [employeeId, draftId, blocked, hasMoreEmployees, deskStatus, loadMoreEmployees]);

  useEffect(() => {
    setUnavailableEmployeeId(null);
  }, [employeeId]);

  const loadHistory = useCallback(async (id: string) => {
    const access: HistoryAccess = { employeeId: id, page: 1, hasMore: false, inFlight: true };
    historyAccessRef.current = access;
    setHistoryEmployeeId(id);
    setHistorySessions([]);
    setHistoryState('loading');
    setHistoryPagingState(INITIAL_HISTORY_PAGING);
    try {
      const list = await fetchEmployeeSessions(id, { pageSize: HISTORY_PAGE_SIZE });
      if (historyAccessRef.current !== access) return;
      const trustedPage = isHistoryPage(list, 1);
      const rows = list?.data;
      if (!hasRenderableHistoryRows(rows) || (trustedPage && rows.length === 0 && list.total > 0)) {
        setHistoryState('error');
        return;
      }
      const items = appendHistoryRows([], rows);
      access.hasMore = items.length > 0 && trustedPage && hasNextHistoryPage(1, list.total);
      setHistorySessions(items);
      setHistoryState(items.length > 0 ? 'ready' : 'empty');
      setHistoryPagingState({ ...INITIAL_HISTORY_PAGING, hasMore: access.hasMore });
    } catch {
      if (historyAccessRef.current !== access) return;
      // 历史读失败不阻塞提交：留在错误态给重试，不把错误冒泡到主路径。
      setHistoryState('error');
    } finally {
      if (historyAccessRef.current === access) access.inFlight = false;
    }
  }, []);

  const loadMoreHistory = useCallback(async () => {
    const access = historyAccessRef.current;
    if (!access || access.employeeId !== draftId || !access.hasMore || access.inFlight) return;
    access.inFlight = true;
    const page = access.page + 1;
    setHistoryPagingState({ hasMore: true, loading: true, error: false });
    try {
      const list = await fetchEmployeeSessions(access.employeeId, { page, pageSize: HISTORY_PAGE_SIZE });
      if (historyAccessRef.current !== access) return;
      const rows = list?.data;
      if (!isHistoryPage(list, page) || !hasRenderableHistoryRows(rows) ||
          (rows.length === 0 && list.total > (page - 1) * HISTORY_PAGE_SIZE)) {
        setHistoryPagingState({ hasMore: true, loading: false, error: true });
        return;
      }
      // OFFSET 可能重叠；一页即使全是重复行也要推进，不能用去重后的行数算页码。
      access.page = page;
      access.hasMore = rows.length > 0 && hasNextHistoryPage(page, list.total);
      setHistorySessions((previous) => appendHistoryRows(previous, rows));
      setHistoryPagingState({ ...INITIAL_HISTORY_PAGING, hasMore: access.hasMore });
    } catch {
      if (historyAccessRef.current === access) {
        setHistoryPagingState({ hasMore: true, loading: false, error: true });
      }
    } finally {
      if (historyAccessRef.current === access) access.inFlight = false;
    }
  }, [draftId]);

  useEffect(() => {
    setError(null);
  }, [employeeId]);

  // 提交时换成新的访问；同一员工退出再进入也不能先露出上一轮历史。
  useLayoutEffect(() => {
    if (draftId) void loadHistory(draftId);
    return () => { historyAccessRef.current = null; };
  }, [draftId, loadHistory]);

  /**
   * 恢复一条历史会话：把 sessionId 交给页面既有的 restore 路径，并退出草稿态。
   */
  const restoreEmployeeSession = useCallback(
    (sessionId: string) => {
      onStarted(sessionId);
      onRefresh?.();
    },
    [onStarted, onRefresh],
  );

  const retryHistory = useCallback(() => {
    const access = historyAccessRef.current;
    if (draftId && access?.employeeId === draftId && !access.inFlight) void loadHistory(draftId);
  }, [draftId, loadHistory]);

  /**
   * 员工草稿态提交：走员工工位闸门，不再调通用 chat-sessions；
   * 成功后 `onStarted(sessionId)` 沿用既有时间线渲染，并重拉 desk 列表让
   * `remainingDailyRuns` 即时归零/回升。失败优先按业务化配额文案解析
   * （`translateEmployeeQuotaError` 对其它码回落通用翻译），绝不把原始码或
   * 员工 UUID 渲染给用户。
   */
  const startingRef = useRef(false);
  const startEmployee = useCallback(
    async (employee: EmployeeDeskItem, composer: ComposerDraft): Promise<boolean> => {
      if (startingRef.current || busy || blocked) return false;
      startingRef.current = true;
      setStarting(true);
      setError(null);
      try {
        const started = await startEmployeeSession(employee.employeeId, {
          prompt: composer.prompt.trim(),
        });
        onStarted(started.sessionId);
        onRefresh?.();
        void refreshDesk();
        return true;
      } catch (err) {
        const errorData = extractErrorData(err);
        const localized = translateEmployeeQuotaError(errorData);
        if (typeof errorData?.errorCode === 'string' && UNAVAILABLE_EMPLOYEE_CODES.has(errorData.errorCode)) {
          setUnavailableEmployeeId(employee.employeeId);
          void refreshDesk();
        }
        setError(localized ?? failureMessage);
        return false;
      } finally {
        startingRef.current = false;
        setStarting(false);
      }
    },
    [blocked, busy, onStarted, onRefresh, failureMessage, refreshDesk],
  );

  const currentHistory = draftId !== null && draftId === historyEmployeeId;
  const historyPaging = useMemo<EmployeeHistoryPaging | undefined>(
    () => currentHistory ? { ...historyPagingState, onLoadMore: loadMoreHistory } : undefined,
    [currentHistory, historyPagingState, loadMoreHistory],
  );
  return {
    employees,
    draft,
    error,
    starting,
    blocked,
    busy,
    historySessions: currentHistory ? historySessions : [],
    historyState: currentHistory ? historyState : 'loading' as const,
    historyPaging,
    deskStatus,
    hasMoreEmployees,
    loadMoreEmployees,
    refreshDesk,
    restoreEmployeeSession,
    retryHistory,
    startEmployee,
  };
}
