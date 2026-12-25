/**
 * C1 员工会话全文检索抽屉（只读）：输入框 + 角色筛选 + 结果列表（片段高亮、
 * 角色/步骤序号/时间/短 session id）+ 游标「加载更多」+ 空态/错误态 + ESC 关闭。
 *
 * 安全：snippet 是纯文本，只用 splitSnippetSegments 拆成 React 文本节点 /
 * `<mark>` 高亮；**绝不** dangerouslySetInnerHTML（含 `<img onerror>` 的片段
 * 也只是文字）。
 * 定位：点击结果只把 hit 交给父级（openSearchHit 先解析 employeeId 再跳转）。
 */
import React, { useEffect } from 'react';
import { Search, X } from 'lucide-react';
import { formatLocaleDateTime } from '../i18n';
import { Button, Dialog, DialogTitle, Input, NativeSelect, SheetContent, Spinner } from '../ui';
import {
  SESSION_SEARCH_ROLES,
  sessionShortId,
  splitSnippetSegments,
  type EmployeeSessionSearchHitView,
} from './employee-session-search-view';
import { tSessionSearch, type SessionSearchTextKey } from './employee-session-search-texts';

export interface EmployeeSearchDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  query: string;
  onQueryChange: (value: string) => void;
  role: string;
  onRoleChange: (value: string) => void;
  items: readonly EmployeeSessionSearchHitView[];
  total: number | null;
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  searched: boolean;
  resolving: boolean;
  resolveError: string | null;
  onSubmit: () => void;
  onLoadMore: () => void;
  onOpenHit: (hit: EmployeeSessionSearchHitView) => void;
}

