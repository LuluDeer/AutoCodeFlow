/**
 * C3 员工主动汇报读面（右栏小节）：最近汇报 + 未读标记 + 静音开关。
 *
 * 数据走 proactive-api 的 3 个 acfConsole 字面量桥：
 *   acfConsole:employeeProactiveReports / ...MuteGet / ...MuteSet
 * 未读锚点只存本机 localStorage（上次已读的 report id），读写 try/catch；
 * 抑制行照常展示但不计未读。active=false 不发请求（面板常驻挂载纪律）。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { formatLocaleDateTime } from '../i18n';
import { Badge, Button, Spinner, Switch, cn } from '../ui';
import { InlineError } from './shared';
import { tEmployee } from './texts';
import { tProactive } from './proactive-texts';
import {
  fetchEmployeeProactiveMute,
  fetchEmployeeProactiveReports,
  saveEmployeeProactiveMute,
  type ProactiveReportsQuery,
} from './proactive-api';
import {
  filterProactiveReports,
  proactiveMuteLabel,
  proactiveStatusTone,
  readProactiveLastReadId,
  recentProactiveReports,
  summarizeProactiveReports,
  unreadProactiveIds,
  writeProactiveLastReadId,
  type ProactiveMuteView,
  type ProactiveReadStorage,
  type ProactiveReportFilter,
  type ProactiveReportPage,
  type ProactiveReportView,
} from './proactive-view';

/** 一次拉取的条数（后端上限 100，这里只要最近一小段）。 */
const PROACTIVE_PAGE_SIZE = 10;

/** 收起状态最多显示几条，其余用「显示全部」展开。 */
const RECENT_LIMIT = 5;

const FILTERS: ProactiveReportFilter[] = ['all', 'unread', 'suppressed'];

/** 可注入的桥（selftest 用）；默认实现走 window.electronAPI.acfConsole。 */
export interface EmployeeProactiveApi {
  loadReports: (
    employeeId: string,
    query?: ProactiveReportsQuery,
  ) => Promise<ProactiveReportPage>;
  loadMute: (employeeId: string) => Promise<ProactiveMuteView>;
  saveMute: (employeeId: string, muted: boolean) => Promise<ProactiveMuteView>;
}

const defaultApi: EmployeeProactiveApi = {
  loadReports: (employeeId, query) => fetchEmployeeProactiveReports(employeeId, query),
  loadMute: fetchEmployeeProactiveMute,
  saveMute: saveEmployeeProactiveMute,
};

export interface EmployeeProactiveSectionProps {
  employeeId: string;
  /** 面板是否在前台；false 时不发任何请求。 */
  active?: boolean;
  /** 可注入桥（selftest）；默认走 preload 的 acfConsole 三方法。 */
  api?: EmployeeProactiveApi;
  /** 可注入存储（selftest）；默认 window.localStorage。 */
  storage?: ProactiveReadStorage | null;
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message.trim() !== '') return err.message;
  if (typeof err === 'string' && err.trim() !== '') return err;
  return tProactive('proactive.error.generic');
}

function filterLabel(filter: ProactiveReportFilter): string {
  if (filter === 'unread') return tProactive('proactive.filter.unread');
  if (filter === 'suppressed') return tProactive('proactive.filter.suppressed');
  return tProactive('proactive.filter.all');
}

function renderProactiveReportRow(
  report: ProactiveReportView,
  unread: boolean,
): React.JSX.Element {
  return (
    <li
      key={report.id}
      data-testid="employee-proactive-report"
      data-status={report.status}
      className="rounded-lg border border-border-subtle bg-card/60 px-2.5 py-2"
    >
      <div className="flex items-start gap-1.5 text-ui-xs">
        {unread ? (
          <span
            aria-label={tProactive('proactive.report.unread')}
            className="mt-1 size-1.5 shrink-0 rounded-full bg-accent"
          />
        ) : null}
        <span className="min-w-0 flex-1 break-words font-medium text-fg-primary">
          {report.title}
        </span>
        <Badge tone={proactiveStatusTone(report.status)} size="sm" className="shrink-0">
          {report.statusLabel}
        </Badge>
      </div>
      {report.createdAt ? (
        <p className="mt-1 text-ui-xs text-fg-subtle">
          {formatLocaleDateTime(new Date(report.createdAt))}
        </p>
      ) : null}
      {report.suppressed && report.suppressReason ? (
        <p className="mt-1 break-words text-ui-xs text-fg-muted">
          {tProactive('proactive.report.suppressReason', report.suppressReason)}
        </p>
      ) : null}
      {report.body ? (
        <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-ui-xs text-fg-secondary">
          {report.body}
        </p>
      ) : null}
    </li>
  );
}

