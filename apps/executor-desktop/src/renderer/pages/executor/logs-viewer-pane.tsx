/** 日志中心右侧查看区：工具条 + 行视图 + 底部计数。LogViewer 由页面以模态唤起。 */
import React, { type RefObject } from 'react';
import {
  ArrowDown, Copy, Download, ExternalLink, MoreHorizontal, RotateCw, Search, Terminal, WrapText,
} from 'lucide-react';
import LogLineList from '../../components/LogLineList';
import { LOG_LINE_LIST_CLASS } from '../../components/LogViewer';
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuTrigger, IconButton, Input, Spinner, Tabs, TabsList, TabsTrigger, cn,
} from '../../ui';
import type { LogLike, LogsLevelFilter } from './logs-data';
import type { LtKey } from './logs-texts';

type T = (key: LtKey, ...args: (string | number | boolean)[]) => string;
interface Props {
  t: T;
  lines: LogLike[];
  displayed: Array<{ line: LogLike; i: number }>;
  loading: boolean;
  error: string | null;
  query: string;
  level: LogsLevelFilter;
  following: boolean;
  wrap: boolean;
  copied: boolean;
  matchedCount: number;
  hasSelectedFile: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  viewportRef: RefObject<HTMLDivElement | null>;
  onQueryChange: (value: string) => void;
  onLevelChange: (value: LogsLevelFilter) => void;
  onToggleFollow: () => void;
  onStopFollow: () => void;
  onToggleWrap: () => void;
  onCopyAll: () => void;
  onExport: () => void;
  onOpenFile: () => void;
  onRefresh: () => void;
  onRetry: () => void;
  onOpenFullViewer: () => void;
}

