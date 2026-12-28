/**
 * 数字员工详情（ADR-054，宽屏内联、窄屏模态）：关于这位同事、
 * 今日额度、能做的事、通知中心、主动汇报与正在跟进的任务板。纯展示 + 重试回调，
 * 数据与动作在 useEmployeeDesk；通知中心（C6）/ 主动汇报（C3）小节自持读面。
 */
import React from 'react';
import { X } from 'lucide-react';
import { Dialog, DialogTitle, SheetContent, Spinner, cn } from '../ui';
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
  /** 窄屏抽屉展开态；宽屏下内联展示。 */
  mobileOpen?: boolean;
  /** 窄屏抽屉关闭回调。 */
  onClose?: () => void;
  onRestoreFocus?: () => void;
}

export default function EmployeeDrawer({
  selected,
  taskBoard,
  onRetry,
  active = true,
  onOpenSession,
  mobileOpen = false,
  onClose,
  onRestoreFocus,
}: EmployeeDrawerProps): React.JSX.Element {
  const title = selected ? tEmployee('employee.detail.about', selected.name) : tEmployee('employee.module.title');
  const content = (
    <aside
      data-testid="employee-drawer"
      aria-label={title}
      className={cn(
        'min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-3 [overflow-wrap:anywhere] [&>section]:border-t [&>section]:border-border-subtle [&>section]:pt-3',
        !mobileOpen && 'border-l border-border-subtle bg-sidebar/30',
      )}
    >
      {!selected ? (
        <p className="text-ui-xs text-fg-muted">{tEmployee('employee.detail.selectHint')}</p>
      ) : (
        <>
          <div className="flex items-center gap-2.5">
            <EmployeeAvatar name={selected.name} avatar={selected.avatar} />
            <div className="min-w-0">
              <h3 className="text-ui-sm font-semibold text-fg-primary">
                {mobileOpen ? selected.name : title}
              </h3>
              <p className="truncate text-ui-xs text-fg-muted">
                {selected.title ?? activityLine(selected)}
              </p>
            </div>
          </div>
          <div className="space-y-1.5 text-ui-xs text-fg-secondary">
            <p className="font-medium tabular-nums">
              {selected.remainingDailyRuns === null
                ? tEmployee('employee.mine.unlimited')
                : tEmployee('employee.mine.remaining', selected.remainingDailyRuns)}
            </p>
            <WorkScheduleLine employeeId={selected.employeeId} active={active} />
          </div>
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
                      <span className="min-w-0 font-medium text-fg-primary">{item.entityType}</span>
                      <span className="ml-auto shrink-0 text-fg-muted">
                        {tEmployee('employee.detail.taskBoardVersion', item.version)}
                      </span>
                    </div>
                    <code className="mt-1 block select-text font-mono text-ui-xs text-fg-secondary">{item.entityId}</code>
                    <dl className="mt-2 space-y-0.5">
                      {Object.entries(item.state)
                        .slice(0, 6)
                        .map(([key, value]) => (
                          <div key={key} className="flex gap-2 text-ui-xs">
                            <dt className="max-w-[45%] shrink-0 text-fg-muted">{key}</dt>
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
  if (!mobileOpen) return content;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <SheetContent
        className="w-[min(360px,90vw)]"
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          if (!onRestoreFocus) return;
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
          <DialogTitle className="min-w-0 truncate text-ui-sm">{title}</DialogTitle>
          <button
            type="button"
            data-testid="employee-drawer-close"
            aria-label={tEmployee('employee.action.closeDetails')}
            onClick={onClose}
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-secondary transition-colors hover:bg-menu-hover hover:text-fg-primary"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        {content}
      </SheetContent>
    </Dialog>
  );
}
