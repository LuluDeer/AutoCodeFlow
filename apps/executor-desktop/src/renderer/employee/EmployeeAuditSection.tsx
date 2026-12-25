/**
 * C3（Wave 25）员工抽屉「活动记录」小节（只读）。
 *
 * 数据源：acfConsole:employeeAuditResource（main/acf-console/employee-audit.ts）。
 * 只读：没有任何写按钮/编辑入口。分页 20 条 +「加载更多」；403 单独显示
 * 「无权限查看该员工的活动记录」，绝不降级成「暂无活动记录」。
 *
 * 文案边界：这是「员工与授权的活动记录」，**不含 agent session 审计**
 * （后端受控读面的资源白名单里没有 agent session）。
 *
 * 生命周期纪律（同 EmployeeProactiveSection）：active=false 不发请求；
 * 切员工先清空状态并 ++seq 作废在途响应（防串号）。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatLocaleDateTime } from '../i18n';
import { Badge, Button, Spinner } from '../ui';
import {
  EMPLOYEE_AUDIT_PAGE_SIZE,
  employeeAuditOutcome,
  hasMoreEmployeeAudit,
  mergeEmployeeAuditItems,
  type EmployeeAuditItemView,
  type EmployeeAuditQuery,
} from './employee-audit-view';

/** 可注入桥（selftest 用）；默认走 window.electronAPI.acfConsole.employeeAuditResource。 */
export interface EmployeeAuditApi {
  /** 返回 main 的原始 IPC 包络 {ok:true,data}|{ok:false,error,status?}。 */
  loadPage: (query: EmployeeAuditQuery) => Promise<unknown>;
}

export interface EmployeeAuditSectionProps {
  employeeId: string;
  /** 面板是否在前台；false 时不发任何请求。 */
  active?: boolean;
  /** 可注入桥（selftest）；默认走 preload 的 acfConsole.employeeAuditResource。 */
  api?: EmployeeAuditApi;
}

function defaultLoadPage(query: EmployeeAuditQuery): Promise<unknown> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('活动记录通道不可用'));
  }
  const host = (
    window as unknown as { electronAPI?: { acfConsole?: Record<string, unknown> } }
  ).electronAPI;
  const fn = host?.acfConsole?.employeeAuditResource;
  if (typeof fn !== 'function') {
    return Promise.reject(new Error('活动记录通道不可用'));
  }
  return Promise.resolve((fn as (input: unknown) => unknown)(query));
}

const defaultApi: EmployeeAuditApi = {
  loadPage: (query) => defaultLoadPage(query),
};

function errorText(err: unknown): string {
  if (err instanceof Error && err.message.trim() !== '') return err.message;
  if (typeof err === 'string' && err.trim() !== '') return err;
  return '加载活动记录失败';
}

function renderAuditRow(item: EmployeeAuditItemView): React.JSX.Element {
  return (
    <li
      key={item.id}
      data-testid="employee-audit-row"
      data-result={item.result}
      className="rounded-lg border border-border-subtle bg-card/60 px-2.5 py-2"
    >
      <div className="flex items-start gap-1.5 text-ui-xs">
        <span className="min-w-0 flex-1 break-words font-medium text-fg-primary">
          {item.actionLabel ?? item.action}
        </span>
        <Badge tone={item.resultTone} size="sm" className="shrink-0">
          {item.resultLabel}
        </Badge>
      </div>
      {item.actionLabel ? (
        <p className="mt-0.5 break-all font-mono text-ui-xs text-fg-subtle">{item.action}</p>
      ) : null}
      <p className="mt-1 text-ui-xs text-fg-subtle">
        操作者：{item.operator}
        {item.createdAt ? ` · ${formatLocaleDateTime(new Date(item.createdAt))}` : ''}
      </p>
    </li>
  );
}

