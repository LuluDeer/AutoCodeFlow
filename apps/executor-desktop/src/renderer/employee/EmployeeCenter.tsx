/**
 * 数字员工中栏（ADR-054）：选中员工的身份条、历史会话片与对话面；
 * ALLOW: 中栏同时在位地聚合身份条 / 历史会话分页 / 会话标题编辑 / 派活输入四组交互，共用同一份选中员工与分页状态；拆分需先抽出会话行组件，属独立重构任务。
 * 未开会话时是招呼 + 派活输入（Enter 发送、Shift+Enter 换行），
 * 已开会话交给 SessionPane。数据与动作在 useEmployeeDesk。
 */
import React, { useEffect, useState } from 'react';
import { Archive, Brain, RefreshCw, Search, Users } from 'lucide-react';
import { WorkbenchEmptyState } from '@autocodeflow/workbench-ui';
import { Button, Input, NativeSelect, Spinner, Textarea, cn } from '../ui';
import type { EmployeeSessionItemView, EmployeeView } from './model';
import EmployeeAvatar from './Avatar';
import EmployeeMemoriesDialog from './EmployeeMemoriesDialog';
import SessionPane, { sessionStatusText } from './SessionPane';
import EmployeeTaskBoardProgress from './EmployeeTaskBoardProgress';
import * as api from './api';
import { InlineError, activityLine, type LoadState } from './shared';
import {
  filterLoadedSessions,
  loadedSessionStatuses,
  sessionPageSummary,
  sessionPageSummaryText,
  tSessionPaging,
} from './session-paging';
import { tEmployee } from './texts';
import { tSessionSearch } from './employee-session-search-texts';
import { tSessionArchive } from './employee-session-archive-texts';
import {
  isManuallyNamedTitle,
  sessionTitleCountText,
  validateSessionTitleDraft,
} from './session-title';
import { tSessionTitle } from './session-title-texts';