export default function LogsViewerPane(props: Props): React.JSX.Element {
  const {
    t, lines, displayed, loading, error, query, level, following, wrap, copied, matchedCount,
    hasSelectedFile, searchRef, viewportRef, onQueryChange, onLevelChange, onToggleFollow,
    onStopFollow, onToggleWrap, onCopyAll, onExport, onOpenFile, onRefresh, onRetry, onOpenFullViewer,
  } = props;
  const q = query.trim().toLowerCase();
  const chips: Array<{ value: LogsLevelFilter; label: string }> = [
    { value: 'all', label: t('logs.viewer.all') },
    { value: 'issues', label: t('logs.viewer.issues') },
    { value: 'warn', label: t('logs.viewer.warn') },
    { value: 'error', label: t('logs.viewer.error') },
  ];
  const hasFilter = q.length > 0 || level !== 'all';
  const clearFilters = () => {
    onQueryChange('');
    onLevelChange('all');
  };

  return (
    <section data-testid="logs-viewer-pane" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border-subtle px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
            <Input
              ref={searchRef}
              type="search"
              inputSize="sm"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder={t('logs.viewer.search')}
              aria-label={t('logs.viewer.searchShort')}
              data-testid="logs-search"
              className="w-full pl-7 text-ui-xs"
            />
          </div>
          <Tabs value={level} onValueChange={(value) => onLevelChange(value as LogsLevelFilter)}>
            <TabsList aria-label={t('logs.viewer.levelFilter')} data-testid="logs-level-filter">
              {chips.map((chip) => (
                <TabsTrigger
                  key={chip.value}
                  value={chip.value}
                  aria-pressed={level === chip.value}
                  data-testid={`logs-level-${chip.value}`}
                >
                  {chip.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-ui-xs text-fg-muted tabular-nums">
            {q ? t('logs.viewer.match', matchedCount) : t('logs.files.lines', lines.length)}
          </span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant={following ? 'subtle' : 'ghost'}
              size="xs"
              aria-pressed={following}
              onClick={onToggleFollow}
              title={t('logs.viewer.follow')}
              data-testid="logs-follow"
            >
              <ArrowDown className="size-3" aria-hidden="true" />
              {t('logs.viewer.follow')}
            </Button>
            {hasSelectedFile ? (
              <IconButton
                label={t('logs.viewer.openFile')}
                size="sm"
                variant="ghost"
                onClick={onOpenFile}
                data-testid="logs-open-file"
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </IconButton>
            ) : null}
            <IconButton
              label={t('logs.viewer.refresh')}
              size="sm"
              variant="ghost"
              onClick={onRefresh}
              data-testid="logs-refresh"
            >
              <RotateCw className="size-3.5" aria-hidden="true" />
            </IconButton>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('logs.viewer.more')}
                  title={t('logs.viewer.more')}
                  data-testid="logs-more"
                >
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem data-testid="logs-wrap" onSelect={onToggleWrap}>
                  <WrapText className="size-3.5" aria-hidden="true" />
                  <span>{t('logs.viewer.wrap')}</span>
                  {wrap ? <span className="ml-auto text-ui-xs text-fg-muted">✓</span> : null}
                </DropdownMenuItem>
                <DropdownMenuItem data-testid="logs-copy" onSelect={onCopyAll}>
                  <Copy className="size-3.5" aria-hidden="true" />
                  <span>{copied ? t('logs.viewer.copied') : t('logs.viewer.copyAll')}</span>
                </DropdownMenuItem>
                <DropdownMenuItem data-testid="logs-export" onSelect={onExport}>
                  <Download className="size-3.5" aria-hidden="true" />
                  <span>{t('logs.viewer.export')}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem data-testid="logs-fullviewer" onSelect={onOpenFullViewer}>
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  <span>{t('logs.viewer.fullViewer')}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      <div
        ref={viewportRef}
        data-testid="logs-viewport"
        tabIndex={0}
        aria-label={t('logs.viewer.title')}
        className={cn(
          'log-viewer min-h-0 flex-1 overflow-auto bg-[var(--log-bg)] py-2 text-[var(--log-fg)]',
          LOG_LINE_LIST_CLASS,
          wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
        )}
        onWheel={(event) => { if (event.deltaY < 0) onStopFollow(); }}
        onKeyDown={(event) => { if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) onStopFollow(); }}
      >
        {error ? (
          <div role="alert" data-testid="logs-view-error"
            className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
            <p className="text-ui-sm text-[var(--log-fg)]">{t('logs.viewer.loadFailed')}</p>
            <p className="max-w-full break-words text-ui-xs text-[var(--log-dim)]">{error}</p>
            <Button type="button" variant="secondary" size="xs" onClick={onRetry} data-testid="logs-view-retry">
              {t('logs.files.retry')}
            </Button>
          </div>
        ) : loading ? (
          <div role="status" aria-live="polite" className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
            <Spinner size="sm" className="text-[var(--log-dim)]" />
            <span className="text-ui-xs text-[var(--log-dim)]">{t('logs.viewer.loading')}</span>
          </div>
        ) : (
          <>
            <LogLineList lines={lines} displayed={displayed} query={q} lineNumbers="buffered" lineNoOffset={null} />
            {displayed.length === 0 ? (
              <div role="status" aria-live="polite" className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                {hasFilter ? (
                  <>
                    <Search className="size-5 text-[var(--log-dim)]" aria-hidden="true" />
                    <p className="text-ui-sm text-[var(--log-fg)]">{t('logs.viewer.noMatch')}</p>
                    <p className="text-ui-xs text-[var(--log-dim)]">{t('logs.viewer.noMatchHint')}</p>
                    <Button type="button" variant="secondary" size="xs" onClick={clearFilters} data-testid="logs-clear-filters">
                      {t('logs.viewer.clearFilters')}
                    </Button>
                  </>
                ) : (
                  <>
                    <Terminal className="size-5 text-[var(--log-dim)]" aria-hidden="true" />
                    <p className="text-ui-sm text-[var(--log-fg)]">{t('logs.viewer.noData')}</p>
                    <p className="text-ui-xs text-[var(--log-dim)]">{t('logs.viewer.noDataHint')}</p>
                  </>
                )}
              </div>
            ) : null}
          </>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-between border-t border-border-subtle px-3 py-1 text-ui-xs text-fg-muted">
        <span className="tabular-nums" data-testid="logs-count">{t('logs.files.lines', lines.length)}</span>
        <span>{t('logs.notice.lineLimit')}</span>
      </div>
    </section>
  );
}
