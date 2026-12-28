// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 901 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 右侧多功能 Side Pane · 统一 Diff 审阅器原语。
 * 展示文件变更汇总统计、可折叠单文件 Diff 卡片、一键复制 Diff 与按行着色渲染。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileDiff,
  X,
} from 'lucide-react';
import { cn } from '../../ui';
import {
  collectDiffFindMatches,
  nextDiffFindIndex,
  normalizeDiffFindQuery,
  type DiffFindMatch,
} from '../diff-find';
import { diffFindT } from '../diff-find-texts';
import {
  buildDiffSplitRows,
  readStoredDiffViewMode,
  sliceDiffSplitText,
  writeStoredDiffViewMode,
  type DiffSplitCell,
  type DiffViewMode,
  type DiffViewStorage,
} from '../diff-split';
import { diffSplitT } from '../diff-split-texts';
import { tDiffPreview } from '../diff-preview-texts';
import { parseGitDiffHunks, type ParsedGitHunk } from '../git-hunk-parser';
import { GitHunkActionBar } from './GitHunkActionBar';
import { copyTextToClipboard } from './MarkdownProse';

export interface DiffFileEntry {
  path: string;
  diff: string;
  added?: number;
  removed?: number;
  binary?: boolean;
}

export interface DiffPreviewPaneProps {
  entries: readonly DiffFileEntry[];
  emptyText?: string;
  sessionId?: string;
  onMutated?: () => void;
  /**
   * Explicitly opt in to live worktree hunk mutations (`Stage` / `Unstage` / `Revert`).
   * Defaults to `false` so historical turn snapshots never mutate the current working tree.
   */
  allowHunkMutations?: boolean;
}

type DiffLineKind = 'hunk' | 'meta' | 'add' | 'del' | 'context';

interface ParsedDiffLine {
  kind: DiffLineKind;
  text: string;
}

interface ParsedDiffEntry {
  entry: DiffFileEntry;
  lines: ParsedDiffLine[];
  added: number;
  removed: number;
}

function parseDiffLines(diff: string): ParsedDiffLine[] {
  if (!diff) return [];
  return diff.split(/\r?\n/).map((line): ParsedDiffLine => {
    if (line.startsWith('@@')) return { kind: 'hunk', text: line };
    if (
      line.startsWith('diff --git ')
      || line.startsWith('index ')
      || line.startsWith('--- ')
      || line.startsWith('+++ ')
      || line.startsWith('new file mode ')
      || line.startsWith('deleted file mode ')
      || line.startsWith('rename from ')
      || line.startsWith('rename to ')
      || line.startsWith('\\ No newline')
    ) {
      return { kind: 'meta', text: line };
    }
    if (line.startsWith('+')) return { kind: 'add', text: line };
    if (line.startsWith('-')) return { kind: 'del', text: line };
    return { kind: 'context', text: line };
  });
}

function resolveEntryStats(entry: DiffFileEntry, lines: readonly ParsedDiffLine[]): {
  added: number;
  removed: number;
} {
  const added = typeof entry.added === 'number' && Number.isFinite(entry.added) ? entry.added : -1;
  const removed = typeof entry.removed === 'number' && Number.isFinite(entry.removed) ? entry.removed : -1;
  if (added >= 0 && removed >= 0) return { added, removed };

  let calcAdded = 0;
  let calcRemoved = 0;
  for (const line of lines) {
    if (line.kind === 'add') calcAdded += 1;
    else if (line.kind === 'del') calcRemoved += 1;
  }
  return {
    added: added >= 0 ? added : calcAdded,
    removed: removed >= 0 ? removed : calcRemoved,
  };
}

interface DiffFileCardProps {
  entry: DiffFileEntry;
  lines: readonly ParsedDiffLine[];
  added: number;
  removed: number;
  expanded: boolean;
  onToggleExpand: () => void;
  viewMode: DiffViewMode;
  findMarks?: ReadonlyMap<number, readonly DiffLineMark[]>;
  findActiveIndex?: number;
  sessionId?: string;
  onMutated?: () => void;
  allowHunkMutations?: boolean;
}

interface DiffLineMark {
  start: number;
  end: number;
  /** 全局命中序号（跨文件、跨行递增） */
  index: number;
}

