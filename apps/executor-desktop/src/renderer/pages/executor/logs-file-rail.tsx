/** 日志中心左侧文件栏：搜索过滤 + 点击切换；只渲染，数据由页面编排。 */
import React from 'react';
import { Button, Input, cn } from '../../ui';
import type { LogFile } from './logs-data';
import type { LtKey } from './logs-texts';

type T = (key: LtKey, ...args: (string | number | boolean)[]) => string;

interface Props {
  t: T;
  files: readonly LogFile[];
  filesError: string | null;
  fileQuery: string;
  selected: LogFile | null;
  liveCount: number | null;
  lineCount: number;
  onQueryChange: (value: string) => void;
  onSelect: (file: LogFile | null) => void;
  onRetry: () => void;
}

function basename(file: LogFile): string {
  const parts = String(file.path ?? '').split(/[\\/]/);
  return parts[parts.length - 1] || file.label || '—';
}

/** 日期主 / 文件名次：把 2026-12-18 拆成可一眼区分的 12-18 + 2026。 */
function dateLabel(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date ?? ''));
  return match ? `${match[2]}-${match[3]}` : String(date ?? '') || '—';
}

function dateYear(date: string): string {
  const match = /^(\d{4})/.exec(String(date ?? ''));
  return match ? match[1] : '';
}

export default function LogsFileRail({
  t, files, filesError, fileQuery, selected, liveCount, lineCount,
  onQueryChange, onSelect, onRetry,
}: Props): React.JSX.Element {
  const needle = fileQuery.trim().toLowerCase();
  const visible = needle
    ? files.filter((f) =>
      String(f.label ?? '').toLowerCase().includes(needle)
      || String(f.path ?? '').toLowerCase().includes(needle))
    : files;

  return (
    <aside
      data-testid="logs-file-rail"
      aria-label={t('logs.files.heading')}
      className="flex w-[clamp(150px,24%,240px)] shrink-0 flex-col border-r border-border-subtle bg-sidebar"
    >
      <div className="flex items-center justify-between px-3 pb-1.5 pt-3">
        <span className="text-ui-xs font-semibold text-fg-primary">{t('logs.files.heading')}</span>
        <span className="text-ui-xs text-fg-muted tabular-nums">{t('logs.files.count', files.length)}</span>
        {filesError ? (
          <Button type="button" variant="link" size="xs" onClick={onRetry} data-testid="logs-files-retry">
            {t('logs.files.retry')}
          </Button>
        ) : null}
      </div>
      <div className="px-3 pb-2">
        <Input
          type="search"
          inputSize="sm"
          value={fileQuery}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={t('logs.files.search')}
          aria-label={t('logs.files.search')}
          data-testid="logs-file-search"
          className="w-full text-ui-xs"
        />
      </div>
      {filesError ? <div role="alert" className="px-3 pb-2 text-ui-xs text-danger">{filesError}</div> : null}
      <ul className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1.5 pb-2">
        <li>
          <button
            type="button"
            data-testid="logs-file-live"
            aria-pressed={selected === null}
            onClick={() => onSelect(null)}
            className={cn(
              'block w-full rounded-control border px-2 py-2 text-left text-ui-caption transition-colors cursor-pointer',
              selected === null ? 'border-accent/40 bg-card-selected text-fg-primary' : 'border-transparent text-fg-secondary hover:bg-menu-hover',
            )}
          >
            <span className="flex w-full items-center justify-between gap-2">
              <span className="font-medium">{t('logs.live.label')}</span>
              {liveCount !== null && <span className="shrink-0 text-ui-xs text-fg-muted tabular-nums">{t('logs.files.lines', liveCount)}</span>}
            </span>
          </button>
        </li>
        {visible.map((file) => (
          <li key={file.path}>
            <button
              type="button"
              title={file.path}
              aria-pressed={selected?.path === file.path}
              data-testid={`logs-file-item-${file.date || file.label}`}
              onClick={() => onSelect(file)}
              className={cn(
                'block w-full rounded-control border px-2 py-2 text-left transition-colors cursor-pointer',
                selected?.path === file.path ? 'border-accent/40 bg-card-selected text-fg-primary' : 'border-transparent text-fg-secondary hover:bg-menu-hover',
              )}
            >
              <span className="flex w-full items-baseline justify-between gap-2">
                <span className="text-ui-base font-semibold leading-tight tabular-nums text-fg-primary">
                  {dateLabel(file.date)}
                </span>
                <span className="text-ui-xs text-fg-muted tabular-nums">{dateYear(file.date)}</span>
              </span>
              <span className="mt-0.5 block truncate font-mono text-ui-xs text-fg-secondary">
                {file.label || basename(file)}
              </span>
            </button>
          </li>
        ))}
        {!filesError && visible.length === 0 ? (
          <li className="flex flex-col items-center gap-2 px-2 py-6 text-center text-ui-xs text-fg-muted">
            <span>{t('logs.files.empty')}</span>
            {fileQuery.trim() ? (
              <Button type="button" variant="link" size="xs" onClick={() => onQueryChange('')}>
                {t('logs.viewer.clearFilters')}
              </Button>
            ) : null}
          </li>
        ) : null}
      </ul>
      {selected ? (
        <div className="border-t border-border-subtle px-3 py-1.5 text-ui-xs text-fg-muted">
          <div className="break-all font-mono" title={selected.path}>{basename(selected)}</div>
          <div className="tabular-nums">{t('logs.files.lines', lineCount)}</div>
        </div>
      ) : null}
    </aside>
  );
}
