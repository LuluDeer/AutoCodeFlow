/**
 * C10 任务板进度（独立挂载件）：只读展示 task-board 行，加载器由 lead 注入。
 *
 * 本文件不 import ./api，也不直接读 window.electronAPI：唯一数据入口是
 * props.loadBoard（例如 () => getTaskBoard(employeeId)）。lead 负责把它挂到
 * EmployeeDrawer / EmployeeCenter，并在切员工时换 employeeId（或 key）。
 *
 * 刷新纪律：active=false 不发任何请求；active 且存在非终态状态时按
 * TASK_BOARD_POLL_MS(5s) 轻轮询；全终态/空板/无状态字段即静止（等手动刷新）。
 * 失败保留已有行并显示错误条 + 重试，不把失败伪装成空态。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { formatLocaleDateTime, getRendererLocale } from '../i18n';
import { Badge, Button, Spinner, cn } from '../ui';
import type { PagedView, TaskBoardItemView } from './model';
import { InlineError } from './shared';
import {
  TASK_BOARD_POLL_MS,
  mapTaskBoardProgress,
  mergeTaskBoardPage,
  shouldPollTaskBoard,
  type TaskBoardProgressView,
} from './taskboard-progress';
import { tEmployee } from './texts';

export interface EmployeeTaskBoardProgressProps {
  /** 面板是否在前台；false 时不发请求也不排轮询。 */
  active: boolean;
  /** lead 注入的只读加载器，返回后端 task-board 一页（PagedView<TaskBoardItemView>）。 */
  loadBoard: () => Promise<PagedView<TaskBoardItemView>>;
  /** 员工标识；变化时清空旧行并重读（防止上一位员工的进度串号）。 */
  employeeId?: string | null;
  /** 可选重读信号：变化即重读（派活审批通过 / C4 事件到达时由 lead 改它），不清旧行。 */
  refreshKey?: string | number | null;
  /** 轮询间隔毫秒，默认 TASK_BOARD_POLL_MS（5000）。 */
  pollMs?: number;
  className?: string;
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message.trim() !== '') return err.message;
  if (typeof err === 'string' && err.trim() !== '') return err;
  return tEmployee('employee.error.generic');
}