export interface EmployeeCenterProps {
  active: boolean;
  selected: EmployeeView | null;
  sessions: LoadState<EmployeeSessionItemView[]>;
  /** 该员工会话总数（后端 total，已加载项另见 sessions.data）。 */
  sessionsTotal: number;
  /** 后端还有下一页且「加载更多」可用。 */
  sessionsHasMore: boolean;
  sessionsLoadingMore: boolean;
  /** 「加载更多」独立错误：失败时旧列表仍在，不遮蔽主列表错误。 */
  sessionsLoadMoreError: string | null;
  openSessionId: string | null;
  draft: string;
  busy: string | null;
  onDraftChange: (draft: string) => void;
  onOpenSession: (sessionId: string) => void;
  onNewSession: () => void;
  onRefresh: () => void;
  onLoadMoreSessions: () => void;
  onStartDraft: () => void;
  onSessionStatus: (sessionId: string, status: string) => void;
  /** C1：打开「搜索会话」抽屉。 */
  onOpenSearch?: () => void;
  /** C2：打开「已归档」视图。 */
  onOpenArchives?: () => void;
  /** C2：归档一个会话线程（二次确认后调用；父级负责 API）。 */
  onArchiveSession?: (session: EmployeeSessionItemView) => void | Promise<unknown>;
  archivingThreadId?: string | null;
  archivedThreadIds?: readonly string[];
  archivedSessionIds?: readonly string[];
  /** C1：检索命中定位的步骤序号（交给 SessionPane 滚动 + 高亮）。 */
  focusSeq?: number | null;
  /**
   * C3：重命名会话标题（父级 hook 负责 API；未接线时入口隐藏并说明）。
   * 返回 `{ok:false,error}` 表示失败：UI 保留编辑态与原始标题，只显示错误。
   */
  onRenameSession?: (
    sessionId: string,
    title: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** C3：重新生成自动标题（`titleSource === 'user'` 时不显示该入口）。 */
  onRegenerateSessionTitle?: (
    sessionId: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** C3：正在提交改名的会话（提交中输入/按钮禁用）。 */
  renamingSessionId?: string | null;
  /** C3：正在重新生成标题的会话。 */
  regeneratingSessionId?: string | null;
}

export default function EmployeeCenter({
  active,
  selected,
  sessions,
  sessionsTotal,
  sessionsHasMore,
  sessionsLoadingMore,
  sessionsLoadMoreError,
  openSessionId,
  draft,
  busy,
  onDraftChange,
  onOpenSession,
  onNewSession,
  onRefresh,
  onLoadMoreSessions,
  onStartDraft,
  onSessionStatus,
  onOpenSearch,
  onOpenArchives,
  onArchiveSession,
  archivingThreadId,
  archivedThreadIds,
  archivedSessionIds,
  focusSeq,
  onRenameSession,
  onRegenerateSessionTitle,
  renamingSessionId,
  regeneratingSessionId,
}: EmployeeCenterProps): React.JSX.Element {
  const [memoriesOpen, setMemoriesOpen] = useState(false);
  /** C2：哪一条会话正在等二次确认（点「归档」→「确认归档 / 取消」）。 */
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  // C9：过滤只作用于已加载项（标题关键词 + 状态），切换员工即清空，避免串号。
  const [sessionQuery, setSessionQuery] = useState('');
  const [sessionStatus, setSessionStatus] = useState('');
  // C3：当前会话标题的内联编辑态（草稿/错误；成功收起，失败保留原值 + 编辑态）。
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [titleError, setTitleError] = useState<string | null>(null);
  const employeeId = selected?.employeeId ?? null;
  useEffect(() => { setSessionQuery(''); setSessionStatus(''); setConfirmArchiveId(null); }, [employeeId]);
  useEffect(() => {
    setTitleEditing(false);
    setTitleDraft('');
    setTitleError(null);
  }, [openSessionId, employeeId]);
  const loadedSessions = sessions.data ?? [];
  const visibleSessions = filterLoadedSessions(loadedSessions, { query: sessionQuery, status: sessionStatus });
  const loadedStatuses = loadedSessionStatuses(loadedSessions);
  const pageSummary = sessionPageSummary(loadedSessions, sessionsTotal);
  // C3：当前会话行 = 标题栏的唯一数据源（列表行带 titleSource，未加载时按未知处理）。
  const openSessionRow = openSessionId
    ? loadedSessions.find((item) => item.sessionId === openSessionId) ?? null
    : null;
  const manuallyNamed = isManuallyNamedTitle(openSessionRow?.titleSource);
  const titleDraftState = validateSessionTitleDraft(titleDraft);
  const titleSubmitting = Boolean(openSessionId) && renamingSessionId === openSessionId;
  const titleRegenerating = Boolean(openSessionId) && regeneratingSessionId === openSessionId;
  const titleControlsAvailable = Boolean(onRenameSession || onRegenerateSessionTitle);
  const beginTitleEdit = () => {
    setTitleDraft(openSessionRow?.title ?? '');
    setTitleError(null);
    setTitleEditing(true);
  };
  const cancelTitleEdit = () => {
    setTitleEditing(false);
    setTitleDraft('');
    setTitleError(null);
  };
  const saveTitleEdit = async () => {
    if (!openSessionId || !onRenameSession || titleSubmitting) return;
    if (!titleDraftState.valid) return;
    const result = await onRenameSession(openSessionId, titleDraftState.title);
    if (result.ok) {
      cancelTitleEdit();
      return;
    }
    // 失败：保留编辑态与草稿（原列表值也没被改），只显示可读错误。
    setTitleError(result.error);
  };
  const regenerateTitle = async () => {
    if (!openSessionId || !onRegenerateSessionTitle || titleRegenerating) return;
    setTitleError(null);
    const result = await onRegenerateSessionTitle(openSessionId);
    if (!result.ok) setTitleError(result.error);
  };
  return (
    <section className="flex min-h-0 min-w-0 flex-col">
      {!selected ? (
        <div className="flex flex-1 items-center justify-center px-6">
          <WorkbenchEmptyState
            icon={<Users className="size-6" aria-hidden="true" />}
            title={tEmployee('employee.module.title')}
            description={tEmployee('employee.center.selectHint')}
          />
        </div>
      ) : (
        <>
          <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-4 py-2">
            <EmployeeAvatar name={selected.name} avatar={selected.avatar} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-ui-sm font-semibold text-fg-primary">
                {selected.name}
              </div>
              <div className="truncate text-ui-xs text-fg-muted">
                {selected.title ? `${selected.title} · ` : ''}
                {activityLine(selected)}
              </div>
            </div>
            <Button type="button" variant="ghost" size="xs" onClick={onRefresh}>
              <RefreshCw className="size-3" aria-hidden="true" />
              {tEmployee('employee.action.refresh')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setMemoriesOpen(true)}
            >
              <Brain className="size-3" aria-hidden="true" />
              {tEmployee('employee.memories.open')}
            </Button>
            {onOpenSearch ? (
              <Button type="button" variant="ghost" size="xs" onClick={onOpenSearch}>
                <Search className="size-3" aria-hidden="true" />
                {tSessionSearch('search.entry')}
              </Button>
            ) : null}
            {onOpenArchives ? (
              <Button type="button" variant="ghost" size="xs" onClick={onOpenArchives}>
                <Archive className="size-3" aria-hidden="true" />
                {tSessionArchive('archive.entry')}
              </Button>
            ) : null}
            <Button type="button" variant="secondary" size="xs" onClick={onNewSession}>
              {tEmployee('employee.center.newSession')}
            </Button>
          </div>

          <div className="flex shrink-0 gap-1.5 overflow-x-auto px-4 py-2">
            <span className="shrink-0 py-1 text-ui-xs text-fg-subtle">
              {tEmployee('employee.center.history')}
            </span>
            {sessions.loading && !sessions.data ? (
              <Spinner size="xs" />
            ) : loadedSessions.length === 0 ? (
              <span className="py-1 text-ui-xs text-fg-muted">
                {tEmployee('employee.center.historyEmpty')}
              </span>
            ) : visibleSessions.length === 0 ? (
              // 已加载项过滤无结果：与「真没有会话」区分，并给一键清除。
              <div className="flex shrink-0 items-center gap-1.5 py-1 text-ui-xs text-fg-muted">
                <span>{tSessionPaging('employee.paging.filterEmpty')}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => { setSessionQuery(''); setSessionStatus(''); }}
                >
                  {tSessionPaging('employee.paging.clearFilter')}
                </Button>
              </div>
            ) : (
              visibleSessions.map((session) => {
                const archived =
                  (session.threadId ? archivedThreadIds?.includes(session.threadId) === true : false) ||
                  archivedSessionIds?.includes(session.sessionId) === true;
                const confirming = confirmArchiveId === session.sessionId;
                const canArchive = Boolean(onArchiveSession && session.threadId);
                return (
                  <div key={session.sessionId} className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      data-testid="employee-session-row"
                      onClick={() => onOpenSession(session.sessionId)}
                      aria-current={openSessionId === session.sessionId}
                      className={cn(
                        'flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-ui-xs transition-colors',
                        openSessionId === session.sessionId
                          ? 'border-accent/40 bg-accent-soft text-accent'
                          : 'border-border-subtle text-fg-secondary hover:bg-subtle',
                      )}
                    >
                      <span className="max-w-36 truncate">
                        {session.title ?? tEmployee('employee.center.untitled')}
                      </span>
                      <span className="text-fg-subtle">{sessionStatusText(session.status)}</span>
                      {isManuallyNamedTitle(session.titleSource) ? (
                        <span
                          data-testid="employee-session-title-row-manual"
                          title={tSessionTitle('title.manualHint')}
                          className="rounded bg-accent-soft px-1 text-ui-xs text-accent"
                        >
                          {tSessionTitle('title.manualBadge')}
                        </span>
                      ) : null}
                      {archived ? (
                        <span className="rounded bg-warning-soft px-1 text-ui-xs text-warning">
                          {tSessionArchive('archive.badge')}
                        </span>
                      ) : null}
                    </button>
                    {canArchive && confirming ? (
                      <>
                        <Button
                          type="button"
                          variant="secondary"
                          size="xs"
                          title={tSessionArchive('archive.confirmHint')}
                          disabled={archivingThreadId === session.threadId}
                          onClick={() => {
                            setConfirmArchiveId(null);
                            void onArchiveSession?.(session);
                          }}
                        >
                          {tSessionArchive('archive.confirm')}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => setConfirmArchiveId(null)}
                        >
                          {tSessionArchive('archive.cancel')}
                        </Button>
                      </>
                    ) : canArchive ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={archivingThreadId === session.threadId}
                        loading={archivingThreadId === session.threadId}
                        onClick={() => setConfirmArchiveId(session.sessionId)}
                      >
                        {tSessionArchive('archive.action')}
                      </Button>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
          {loadedSessions.length > 0 ? (
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pb-2">
              <Input
                inputSize="sm"
                value={sessionQuery}
                onChange={(e) => setSessionQuery(e.target.value)}
                placeholder={tSessionPaging('employee.paging.filterPlaceholder')}
                aria-label={tSessionPaging('employee.paging.filterPlaceholder')}
                className="w-40"
              />
              <NativeSelect
                selectSize="sm"
                value={sessionStatus}
                onChange={(e) => setSessionStatus(e.target.value)}
                aria-label={tSessionPaging('employee.paging.statusLabel')}
                className="w-28"
              >
                <option value="">{tSessionPaging('employee.paging.statusAll')}</option>
                {loadedStatuses.map((status) => (
                  <option key={status} value={status}>
                    {sessionStatusText(status)}
                  </option>
                ))}
              </NativeSelect>
              <span className="text-ui-xs text-fg-subtle">
                {tSessionPaging('employee.paging.filterOnlyLoaded')}
              </span>
              <div className="ml-auto flex items-center gap-1.5">
                <span className="text-ui-xs tabular-nums text-fg-subtle">
                  {sessionPageSummaryText(pageSummary)}
                </span>
                {sessionsHasMore ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={sessionsLoadingMore}
                    loading={sessionsLoadingMore}
                    onClick={onLoadMoreSessions}
                  >
                    {sessionsLoadingMore
                      ? tSessionPaging('employee.paging.loadingMore')
                      : tSessionPaging('employee.paging.loadMore')}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {openSessionId && openSessionRow ? (
            <div
              data-testid="employee-session-title-bar"
              className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border-subtle px-4 py-2"
            >
              {titleEditing ? (
                <>
                  <Input
                    inputSize="sm"
                    data-testid="employee-session-title-input"
                    aria-label={tSessionTitle('title.inputLabel')}
                    placeholder={tSessionTitle('title.placeholder')}
                    value={titleDraft}
                    disabled={titleSubmitting}
                    onChange={(e) => {
                      setTitleDraft(e.target.value);
                      setTitleError(null);
                    }}
                    onKeyDown={(e) => {
                      // Enter 保存 / Esc 取消（输入法组合期间的 Enter 不触发保存）。
                      if (e.key === 'Enter') {
                        if (e.nativeEvent.isComposing) return;
                        e.preventDefault();
                        void saveTitleEdit();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelTitleEdit();
                      }
                    }}
                    className="w-64"
                  />
                  <span className="text-ui-xs tabular-nums text-fg-subtle">
                    {sessionTitleCountText(titleDraftState.length)}
                  </span>
                  {titleDraftState.hint ? (
                    <span data-testid="employee-session-title-hint" className="text-ui-xs text-warning">
                      {titleDraftState.hint}
                    </span>
                  ) : null}
                  <Button
                    type="button"
                    variant="primary"
                    size="xs"
                    data-testid="employee-session-title-save"
                    disabled={!titleDraftState.valid || titleSubmitting}
                    loading={titleSubmitting}
                    onClick={() => void saveTitleEdit()}
                  >
                    {titleSubmitting ? tSessionTitle('title.saving') : tSessionTitle('title.save')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-testid="employee-session-title-cancel"
                    disabled={titleSubmitting}
                    onClick={cancelTitleEdit}
                  >
                    {tSessionTitle('title.cancel')}
                  </Button>
                </>
              ) : (
                <>
                  <span
                    data-testid="employee-session-title-current"
                    className="min-w-0 max-w-80 truncate text-ui-xs text-fg-secondary"
                  >
                    {tSessionTitle(
                      'title.current',
                      openSessionRow.title ?? tSessionTitle('title.untitled'),
                    )}
                  </span>
                  {manuallyNamed ? (
                    <span
                      data-testid="employee-session-title-manual"
                      title={tSessionTitle('title.manualHint')}
                      className="rounded bg-accent-soft px-1 text-ui-xs text-accent"
                    >
                      {tSessionTitle('title.manualBadge')}
                    </span>
                  ) : null}
                  {onRenameSession ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-testid="employee-session-title-rename"
                      onClick={beginTitleEdit}
                    >
                      {tSessionTitle('title.rename')}
                    </Button>
                  ) : null}
                  {manuallyNamed || !onRegenerateSessionTitle ? null : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-testid="employee-session-title-regenerate"
                      title={tSessionTitle('title.regenerateHint')}
                      disabled={titleRegenerating}
                      loading={titleRegenerating}
                      onClick={() => void regenerateTitle()}
                    >
                      {titleRegenerating
                        ? tSessionTitle('title.regenerating')
                        : tSessionTitle('title.regenerate')}
                    </Button>
                  )}
                  {titleControlsAvailable ? null : (
                    <span
                      data-testid="employee-session-title-unavailable"
                      className="text-ui-xs text-fg-subtle"
                    >
                      {tSessionTitle('title.renameUnavailable')}
                    </span>
                  )}
                </>
              )}
              {titleError ? (
                <span
                  data-testid="employee-session-title-error"
                  className="min-w-0 max-w-80 truncate text-ui-xs text-danger"
                >
                  {titleError}
                </span>
              ) : null}
            </div>
          ) : null}
          <div className="px-4">
            <InlineError message={sessions.error} onRetry={onRefresh} />
            <InlineError message={sessionsLoadMoreError} onRetry={onLoadMoreSessions} />
          </div>
          {!openSessionId ? (
            <div className="px-4 pb-2">
              <EmployeeTaskBoardProgress
                active={active}
                employeeId={selected.employeeId}
                loadBoard={() => api.getTaskBoard(selected.employeeId)}
                onSave={(input) =>
                  api.upsertTaskBoardItem(
                    selected.employeeId,
                    input.entityType,
                    input.entityId,
                    input.patch,
                  )
                }
              />
            </div>
          ) : null}

          {openSessionId ? (
            <SessionPane
              key={openSessionId}
              active={active}
              sessionId={openSessionId}
              employeeId={selected.employeeId}
              employeeName={selected.name}
              employeeAvatar={selected.avatar}
              onStatusChange={onSessionStatus}
              focusSeq={focusSeq ?? null}
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col justify-end px-4 pb-4">
              <div className="mx-auto mb-auto mt-10 w-full max-w-3xl text-center">
                <div className="flex justify-center">
                  <EmployeeAvatar name={selected.name} avatar={selected.avatar} size="lg" />
                </div>
                <h3 className="mt-3 text-ui-lg font-semibold text-fg-primary">
                  {tEmployee('employee.center.greet', selected.name)}
                </h3>
                <p className="mx-auto mt-1 max-w-md text-ui-sm text-fg-muted">
                  {tEmployee('employee.center.greetHint')}
                </p>
              </div>
              <div className="mx-auto w-full max-w-3xl space-y-2">
                <Textarea
                  value={draft}
                  onChange={(e) => onDraftChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      onStartDraft();
                    }
                  }}
                  placeholder={tEmployee('employee.center.draftFor', selected.name)}
                  rows={3}
                  maxLength={4000}
                  className="text-ui-sm"
                />
                <div className="flex items-center justify-between">
                  <span className="text-ui-xs tabular-nums text-fg-subtle">
                    {draft.length}/4000
                  </span>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={busy !== null || !draft.trim()}
                    loading={busy === 'start'}
                    onClick={onStartDraft}
                  >
                    {tEmployee('employee.center.start')}
                  </Button>
                </div>
              </div>
            </div>
          )}
          <EmployeeMemoriesDialog
            employeeId={selected.employeeId}
            employeeName={selected.name}
            open={memoriesOpen}
            onOpenChange={setMemoriesOpen}
          />
        </>
      )}
    </section>
  );
}