interface DiffFindGlobalMatch extends DiffFindMatch {
  entryIndex: number;
  index: number;
}

/** 行文本按命中切片渲染 `<mark>`；未命中时原样返回文本，不改原始语义。 */
function renderDiffLineText(
  text: string,
  marks: readonly DiffLineMark[] | undefined,
  activeIndex: number,
): React.ReactNode {
  if (text === '') return '\u00A0';
  if (!marks || marks.length === 0) return text;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const mark of marks) {
    if (mark.start > cursor) parts.push(text.slice(cursor, mark.start));
    const isCurrent = mark.index === activeIndex;
    parts.push(
      <mark
        key={`diff-find-${mark.index}`}
        data-testid="diff-find-hit"
        data-current={isCurrent ? 'true' : undefined}
        className="rounded-sm bg-warning/30 text-fg-primary data-[current=true]:bg-warning/60 data-[current=true]:outline data-[current=true]:outline-2 data-[current=true]:outline-focus-ring"
      >
        {text.slice(mark.start, mark.end)}
      </mark>,
    );
    cursor = mark.end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

function DiffFileCard({
  entry,
  lines,
  added,
  removed,
  expanded,
  onToggleExpand,
  viewMode,
  findMarks,
  findActiveIndex = -1,
  sessionId = '',
  onMutated,
  allowHunkMutations = false,
}: DiffFileCardProps): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const parsedHunks = useMemo(() => {
    if (!allowHunkMutations || entry.binary || !entry.diff) return null;
    return parseGitDiffHunks(entry.path, entry.diff, { binary: entry.binary });
  }, [allowHunkMutations, entry.binary, entry.diff, entry.path]);

  useEffect(() => () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  async function handleCopyDiff(event: React.MouseEvent<HTMLButtonElement>): Promise<void> {
    event.stopPropagation();
    const ok = await copyTextToClipboard(entry.diff);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 1500);
  }

  return (
    <article
      className="overflow-hidden rounded-lg border border-border-subtle bg-card"
      data-testid="diff-file-card"
      data-path={entry.path}
    >
      <div
        className={cn(
          'flex items-center justify-between gap-2 bg-sidebar/80 px-2.5 py-1.5',
          expanded && 'border-b border-border-subtle',
        )}
      >
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-fg-primary transition-colors hover:text-fg-primary cursor-pointer"
          aria-expanded={expanded}
          title={entry.path}
          data-testid="diff-file-toggle"
          onClick={onToggleExpand}
        >
          {expanded ? (
            <ChevronDown className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          )}
          <span className="min-w-0 truncate font-mono text-ui-sm font-medium text-fg-primary">
            {entry.path}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {entry.binary ? (
            <span className="rounded-full border border-border-subtle bg-panel px-1.5 py-0.5 text-ui-xs text-fg-muted">
              {tDiffPreview('diffPreview.binary')}
            </span>
          ) : (
            <span className="flex items-center gap-1 font-mono text-ui-xs font-medium tabular-nums">
              <span className="rounded bg-success-soft px-1.5 py-0.5 text-success">
                +{added}
              </span>
              <span className="rounded bg-danger-soft px-1.5 py-0.5 text-danger">
                -{removed}
              </span>
            </span>
          )}

          {!entry.binary && entry.diff ? (
            <button
              type="button"
              className={cn(
                'inline-flex h-6 min-h-[var(--control-h-xs)] items-center gap-1 rounded-md px-1.5 text-ui-xs transition-colors cursor-pointer',
                copied
                  ? 'bg-success-soft text-success font-medium'
                  : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
              )}
              title={copied ? tDiffPreview('diffPreview.copied') : tDiffPreview('diffPreview.copy')}
              aria-label={copied ? tDiffPreview('diffPreview.copied') : tDiffPreview('diffPreview.copy')}
              data-testid="diff-file-copy"
              onClick={(event) => void handleCopyDiff(event)}
            >
              {copied ? (
                <>
                  <Check className="size-3" aria-hidden="true" />
                  <span>{tDiffPreview('diffPreview.copiedShort')}</span>
                </>
              ) : (
                <Copy className="size-3" aria-hidden="true" />
              )}
            </button>
          ) : null}
        </div>
      </div>

      {expanded ? (
        entry.binary ? (
          <div className="bg-panel px-3 py-2.5 text-ui-xs text-fg-muted">
            {tDiffPreview('diffPreview.binaryUnavailable')}
          </div>
        ) : lines.length === 0 ? (
          <div className="bg-panel px-3 py-2.5 text-ui-xs text-fg-muted">
            {tDiffPreview('diffPreview.noTextDiff')}
          </div>
        ) : viewMode === 'split' ? (
          <DiffSplitView
            lines={lines}
            findMarks={findMarks}
            findActiveIndex={findActiveIndex}
            hunkByHeaderLine={allowHunkMutations ? parsedHunks?.hunkByHeaderLine : undefined}
            sessionId={sessionId}
            onMutated={onMutated}
            allowHunkMutations={allowHunkMutations}
          />
        ) : (
          <div className="overflow-x-auto bg-panel font-mono text-ui-xs leading-relaxed">
            <div className="min-w-full w-max py-1">
              {lines.map((line, idx) => {
                const hunk = allowHunkMutations && line.kind === 'hunk'
                  ? parsedHunks?.hunkByHeaderLine.get(idx) ?? null
                  : null;
                if (hunk) {
                  return (
                    <div
                      key={idx}
                      className="flex flex-wrap items-center justify-between gap-2 bg-info-soft px-3 py-0.5 font-medium text-info"
                      data-testid="diff-preview-hunk-header"
                    >
                      <span className="whitespace-pre">
                        {renderDiffLineText(line.text, findMarks?.get(idx), findActiveIndex)}
                      </span>
                      <GitHunkActionBar
                        sessionId={sessionId}
                        hunk={hunk}
                        source="unstaged"
                        writeDisabled={!sessionId}
                        onMutated={() => onMutated?.()}
                      />
                    </div>
                  );
                }
                return (
                  <div
                    key={idx}
                    className={cn(
                      'px-3 py-0 whitespace-pre',
                      line.kind === 'hunk' && 'bg-info-soft text-info font-medium',
                      line.kind === 'meta' && 'bg-sidebar/60 text-fg-subtle',
                      line.kind === 'add' && 'bg-success-soft text-fg-primary',
                      line.kind === 'del' && 'bg-danger-soft text-fg-primary',
                      line.kind === 'context' && 'text-fg-secondary',
                    )}
                  >
                    {renderDiffLineText(line.text, findMarks?.get(idx), findActiveIndex)}
                  </div>
                );
              })}
            </div>
          </div>
        )
      ) : null}
    </article>
  );
}

