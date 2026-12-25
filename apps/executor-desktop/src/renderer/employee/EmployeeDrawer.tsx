/**
 * 数字员工右栏抽屉（ADR-054，xl 宽屏显示）：关于这位同事、
 * 今日额度、能做的事、通知中心、主动汇报与正在跟进的任务板。纯展示 + 重试回调，
 * 数据与动作在 useEmployeeDesk；通知中心（C6）/ 主动汇报（C3）小节自持读面。
 */
import React from 'react';
import { Spinner } from '../ui';
import type { EmployeeView, TaskBoardItemView } from './model';
import EmployeeAvatar from './Avatar';
import EmployeeAuditSection from './EmployeeAuditSection';
import EmployeeNotificationCenter from './EmployeeNotificationCenter';
import EmployeeProactiveSection from './EmployeeProactiveSection';
import WorkScheduleLine from './WorkScheduleLine';
import { InlineError, activityLine, type LoadState } from './shared';
import { tEmployee } from './texts';

export interface EmployeeDrawerProps {
  selected: EmployeeView | null;
  taskBoard: LoadState<TaskBoardItemView[]>;
  onRetry: () => void;
  /** 面板是否在前台（lead 在 EmployeeModule 传 active）；默认 true。 */
  active?: boolean;
  /**
   * 打开员工会话（C6 通知中心点条目跳转用）。抽屉自身没有会话打开能力，
   * 由 EmployeeModule 的 desk.openSession 注入；不传时通知中心只展示不跳转。
   */
  onOpenSession?: (sessionId: string) => void;
}

export default function EmployeeDrawer({
  selected,
  taskBoard,
  onRetry,
  active = true,
  onOpenSession,
}: EmployeeDrawerProps): React.JSX.Element {
  return (
    <aside className="hidden min-h-0 flex-col gap-4 overflow-y-auto border-l border-border-subtle px-4 py-3 xl:flex">
      {!selected ? (
        <p className="text-ui-xs text-fg-muted">{tEmployee('employee.detail.selectHint')}</p>
      ) : (
        <>
          <div className="flex items-center gap-2.5">
            <EmployeeAvatar name={selected.name} avatar={selected.avatar} />
            <div className="min-w-0">
              <h3 className="truncate text-ui-sm font-semibold text-fg-primary">
                {tEmployee('employee.detail.about', selected.name)}
              </h3>
              <p className="truncate text-ui-xs text-fg-muted">
                {selected.title ?? activityLine(selected)}
              </p>
            </div>
          </div>
          <p className="text-ui-xs text-fg-muted">
            {tEmployee('employee.detail.quota')}：
            {selected.remainingDailyRuns === null
              ? tEmployee('employee.mine.unlimited')
              : tEmployee('employee.mine.remaining', selected.remainingDailyRuns)}
          </p>
          <WorkScheduleLine employeeId={selected.employeeId} active={active} />
          <section>
            <h3 className="mb-2 text-ui-xs font-semibold text-fg-secondary">
              {tEmployee('employee.detail.canDo')}
            </h3>
            {selected.capabilities.length === 0 ? (
              <p className="text-ui-xs text-fg-muted">
                {tEmployee('employee.detail.capabilitiesEmpty')}
              </p>
            ) : (
              <ul className="space-y-1">
                {selected.capabilities.map((cap) => (
                  <li key={cap.key} className="text-ui-xs text-fg-secondary">
                    {cap.label}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <EmployeeNotificationCenter
            employeeId={selected.employeeId}
            active={active}
            {...(onOpenSession ? { onOpenSession } : {})}
          />
          <EmployeeProactiveSection employeeId={selected.employeeId} active={active} />
          <section>
            <h3 className="mb-2 text-ui-xs font-semibold text-fg-secondary">
              {tEmployee('employee.detail.following')}
            </h3>
            <InlineError message={taskBoard.error} onRetry={onRetry} />
            {taskBoard.loading && !taskBoard.data ? (
              <p className="flex items-center gap-2 text-ui-xs text-fg-muted">
                <Spinner size="xs" /> {tEmployee('employee.action.loading')}
              </p>
            ) : (taskBoard.data ?? []).length === 0 && !taskBoard.error ? (
              <p className="text-ui-xs text-fg-muted">
                {tEmployee('employee.detail.followingEmpty')}
              </p>
            ) : (
              <ul className="space-y-2">
                {(taskBoard.data ?? []).map((item) => (
                  <li
                    key={item.id}
                    className="rounded-lg border border-border-subtle bg-card/60 px-2.5 py-2"
                  >
                    <div className="flex items-center gap-2 text-ui-xs">
                      <span className="font-medium text-fg-primary">{item.entityType}</span>
                      <code className="font-mono text-fg-secondary">{item.entityId}</code>
                      <span className="ml-auto text-fg-subtle">
                        {tEmployee('employee.detail.taskBoardVersion', item.version)}
                      </span>
                    </div>
                    <dl className="mt-1 space-y-0.5">
                      {Object.entries(item.state)
                        .slice(0, 6)
                        .map(([key, value]) => (
                          <div key={key} className="flex gap-2 text-ui-xs">
                            <dt className="shrink-0 text-fg-subtle">{key}</dt>
                            <dd className="min-w-0 truncate text-fg-secondary">
                              {typeof value === 'string' || typeof value === 'number'
                                ? String(value)
                                : JSON.stringify(value)}
                            </dd>
                          </div>
                        ))}
                    </dl>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <EmployeeAuditSection employeeId={selected.employeeId} active={active} />
        </>
      )}
    </aside>
  );
}
