import { useCallback, useEffect, useRef, useState } from 'react';
import type { ComposerDraft } from '../../components/workbench/WorkbenchComposer';
import {
  fetchEmployeeDesk,
  fetchEmployeeSessions,
  startEmployeeSession,
  type EmployeeDeskItem,
  type EmployeeDeskSessionItem,
} from '../../api/employee-desk';
import { translateByErrorCode } from '../../utils/error';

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
}

/** 历史会话面板三态（error 态自带重试入口）。 */
export type EmployeeHistoryState = 'loading' | 'ready' | 'empty' | 'error';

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

export function useEmployeeDesk({ onStarted, onRefresh, failureMessage }: UseEmployeeDeskOptions) {
  const [employees, setEmployees] = useState<EmployeeDeskItem[]>([]);
  const [draft, setDraft] = useState<EmployeeDeskItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [historySessions, setHistorySessions] = useState<EmployeeDeskSessionItem[]>([]);
  const [historyState, setHistoryState] = useState<EmployeeHistoryState>('loading');
  // 竞态序号：切员工 / 退出草稿时递增，丢弃上一次未落地的历史响应。
  const historySeqRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    void fetchEmployeeDesk()
      .then((desk) => {
        if (cancelled) return;
        setEmployees(desk.data ?? []);
      })
      .catch(() => {
        // 列表读失败不挡住通用会话路径；空态整块不渲染，重试由会话列表刷新承担。
        if (!cancelled) setEmployees([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadHistory = useCallback((employee: EmployeeDeskItem) => {
    const seq = ++historySeqRef.current;
    setHistoryState('loading');
    void fetchEmployeeSessions(employee.employeeId, { pageSize: 20 })
      .then((list) => {
        if (historySeqRef.current !== seq) return;
        const items = list.data ?? [];
        setHistorySessions(items);
        setHistoryState(items.length > 0 ? 'ready' : 'empty');
      })
      .catch(() => {
        if (historySeqRef.current !== seq) return;
        // 历史读失败不阻塞提交：留在错误态给重试，不把错误冒泡到主路径。
        setHistorySessions([]);
        setHistoryState('error');
      });
  }, []);

  const clearHistory = useCallback(() => {
    historySeqRef.current += 1;
    setHistorySessions([]);
    setHistoryState('loading');
  }, []);

  const selectEmployee = useCallback(
    (employee: EmployeeDeskItem) => {
      setDraft(employee);
      setError(null);
      loadHistory(employee);
    },
    [loadHistory],
  );

  const exitEmployee = useCallback(() => {
    setDraft(null);
    setError(null);
    clearHistory();
  }, [clearHistory]);

  const clearDraft = useCallback(() => {
    setDraft(null);
    setError(null);
    clearHistory();
  }, [clearHistory]);

  /**
   * 恢复一条历史会话：把 sessionId 交给页面既有的 restore 路径，并退出草稿态。
   */
  const restoreEmployeeSession = useCallback(
    (sessionId: string) => {
      onStarted(sessionId);
      setDraft(null);
      clearHistory();
      onRefresh?.();
    },
    [onStarted, onRefresh, clearHistory],
  );

  const retryHistory = useCallback(() => {
    if (draft) loadHistory(draft);
  }, [draft, loadHistory]);

  /**
   * 员工草稿态提交：走员工工位闸门，不再调通用 chat-sessions；
   * 成功后 `onStarted(sessionId)` 沿用既有时间线渲染。
   * 失败优先按 `errorCode` 取 `err.<CODE>` 本地化词条；取不到才回落通用
   * `failureMessage`，绝不把原始码渲染给用户。
   */
  const startEmployee = useCallback(
    async (employee: EmployeeDeskItem, composer: ComposerDraft) => {
      setError(null);
      try {
        const started = await startEmployeeSession(employee.employeeId, {
          prompt: composer.prompt.trim(),
        });
        onStarted(started.sessionId);
        setDraft(null);
        clearHistory();
        onRefresh?.();
      } catch (err) {
        const localized = translateByErrorCode(extractErrorData(err));
        setError(localized ?? failureMessage);
      }
    },
    [onStarted, onRefresh, failureMessage, clearHistory],
  );

  return {
    employees,
    draft,
    error,
    historySessions,
    historyState,
    selectEmployee,
    exitEmployee,
    clearDraft,
    restoreEmployeeSession,
    retryHistory,
    startEmployee,
  };
}
