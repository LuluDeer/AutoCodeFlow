/**
 * R80-U3（D-6）会话不可访问终态页 —— 受控展示组件（不取数、不持有状态）。
 *
 * 语义：会话已删 / 权限撤销 / 登录失效时，**替代**整个会话面（不展示旧缓存冒充正常），
 * 给一句人话原因 + 一个主操作（返回会话列表 / 重新登录）。
 * `role="alert"` 让读屏用户也能感知「这个会话打不开了」。
 */
import React from 'react';
import { Badge, Button } from '../ui';
import { tEmployee, type EmployeeTextKey } from './texts';
import {
  EMPLOYEE_SESSION_TERMINAL_TESTID,
  sessionTerminalView,
  type SessionTerminalKind,
} from './employee-session-terminal';

export interface SessionTerminalNoticeProps {
  kind: SessionTerminalKind;
  /** 返回会话列表（gone / forbidden 的主操作）。 */
  onBackToList?: () => void;
  /** 重新登录（auth 的主操作；缺省时不渲染假按钮）。 */
  onRelogin?: () => void;
}

export function SessionTerminalNotice({
  kind,
  onBackToList,
  onRelogin,
}: SessionTerminalNoticeProps): React.JSX.Element {
  const view = sessionTerminalView(kind);
  const title = tEmployee(view.titleKey as EmployeeTextKey);
  const body = tEmployee(view.bodyKey as EmployeeTextKey);
  return (
    <div
      role="alert"
      data-testid={EMPLOYEE_SESSION_TERMINAL_TESTID}
      data-terminal-kind={kind}
      className="mx-auto my-8 flex w-full max-w-md flex-col items-center gap-3 rounded-card border border-border-default bg-panel px-5 py-6 text-center"
    >
      <Badge tone={kind === 'auth' ? 'warning' : 'danger'}>
        {tEmployee('employee.session.terminal.badge')}
      </Badge>
      <h3 className="text-ui-sm font-semibold text-fg-primary">{title}</h3>
      <p className="text-ui-xs leading-relaxed text-fg-secondary">{body}</p>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        {view.primary === 'relogin' && onRelogin ? (
          <Button type="button" variant="primary" size="sm" data-testid="employee-session-terminal-relogin" onClick={onRelogin}>
            {tEmployee('employee.session.terminal.relogin')}
          </Button>
        ) : null}
        {onBackToList ? (
          <Button
            type="button"
            variant={view.primary === 'relogin' ? 'secondary' : 'primary'}
            size="sm"
            data-testid="employee-session-terminal-back"
            onClick={onBackToList}
          >
            {tEmployee('employee.session.terminal.back')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export default SessionTerminalNotice;