function resolveDiffViewStorage(): DiffViewStorage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

interface DiffSplitCellViewProps {
  side: 'left' | 'right';
  cell: DiffSplitCell | null;
  findMarks?: ReadonlyMap<number, readonly DiffLineMark[]>;
  findActiveIndex: number;
}

function DiffSplitCellView({
  side,
  cell,
  findMarks,
  findActiveIndex,
}: DiffSplitCellViewProps): React.JSX.Element {
  const sideTestId = side === 'left' ? 'diff-split-left' : 'diff-split-right';
  if (!cell) {
    return (
      <div
        className="min-w-0 whitespace-pre border-border-subtle bg-sidebar/30 px-2 text-fg-subtle"
        data-testid={sideTestId}
        data-empty="true"
        aria-hidden="true"
      >
        {'\u00A0'}
      </div>
    );
  }
  const slice = sliceDiffSplitText(cell.kind, cell.text, findMarks?.get(cell.lineIndex));
  return (
    <div
      className={cn(
        'min-w-0 whitespace-pre border-border-subtle px-2',
        side === 'left' && 'border-r',
        cell.kind === 'add' && 'bg-success-soft text-fg-primary',
        cell.kind === 'del' && 'bg-danger-soft text-fg-primary',
        cell.kind === 'context' && 'text-fg-secondary',
      )}
      data-testid={sideTestId}
      data-kind={cell.kind}
      data-line-index={cell.lineIndex}
    >
      {renderDiffLineText(slice.text, slice.marks, findActiveIndex)}
    </div>
  );
}

