/**
 * 数字员工左栏（ADR-054）：我的/发现/申请页签 + 发现搜索 +
 * 同事列表（姓名为主、岗位为辅、最近动态一句话、收藏星）+
 * 本机节点状态。发现/申请列表见 DiscoverPanel；数据与动作在 useEmployeeDesk。
 */
import React from 'react';
import { Search, Star } from 'lucide-react';
import PersonalNodeCard from '../acf-console/components/PersonalNodeCard';
import { Button, Input, Spinner, cn } from '../ui';
import type { AccessRequestView, DirectoryEmployeeView, EmployeeView } from './model';
import EmployeeAvatar from './Avatar';
import { DiscoverPanel, RequestsPanel } from './DiscoverPanel';
import { InlineError, activityLine, type LeftTab, type LoadState } from './shared';
import { tEmployee, type EmployeeTextKey } from './texts';

export interface EmployeeListProps {
  active: boolean;
  leftTab: LeftTab;
  onLeftTabChange: (tab: LeftTab) => void;
  search: string;
  onSearchChange: (search: string) => void;
  onSearchSubmit: () => void;
  mine: LoadState<EmployeeView[]>;
  directory: LoadState<DirectoryEmployeeView[]>;
  requests: LoadState<AccessRequestView[]>;
  selectedId: string | null;
  busy: string | null;
  applyFor: string | null;
  applyReason: string;
  onApplyReasonChange: (reason: string) => void;
  onSelect: (employeeId: string) => void;
  onToggleFavorite: (employee: EmployeeView) => void;
  onBeginApply: (employeeId: string) => void;
  onCancelApply: () => void;
  onSubmitApply: (employeeId: string) => void;
  onCancelRequest: (requestId: string) => void;
  onRetryMine: () => void;
  onRetryDirectory: () => void;
  onRetryRequests: () => void;
}

function MineList({
  mine,
  selectedId,
  busy,
  onSelect,
  onToggleFavorite,
  onRetry,
  onGoDiscover,
}: {
  mine: LoadState<EmployeeView[]>;
  selectedId: string | null;
  busy: string | null;
  onSelect: (employeeId: string) => void;
  onToggleFavorite: (employee: EmployeeView) => void;
  onRetry: () => void;
  onGoDiscover: () => void;
}): React.JSX.Element {
  return (
    <>
      <InlineError message={mine.error} onRetry={onRetry} />
      {mine.loading && !mine.data ? (
        <p className="flex items-center gap-2 py-4 text-ui-xs text-fg-muted">
          <Spinner size="xs" /> {tEmployee('employee.action.loading')}
        </p>
      ) : (mine.data ?? []).length === 0 && !mine.error ? (
        <div className="space-y-2 py-4 text-center">
          <p className="text-ui-xs text-fg-muted">{tEmployee('employee.mine.empty')}</p>
          <Button type="button" variant="secondary" size="xs" onClick={onGoDiscover}>
            {tEmployee('employee.left.discover')}
          </Button>
        </div>
      ) : (
        (mine.data ?? []).map((employee) => (
          <div
            key={employee.employeeId}
            className={cn(
              'group flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors',
              selectedId === employee.employeeId ? 'bg-accent-soft/70' : 'hover:bg-subtle',
            )}
          >
            <button
              type="button"
              onClick={() => onSelect(employee.employeeId)}
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              aria-current={selectedId === employee.employeeId}
            >
              <EmployeeAvatar name={employee.name} avatar={employee.avatar} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui-sm font-medium text-fg-primary">
                  {employee.name}
                </span>
                <span className="block truncate text-ui-xs text-fg-muted">
                  {employee.title ? `${employee.title} · ` : ''}
                  {activityLine(employee)}
                </span>
              </span>
            </button>
            <button
              type="button"
              aria-label={
                employee.favorite
                  ? tEmployee('employee.mine.unfavorite')
                  : tEmployee('employee.mine.favorite')
              }
              disabled={busy !== null}
              onClick={() => onToggleFavorite(employee)}
              className={cn(
                'shrink-0 rounded p-1 transition-colors',
                employee.favorite
                  ? 'text-warning'
                  : 'text-fg-subtle opacity-0 hover:text-warning group-hover:opacity-100',
              )}
            >
              <Star
                className="size-3.5"
                fill={employee.favorite ? 'currentColor' : 'none'}
                aria-hidden="true"
              />
            </button>
          </div>
        ))
      )}
    </>
  );
}

export default function EmployeeList(props: EmployeeListProps): React.JSX.Element {
  const { active, leftTab, onLeftTabChange, search, onSearchChange, onSearchSubmit } = props;
  return (
    <aside className="flex min-h-0 flex-col border-r border-border-subtle">
      <div className="shrink-0 space-y-2 px-3 pb-2">
        <div className="flex gap-1" role="tablist" aria-label={tEmployee('employee.module.title')}>
          {(['mine', 'discover', 'requests'] as LeftTab[]).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={leftTab === tab}
              onClick={() => onLeftTabChange(tab)}
              className={cn(
                'rounded-full px-2.5 py-1 text-ui-xs font-medium transition-colors',
                leftTab === tab
                  ? 'bg-accent-soft text-accent'
                  : 'text-fg-muted hover:bg-subtle hover:text-fg-primary',
              )}
            >
              {tEmployee(`employee.left.${tab}` as EmployeeTextKey)}
            </button>
          ))}
        </div>
        {leftTab === 'discover' ? (
          <div className="flex gap-1.5">
            <Input
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onSearchSubmit();
              }}
              placeholder={tEmployee('employee.discover.searchPlaceholder')}
              className="h-7 flex-1 text-ui-xs"
            />
            <Button type="button" variant="secondary" size="xs" onClick={onSearchSubmit}>
              <Search className="size-3" aria-hidden="true" />
              {tEmployee('employee.discover.search')}
            </Button>
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-3">
        {leftTab === 'mine' ? (
          <MineList
            mine={props.mine}
            selectedId={props.selectedId}
            busy={props.busy}
            onSelect={props.onSelect}
            onToggleFavorite={props.onToggleFavorite}
            onRetry={props.onRetryMine}
            onGoDiscover={() => onLeftTabChange('discover')}
          />
        ) : null}
        {leftTab === 'discover' ? (
          <DiscoverPanel
            directory={props.directory}
            busy={props.busy}
            applyFor={props.applyFor}
            applyReason={props.applyReason}
            onApplyReasonChange={props.onApplyReasonChange}
            onBeginApply={props.onBeginApply}
            onCancelApply={props.onCancelApply}
            onSubmitApply={props.onSubmitApply}
            onRetry={props.onRetryDirectory}
          />
        ) : null}
        {leftTab === 'requests' ? (
          <RequestsPanel
            requests={props.requests}
            busy={props.busy}
            onCancelRequest={props.onCancelRequest}
            onRetry={props.onRetryRequests}
          />
        ) : null}
      </div>
      <div className="shrink-0 border-t border-border-subtle px-3 py-2">
        <PersonalNodeCard active={active} authenticated />
      </div>
    </aside>
  );
}
