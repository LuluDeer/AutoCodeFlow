/** 任务历史 V2 纯视图子组件。 */
import React from 'react';
import {
  ChevronDown, ChevronUp, Copy, ExternalLink, FileText, FolderOpen, MoreHorizontal, Search,
} from 'lucide-react';
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  IconButton, Input, NativeSelect, cn,
} from '../../ui';
import EmptyState from '../../components/EmptyState';
import { historyV2T } from './history-texts';
import { AdminAppsEntry } from './admin-apps-link';
import {
  type HistoryStatusFilter, type HistoryV2Record, formatDuration, formatTime, statusText,
} from './history-v2-data';

const STATUS_ORDER: ReadonlyArray<Exclude<HistoryStatusFilter, 'all'>> = ['running', 'success', 'failed', 'canceled', 'error'];
const STATUS_CLASS: Record<HistoryV2Record['status'], string> = {
  running: 'bg-info-soft text-info',
  success: 'bg-success-soft text-success',
  failed: 'bg-danger-soft text-danger',
  canceled: 'bg-warning-soft text-warning',
  error: 'bg-danger-soft text-danger',
};

function StatusBadge({ status }: { status: HistoryV2Record['status'] }) {
  return (
    <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-ui-xs font-medium', STATUS_CLASS[status])}>
      {statusText(status)}
    </span>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-ui-caption text-fg-muted">{label}</div>
      <div className="truncate text-ui-base font-medium tabular-nums text-fg-primary" title={value}>{value}</div>
    </div>
  );
}

export function HistoryRail(props: {
  records: HistoryV2Record[];
  selectedId: string | null;
  query: string;
  status: HistoryStatusFilter;
  busy: boolean;
  hasMore: boolean;
  hasAnyRecords: boolean;
  onQuery: (value: string) => void;
  onStatus: (value: HistoryStatusFilter) => void;
  onSelect: (record: HistoryV2Record) => void;
  onOlder: () => void;
  onClearFilters: () => void;
}): React.JSX.Element {
  return (
    <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-card border border-border-subtle bg-panel" data-testid="history-v2-rail">
      <div className="shrink-0 border-b border-border-subtle p-3">
        <div className="flex items-center gap-2 @min-[650px]:flex-col @min-[650px]:items-stretch">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-muted" aria-hidden="true" />
            <Input
              type="search"
              value={props.query}
              onChange={(event) => props.onQuery(event.target.value)}
              placeholder={historyV2T('historyV2.search')}
              aria-label={historyV2T('historyV2.search')}
              inputSize="sm"
              className="w-full pl-8"
              data-testid="history-v2-search"
            />
          </div>
          <NativeSelect
            value={props.status}
            onChange={(event) => props.onStatus(event.target.value as HistoryStatusFilter)}
            aria-label={historyV2T('historyV2.status.all')}
            selectSize="sm"
            className="w-[104px] shrink-0 @min-[650px]:w-full"
            data-testid="history-v2-status-filter"
          >
            <option value="all">{historyV2T('historyV2.status.all')}</option>
            {STATUS_ORDER.map((status) => (
              <option key={status} value={status}>{statusText(status)}</option>
            ))}
          </NativeSelect>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-2" data-testid="history-v2-list">
        {props.records.length === 0 ? (
          props.hasAnyRecords ? (
            <div className="flex flex-col items-center gap-2 px-3 py-6 text-center">
              <p className="text-ui-caption text-fg-muted">{historyV2T('historyV2.emptyFiltered')}</p>
              <Button type="button" size="xs" variant="secondary" onClick={props.onClearFilters} data-testid="history-v2-filter-clear">
                {historyV2T('historyV2.emptyFiltered.action')}
              </Button>
            </div>
          ) : props.busy ? (
            <p className="p-4 text-center text-ui-caption text-fg-muted" role="status">{historyV2T('historyV2.loading')}</p>
          ) : null
        ) : props.records.map((record) => (
          <button
            key={record.executionId}
            type="button"
            onClick={() => props.onSelect(record)}
            aria-pressed={props.selectedId === record.executionId}
            className={cn(
              'block w-full shrink-0 cursor-pointer rounded-control border border-transparent px-3 py-2 text-left transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
              props.selectedId === record.executionId ? 'border-accent/40 bg-card-selected' : 'hover:border-border-default hover:bg-subtle/60',
            )}
            data-testid="history-v2-row"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-ui-base font-medium leading-5 text-fg-primary" title={record.taskName}>{record.taskName}</span>
              <StatusBadge status={record.status} />
            </div>
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-ui-xs text-fg-muted tabular-nums">
              <span className="shrink-0">{formatTime(record.startTime)}</span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0">{formatDuration(record)}</span>
              {record.errorMessage || record.goal ? (
                <span className="flex min-w-[8ch] flex-1 items-center gap-1.5">
                  <span aria-hidden="true">·</span>
                  <span className="min-w-0 flex-1 truncate" title={record.errorMessage || record.goal}>{record.errorMessage || record.goal}</span>
                </span>
              ) : null}
            </div>
          </button>
        ))}
      </div>
      <div className="border-t border-border-subtle p-2">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="w-full"
          disabled={props.busy || !props.hasMore}
          onClick={props.onOlder}
          data-testid="history-v2-older"
        >
          {props.busy ? historyV2T('historyV2.loading') : props.hasMore ? historyV2T('historyV2.older') : historyV2T('historyV2.noMore')}
        </Button>
      </div>
    </section>
  );
}