export default function EmployeeAuditSection({
  employeeId,
  active = true,
  api = defaultApi,
}: EmployeeAuditSectionProps): React.JSX.Element {
  const [items, setItems] = useState<EmployeeAuditItemView[] | null>(null);
  const [total, setTotal] = useState(0);
  const [nextPage, setNextPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const aliveRef = useRef(true);
  const seqRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  // 换员工：作废在途响应并清空上一位员工的行（防串号）。
  useEffect(() => {
    seqRef.current += 1;
    setItems(null);
    setTotal(0);
    setNextPage(1);
    setError(null);
    setForbidden(false);
    setLoading(false);
  }, [employeeId, api]);

  const load = useCallback(
    async (page: number): Promise<void> => {
      if (!active) return;
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      try {
        const raw = await api.loadPage({
          resource: 'employee',
          resourceId: employeeId,
          page,
          pageSize: EMPLOYEE_AUDIT_PAGE_SIZE,
        });
        if (!aliveRef.current || seq !== seqRef.current) return;
        const outcome = employeeAuditOutcome(raw);
        if (outcome.kind === 'forbidden') {
          setForbidden(true);
          setItems(null);
          setTotal(0);
          return;
        }
        if (outcome.kind === 'error') {
          setError(outcome.message);
          return;
        }
        setForbidden(false);
        setItems((prev) =>
          page === 1
            ? outcome.page.items
            : mergeEmployeeAuditItems(prev, outcome.page.items),
        );
        setTotal(outcome.page.total);
        setNextPage(page + 1);
      } catch (err: unknown) {
        if (!aliveRef.current || seq !== seqRef.current) return;
        setError(errorText(err));
      } finally {
        if (aliveRef.current && seq === seqRef.current) setLoading(false);
      }
    },
    [active, api, employeeId],
  );

  // active 门禁：面板不在前台不发请求；切回前台时重读一次第一页。
  useEffect(() => {
    if (!active) {
      seqRef.current += 1;
      setLoading(false);
      return;
    }
    void load(1);
  }, [active, load]);

  const initialLoading = items === null && loading && !forbidden && error === null;
  const showMore = items !== null && hasMoreEmployeeAudit(items.length, total);

  return (
    <section data-testid="employee-audit-section" className="space-y-1.5">
      <div className="flex items-center gap-2">
        <h3 className="text-ui-xs font-semibold text-fg-secondary">活动记录</h3>
        {items !== null && !forbidden ? (
          <span className="ml-auto text-ui-xs text-fg-subtle">共 {total} 条</span>
        ) : null}
      </div>
      <p className="text-ui-xs text-fg-subtle">员工与授权的活动记录（不含会话审计）</p>

      {forbidden ? (
        <p data-testid="employee-audit-forbidden" className="text-ui-xs text-fg-muted">
          无权限查看该员工的活动记录
        </p>
      ) : initialLoading ? (
        <p className="flex items-center gap-2 text-ui-xs text-fg-muted">
          <Spinner size="xs" /> 加载中…
        </p>
      ) : items === null && error !== null ? (
        <div className="space-y-1">
          <p data-testid="employee-audit-error" className="text-ui-xs text-danger">
            {error}
          </p>
          <Button
            size="xs"
            variant="secondary"
            disabled={!active || loading}
            onClick={() => void load(nextPage)}
          >
            重试
          </Button>
        </div>
      ) : items === null ? null : items.length === 0 && error === null ? (
        <p data-testid="employee-audit-empty" className="text-ui-xs text-fg-muted">
          暂无活动记录
        </p>
      ) : (
        <>
          <ul className="space-y-1.5">{items.map(renderAuditRow)}</ul>
          {error !== null ? (
            <div className="space-y-1">
              <p data-testid="employee-audit-error" className="text-ui-xs text-danger">
                {error}
              </p>
              <Button
                size="xs"
                variant="secondary"
                disabled={!active || loading}
                onClick={() => void load(nextPage)}
              >
                重试
              </Button>
            </div>
          ) : null}
          {showMore ? (
            <Button
              size="xs"
              variant="ghost"
              data-testid="employee-audit-load-more"
              disabled={!active || loading}
              onClick={() => void load(nextPage)}
            >
              {loading ? '加载中…' : '加载更多'}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
