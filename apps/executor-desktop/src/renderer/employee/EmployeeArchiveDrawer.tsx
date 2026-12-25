/**
 * C2 员工会话归档视图抽屉：当前员工的归档行（标题 / 摘要 / 归档时间），
 * 支持分页「加载更多」、错误重试、单条归档详情（GET /:id）与单条「取消归档」
 * （DELETE /:id，删除归档记录，线程恢复为未归档）。
 *
 * 边界：
 *  - 取消归档必须二次确认（点「取消归档」→ 行内出现「确认取消归档 / 取消」），
 *    不做批量；确认后只影响当前员工的归档视图与历史徽标。
 *  - 他人归档与不存在同形 404：错误文本原样显示，不做区分；失败保留归档行，
 *    给出可重试提示（重试按钮 / 再次点取消归档）。
 *  - 取消归档只删归档记录：会话本身不删除，可重新归档。
 * ALLOW: 归档抽屉：列表 / 详情 / 取消归档确认与错误态同属一个数据流，状态机集中在本组件；拆分属独立重构任务。
 */
import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { formatLocaleDateTime } from '../i18n';
import {
  Button,
  Dialog,
  DialogDescription,
  DialogTitle,
  SheetContent,
  Spinner,
} from '../ui';
import * as api from './api';
import {
  archiveDisplayTitle,
  archiveShortId,
  type EmployeeSessionArchiveView,
} from './employee-session-archive-view';
import { tSessionArchive } from './employee-session-archive-texts';
import type { LoadState } from './shared';

export interface EmployeeArchiveDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employeeId: string | null;
  employeeName?: string | null;
  archives: LoadState<EmployeeSessionArchiveView[]>;
  total: number;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreError: string | null;
  /** 已加载会话的标题（按 sessionId）；归档行没有 title 字段，用它补齐展示标题。 */
  sessionTitles?: Readonly<Record<string, string | null | undefined>>;
  onRefresh: () => void;
  onLoadMore: () => void;
  onOpenSession: (archive: EmployeeSessionArchiveView) => void;
  /**
   * 取消归档（二次确认后由组件调用）：返回 {ok:true} 或 {ok:false,error}。
   * 缺省时按钮禁用并给出「当前版本不支持」提示。
   */
  onUnarchive?: (
    archive: EmployeeSessionArchiveView,
  ) => Promise<{ ok: true } | { ok: false; error: string }> | void;
  /** hook 侧正在取消归档的归档行 id（可选；用于跨重渲染禁用按钮）。 */
  unarchivingArchiveId?: string | null;
}