function Section({ title, children, testId }: { title: string; children: React.ReactNode; testId: string }) {
  return (
    <section className="space-y-2 border-t border-border-subtle pt-4 first:border-t-0 first:pt-0" data-testid={testId}>
      <h3 className="text-ui-caption font-semibold uppercase tracking-wide text-fg-muted">{title}</h3>
      {children}
    </section>
  );
}

export function HistoryDetail(props: {
  record: HistoryV2Record | null;
  notice: string;
  logOpen: boolean;
  logLoading: boolean;
  logLines: string[];
  hasRecords: boolean;
  onToggleLog: () => void;
  onCopy: () => void;
  onReveal: () => void;
  onSession: () => void;
  onGoWorkbench: () => void;
}): React.JSX.Element {
  const record = props.record;
  if (!record) {
    return (
      <section className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-y-auto rounded-card border border-border-subtle bg-panel p-4" data-testid="history-v2-detail-empty">
        <EmptyState
          size="large"
          icon={props.hasRecords ? 'search' : 'activity'}
          title={props.hasRecords ? historyV2T('historyV2.emptyFiltered') : historyV2T('historyV2.empty')}
          className="w-full"
        >
          {!props.hasRecords && <>
            <p>{historyV2T('historyV2.empty.description')}</p>
            <Button type="button" variant="primary" size="sm" onClick={props.onGoWorkbench}>{historyV2T('historyV2.empty.action')}</Button>
            <AdminAppsEntry testId="history-v2-admin-applications" compact />
          </>}
        </EmptyState>
      </section>
    );
  }
  return (
    <section className="@container min-h-0 min-w-0 flex-1 overflow-y-auto rounded-card border border-border-subtle bg-panel p-5 [overflow-wrap:anywhere]" data-testid="history-v2-detail">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-[1_1_210px]">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="line-clamp-2 text-ui-lg font-semibold text-fg-primary" title={record.taskName}>{record.taskName}</h2>
            <StatusBadge status={record.status} />
          </div>
          <p className="mt-1 break-words text-ui-base text-fg-secondary">{record.goal || historyV2T('historyV2.missing')}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={record.sessionId ? 'primary' : 'secondary'}
            onClick={props.onSession}
            data-testid="history-v2-session"
          >
            <ExternalLink aria-hidden="true" />
            <span>{historyV2T('historyV2.detail.session')}</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                size="sm"
                variant="ghost"
                label={historyV2T('historyV2.detail.more')}
                data-testid="history-v2-detail-more"
              >
                <MoreHorizontal aria-hidden="true" />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={props.onCopy} data-testid="history-v2-copy">
                <Copy className="size-3.5" aria-hidden="true" /><span>{historyV2T('historyV2.detail.copy')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={props.onReveal} data-testid="history-v2-reveal">
                <FolderOpen className="size-3.5" aria-hidden="true" /><span>{historyV2T('historyV2.detail.reveal')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {props.notice ? <p className="mt-3 text-ui-caption text-fg-secondary" role="status">{props.notice}</p> : null}
      {record.errorMessage ? (
        <div data-testid="history-v2-error" className="mt-3 max-h-32 overflow-auto rounded-control border border-danger/25 bg-danger-soft px-3 py-2 text-ui-caption text-danger">
          <h3 className="font-semibold">{historyV2T('historyV2.status.error')}</h3>
          <p className="mt-1 whitespace-pre-wrap font-mono">{record.errorMessage}</p>
        </div>
      ) : null}
      <div className="mt-4 grid grid-cols-2 gap-3 rounded-card border border-border-subtle bg-card p-4 @min-[540px]:grid-cols-[1.4fr_0.8fr_0.8fr_1.4fr]">
        <Metric label={historyV2T('historyV2.detail.started')} value={formatTime(record.startTime)} />
        <Metric label={historyV2T('historyV2.detail.duration')} value={formatDuration(record)} />
        <Metric label={historyV2T('historyV2.detail.exitCode')} value={String(record.exitCode ?? historyV2T('historyV2.missing'))} />
        <Metric label={historyV2T('historyV2.detail.execution')} value={record.executionId} />
      </div>
      <div className="mt-5 space-y-5">
        <Section title={historyV2T('historyV2.detail.steps')} testId="history-v2-steps">
          {record.steps.length === 0 ? <p className="text-ui-base text-fg-muted">{historyV2T('historyV2.detail.steps.empty')}</p> : (
            <ol className="space-y-1.5">
              {record.steps.map((step, index) => (
                <li key={index} className="flex items-start gap-2 text-ui-base text-fg-secondary">
                  <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-border-subtle bg-subtle text-ui-xs font-medium tabular-nums text-fg-muted">
                    {typeof step.seq === 'number' ? step.seq : index + 1}
                  </span>
                  <span className="min-w-0">{typeof step.summary === 'string' ? step.summary : typeof step.kind === 'string' ? step.kind : historyV2T('historyV2.unknown')}</span>
                </li>
              ))}
            </ol>
          )}
        </Section>
        <Section title={historyV2T('historyV2.detail.artifacts')} testId="history-v2-artifacts">
          {record.artifacts.length === 0 ? <p className="text-ui-base text-fg-muted">{historyV2T('historyV2.detail.artifacts.empty')}</p> : (
            <ul className="space-y-1">
              {record.artifacts.map((path) => (
                <li key={path} className="flex items-center gap-2 truncate rounded-control bg-subtle px-3 py-1.5 font-mono text-ui-caption text-fg-secondary" title={path}>
                  <FileText className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />{path}
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title={historyV2T('historyV2.detail.log')} testId="history-v2-log">
          <Button type="button" size="xs" variant="ghost" aria-expanded={props.logOpen} onClick={props.onToggleLog} data-testid="history-v2-log-toggle">
            {props.logOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            {props.logOpen ? historyV2T('historyV2.detail.log.collapse') : historyV2T('historyV2.detail.log.expand')}
          </Button>
          {props.logOpen ? (
            <pre className="max-h-80 overflow-auto rounded-control border border-border-subtle bg-surface p-3 font-mono text-ui-caption leading-relaxed text-fg-secondary" data-testid="history-v2-log-body">
              {props.logLoading ? historyV2T('historyV2.detail.log.loading') : props.logLines.length > 0 ? props.logLines.join('\n') : historyV2T('historyV2.detail.log.empty')}
            </pre>
          ) : null}
        </Section>
      </div>
    </section>
  );
}
