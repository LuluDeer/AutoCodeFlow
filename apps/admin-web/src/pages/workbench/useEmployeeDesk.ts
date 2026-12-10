import { useCallback, useEffect, useState } from 'react';
import type { ComposerDraft } from '../../components/workbench/WorkbenchComposer';
import { fetchEmployeeDesk, startEmployeeSession, type EmployeeDeskItem } from '../../api/employee-desk';

/**
 * 员工工位 v1：工作台「我的员工」状态与行为，从 WorkbenchPage 抽出的独立 hook。
 *
 * 职责：
 *  · 一次性加载我的可用员工列表（失败不挡通用会话路径，空态整块不渲染）；
 *  · 持有 `employees` / `draft`（员工会话草稿）/ `error` 三个状态；
 *  · `selectEmployee` 只进草稿态、不发建会话请求；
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
  /** 本地解析后的提交失败文案。 */
  failureMessage: string;
}

export function useEmployeeDesk({ onStarted, onRefresh, failureMessage }: UseEmployeeDeskOptions) {
  const [employees, setEmployees] = useState<EmployeeDeskItem[]>([]);
  const [draft, setDraft] = useState<EmployeeDeskItem | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const selectEmployee = useCallback((employee: EmployeeDeskItem) => {
    setDraft(employee);
    setError(null);
  }, []);

  const exitEmployee = useCallback(() => {
    setDraft(null);
    setError(null);
  }, []);

  const clearDraft = useCallback(() => {
    setDraft(null);
    setError(null);
  }, []);

  /**
   * 员工草稿态提交：走员工工位闸门，不再调通用 chat-sessions；
   * 成功后 `onStarted(sessionId)` 沿用既有时间线渲染。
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
        onRefresh?.();
      } catch {
        setError(failureMessage);
      }
    },
    [onStarted, onRefresh, failureMessage],
  );

  return {
    employees,
    draft,
    error,
    selectEmployee,
    exitEmployee,
    clearDraft,
    startEmployee,
  };
}
