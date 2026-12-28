/**
 * C10 任务板进度（独立挂载件）：展示 task-board 行 + C9 就地更新，加载器由
 * lead 注入。
 *
 * 本文件不 import ./api，也不直接读 window.electronAPI：读入口是 props.loadBoard
 * （例如 () => getTaskBoard(employeeId)），写入口是可选 props.onSave
 * （例如 api.upsertTaskBoardItem(...)）。lead 负责把它挂到 EmployeeCenter，
 * 并在切员工时换 employeeId（或 key）。
 *
 * 刷新纪律：active=false 不发任何请求；active 且存在非终态状态时按
 * TASK_BOARD_POLL_MS(5s) 轻轮询；全终态/空板/无状态字段即静止（等手动刷新）。
 * 失败保留已有行并显示错误条 + 重试，不把失败伪装成空态。
 *
 * 写纪律（C9）：每行「完成 / 打回 / 备注」→ 先乐观更新（version+1，与后端成功
 * 同形），提交期间该行按钮禁用；成功以服务端回包为准（mergeTaskBoardPage 的
 * version 大者胜，所以轮询回包更旧时不会盖掉乐观行）；失败回滚快照并显示错误，
 * 409 版本冲突显示「任务已被更新，请刷新后重试」，绝不静默覆盖。
 * 「打回」是把状态改回排队中，**不是删除**（文案与 title 都如此）。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { formatLocaleDateTime, getRendererLocale } from '../i18n';
import { Badge, Button, Input, Spinner, cn } from '../ui';
import type { PagedView, TaskBoardItemView } from './model';
import { InlineError } from './shared';
import {
  TASK_BOARD_POLL_MS,
  mapTaskBoardProgress,
  mergeTaskBoardPage,
  shouldPollTaskBoard,
  type TaskBoardProgressView,
} from './taskboard-progress';
import {
  MAX_TASK_BOARD_NOTE,
  applyOptimisticTaskBoard,
  isConflictError,
  nextTaskBoardPatch,
  revertOptimisticTaskBoard,
  type TaskBoardEditAction,
  type TaskBoardPatch,
} from './taskboard-edit';
import { tTaskBoardEdit } from './taskboard-edit-texts';
import { tEmployee } from './texts';

/** 交给 onSave 的提交物：行身份 + 动作 + 已合并的整份 state + expectedVersion。 */
export interface EmployeeTaskBoardSaveInput {
  id: string;
  entityType: string;
  entityId: string;
  action: TaskBoardEditAction;
  note?: string;
  patch: TaskBoardPatch;
}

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
  /**
   * 可选写入口：提交一行更新并返回服务端回包行。缺省 → 保持只读（不渲染操作区）。
   */
  onSave?: (input: EmployeeTaskBoardSaveInput) => Promise<TaskBoardItemView>;
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message.trim() !== '') return err.message;
  if (typeof err === 'string' && err.trim() !== '') return err;
  return tEmployee('employee.error.generic');
}