function shortId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}…` : value;
}

export function TaskBoardProgressRow({
  view,
}: {
  view: TaskBoardProgressView;
}): React.JSX.Element {
  const heading = view.title ?? `${view.entityType} · ${view.entityId}`;
  return (
    <li className="rounded-lg border border-border-subtle bg-card/60 px-2.5 py-2">
      <div className="flex items-center gap-2 text-ui-xs">
        <span className="min-w-0 truncate font-medium text-fg-primary" title={heading}>
          {heading}
        </span>
        {view.statusLabel !== null ? (
          <Badge
            tone={view.statusColorKey ?? 'neutral'}
            size="sm"
            className="ml-auto shrink-0"
            data-status={view.status ?? undefined}
          >
            {view.statusLabel}
          </Badge>
        ) : null}
      </div>
      {view.title !== null ? (
        <p
          className="mt-0.5 truncate font-mono text-ui-xs text-fg-subtle"
          title={`${view.entityType} · ${view.entityId}`}
        >
          {view.entityType} · {view.entityId}
        </p>
      ) : null}
      {view.updatedAt !== null || view.sourceSessionId !== null || view.version !== null || view.progressPercent !== null ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-xs text-fg-subtle">
          {view.updatedAt !== null ? (
            <span>{tEmployee('employee.detail.updated', formatLocaleDateTime(new Date(view.updatedAt)))}</span>
          ) : null}
          {view.sourceSessionId !== null ? (
            <span className="min-w-0 truncate" title={view.sourceSessionId}>
              {tEmployee('employee.center.sessions')} {shortId(view.sourceSessionId)}
            </span>
          ) : null}
          {view.version !== null ? (
            <span>{tEmployee('employee.detail.taskBoardVersion', view.version)}</span>
          ) : null}
          {view.progressPercent !== null ? (
            <span className="tabular-nums">{view.progressPercent}%</span>
          ) : null}
        </div>
      ) : null}
      {view.errorMessage !== null ? (
        <p className="mt-1 break-words text-ui-xs text-danger">{view.errorMessage}</p>
      ) : null}
    </li>
  );
}

export default function EmployeeTaskBoardProgress({
  active,
  loadBoard,
  employeeId,
  refreshKey,
  pollMs = TASK_BOARD_POLL_MS,
  className,
}: EmployeeTaskBoardProgressProps): React.JSX.Element {
  const [page, setPage] = useState<PagedView<TaskBoardItemView> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pollTick, setPollTick] = useState(0);
  const seqRef = useRef(0);
  const aliveRef = useRef(true);
  const loadBoardRef = useRef(loadBoard);

  useEffect(() => {
    loadBoardRef.current = loadBoard;
  }, [loadBoard]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const incoming = await loadBoardRef.current();
      if (!aliveRef.current || seq !== seqRef.current) return;
      setPage((prev) => mergeTaskBoardPage(prev, incoming));
      setError(null);
    } catch (err: unknown) {
      if (!aliveRef.current || seq !== seqRef.current) return;
      setError(errorText(err));
    } finally {
      if (aliveRef.current && seq === seqRef.current) setLoading(false);
    }
  }, []);

  // 换员工：作废在飞响应并清空旧行（防串号）；随后由下面的 active 门禁重读。
  useEffect(() => {
    seqRef.current += 1;
    setPage(null);
    setError(null);
    setLoading(false);
  }, [employeeId]);

  useEffect(() => {
    if (!active) return;
    void refresh();
  }, [active, employeeId, refreshKey, refresh]);

  const locale = getRendererLocale();
  const views = useMemo(() => mapTaskBoardProgress(page?.items ?? [], locale), [page, locale]);
  const statuses = views.map((view) => view.status);
  const statusSignature = statuses.map((status) => status ?? '').join('\u0000');
  const polling = shouldPollTaskBoard({ active, lastStatuses: statuses });

  // 自排下一轮：每次加载结束（成功或失败）才再排，避免慢请求叠加。
  const intervalMs = Number.isFinite(pollMs) && pollMs > 0 ? pollMs : TASK_BOARD_POLL_MS;
  useEffect(() => {
    if (!polling) return;
    const timer = window.setTimeout(() => {
      void refresh().finally(() => {
        if (aliveRef.current) setPollTick((tick) => tick + 1);
      });
    }, intervalMs);
    return () => window.clearTimeout(timer);
  }, [polling, statusSignature, pollTick, intervalMs, refresh]);

  const initialLoading = page === null && error === null && (loading || active);

  return (
    <section
      data-testid="employee-taskboard-progress"
      className={cn('flex flex-col gap-2', className)}
    >
      <header className="flex items-center justify-between gap-2">
        <h3 className="text-ui-xs font-semibold text-fg-secondary">
          {tEmployee('employee.detail.following')}
        </h3>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => void refresh()}
          disabled={!active || loading}
        >
          <RefreshCw className={cn('size-3', loading && 'animate-spin')} aria-hidden="true" />
          {tEmployee('employee.action.refresh')}
        </Button>
      </header>

      <InlineError message={error} onRetry={active ? () => void refresh() : undefined} />

      {initialLoading ? (
        <p className="flex items-center gap-2 text-ui-xs text-fg-muted">
          <Spinner size="xs" /> {tEmployee('employee.action.loading')}
        </p>
      ) : views.length === 0 ? (
        error === null ? (
          <p className="text-ui-xs text-fg-muted">{tEmployee('employee.detail.followingEmpty')}</p>
        ) : null
      ) : (
        <ul className="space-y-2">
          {views.map((view) => (
            <TaskBoardProgressRow key={view.id} view={view} />
          ))}
        </ul>
      )}
    </section>
  );
}
