/**
 * C2 员工会话归档视图抽屉（只读）：当前员工的归档行（标题 / 摘要 / 归档时间），
 * 支持分页「加载更多」、错误重试与单条归档详情（GET /:id）。
 *
 * 边界：后端**没有取消归档端点** → 本组件没有任何撤销/删除/恢复按钮。
 * 他人线程与不存在同形 404：错误文本原样显示，不做区分。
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
}: EmployeeArchiveDrawerProps): React.JSX.Element {
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<EmployeeSessionArchiveView | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const detailReqRef = useRef(0);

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
                    </div>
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