function timeText(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return formatLocaleDateTime(date, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function EmployeeArchiveDrawer({
  open,
  onOpenChange,
  employeeId,
  employeeName,
  archives,
  total,
  hasMore,
  loadingMore,
  loadMoreError,
  sessionTitles,
  onRefresh,
  onLoadMore,
  onOpenSession,
  onUnarchive,
  unarchivingArchiveId,
}: EmployeeArchiveDrawerProps): React.JSX.Element {
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<EmployeeSessionArchiveView | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const detailReqRef = useRef(0);
  const [confirmUnarchiveId, setConfirmUnarchiveId] = useState<string | null>(null);
  const [pendingUnarchiveId, setPendingUnarchiveId] = useState<string | null>(null);
  const [unarchiveError, setUnarchiveError] = useState<{
    id: string;
    message: string;
  } | null>(null);

  // ESC 关闭（Radix Dialog 自身也处理；这里保证任意宿主/测试替身下一致）。
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      onOpenChange(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  // 关闭 / 切员工 → 清掉上一条归档详情，避免串号。
  useEffect(() => {
    if (open) return;
    detailReqRef.current += 1;
    setDetailId(null);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
  }, [open]);

  useEffect(() => {
    detailReqRef.current += 1;
    setDetailId(null);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
  }, [employeeId]);

  // 关闭 / 切员工 → 清掉未完成的取消归档确认与错误提示，避免串行到别的员工。
  useEffect(() => {
    setConfirmUnarchiveId(null);
    setPendingUnarchiveId(null);
    setUnarchiveError(null);
  }, [open, employeeId]);

  // 归档行已消失（取消归档成功 / 列表刷新）→ 清掉对应行的确认/错误，并收起其详情。
  useEffect(() => {
    const data = archives.data;
    if (!data) return;
    const exists = (id: string): boolean => data.some((row) => row.id === id);
    if (confirmUnarchiveId && !exists(confirmUnarchiveId)) setConfirmUnarchiveId(null);
    if (unarchiveError && !exists(unarchiveError.id)) setUnarchiveError(null);
    if (detailId && !exists(detailId)) {
      detailReqRef.current += 1;
      setDetailId(null);
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
    }
  }, [archives.data, confirmUnarchiveId, unarchiveError, detailId]);

  const loadDetail = async (id: string): Promise<void> => {
    detailReqRef.current += 1;
    const req = detailReqRef.current;
    setDetailId(id);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const row = await api.getEmployeeSessionArchive(id);
      if (detailReqRef.current === req) setDetail(row);
    } catch (err) {
      if (detailReqRef.current === req) setDetailError(api.employeeErrorMessage(err));
    } finally {
      if (detailReqRef.current === req) setDetailLoading(false);
    }
  };

  const toggleDetail = (id: string): void => {
    if (detailId === id) {
      detailReqRef.current += 1;
      setDetailId(null);
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    void loadDetail(id);
  };

  const rows = archives.data ?? [];
  const busyUnarchiveId = pendingUnarchiveId ?? unarchivingArchiveId ?? null;
  const unarchiveSupported = typeof onUnarchive === 'function';

  /**
   * 执行取消归档（调用前已二次确认）：成功后行由 hook 移除/刷新；失败保留行并
   * 给出可读错误 + 重试。永远不抛出（错误只落在行内提示）。
   */
  const runUnarchive = async (archive: EmployeeSessionArchiveView): Promise<void> => {
    if (busyUnarchiveId || !onUnarchive) return;
    setConfirmUnarchiveId(null);
    setUnarchiveError(null);
    setPendingUnarchiveId(archive.id);
    try {
      const result = await onUnarchive(archive);
      if (result && result.ok === false) {
        setUnarchiveError({
          id: archive.id,
          message: result.error || tSessionArchive('archive.unarchiveFailed'),
        });
      } else if (result && result.ok === true) {
        setUnarchiveError(null);
        if (detailId === archive.id) {
          detailReqRef.current += 1;
          setDetailId(null);
          setDetail(null);
          setDetailError(null);
          setDetailLoading(false);
        }
      }
    } catch (err) {
      const message = api.employeeErrorMessage(err).trim();
      setUnarchiveError({
        id: archive.id,
        message: message || tSessionArchive('archive.unarchiveFailed'),
      });
    } finally {
      setPendingUnarchiveId((current) => (current === archive.id ? null : current));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="max-w-xl"
        aria-label={tSessionArchive('archive.title')}
        data-testid="employee-archive-drawer"
      >
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border-subtle px-4 py-3">
          <div className="min-w-0">
            <DialogTitle className="text-ui-sm font-semibold text-fg-primary">
              {tSessionArchive('archive.title')}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-ui-xs text-fg-muted">
              {employeeName ? `${employeeName} · ` : ''}
              {tSessionArchive('archive.subtitle')}
            </DialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={archives.loading}
              onClick={onRefresh}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              {tSessionArchive('archive.refresh')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label={tSessionArchive('archive.close')}
              onClick={() => onOpenChange(false)}
            >
              <X className="size-3" aria-hidden="true" />
            </Button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {archives.error ? (
            <div
              role="alert"
              className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-xs text-fg-primary"
            >
              <span className="min-w-0">{archives.error}</span>
              <Button type="button" variant="ghost" size="xs" onClick={onRefresh}>
                {tSessionArchive('archive.retry')}
              </Button>
            </div>
          ) : null}

          {archives.loading && !archives.data ? (
            <p className="mt-6 flex items-center justify-center gap-2 text-ui-xs text-fg-muted">
              <Spinner size="xs" />
              {tSessionArchive('archive.loading')}
            </p>
          ) : null}

          {!archives.loading && !archives.error && archives.data && rows.length === 0 ? (
            <div className="mt-8 text-center text-ui-xs text-fg-muted">
              <p>{tSessionArchive('archive.empty')}</p>
              <p className="mt-1 text-fg-subtle">{tSessionArchive('archive.emptyHint')}</p>
            </div>
          ) : null}

          {rows.length > 0 ? (
            <ul className="space-y-2">
              {rows.map((archive) => {
                const title =
                  archiveDisplayTitle(archive, sessionTitles) ??
                  tSessionArchive('archive.sessionFallback', archiveShortId(archive));
                const showingDetail = detailId === archive.id;
                const confirmingUnarchive = confirmUnarchiveId === archive.id;
                const rowBusy = busyUnarchiveId === archive.id;
                const anyBusy = busyUnarchiveId !== null;
                const rowError =
                  unarchiveError && unarchiveError.id === archive.id
                    ? unarchiveError.message
                    : null;
                return (
                  <li
                    key={archive.id}
                    className="rounded-lg border border-border-subtle px-3 py-2"
                    data-testid="employee-archive-row"
                  >
                    <p className="truncate text-ui-sm font-medium text-fg-primary">{title}</p>
                    <p className="mt-0.5 text-ui-xs tabular-nums text-fg-subtle">
                      {tSessionArchive('archive.archivedAt', timeText(archive.archivedAt))}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap break-words text-ui-xs text-fg-secondary">
                      {archive.summary || tSessionArchive('archive.summaryEmpty')}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        onClick={() => onOpenSession(archive)}
                      >
                        {tSessionArchive('archive.openSession')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-expanded={showingDetail}
                        onClick={() => toggleDetail(archive.id)}
                      >
                        {showingDetail
                          ? tSessionArchive('archive.detailHide')
                          : tSessionArchive('archive.detailShow')}
                      </Button>
                      {!confirmingUnarchive ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          data-testid="employee-archive-unarchive"
                          disabled={!unarchiveSupported || anyBusy}
                          loading={rowBusy}
                          title={
                            unarchiveSupported
                              ? tSessionArchive('archive.unarchiveHint')
                              : tSessionArchive('archive.unarchiveUnavailable')
                          }
                          onClick={() => {
                            setUnarchiveError(null);
                            setConfirmUnarchiveId(archive.id);
                          }}
                        >
                          {tSessionArchive('archive.unarchive')}
                        </Button>
                      ) : null}
                    </div>
                    {confirmingUnarchive ? (
                      <div
                        className="mt-2 rounded-lg border border-danger/30 bg-danger-soft/40 px-2 py-2"
                        data-testid="employee-archive-unarchive-confirm-box"
                      >
                        <p className="text-ui-xs text-fg-secondary">
                          {tSessionArchive('archive.unarchiveHint')}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            variant="danger-subtle"
                            size="xs"
                            data-testid="employee-archive-unarchive-confirm"
                            disabled={anyBusy || !unarchiveSupported}
                            loading={rowBusy}
                            onClick={() => void runUnarchive(archive)}
                          >
                            {tSessionArchive('archive.unarchiveConfirm')}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            data-testid="employee-archive-unarchive-cancel"
                            disabled={anyBusy}
                            onClick={() => setConfirmUnarchiveId(null)}
                          >
                            {tSessionArchive('archive.cancel')}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                    {rowBusy ? (
                      <p
                        role="status"
                        className="mt-1.5 flex items-center gap-1.5 text-ui-xs text-fg-muted"
                      >
                        <Spinner size="xs" />
                        {tSessionArchive('archive.unarchiving')}
                      </p>
                    ) : null}
                    {rowError ? (
                      <div
                        role="alert"
                        data-testid="employee-archive-unarchive-error"
                        className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft/50 px-2 py-1.5 text-ui-xs text-fg-primary"
                      >
                        <span className="min-w-0 break-words">{rowError}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          data-testid="employee-archive-unarchive-retry"
                          disabled={anyBusy || !unarchiveSupported}
                          onClick={() => void runUnarchive(archive)}
                        >
                          {tSessionArchive('archive.retry')}
                        </Button>
                      </div>
                    ) : null}
                    {showingDetail ? (
                      <div className="mt-2 rounded-lg border border-border-subtle bg-subtle/40 px-2 py-1.5 text-ui-xs text-fg-secondary">
                        {detailLoading ? (
                          <span className="flex items-center gap-2">
                            <Spinner size="xs" />
                            {tSessionArchive('archive.detailLoading')}
                          </span>
                        ) : detailError ? (
                          <span role="alert" className="flex items-center justify-between gap-2">
                            <span className="min-w-0">{detailError}</span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              onClick={() => void loadDetail(archive.id)}
                            >
                              {tSessionArchive('archive.retry')}
                            </Button>
                          </span>
                        ) : detail ? (
                          <div className="space-y-1">
                            <p className="whitespace-pre-wrap break-words">
                              {detail.summary || tSessionArchive('archive.summaryEmpty')}
                            </p>
                            <p className="text-fg-subtle">
                              {tSessionArchive('archive.archivedAt', timeText(detail.archivedAt))}
                            </p>
                            <p className="break-all font-mono text-fg-subtle">
                              {detail.sessionId}
                            </p>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}

          {total > 0 ? (
            <p className="mt-3 text-center text-ui-xs tabular-nums text-fg-subtle">
              {tSessionArchive('archive.total', total)}
            </p>
          ) : null}

          {loadMoreError ? (
            <div
              role="alert"
              className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-xs text-fg-primary"
            >
              <span className="min-w-0">{loadMoreError}</span>
              <Button type="button" variant="ghost" size="xs" onClick={onLoadMore}>
                {tSessionArchive('archive.retry')}
              </Button>
            </div>
          ) : null}

          {hasMore ? (
            <div className="mt-3 flex justify-center">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={loadingMore}
                loading={loadingMore}
                onClick={onLoadMore}
              >
                {loadingMore
                  ? tSessionArchive('archive.loadingMore')
                  : tSessionArchive('archive.loadMore')}
              </Button>
            </div>
          ) : null}
        </div>
      </SheetContent>
    </Dialog>
  );
}