function timeText(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return formatLocaleDateTime(date, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function roleText(role: string): string {
  if ((SESSION_SEARCH_ROLES as readonly string[]).includes(role)) {
    return tSessionSearch(`search.role.${role}` as SessionSearchTextKey);
  }
  return role;
}

export default function EmployeeSearchDrawer({
  open,
  onOpenChange,
  query,
  onQueryChange,
  role,
  onRoleChange,
  items,
  total,
  nextCursor,
  loading,
  loadingMore,
  error,
  searched,
  resolving,
  resolveError,
  onSubmit,
  onLoadMore,
  onOpenHit,
}: EmployeeSearchDrawerProps): React.JSX.Element {
  // 显式 ESC 关闭（Radix Dialog 自身也处理；这里保证任意宿主/测试替身下一致）。
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      onOpenChange(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="max-w-xl"
        aria-label={tSessionSearch('search.title')}
        data-testid="employee-search-drawer"
      >
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border-subtle px-4 py-3">
          <div className="min-w-0">
            <DialogTitle className="text-ui-sm font-semibold text-fg-primary">
              {tSessionSearch('search.title')}
            </DialogTitle>
            <p className="mt-0.5 text-ui-xs text-fg-muted">
              {tSessionSearch('search.subtitle')}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={tSessionSearch('search.close')}
            onClick={() => onOpenChange(false)}
          >
            <X className="size-3" aria-hidden="true" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              onSubmit();
            }}
          >
            <Input
              inputSize="sm"
              value={query}
              maxLength={100}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder={tSessionSearch('search.queryPlaceholder')}
              aria-label={tSessionSearch('search.queryLabel')}
              className="min-w-40 flex-1"
              autoFocus
            />
            <NativeSelect
              selectSize="sm"
              value={role}
              onChange={(event) => onRoleChange(event.target.value)}
              aria-label={tSessionSearch('search.roleLabel')}
              className="w-28"
            >
              <option value="">{tSessionSearch('search.role.all')}</option>
              {SESSION_SEARCH_ROLES.map((value) => (
                <option key={value} value={value}>
                  {roleText(value)}
                </option>
              ))}
            </NativeSelect>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={loading || !query.trim()}
              loading={loading}
            >
              <Search className="size-3" aria-hidden="true" />
              {loading ? tSessionSearch('search.searching') : tSessionSearch('search.submit')}
            </Button>
          </form>

          <div className="mt-2 flex flex-wrap items-center gap-2 text-ui-xs text-fg-subtle">
            <span>{tSessionSearch('search.scopeHint')}</span>
            {total !== null ? (
              <span className="tabular-nums">{tSessionSearch('search.total', total)}</span>
            ) : null}
            {items.length > 0 ? (
              <span className="tabular-nums">{tSessionSearch('search.loaded', items.length)}</span>
            ) : null}
          </div>

          {resolveError ? (
            <div
              role="alert"
              data-testid="employee-search-resolve-error"
              className="mt-3 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-xs text-fg-primary"
            >
              {resolveError}
            </div>
          ) : null}

          {error ? (
            <div
              role="alert"
              className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-xs text-fg-primary"
            >
              <span className="min-w-0">{error}</span>
              <Button type="button" variant="ghost" size="xs" onClick={onSubmit}>
                {tSessionSearch('search.retry')}
              </Button>
            </div>
          ) : null}

          {resolving ? (
            <p
              role="status"
              className="mt-3 flex items-center gap-2 text-ui-xs text-fg-muted"
            >
              <Spinner size="xs" />
              {tSessionSearch('search.resolving')}
            </p>
          ) : null}

          {loading && items.length === 0 ? (
            <p className="mt-6 flex items-center justify-center gap-2 text-ui-xs text-fg-muted">
              <Spinner size="xs" />
              {tSessionSearch('search.searching')}
            </p>
          ) : !searched ? (
            <div className="mt-8 text-center text-ui-xs text-fg-muted">
              <p>{tSessionSearch('search.emptyInitial')}</p>
              <p className="mt-1 text-fg-subtle">{tSessionSearch('search.emptyInitialHint')}</p>
            </div>
          ) : items.length === 0 && !error && !loading ? (
            <div className="mt-8 text-center text-ui-xs text-fg-muted">
              <p>{tSessionSearch('search.empty')}</p>
              <p className="mt-1 text-fg-subtle">{tSessionSearch('search.emptyHint')}</p>
            </div>
          ) : (
            <ul className="mt-3 space-y-2">
              {items.map((item) => (
                <li key={`${item.sessionId}:${item.seq}`}>
                  <button
                    type="button"
                    disabled={resolving}
                    onClick={() => onOpenHit(item)}
                    className="w-full rounded-lg border border-border-subtle px-3 py-2 text-left transition-colors hover:bg-subtle disabled:opacity-60"
                  >
                    <span className="flex flex-wrap items-center gap-1.5 text-ui-xs text-fg-subtle">
                      <span className="rounded bg-subtle px-1.5 py-0.5 text-fg-secondary">
                        {roleText(item.role)}
                      </span>
                      <span className="tabular-nums">{tSessionSearch('search.seq', item.seq)}</span>
                      <span className="font-mono">{sessionShortId(item.sessionId)}</span>
                      {item.toolName ? (
                        <span className="font-mono text-fg-muted">{item.toolName}</span>
                      ) : null}
                      {item.createdAt ? (
                        <span className="tabular-nums">{timeText(item.createdAt)}</span>
                      ) : null}
                    </span>
                    <span className="mt-1 block whitespace-pre-wrap break-words text-ui-sm leading-relaxed text-fg-primary">
                      {splitSnippetSegments(item.snippet).map((segment, index) =>
                        segment.hit ? (
                          <mark
                            key={index}
                            className="rounded bg-warning-soft px-0.5 text-fg-primary"
                          >
                            {segment.text}
                          </mark>
                        ) : (
                          <React.Fragment key={index}>{segment.text}</React.Fragment>
                        ),
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {nextCursor && items.length > 0 ? (
            <div className="mt-3 flex justify-center">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={loadingMore || loading}
                loading={loadingMore}
                onClick={onLoadMore}
              >
                {loadingMore
                  ? tSessionSearch('search.loadingMore')
                  : tSessionSearch('search.loadMore')}
              </Button>
            </div>
          ) : null}
        </div>
      </SheetContent>
    </Dialog>
  );
}