interface DiffSplitViewProps {
  lines: readonly ParsedDiffLine[];
  findMarks?: ReadonlyMap<number, readonly DiffLineMark[]>;
  findActiveIndex: number;
  hunkByHeaderLine?: ReadonlyMap<number, ParsedGitHunk>;
  sessionId?: string;
  onMutated?: () => void;
  allowHunkMutations?: boolean;
}

/** 并排视图：行模型来自纯函数 buildDiffSplitRows，两侧按原 lineIndex 取 findMarks。 */
function DiffSplitView({
  lines,
  findMarks,
  findActiveIndex,
  hunkByHeaderLine,
  sessionId = '',
  onMutated,
  allowHunkMutations = false,
}: DiffSplitViewProps): React.JSX.Element {
  const rows = useMemo(() => buildDiffSplitRows(lines), [lines]);
  return (
    <div
      className="overflow-x-auto bg-panel font-mono text-ui-xs leading-relaxed"
      data-testid="diff-split-view"
    >
      <div className="w-max min-w-full py-1">
        {rows.map((row, rowIndex) => {
          if (row.kind === 'pair') {
            return (
              <div key={rowIndex} className="grid grid-cols-2" data-testid="diff-split-row">
                <DiffSplitCellView
                  side="left"
                  cell={row.left}
                  findMarks={findMarks}
                  findActiveIndex={findActiveIndex}
                />
                <DiffSplitCellView
                  side="right"
                  cell={row.right}
                  findMarks={findMarks}
                  findActiveIndex={findActiveIndex}
                />
              </div>
            );
          }
          const hunk = allowHunkMutations && row.kind === 'hunk'
            ? hunkByHeaderLine?.get(row.lineIndex) ?? null
            : null;
          return (
            <div
              key={rowIndex}
              className={cn(
                'px-3 py-0 whitespace-pre',
                row.kind === 'hunk' && 'bg-info-soft text-info font-medium',
                row.kind === 'meta' && 'bg-sidebar/60 text-fg-subtle',
                hunk && 'flex flex-wrap items-center justify-between gap-2 py-0.5',
              )}
              data-testid="diff-split-header"
              data-line-index={row.lineIndex}
            >
              <span>{renderDiffLineText(row.text, findMarks?.get(row.lineIndex), findActiveIndex)}</span>
              {hunk ? (
                <GitHunkActionBar
                  sessionId={sessionId}
                  hunk={hunk}
                  source="unstaged"
                  writeDisabled={!sessionId}
                  onMutated={() => onMutated?.()}
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface DiffViewToggleProps {
  viewMode: DiffViewMode;
  onChange: (mode: DiffViewMode) => void;
}

function DiffViewToggle({ viewMode, onChange }: DiffViewToggleProps): React.JSX.Element {
  const buttonClass = (active: boolean): string => cn(
    'inline-flex h-5 min-h-[var(--control-h-xs)] shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-ui-xs font-medium transition-colors cursor-pointer',
    active ? 'bg-card text-fg-primary shadow-2xs' : 'text-fg-muted hover:text-fg-primary',
  );
  return (
    <div
      className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border-subtle bg-sidebar p-0.5"
      role="group"
      aria-label={diffSplitT('diffView.label')}
      data-testid="diff-view-toggle"
    >
      <button
        type="button"
        className={buttonClass(viewMode === 'unified')}
        aria-pressed={viewMode === 'unified'}
        title={diffSplitT('diffView.switchUnified')}
        data-testid="diff-view-unified"
        onClick={() => onChange('unified')}
      >
        {diffSplitT('diffView.unified')}
      </button>
      <button
        type="button"
        className={buttonClass(viewMode === 'split')}
        aria-pressed={viewMode === 'split'}
        title={diffSplitT('diffView.switchSplit')}
        data-testid="diff-view-split"
        onClick={() => onChange('split')}
      >
        {diffSplitT('diffView.split')}
      </button>
    </div>
  );
}

interface DiffFindBarProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  /** 1-based 当前命中序号；无命中为 0 */
  current: number;
  total: number;
  onQueryChange: (value: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
}

function DiffFindBar({
  inputRef,
  query,
  current,
  total,
  onQueryChange,
  onPrev,
  onNext,
  onClose,
  onKeyDown,
}: DiffFindBarProps): React.JSX.Element {
  const noMatches = total === 0;
  return (
    <div
      className="flex shrink-0 items-center gap-1 border-b border-border-subtle bg-card px-3 py-1.5 text-ui-xs"
      data-testid="diff-find-bar"
      role="search"
      aria-label={diffFindT('diffFind.label')}
      onKeyDown={onKeyDown}
    >
      <input
        ref={inputRef}
        type="text"
        className="min-w-0 flex-1 rounded border border-border-subtle bg-surface px-1.5 py-1 text-ui-xs text-fg-primary outline-none focus-visible:border-focus-ring"
        data-testid="diff-find-input"
        value={query}
        placeholder={diffFindT('diffFind.placeholder')}
        aria-label={diffFindT('diffFind.label')}
        onChange={(event) => onQueryChange(event.target.value)}
      />
      <span
        className="min-w-10 shrink-0 text-center tabular-nums text-fg-muted"
        data-testid="diff-find-count"
        role="status"
        aria-live="polite"
      >
        {diffFindT('diffFind.count', current, total)}
      </span>
      <button
        type="button"
        className="inline-flex size-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
        data-testid="diff-find-prev"
        aria-label={diffFindT('diffFind.prev')}
        title={diffFindT('diffFind.prev')}
        disabled={noMatches}
        onClick={onPrev}
      >
        <span aria-hidden="true">↑</span>
      </button>
      <button
        type="button"
        className="inline-flex size-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
        data-testid="diff-find-next"
        aria-label={diffFindT('diffFind.next')}
        title={diffFindT('diffFind.next')}
        disabled={noMatches}
        onClick={onNext}
      >
        <span aria-hidden="true">↓</span>
      </button>
      <button
        type="button"
        className="inline-flex size-6 min-h-[var(--control-h-xs)] min-w-[var(--control-h-xs)] shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
        data-testid="diff-find-close"
        aria-label={diffFindT('diffFind.close')}
        title={diffFindT('diffFind.close')}
        onClick={onClose}
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

interface UseDiffFindOptions {
  parsedEntries: readonly ParsedDiffEntry[];
  isExpanded: (path: string, index: number) => boolean;
  setExpandedOverrides: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  paneRef: React.RefObject<HTMLDivElement | null>;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  viewMode: DiffViewMode;
}

interface DiffFindController {
  open: boolean;
  query: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  currentIndex: number;
  count: number;
  marksByEntry: Array<Map<number, DiffLineMark[]>>;
  setQuery: (value: string) => void;
  prev: () => void;
  next: () => void;
  close: () => void;
  onPaneKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  onBarKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
}

/** Diff 内查找状态、命中投影、滚动/展开与键盘处理（仅作用于本 DiffPreviewPane 的显示层）。 */
function useDiffFind({
  parsedEntries,
  isExpanded,
  setExpandedOverrides,
  paneRef,
  scrollRef,
  viewMode,
}: UseDiffFindOptions): DiffFindController {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const normalizedQuery = normalizeDiffFindQuery(query);
  const matches = useMemo<DiffFindGlobalMatch[]>(() => {
    if (!open || normalizedQuery === '') return [];
    const out: DiffFindGlobalMatch[] = [];
    for (let entryIndex = 0; entryIndex < parsedEntries.length; entryIndex += 1) {
      const found = collectDiffFindMatches(parsedEntries[entryIndex].lines, normalizedQuery);
      for (const match of found) {
        out.push({ ...match, entryIndex, index: out.length });
      }
    }
    return out;
  }, [open, normalizedQuery, parsedEntries]);

  const count = matches.length;
  const currentIndex = count > 0 ? nextDiffFindIndex(active, 0, count) : -1;
  const currentMatch = currentIndex >= 0 ? matches[currentIndex] : null;
  const currentKey = currentMatch
    ? `${currentMatch.entryIndex}:${currentMatch.lineIndex}:${currentMatch.start}:${currentMatch.end}`
    : '';

  const marksByEntry = useMemo(() => {
    const maps: Array<Map<number, DiffLineMark[]>> = parsedEntries.map(() => new Map());
    if (!open || count === 0) return maps;
    for (const match of matches) {
      const map = maps[match.entryIndex];
      if (!map) continue;
      const marks = map.get(match.lineIndex);
      const mark = { start: match.start, end: match.end, index: match.index };
      if (marks) marks.push(mark);
      else map.set(match.lineIndex, [mark]);
    }
    return maps;
  }, [open, count, matches, parsedEntries]);

  useEffect(() => {
    if (!open) return;
    const input = inputRef.current;
    if (input && typeof input.focus === 'function') {
      input.focus();
      if (typeof input.select === 'function') input.select();
    }
  }, [open]);

  useEffect(() => {
    if (!open || !currentMatch) return;
    const item = parsedEntries[currentMatch.entryIndex];
    if (!item || isExpanded(item.entry.path, currentMatch.entryIndex)) return;
    setExpandedOverrides((prev) => (
      prev[item.entry.path] === true ? prev : { ...prev, [item.entry.path]: true }
    ));
  }, [open, currentKey, viewMode]);

  useEffect(() => {
    if (!open || currentKey === '') return;
    const scroller = scrollRef.current;
    if (!scroller || typeof scroller.querySelector !== 'function') return;
    const hit = scroller.querySelector<HTMLElement>('[data-testid="diff-find-hit"][data-current="true"]');
    if (!hit || typeof hit.scrollIntoView !== 'function') return;
    const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) hit.scrollIntoView({ block: 'center', behavior: 'instant' });
    else hit.scrollIntoView({ block: 'center' });
  }, [open, currentKey, viewMode]);

  function focusInput(): void {
    const input = inputRef.current;
    if (input && typeof input.focus === 'function') {
      input.focus();
      if (typeof input.select === 'function') input.select();
    }
  }

  function openFind(): void {
    if (open) {
      focusInput();
      return;
    }
    const doc = typeof document !== 'undefined' ? document : null;
    const activeElement = (doc?.activeElement ?? null) as HTMLElement | null;
    returnFocusRef.current = activeElement && activeElement !== doc?.body && typeof activeElement.focus === 'function'
      ? activeElement
      : paneRef.current;
    setOpen(true);
    focusInput();
  }

  function closeFind(): void {
    setOpen(false);
    setQuery('');
    setActive(0);
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (target && typeof target.focus === 'function') target.focus();
  }

  function moveFind(delta: number): void {
    if (count <= 0) return;
    const next = nextDiffFindIndex(currentIndex, delta, count);
    if (next >= 0) setActive(next);
  }

  function onPaneKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
    const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
    if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'f') {
      event.preventDefault();
      event.stopPropagation();
      openFind();
      return;
    }
    if (key === 'escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      closeFind();
    }
  }

  function onBarKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeFind();
      return;
    }
    if (event.key === 'Enter' && event.target === inputRef.current) {
      event.preventDefault();
      moveFind(event.shiftKey ? -1 : 1);
    }
  }

  return {
    open,
    query,
    inputRef,
    currentIndex,
    count,
    marksByEntry,
    setQuery: (value: string) => {
      setQuery(value);
      setActive(0);
    },
    prev: () => moveFind(-1),
    next: () => moveFind(1),
    close: closeFind,
    onPaneKeyDown,
    onBarKeyDown,
  };
}

export function DiffPreviewPane({
  entries,
  emptyText = tDiffPreview('diffPreview.empty'),
  sessionId = '',
  onMutated,
  allowHunkMutations = false,
}: DiffPreviewPaneProps): React.JSX.Element {
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const paneRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<DiffViewMode>(() => readStoredDiffViewMode(resolveDiffViewStorage()));

  const parsedEntries = useMemo(
    () => entries.map((entry) => {
      const lines = entry.binary ? [] : parseDiffLines(entry.diff);
      const stats = resolveEntryStats(entry, lines);
      return {
        entry,
        lines,
        added: stats.added,
        removed: stats.removed,
      };
    }),
    [entries],
  );

  const totals = useMemo(
    () => parsedEntries.reduce(
      (acc, item) => ({
        added: acc.added + item.added,
        removed: acc.removed + item.removed,
      }),
      { added: 0, removed: 0 },
    ),
    [parsedEntries],
  );

  const defaultExpandedCount = entries.length > 6 ? 3 : entries.length;

  function isExpanded(path: string, index: number): boolean {
    if (Object.prototype.hasOwnProperty.call(expandedOverrides, path)) {
      return expandedOverrides[path] === true;
    }
    return index < defaultExpandedCount;
  }

  function toggleCard(path: string, index: number): void {
    const current = isExpanded(path, index);
    setExpandedOverrides((prev) => ({
      ...prev,
      [path]: !current,
    }));
  }

  function handleViewModeChange(next: DiffViewMode): void {
    setViewMode(next);
    writeStoredDiffViewMode(resolveDiffViewStorage(), next);
  }

  const find = useDiffFind({
    parsedEntries,
    isExpanded,
    setExpandedOverrides,
    paneRef,
    scrollRef,
    viewMode,
  });

  if (entries.length === 0) {
    return (
      <div
        className="flex h-full min-h-0 flex-col items-center justify-center gap-2 rounded-lg border border-border-subtle bg-panel px-6 py-10 text-center"
        data-testid="diff-preview-empty"
      >
        <div className="flex size-9 items-center justify-center rounded-full border border-border-subtle bg-sidebar text-fg-muted">
          <FileDiff className="size-4" aria-hidden="true" />
        </div>
        <p className="text-ui-sm text-fg-muted">{emptyText}</p>
      </div>
    );
  }

  const allExpanded = parsedEntries.every((item, idx) => isExpanded(item.entry.path, idx));

  function handleToggleAll(): void {
    const nextValue = !allExpanded;
    const nextMap: Record<string, boolean> = {};
    for (const item of parsedEntries) {
      nextMap[item.entry.path] = nextValue;
    }
    setExpandedOverrides(nextMap);
  }

  return (
    <div
      ref={paneRef}
      tabIndex={-1}
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border-subtle bg-panel text-fg-primary outline-none"
      data-testid="diff-preview-pane"
      onKeyDown={find.onPaneKeyDown}
    >
      <div
        className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-card px-3 py-2"
        data-testid="diff-preview-summary"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-ui-sm font-medium text-fg-primary tabular-nums">
            {tDiffPreview('diffPreview.modifiedCount', entries.length)}
          </span>
          <span className="flex shrink-0 items-center gap-1.5 font-mono text-ui-xs font-medium tabular-nums">
            <span className="text-success" data-testid="diff-total-added">
              +{totals.added}
            </span>
            <span className="text-danger" data-testid="diff-total-removed">
              -{totals.removed}
            </span>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <DiffViewToggle viewMode={viewMode} onChange={handleViewModeChange} />
          {entries.length > 1 ? (
            <button
              type="button"
              className="inline-flex min-h-[var(--control-h-xs)] shrink-0 items-center whitespace-nowrap rounded-md px-2 py-0.5 text-ui-xs text-fg-muted transition-colors hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
              data-testid="diff-toggle-all"
              onClick={handleToggleAll}
            >
              {allExpanded ? tDiffPreview('diffPreview.collapseAll') : tDiffPreview('diffPreview.expandAll')}
            </button>
          ) : null}
        </div>
      </div>

      {find.open ? (
        <DiffFindBar
          inputRef={find.inputRef}
          query={find.query}
          current={find.currentIndex >= 0 ? find.currentIndex + 1 : 0}
          total={find.count}
          onQueryChange={find.setQuery}
          onPrev={find.prev}
          onNext={find.next}
          onClose={find.close}
          onKeyDown={find.onBarKeyDown}
        />
      ) : null}

      <div ref={scrollRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5">
        {parsedEntries.map((item, idx) => (
          <DiffFileCard
            key={item.entry.path}
            entry={item.entry}
            lines={item.lines}
            added={item.added}
            removed={item.removed}
            expanded={isExpanded(item.entry.path, idx)}
            onToggleExpand={() => toggleCard(item.entry.path, idx)}
            viewMode={viewMode}
            findMarks={find.marksByEntry[idx]}
            findActiveIndex={find.currentIndex}
            sessionId={sessionId}
            onMutated={onMutated}
            allowHunkMutations={allowHunkMutations}
          />
        ))}
      </div>
    </div>
  );
}

export default DiffPreviewPane;
