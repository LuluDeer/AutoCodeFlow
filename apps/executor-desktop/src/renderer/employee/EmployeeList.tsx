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
              'flex w-full items-center gap-1 rounded-lg px-2 py-2 text-left transition-colors',
              selectedId === employee.employeeId ? 'bg-accent-soft ring-1 ring-inset ring-accent/25' : 'hover:bg-subtle',
            )}
          >
            <button
              type="button"
              onClick={() => onSelect(employee.employeeId)}
              title={[employee.name, employee.title, activityLine(employee)].filter(Boolean).join(' · ')}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md text-left"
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
              aria-pressed={employee.favorite}
              title={tEmployee(employee.favorite ? 'employee.mine.unfavorite' : 'employee.mine.favorite')}
              onClick={() => onToggleFavorite(employee)}
              className={cn(
                'inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-menu-hover',
                employee.favorite
                  ? 'text-warning'
                  : 'text-fg-muted hover:text-warning',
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
    <aside className="flex min-h-0 min-w-0 flex-col border-r border-border-subtle bg-sidebar/40">
      <div className="shrink-0 space-y-2 px-3 pb-2 pt-2.5">
        <div
          className="flex items-center gap-1 rounded-lg border border-border-subtle bg-card/60 p-0.5"
          role="tablist"
          aria-label={tEmployee('employee.module.title')}
        >
          {(['mine', 'discover', 'requests'] as LeftTab[]).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={leftTab === tab}
              tabIndex={leftTab === tab ? 0 : -1}
              onClick={() => onLeftTabChange(tab)}
              onKeyDown={(event) => {
                const list = event.currentTarget.parentElement;
                if (!list) return;
                const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
                const index = tabs.indexOf(event.currentTarget);
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                  : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length
                  : event.key === 'ArrowRight' ? (index + 1) % tabs.length : null;
                if (next === null) return;
                event.preventDefault();
                tabs[next]?.focus();
                tabs[next]?.click();
              }}
              className={cn(
                'min-h-8 min-w-0 flex-1 cursor-pointer rounded-md px-1 py-1 text-center text-ui-xs font-medium transition-colors [overflow-wrap:anywhere]',
                leftTab === tab
                  ? 'bg-card-selected text-fg-primary shadow-2xs'
                  : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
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
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) onSearchSubmit();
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
      <div className="mt-auto max-h-[38%] shrink-0 overflow-y-auto border-t border-border-subtle bg-panel/70 px-3 py-2 [&_span:has(>code)>span]:shrink-0">
        <PersonalNodeCard active={active} authenticated />
      </div>
    </aside>
  );
}