function shortId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}…` : value;
}

/** 行操作区（只在有 onSave 时由父组件组装；缺省 undefined → 只读行）。 */
export interface TaskBoardRowActions {
  onDone: () => void;
  onReopen: () => void;
  onToggleNote: () => void;
  onNoteChange: (value: string) => void;
  onSaveNote: () => void;
  /** 这一行正在提交（显示 saving 态）。 */
  sending: boolean;
  /** 任一行在提交（所有操作禁用，避免并发写同一员工的任务板）。 */
  busy: boolean;
  noteOpen: boolean;
  noteDraft: string;
  error: string | null;
}

export function TaskBoardProgressRow({
  view,
  actions,
}: {
  view: TaskBoardProgressView;
  actions?: TaskBoardRowActions;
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
      {view.note !== null ? (
        <p className="mt-1 break-words text-ui-xs text-fg-secondary">
          {tTaskBoardEdit('taskboardEdit.noteLabel', view.note)}
        </p>
      ) : null}
      {view.errorMessage !== null ? (
        <p className="mt-1 break-words text-ui-xs text-danger">{view.errorMessage}</p>
      ) : null}
      {actions ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title={tTaskBoardEdit('taskboardEdit.action.doneTitle')}
            disabled={actions.busy}
            onClick={actions.onDone}
          >
            {tTaskBoardEdit('taskboardEdit.action.done')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title={tTaskBoardEdit('taskboardEdit.action.reopenTitle')}
            disabled={actions.busy}
            onClick={actions.onReopen}
          >
            {tTaskBoardEdit('taskboardEdit.action.reopen')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={actions.busy}
            onClick={actions.onToggleNote}
          >
            {actions.noteOpen
              ? tTaskBoardEdit('taskboardEdit.action.noteHide')
              : tTaskBoardEdit('taskboardEdit.action.note')}
          </Button>
          {actions.sending ? (
            <span className="flex items-center gap-1 text-ui-xs text-fg-muted">
              <Spinner size="xs" /> {tTaskBoardEdit('taskboardEdit.sending')}
            </span>
          ) : null}
        </div>
      ) : null}
      {actions?.noteOpen ? (
        <div className="mt-1 flex items-center gap-1.5">
          <Input
            value={actions.noteDraft}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
              actions.onNoteChange(event.target.value)
            }
            placeholder={tTaskBoardEdit('taskboardEdit.notePlaceholder')}
            aria-label={tTaskBoardEdit('taskboardEdit.noteAria')}
            maxLength={MAX_TASK_BOARD_NOTE}
            disabled={actions.busy}
            className="h-7 text-ui-xs"
          />
          <Button
            type="button"
            variant="secondary"
            size="xs"
            disabled={actions.busy}
            onClick={actions.onSaveNote}
          >
            {tTaskBoardEdit('taskboardEdit.action.saveNote')}
          </Button>
        </div>
      ) : null}
      {actions?.error ? (
        <p className="mt-1 break-words text-ui-xs text-danger" role="alert">
          {actions.error}
        </p>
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
  onSave,
}: EmployeeTaskBoardProgressProps): React.JSX.Element {
  const [page, setPage] = useState<PagedView<TaskBoardItemView> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pollTick, setPollTick] = useState(0);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [noteOpenId, setNoteOpenId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const seqRef = useRef(0);
  const aliveRef = useRef(true);
  /** 切员工代数：在飞写回包若跨了员工（epoch 变了）一律丢弃，防串号。 */
  const epochRef = useRef(0);
  const sendingRef = useRef<string | null>(null);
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
    epochRef.current += 1;
    setPage(null);
    setError(null);
    setLoading(false);
    setSendingId(null);
    setNoteOpenId(null);
    setNoteDraft('');
    setRowErrors({});
    sendingRef.current = null;
  }, [employeeId]);

  useEffect(() => {
    if (!active) return;
    void refresh();
  }, [active, employeeId, refreshKey, refresh]);

  const locale = getRendererLocale();
  const views = useMemo(() => mapTaskBoardProgress(page?.items ?? [], locale), [page, locale]);
  const itemById = useMemo(
    () => new Map((page?.items ?? []).map((item) => [item.id, item])),
    [page],
  );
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

  /**
   * 一行提交：乐观更新 → onSave → 成功以回包为准 / 失败回滚 + 行内错误。
   * 一次只允许一行在飞（sendingRef），避免同一员工任务板并发写互相撞版本。
   */
  const submitEdit = async (
    item: TaskBoardItemView,
    action: TaskBoardEditAction,
    note?: string,
  ): Promise<void> => {
    if (!onSave || sendingRef.current !== null) return;
    const patch = nextTaskBoardPatch(item, { action, note });
    if (!patch) {
      setRowErrors((prev) => ({
        ...prev,
        [item.id]: tTaskBoardEdit('taskboardEdit.error.versionMissing'),
      }));
      return;
    }
    const epoch = epochRef.current;
    const applied = applyOptimisticTaskBoard(page?.items ?? [], { id: item.id, action, note }, new Date());
    setPage((prev) => (prev ? { items: applied.nextItems, total: prev.total } : prev));
    setRowErrors((prev) => {
      if (!(item.id in prev)) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    sendingRef.current = item.id;
    setSendingId(item.id);
    if (action === 'note') {
      setNoteOpenId(null);
      setNoteDraft('');
    }
    try {
      const saved = await onSave({
        id: item.id,
        entityType: item.entityType,
        entityId: item.entityId,
        action,
        ...(note === undefined ? {} : { note }),
        patch,
      });
      if (!aliveRef.current || epoch !== epochRef.current) return;
      setPage((prev) => mergeTaskBoardPage(prev, { items: [saved], total: prev?.total ?? 0 }));
    } catch (err: unknown) {
      if (!aliveRef.current || epoch !== epochRef.current) return;
      setPage((prev) =>
        prev
          ? {
              items: revertOptimisticTaskBoard(prev.items, applied.rollback, applied.nextItems),
              total: prev.total,
            }
          : prev,
      );
      setRowErrors((prev) => ({
        ...prev,
        [item.id]: isConflictError(err)
          ? tTaskBoardEdit('taskboardEdit.conflict')
          : errorText(err),
      }));
      if (action === 'note') {
        // 备注写失败：把输入框和草稿还给用户，避免重打一遍。
        setNoteOpenId(item.id);
        setNoteDraft(note ?? '');
      }
    } finally {
      if (sendingRef.current === item.id) sendingRef.current = null;
      if (aliveRef.current && epoch === epochRef.current) setSendingId(null);
    }
  };

  const toggleNote = (view: TaskBoardProgressView, item: TaskBoardItemView): void => {
    if (noteOpenId === view.id) {
      setNoteOpenId(null);
      return;
    }
    setNoteOpenId(view.id);
    setNoteDraft(typeof item.state.note === 'string' ? item.state.note : '');
  };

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
          {views.map((view) => {
            const item = itemById.get(view.id);
            const actions: TaskBoardRowActions | undefined =
              onSave && item
                ? {
                    sending: sendingId === view.id,
                    busy: sendingId !== null,
                    noteOpen: noteOpenId === view.id,
                    noteDraft: noteOpenId === view.id ? noteDraft : '',
                    error: rowErrors[view.id] ?? null,
                    onDone: () => void submitEdit(item, 'done'),
                    onReopen: () => void submitEdit(item, 'reopen'),
                    onToggleNote: () => toggleNote(view, item),
                    onNoteChange: setNoteDraft,
                    onSaveNote: () => {
                      const hadNote =
                        typeof item.state.note === 'string' && item.state.note.trim() !== '';
                      if (noteDraft.trim() === '' && !hadNote) {
                        setNoteOpenId(null);
                        return;
                      }
                      void submitEdit(item, 'note', noteDraft);
                    },
                  }
                : undefined;
            return <TaskBoardProgressRow key={view.id} view={view} actions={actions} />;
          })}
        </ul>
      )}
    </section>
  );
}
