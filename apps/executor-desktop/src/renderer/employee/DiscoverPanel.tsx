/**
 * 数字员工左栏「发现 / 申请」面板（ADR-054）：目录行含授权状态与
 * 申请入口（理由就地填写）；申请面板列我的申请并可撤回待批申请。
 * 纯展示 + 回调，数据与动作在 useEmployeeDesk。
 */
import React from 'react';
import { Badge, Button, Input, Spinner } from '../ui';
import type { AccessRequestView, DirectoryEmployeeView } from './model';
import EmployeeAvatar from './Avatar';
import { InlineError, type LoadState } from './shared';
import { tEmployee, type EmployeeTextKey } from './texts';

export interface DiscoverPanelProps {
  directory: LoadState<DirectoryEmployeeView[]>;
  busy: string | null;
  applyFor: string | null;
  applyReason: string;
  onApplyReasonChange: (reason: string) => void;
  onBeginApply: (employeeId: string) => void;
  onCancelApply: () => void;
  onSubmitApply: (employeeId: string) => void;
  onRetry: () => void;
}

export function DiscoverPanel({
  directory,
  busy,
  applyFor,
  applyReason,
  onApplyReasonChange,
  onBeginApply,
  onCancelApply,
  onSubmitApply,
  onRetry,
}: DiscoverPanelProps): React.JSX.Element {
  return (
    <>
      <InlineError message={directory.error} onRetry={onRetry} />
      {directory.loading && !directory.data ? (
        <p className="flex items-center gap-2 py-4 text-ui-xs text-fg-muted">
          <Spinner size="xs" /> {tEmployee('employee.action.loading')}
        </p>
      ) : (directory.data ?? []).length === 0 && !directory.error ? (
        <p className="py-4 text-center text-ui-xs text-fg-muted">
          {tEmployee('employee.discover.empty')}
        </p>
      ) : (
        (directory.data ?? []).map((employee) => (
          <div key={employee.employeeId} className="rounded-lg px-2 py-2 hover:bg-subtle">
            <div className="flex items-center gap-2.5">
              <EmployeeAvatar name={employee.name} avatar={employee.avatar} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-ui-sm font-medium text-fg-primary">
                  {employee.name}
                </div>
                <div className="truncate text-ui-xs text-fg-muted">
                  {employee.title ?? ''}
                  {employee.title ? ' · ' : ''}
                  {tEmployee('employee.mine.capabilities', employee.capabilities.length)}
                </div>
              </div>
              <Badge
                tone={
                  employee.grantState === 'granted'
                    ? 'success'
                    : employee.grantState === 'pending'
                      ? 'warning'
                      : 'neutral'
                }
              >
                {tEmployee(`employee.grant.${employee.grantState}` as EmployeeTextKey)}
              </Badge>
            </div>
            {employee.grantState === 'none' ? (
              applyFor === employee.employeeId ? (
                <div className="mt-2 space-y-1.5 pl-10">
                  <Input
                    value={applyReason}
                    onChange={(e) => onApplyReasonChange(e.target.value)}
                    placeholder={tEmployee('employee.discover.reasonPlaceholder')}
                    maxLength={500}
                    className="h-7 text-ui-xs"
                  />
                  <div className="flex gap-1.5">
                    <Button
                      type="button"
                      variant="primary"
                      size="xs"
                      disabled={busy !== null}
                      onClick={() => onSubmitApply(employee.employeeId)}
                    >
                      {tEmployee('employee.discover.submit')}
                    </Button>
                    <Button type="button" variant="ghost" size="xs" onClick={onCancelApply}>
                      {tEmployee('employee.discover.cancelApply')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="mt-1.5 pl-10">
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    onClick={() => onBeginApply(employee.employeeId)}
                  >
                    {tEmployee('employee.discover.apply')}
                  </Button>
                </div>
              )
            ) : null}
          </div>
        ))
      )}
    </>
  );
}

export interface RequestsPanelProps {
  requests: LoadState<AccessRequestView[]>;
  busy: string | null;
  onCancelRequest: (requestId: string) => void;
  onRetry: () => void;
}

export function RequestsPanel({
  requests,
  busy,
  onCancelRequest,
  onRetry,
}: RequestsPanelProps): React.JSX.Element {
  return (
    <>
      <InlineError message={requests.error} onRetry={onRetry} />
      {requests.loading && !requests.data ? (
        <p className="flex items-center gap-2 py-4 text-ui-xs text-fg-muted">
          <Spinner size="xs" /> {tEmployee('employee.action.loading')}
        </p>
      ) : (requests.data ?? []).length === 0 && !requests.error ? (
        <p className="py-4 text-center text-ui-xs text-fg-muted">
          {tEmployee('employee.requests.empty')}
        </p>
      ) : (
        (requests.data ?? []).map((request) => (
          <div key={request.id} className="rounded-lg px-2 py-2 hover:bg-subtle">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-ui-sm font-medium text-fg-primary">
                {request.employeeName}
              </span>
              <Badge
                tone={
                  request.status === 'approved'
                    ? 'success'
                    : request.status === 'pending'
                      ? 'warning'
                      : request.status === 'rejected'
                        ? 'danger'
                        : 'neutral'
                }
              >
                {tEmployee(`employee.requestStatus.${request.status}` as EmployeeTextKey)}
              </Badge>
            </div>
            {request.reason ? (
              <p className="mt-0.5 truncate text-ui-xs text-fg-muted">{request.reason}</p>
            ) : null}
            {request.decisionNote ? (
              <p className="mt-0.5 truncate text-ui-xs text-fg-muted">{request.decisionNote}</p>
            ) : null}
            {request.status === 'pending' ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="mt-1"
                disabled={busy !== null}
                onClick={() => onCancelRequest(request.id)}
              >
                {tEmployee('employee.requests.cancel')}
              </Button>
            ) : null}
          </div>
        ))
      )}
    </>
  );
}
