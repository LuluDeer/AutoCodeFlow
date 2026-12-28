/**
 * 数字员工模块共享小件（ADR-054）：左栏页签/加载态类型、
 * 最近动态一句话与就地错误条，供 EmployeeModule 及其子组件共用。
 */
import React from 'react';
import { Button } from '../ui';
import type { EmployeeView } from './model';
import { tEmployee } from './texts';

export type LeftTab = 'mine' | 'discover' | 'requests';

export interface LoadState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

export function initialLoad<T>(): LoadState<T> {
  return { data: null, loading: false, error: null };
}

/** 最近动态一句话：只用真实字段推导（lastActiveAt/threadCount），不编造内容。 */
export function activityLine(employee: EmployeeView): string {
  if (!employee.lastActiveAt && employee.threadCount === 0) {
    return tEmployee('employee.colleagues.activityNever');
  }
  const parts: string[] = [];
  if (employee.lastActiveAt) {
    const date = new Date(employee.lastActiveAt);
    if (Number.isFinite(date.getTime())) {
      parts.push(
        tEmployee(
          'employee.colleagues.activityRecent',
          date.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' }),
        ),
      );
    }
  }
  if (employee.threadCount > 0) parts.push(tEmployee('employee.colleagues.chatted', employee.threadCount));
  return parts.join(' · ') || tEmployee('employee.colleagues.activityNever');
}

export function InlineError({
  message,
  onRetry,
}: {
  message: string | null;
  onRetry?: () => void;
}): React.JSX.Element | null {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-xs text-fg-primary"
    >
      <span className="min-w-0">{message}</span>
      {onRetry ? (
        <Button type="button" variant="ghost" size="xs" onClick={onRetry} className="shrink-0">
          {tEmployee('employee.action.retry')}
        </Button>
      ) : null}
    </div>
  );
}
