import React from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  FolderOpen,
  Search,
  Terminal,
  WrapText,
  X,
} from 'lucide-react';
import { createCfgTexts, resolveRendererLocale } from '../i18n';
import { Badge, Button, Input, cn } from '../ui';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

type LevelFilter = 'all' | 'issues' | 'warn' | 'error';

export interface LogViewerToolbarProps {
  title: React.ReactNode;
  titleId: string;
  navTools?: React.ReactNode;
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  deferredQ: string;
  totalMatches: number;
  safeMatchIdx: number;
  onQueryChange: (q: string) => void;
  onPrevMatch: () => void;
  onNextMatch: () => void;
  hasFilesPanel: boolean;
  showFilesButton: boolean;
  showFiles: boolean;
  onToggleFiles: () => void;
  onClose: () => void;
}

/** 日志查看器顶栏：标题 / 翻页工具 / 搜索与匹配定位 / 文件面板开关 / 关闭。 */
export default function LogViewerToolbar({
  title,
  titleId,
  navTools,
  inputRef,
  query,
  deferredQ,
  totalMatches,
  safeMatchIdx,
  onQueryChange,
  onPrevMatch,
  onNextMatch,
  hasFilesPanel,
  showFilesButton,
  showFiles,
  onToggleFiles,
  onClose,
}: LogViewerToolbarProps) {
  return (
    <div className="flex items-center gap-3 border-b border-border-subtle bg-elevated px-4 py-2.5 shrink-0">
      <div
        id={titleId}
        className="flex items-center gap-2 min-w-0 text-sm font-semibold text-fg-primary truncate [&>small]:font-normal [&>small]:text-fg-muted"
      >
        <Terminal className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
        <span className="truncate flex items-center gap-2">{title}</span>
      </div>

      {navTools && <div className="flex items-center gap-1.5 shrink-0">{navTools}</div>}

      <div className="ml-auto flex items-center gap-1.5 rounded-lg border border-border-default bg-surface px-2.5 h-8 w-72 max-w-[38vw] focus-within:border-focus-ring focus-within:ring-2 focus-within:ring-focus-ring/20">
        <Search className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
        <Input
          ref={inputRef}
          type="search"
          inputSize="sm"
          className="h-full border-0 bg-transparent px-0 text-xs shadow-none focus:ring-0 focus:border-0"
          aria-label={t('logviewer.searchAria')}
          placeholder={t('logviewer.searchPlaceholder')}
          value={query}
          onChange={(e) => { onQueryChange(e.target.value); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              if (totalMatches > 0) {
                e.preventDefault();
                if (e.shiftKey) onPrevMatch();
                else onNextMatch();
              }
              return;
            }
            if (e.key === 'Escape' && query.length > 0) {
              e.preventDefault();
              e.stopPropagation();
              onQueryChange('');
            }
          }}
        />
        {deferredQ && (
          <span className="text-xs font-mono text-fg-muted whitespace-nowrap tabular-nums">
            {totalMatches ? `${safeMatchIdx + 1} / ${totalMatches}` : t('logviewer.noResult')}
          </span>
        )}
        {deferredQ && totalMatches > 0 && (
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              className="inline-flex size-5 items-center justify-center rounded text-fg-muted hover:bg-subtle hover:text-fg-primary cursor-pointer"
              aria-label={t('logviewer.prevMatch')}
              onClick={onPrevMatch}
            >
              <ArrowUp className="size-3" />
            </button>
            <button
              type="button"
              className="inline-flex size-5 items-center justify-center rounded text-fg-muted hover:bg-subtle hover:text-fg-primary cursor-pointer"
              aria-label={t('logviewer.nextMatch')}
              onClick={onNextMatch}
            >
              <ArrowDown className="size-3" />
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {hasFilesPanel && showFilesButton && (
          <Button
            variant={showFiles ? 'primary' : 'secondary'}
            size="sm"
            onClick={onToggleFiles}
          >
            <FolderOpen className="size-3.5" aria-hidden="true" />
            {t('logviewer.files')}
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={onClose}>
          <X className="size-3.5" aria-hidden="true" />
          {t('ui.close')}
        </Button>
      </div>
    </div>
  );
}

export interface LogViewerSecondaryToolbarProps {
  levelChips: Array<[LevelFilter, string, number]>;
  levelFilter: LevelFilter;
  onSelectLevel: (value: LevelFilter) => void;
  summaryNode: React.ReactNode;
  wrapHint: React.ReactNode;
  wrapLines: boolean;
  onToggleWrap: () => void;
  following: boolean;
  deferredQ: string;
  onJumpLatest: () => void;
  copiedAll: boolean;
  onCopyVisible: () => void;
  copyLabel: string;
  copyDisabled: boolean;
  extraTools?: React.ReactNode;
  exportTools?: React.ReactNode;
}

/** 日志查看器次工具栏：级别筛选 / 匹配汇总 / 折行 / 跟随 / 复制 / 导出。 */
export function LogViewerSecondaryToolbar({
  levelChips,
  levelFilter,
  onSelectLevel,
  summaryNode,
  wrapHint,
  wrapLines,
  onToggleWrap,
  following,
  deferredQ,
  onJumpLatest,
  copiedAll,
  onCopyVisible,
  copyLabel,
  copyDisabled,
  extraTools,
  exportTools,
}: LogViewerSecondaryToolbarProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface px-4 py-2 shrink-0">
      <div className="flex items-center gap-1" role="group" aria-label={t('logviewer.levelFilterAria')}>
        {levelChips.map(([value, label, count]) => {
          const active = levelFilter === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              onClick={() => onSelectLevel(value)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                active
                  ? 'bg-accent-soft text-accent'
                  : 'text-fg-secondary hover:bg-subtle hover:text-fg-primary',
              )}
            >
              <span>{label}</span>
              <span className={cn('font-mono text-xs tabular-nums', active ? 'text-accent' : 'text-fg-subtle')}>
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {summaryNode}

      <div className="flex flex-wrap items-center gap-1.5">
        {wrapHint}
        <Button
          variant={wrapLines ? 'subtle' : 'secondary'}
          size="sm"
          aria-pressed={wrapLines}
          onClick={onToggleWrap}
        >
          <WrapText className="size-3.5" aria-hidden="true" />
          {wrapLines ? t('logviewer.unwrap') : t('logviewer.wrap')}
        </Button>
        <Button
          variant={following && !deferredQ ? 'subtle' : 'secondary'}
          size="sm"
          onClick={onJumpLatest}
        >
          <ArrowDown className="size-3.5" aria-hidden="true" />
          {following && !deferredQ ? t('logviewer.following') : t('logviewer.jumpLatest')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={copyDisabled}
          onClick={onCopyVisible}
        >
          {copiedAll ? <Check className="size-3.5 text-success" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
          {copyLabel}
        </Button>
        {extraTools}
        {exportTools}
      </div>
    </div>
  );
}


export function LogViewerErrorBanner({
  error,
  onRetry,
  retryLabel,
}: {
  error: string | null;
  onRetry?: () => void;
  retryLabel: string;
}) {
  if (!error) return null;
  return (
    <div
      className="mx-4 mb-3 flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
      role="alert"
    >
      <AlertTriangle className="size-4 shrink-0 text-danger" aria-hidden="true" />
      <span className="flex-1 min-w-0 break-words">{error}</span>
      {onRetry && (
        <Button variant="secondary" size="xs" onClick={onRetry}>
          {retryLabel}
        </Button>
      )}
    </div>
  );
}

export function LogViewerLoadOlder({
  hiddenCount,
  label,
  onClick,
}: {
  hiddenCount: number;
  label: string;
  onClick: () => void;
}) {
  if (hiddenCount <= 0) return null;
  return (
    <div className="px-4 pb-2">
      <Button variant="ghost" size="xs" className="w-full" onClick={onClick}>
        {label}
      </Button>
    </div>
  );
}

export function LogViewerNewPill({
  count,
  label,
  onClick,
}: {
  count: number;
  label: string;
  onClick: () => void;
}) {
  if (count <= 0) return null;
  return (
    <button
      type="button"
      onClick={onClick}
      className="absolute top-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1 text-xs font-medium text-accent-fg shadow-md hover:bg-accent-hover transition-colors cursor-pointer"
    >
      <Badge tone="accent" className="bg-transparent text-accent-fg p-0">
        {label}
      </Badge>
    </button>
  );
}