export default function EmployeeProactiveSection({
  employeeId,
  active = true,
  api = defaultApi,
  storage,
}: EmployeeProactiveSectionProps): React.JSX.Element {
  const [reports, setReports] = useState<ProactiveReportView[] | null>(null);
  const [total, setTotal] = useState(0);
  const [reportsLoading, setReportsLoading] = useState(false);
  const [reportsError, setReportsError] = useState<string | null>(null);
  const [mute, setMute] = useState<ProactiveMuteView | null>(null);
  const [muteLoading, setMuteLoading] = useState(false);
  const [muteSaving, setMuteSaving] = useState(false);
  const [muteError, setMuteError] = useState<string | null>(null);
  const [lastReadId, setLastReadId] = useState<string | null>(() =>
    readProactiveLastReadId(employeeId, storage),
  );
  const [filter, setFilter] = useState<ProactiveReportFilter>('all');
  const [showAll, setShowAll] = useState(false);

  const aliveRef = useRef(true);
  const reportsSeq = useRef(0);
  const muteSeq = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      reportsSeq.current += 1;
      muteSeq.current += 1;
    };
  }, []);

  // 换员工：作废在飞响应并清掉上一位员工的行（防串号），锚点按员工分键重读。
  useEffect(() => {
    reportsSeq.current += 1;
    muteSeq.current += 1;
    setReports(null);
    setTotal(0);
    setReportsError(null);
    setReportsLoading(false);
    setMute(null);
    setMuteError(null);
    setMuteLoading(false);
    setMuteSaving(false);
    setFilter('all');
    setShowAll(false);
    setLastReadId(readProactiveLastReadId(employeeId, storage));
  }, [employeeId, storage]);

  const loadReports = useCallback(async (): Promise<void> => {
    const seq = ++reportsSeq.current;
    setReportsLoading(true);
    try {
      const page = await api.loadReports(employeeId, {
        page: 1,
        pageSize: PROACTIVE_PAGE_SIZE,
      });
      if (!aliveRef.current || seq !== reportsSeq.current) return;
      setReports(page.items);
      setTotal(page.total);
      setReportsError(null);
    } catch (err: unknown) {
      if (!aliveRef.current || seq !== reportsSeq.current) return;
      setReportsError(errorText(err));
    } finally {
      if (aliveRef.current && seq === reportsSeq.current) setReportsLoading(false);
    }
  }, [api, employeeId]);

  const loadMute = useCallback(async (): Promise<void> => {
    const seq = ++muteSeq.current;
    setMuteLoading(true);
    try {
      const view = await api.loadMute(employeeId);
      if (!aliveRef.current || seq !== muteSeq.current) return;
      setMute(view);
      setMuteError(null);
    } catch (err: unknown) {
      if (!aliveRef.current || seq !== muteSeq.current) return;
      setMuteError(errorText(err));
    } finally {
      if (aliveRef.current && seq === muteSeq.current) setMuteLoading(false);
    }
  }, [api, employeeId]);

  // active 门禁：面板不在前台不发请求；切回前台时重读一次。
  useEffect(() => {
    if (!active) return;
    void loadReports();
    void loadMute();
  }, [active, employeeId, loadReports, loadMute]);

  const toggleMute = useCallback(
    async (next: boolean): Promise<void> => {
      if (!active || muteSaving || mute === null) return;
      setMuteSaving(true);
      setMuteError(null);
      try {
        const saved = await api.saveMute(employeeId, next);
        if (!aliveRef.current) return;
        setMute(saved);
        // PUT 成功后刷新列表：静音后新汇报会以 suppressed_muted 落库，列表仍可查。
        await loadReports();
      } catch (err: unknown) {
        if (aliveRef.current) setMuteError(errorText(err));
      } finally {
        if (aliveRef.current) setMuteSaving(false);
      }
    },
    [active, api, employeeId, loadReports, mute, muteSaving],
  );

  const markAllRead = useCallback((): void => {
    const newest = reports && reports.length > 0 ? reports[0].id : null;
    if (!newest) return;
    writeProactiveLastReadId(employeeId, newest, storage);
    setLastReadId(newest);
  }, [employeeId, reports, storage]);

  const items = reports ?? [];
  const summary = useMemo(
    () => summarizeProactiveReports(items, lastReadId),
    [items, lastReadId],
  );
  const unreadIds = useMemo(
    () => new Set(unreadProactiveIds(items, lastReadId)),
    [items, lastReadId],
  );
  const filtered = useMemo(
    () => filterProactiveReports(items, filter, lastReadId),
    [items, filter, lastReadId],
  );
  const visible = showAll ? filtered : recentProactiveReports(filtered, RECENT_LIMIT);
  const muted = mute?.muted === true;
  const totalLabel = Math.max(total, items.length);

  return (
    <section data-testid="employee-proactive-section" className="flex flex-col gap-2">
      <header className="flex items-center gap-2">
        <h3 className="text-ui-xs font-semibold text-fg-secondary">
          {tProactive('proactive.title')}
        </h3>
        {summary.unread > 0 ? (
          <span
            data-testid="employee-proactive-unread"
            aria-label={tProactive('proactive.unread', summary.unread)}
            className="inline-flex items-center gap-1 text-ui-xs text-accent"
          >
            <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
            <span aria-hidden="true" className="tabular-nums">
              {summary.unread}
            </span>
          </span>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ml-auto"
          onClick={() => void loadReports()}
          disabled={!active || reportsLoading}
        >
          <RefreshCw className={cn('size-3', reportsLoading && 'animate-spin')} aria-hidden="true" />
          {tEmployee('employee.action.refresh')}
        </Button>
      </header>

      <div className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-card/60 px-2.5 py-2">
        <div className="min-w-0">
          <p className="text-ui-xs text-fg-primary">{tProactive('proactive.mute.label')}</p>
          <p className="text-ui-xs text-fg-subtle" title={tProactive('proactive.mute.hint')}>
            {muteSaving
              ? tProactive('proactive.mute.saving')
              : mute !== null
                ? proactiveMuteLabel(muted)
                : muteLoading
                  ? tEmployee('employee.action.loading')
                  : '—'}
          </p>
        </div>
        <Switch
          checked={muted}
          onCheckedChange={(checked) => void toggleMute(checked === true)}
          disabled={!active || mute === null || muteLoading || muteSaving}
          aria-label={tProactive('proactive.mute.label')}
        />
      </div>
      <InlineError message={muteError} onRetry={active ? () => void loadMute() : undefined} />
      <InlineError message={reportsError} onRetry={active ? () => void loadReports() : undefined} />

      {reports === null ? (
        reportsLoading ? (
          <p className="flex items-center gap-2 text-ui-xs text-fg-muted">
            <Spinner size="xs" /> {tEmployee('employee.action.loading')}
          </p>
        ) : null
      ) : reports.length === 0 ? (
        <p className="text-ui-xs text-fg-muted">{tProactive('proactive.empty')}</p>
      ) : (
        <>
          <div
            className="flex items-center gap-1"
            role="group"
            aria-label={tProactive('proactive.filter.aria')}
          >
            {FILTERS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
                className={cn(
                  'rounded-full border px-2 py-0.5 text-ui-xs transition-colors',
                  filter === value
                    ? 'border-accent/40 bg-accent-soft text-accent'
                    : 'border-border-subtle text-fg-muted hover:text-fg-primary',
                )}
              >
                {filterLabel(value)}
              </button>
            ))}
            <span className="ml-auto text-ui-xs text-fg-subtle">
              {tProactive('proactive.report.total', totalLabel)}
            </span>
          </div>

          {filtered.length === 0 ? (
            <p className="text-ui-xs text-fg-muted">
              {filter === 'unread'
                ? tProactive('proactive.emptyUnread')
                : filter === 'suppressed'
                  ? tProactive('proactive.emptySuppressed')
                  : tProactive('proactive.empty')}
            </p>
          ) : (
            <ul className="space-y-2">
              {visible.map((report) =>
                renderProactiveReportRow(report, unreadIds.has(report.id)),
              )}
            </ul>
          )}

          <div className="flex items-center gap-2">
            {filtered.length > RECENT_LIMIT ? (
              <button
                type="button"
                className="text-ui-xs text-fg-muted underline-offset-2 hover:underline"
                onClick={() => setShowAll((value) => !value)}
              >
                {showAll
                  ? tProactive('proactive.showLess')
                  : tProactive('proactive.showAll', filtered.length)}
              </button>
            ) : null}
            {summary.unread > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="ml-auto"
                onClick={markAllRead}
              >
                {tProactive('proactive.markAllRead')}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
