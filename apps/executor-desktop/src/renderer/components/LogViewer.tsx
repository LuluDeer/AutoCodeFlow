// ALLOW: Wave 44–58 功能与测试集中本文件（LogViewer@L329 函数体 307 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import React, { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Download,
  Search,
  Terminal,
} from 'lucide-react';
import LogLineList from './LogLineList';
import LogViewerToolbar, {
  LogViewerSecondaryToolbar,
  LogViewerErrorBanner,
  LogViewerLoadOlder,
  LogViewerNewPill,
} from './LogViewerToolbar';
import { createCfgTexts, resolveRendererLocale } from '../i18n';
import { Button, Spinner, cn } from '../ui';

/** V4 后续优化（6）：查看器内置文案入双语表（zh 值与原硬编码逐字一致）。 */
const locale = resolveRendererLocale(() => navigator.language);
const t = createCfgTexts(locale);
const AUTO_WRAP_HINT = locale === 'zh' ? '超长行已自动折行' : 'Long line auto-wrapped';
const COPY_ALL_LABEL = locale === 'zh' ? '复制全部' : 'Copy all';
const COPIED_LABEL = locale === 'zh' ? '已复制' : 'Copied';

/**
 * LV-03 判据：单条日志行估算宽度达到「内容区 2 屏宽」即默认折行（1440 客户区
 * ≈ 2880px / 等宽字体约 7.6px/字 ≈ 379 字）。clientWidth=0（首帧/无 DOM）时用
 * 380 字兜底。纯函数，selftest 直接断言边界与缩放视口。
 */
export const AUTO_WRAP_VIEWPORTS = 2;
export const AUTO_WRAP_FALLBACK_CHARS = 380;
const MONO_CHAR_PX = 7.6;
export function isOverlongLogLine(text: string, clientWidth: number): boolean {
  const budgetPx = clientWidth > 0
    ? clientWidth * AUTO_WRAP_VIEWPORTS
    : MONO_CHAR_PX * AUTO_WRAP_FALLBACK_CHARS;
  return text.length * MONO_CHAR_PX >= budgetPx;
}

export function viewerLogExportFilename(prefix: string, date: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}.txt`;
}

export interface ViewerLogExportResult {
  ok: boolean;
  filename: string;
  error?: string;
}

export function exportViewerLogText(
  lines: readonly ViewerLine[],
  filename: string,
): ViewerLogExportResult {
  try {
    const text = lines.map((line) => line.text).join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.setAttribute('href', url);
    anchor.setAttribute('download', filename);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true, filename };
  } catch (err) {
    return { ok: false, filename, error: err instanceof Error ? err.message : String(err) };
  }
}

interface AutoWrapState {
  wrapLines: boolean;
  toggle: () => void;
  hint: React.ReactNode;
}

function useAutoWrap(
  displayed: Array<{ line: ViewerLine }>,
  containerRef: React.RefObject<HTMLDivElement | null>,
): AutoWrapState {
  const [userChoice, setUserChoice] = useState<boolean | null>(null);
  const [clientWidth, setClientWidth] = useState(0);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => setClientWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef]);
  const overlong = displayed.some(({ line }) => isOverlongLogLine(line.text, clientWidth));
  const wrapLines = userChoice ?? overlong;
  return {
    wrapLines,
    toggle: () => setUserChoice(!wrapLines),
    hint: overlong && wrapLines
      ? <span className="text-xs text-fg-muted" title={AUTO_WRAP_HINT}>{AUTO_WRAP_HINT}</span>
      : null,
  };
}

interface EmptyStatesProps {
  lines: ViewerLine[];
  error: string | null;
  loading: boolean;
  filteredCount: number;
  q: string;
  emptyState?: React.ReactNode;
  emptyFilteredState?: React.ReactNode;
}

function LogEmptyStates({
  lines, error, loading, filteredCount, q, emptyState, emptyFilteredState,
}: EmptyStatesProps) {
  return (
    <>
      {lines.length === 0 && !error && (
        loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-[var(--log-dim)]">
            <Spinner size="sm" />
            <span>{t('logviewer.loadingLogs')}</span>
          </div>
        ) : (
          emptyState ?? (
            <div className="flex items-center justify-center gap-2 py-16 text-xs text-[var(--log-dim)]">
              <Terminal className="size-3.5" aria-hidden="true" />
              <span>{t('logviewer.waiting')}</span>
            </div>
          )
        )
      )}
      {filteredCount === 0 && lines.length > 0 && (
        emptyFilteredState ?? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-[var(--log-dim)]">
            <Search className="size-3.5" aria-hidden="true" />
            <span>{q ? t('logviewer.noMatch') : t('logviewer.levelEmpty')}</span>
          </div>
        )
      )}
    </>
  );
}

function LogExportTools({
  lines, filename,
}: { lines: Array<{ line: ViewerLine }>; filename: string }) {
  const [note, setNote] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), 6000);
    return () => clearTimeout(timer);
  }, [note]);

  async function handleExport() {
    const rows = lines.map(({ line }) => line);
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI?.exportTextFile;
    if (typeof bridge === 'function') {
      try {
        const res = await bridge({
          content: rows.map((row) => row.text).join('\n'),
          suggestedFilename: filename,
        });
        if (res?.ok === true) {
          setNote({ kind: 'ok', text: t('history.exportLogDone', res.path ?? filename) });
          return;
        }
        if (res?.canceled === true) return;
        setNote({ kind: 'err', text: t('history.exportLogFail', res?.error ?? 'bridge_failed') });
        return;
      } catch (err) {
        setNote({ kind: 'err', text: t('history.exportLogFail', err instanceof Error ? err.message : String(err)) });
        return;
      }
    }
    const result = exportViewerLogText(rows, filename);
    setNote(result.ok
      ? { kind: 'ok', text: t('history.exportLogDone', result.filename) }
      : { kind: 'err', text: t('history.exportLogFail', result.error ?? '') });
  }

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        data-role="export-log"
        onClick={handleExport}
        title={t('history.exportLogTitle')}
      >
        <Download className="size-3.5" aria-hidden="true" />
        {t('history.exportLog')}
      </Button>
      {note && (
        <span
          className={cn(
            'text-xs font-medium px-2 py-0.5 rounded-md',
            note.kind === 'ok' ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger',
          )}
          role={note.kind === 'ok' ? 'status' : 'alert'}
        >
          {note.text}
        </span>
      )}
    </>
  );
}

export type ViewerLogLevel = '' | 'warn' | 'error';
export type ViewerLevelFilter = 'all' | 'issues' | 'warn' | 'error';
export interface ViewerLine { id: number | string; text: string; level: ViewerLogLevel; }

const LOG_VIEWER_PAGE = 350;

export function buildLowerLogTexts(lines: readonly ViewerLine[]): string[] {
  return lines.map((line) => line.text.toLowerCase());
}

export function filterViewerLines(
  lines: readonly ViewerLine[],
  lowerTexts: readonly string[],
  levelFilter: ViewerLevelFilter,
  q: string,
): Array<{ line: ViewerLine; i: number }> {
  const out: Array<{ line: ViewerLine; i: number }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const levelMatch = levelFilter === 'all'
      || (levelFilter === 'issues' ? line.level !== '' : line.level === levelFilter);
    if (!levelMatch) continue;
    if (q && !lowerTexts[i].includes(q)) continue;
    out.push({ line, i });
  }
  return out;
}

const viewerStack: symbol[] = [];

function isTopOfViewerStack(self: symbol): boolean {
  return viewerStack[viewerStack.length - 1] === self;
}

let openViewerCount = 0;
type ViewerCountListener = (count: number) => void;
const viewerCountListeners = new Set<ViewerCountListener>();

/** App.tsx 用：订阅全屏查看器开合；返回取消订阅函数。 */
export function subscribeLogViewerCount(listener: ViewerCountListener): () => void {
  viewerCountListeners.add(listener);
  listener(openViewerCount);
  return () => { viewerCountListeners.delete(listener); };
}

function notifyViewerCount(open: boolean): void {
  openViewerCount = Math.max(0, openViewerCount + (open ? 1 : -1));
  for (const listener of viewerCountListeners) listener(openViewerCount);
}

/** Shared dark terminal styling for LogLineList children inside Tailwind containers. */
export const LOG_LINE_LIST_CLASS = [
  'font-mono text-xs leading-[1.6] text-[var(--log-fg)] select-text',
  '[&_.log-line]:relative [&_.log-line]:flex [&_.log-line]:items-start [&_.log-line]:gap-2.5 [&_.log-line]:px-3.5 [&_.log-line]:py-[1px] [&_.log-line]:rounded-xs',
  '[&_.log-line:hover]:bg-[color-mix(in_srgb,var(--log-fg)_7%,transparent)]',
  '[&_.log-line.warn]:text-[var(--log-warn)]',
  '[&_.log-line.error]:text-[var(--log-error)]',
  '[&_.log-line.log-highlight]:bg-focus-ring/25 [&_.log-line.log-highlight]:ring-1 [&_.log-line.log-highlight]:ring-focus-ring/50',
  '[&_.log-line.log-trace-block]:border-l-2 [&_.log-line.log-trace-block]:border-focus-ring/40 [&_.log-line.log-trace-block]:pl-3',
  '[&_.log-line-no]:w-10 [&_.log-line-no]:shrink-0 [&_.log-line-no]:text-right [&_.log-line-no]:text-xs [&_.log-line-no]:text-[var(--log-dim)] [&_.log-line-no]:select-none',
  '[&_.log-line-tools]:ml-auto [&_.log-line-tools]:flex [&_.log-line-tools]:items-center [&_.log-line-tools]:gap-1 [&_.log-line-tools]:opacity-0 [&_.log-line:hover_.log-line-tools]:opacity-100 [&_.log-line:focus-within_.log-line-tools]:opacity-100 [&_.log-line.is-tools-visible_.log-line-tools]:opacity-100 [&_.log-line-tools]:transition-opacity',
  '[&_.log-line-tool]:inline-flex [&_.log-line-tool]:h-5 [&_.log-line-tool]:w-5 [&_.log-line-tool]:items-center [&_.log-line-tool]:justify-center [&_.log-line-tool]:rounded [&_.log-line-tool]:bg-[color-mix(in_srgb,var(--log-fg)_12%,transparent)] [&_.log-line-tool]:text-[var(--log-dim)] [&_.log-line-tool:hover]:bg-[color-mix(in_srgb,var(--log-fg)_22%,transparent)] [&_.log-line-tool:hover]:text-[var(--log-fg)] [&_.log-line-tool]:cursor-pointer',
  '[&_.log-line-tool.is-ok]:text-[var(--log-info)] [&_.log-line-tool.is-err]:text-[var(--log-error)]',
  '[&_mark]:rounded-xs [&_mark]:bg-[color-mix(in_srgb,var(--log-warn)_35%,transparent)] [&_mark]:text-[var(--log-fg)] [&_mark]:px-0.5',
].join(' ');

export interface LogViewerProps {
  title: React.ReactNode;
  onClose: () => void;
  lines: ViewerLine[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  initialLevelFilter?: ViewerLevelFilter;
  showIssuesChip?: boolean;
  filesPanel?: React.ReactNode;
  showFilesButton?: boolean;
  initialShowFiles?: boolean;
  extraTools?: React.ReactNode;
  exportFilename?: string;
  emptyState?: React.ReactNode;
  emptyFilteredState?: React.ReactNode;
  lineNumbers?: 'hidden' | 'buffered';
  lineNoOffset?: number | null;
  arriveAnimation?: boolean;
  bufferNote?: string;
  approximateNote?: string;
  navTools?: React.ReactNode;
  onOpenFile?: () => void;
  onOpenFileTitle?: string;
  notice?: React.ReactNode;
}

export default function LogViewer({
  title,
  onClose,
  lines,
  loading = false,
  error = null,
  onRetry,
  initialLevelFilter = 'all',
  showIssuesChip = false,
  filesPanel,
  showFilesButton = true,
  initialShowFiles = false,
  extraTools,
  exportFilename,
  emptyState,
  emptyFilteredState,
  lineNumbers = 'buffered',
  lineNoOffset = null,
  arriveAnimation = false,
  bufferNote,
  approximateNote,
  navTools,
  onOpenFile,
  onOpenFileTitle,
  notice,
}: LogViewerProps) {
  const titleId = useId();
  const [query, setQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState<ViewerLevelFilter>(initialLevelFilter);
  const [matchIdx, setMatchIdx] = useState(0);
  const [visibleCount, setVisibleCount] = useState(LOG_VIEWER_PAGE);
  const [following, setFollowing] = useState(true);
  const [copiedAll, setCopiedAll] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [showFiles, setShowFiles] = useState(initialShowFiles === true);
  const followRef = useRef(true);
  const queryRef = useRef(query);
  queryRef.current = query;

  const q = query.trim().toLowerCase();
  const deferredQ = useDeferredValue(q);
  const counts = useMemo(() => ({
    issues: lines.filter((line) => line.level !== '').length,
    error: lines.filter((line) => line.level === 'error').length,
    warn: lines.filter((line) => line.level === 'warn').length,
  }), [lines]);
  const lowerTexts = useMemo(() => buildLowerLogTexts(lines), [lines]);
  const filtered = useMemo(
    () => filterViewerLines(lines, lowerTexts, levelFilter, deferredQ),
    [lines, lowerTexts, levelFilter, deferredQ],
  );
  const matchedIndices = deferredQ ? filtered.map(({ i }) => i) : [];
  const searchPage = Math.min(120, LOG_VIEWER_PAGE);
  const searchStart = deferredQ && filtered.length > searchPage
    ? Math.max(0, Math.min(matchIdx - 40, filtered.length - searchPage))
    : 0;
  const displayed = deferredQ
    ? filtered.slice(searchStart, searchStart + searchPage)
    : filtered.slice(-visibleCount);
  const hiddenCount = filtered.length - displayed.length;
  const { wrapLines, toggle: toggleWrap, hint: autoWrapHint } = useAutoWrap(displayed, containerRef);

  const [newCount, setNewCount] = useState(0);
  const seenMarkerRef = useRef<{ lastId: string | number | null; len: number }>({ lastId: null, len: 0 });
  useEffect(() => {
    const prev = seenMarkerRef.current;
    let added = 0;
    if (prev.lastId !== null) {
      let i = lines.length - 1;
      while (i >= 0 && lines[i].id !== prev.lastId) i--;
      added = lines.length - 1 - i;
    } else {
      added = Math.max(0, lines.length - prev.len);
    }
    seenMarkerRef.current = { lastId: lines.length ? lines[lines.length - 1].id : null, len: lines.length };
    if (followRef.current) {
      setNewCount(0);
      return;
    }
    if (added > 0) setNewCount((count) => count + added);
  }, [lines]);

  useEffect(() => {
    if (!matchedIndices.length || !containerRef.current) return;
    const safeIdx = Math.min(matchIdx, matchedIndices.length - 1);
    const el = containerRef.current.querySelector(`[data-logidx="${matchedIndices[safeIdx]}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: 'center' });
  }, [matchIdx, deferredQ, levelFilter]);

  useEffect(() => {
    if (deferredQ || !followRef.current || !containerRef.current) return;
    containerRef.current.scrollTop = containerRef.current.scrollHeight;
  }, [lines, deferredQ, levelFilter, visibleCount]);

  function handleViewerScroll() {
    const el = containerRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) {
      const resumed = !followRef.current;
      followRef.current = true;
      setFollowing(true);
      if (resumed) setNewCount(0);
    }
  }

  function jumpToLatest() {
    setQuery('');
    setVisibleCount(LOG_VIEWER_PAGE);
    followRef.current = true;
    setFollowing(true);
    setNewCount(0);
    requestAnimationFrame(() => {
      if (containerRef.current) containerRef.current.scrollTop = containerRef.current.scrollHeight;
    });
  }

  function handleCopyVisible() {
    const text = displayed.map(({ line }) => line.text).join('\n');
    if (!text) return;
    const write = window.electronAPI?.writeClipboardText;
    const p = typeof write === 'function'
      ? write(text).then((r) => r?.ok !== false)
      : navigator.clipboard?.writeText(text).then(() => true).catch(() => false);
    void Promise.resolve(p).then((ok) => {
      if (ok) {
        setCopiedAll(true);
        setTimeout(() => setCopiedAll(false), 1500);
      }
    });
  }

  const returnFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    return () => { queueMicrotask(() => { returnFocusRef.current?.focus(); }); };
  }, []);

  const viewerIdRef = useRef<symbol | null>(null);
  useEffect(() => {
    const id = Symbol('log-viewer');
    viewerIdRef.current = id;
    viewerStack.push(id);
    notifyViewerCount(true);
    return () => {
      viewerIdRef.current = null;
      const idx = viewerStack.indexOf(id);
      if (idx >= 0) viewerStack.splice(idx, 1);
      notifyViewerCount(false);
    };
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Escape') return;
      if (e.defaultPrevented) return;
      if (!isTopOfViewerStack(viewerIdRef.current!)) return;
      if (queryRef.current.length > 0) {
        e.preventDefault();
        setQuery('');
        setMatchIdx(0);
        inputRef.current?.focus();
        return;
      }
      onClose();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        if (!isTopOfViewerStack(viewerIdRef.current!)) return;
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  const totalMatches = matchedIndices.length;
  const safeMatchIdx = totalMatches ? Math.min(matchIdx, totalMatches - 1) : 0;

  const levelChips: Array<[ViewerLevelFilter, string, number]> = [['all', t('logviewer.levelAll'), lines.length]];
  if (showIssuesChip) levelChips.push(['issues', t('logviewer.levelIssues'), counts.issues]);
  levelChips.push(['warn', t('logviewer.levelWarn'), counts.warn], ['error', t('logviewer.levelError'), counts.error]);

  return createPortal(
    <div
      className="log-fullscreen fixed inset-0 z-50 flex flex-col bg-panel text-fg-primary"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <LogViewerToolbar
        title={title}
        titleId={titleId}
        navTools={navTools}
        inputRef={inputRef}
        query={query}
        deferredQ={deferredQ}
        totalMatches={totalMatches}
        safeMatchIdx={safeMatchIdx}
        onQueryChange={(next) => { setQuery(next); setMatchIdx(0); }}
        onPrevMatch={() => setMatchIdx((p) => (totalMatches > 0 ? (p - 1 + totalMatches) % totalMatches : 0))}
        onNextMatch={() => setMatchIdx((p) => (totalMatches > 0 ? (p + 1) % totalMatches : 0))}
        hasFilesPanel={Boolean(filesPanel)}
        showFilesButton={showFilesButton}
        showFiles={showFiles}
        onToggleFiles={() => setShowFiles((v) => !v)}
        onClose={onClose}
      />
      <LogViewerSecondaryToolbar
        levelChips={levelChips}
        levelFilter={levelFilter}
        onSelectLevel={(value) => { setLevelFilter(value); setMatchIdx(0); setVisibleCount(LOG_VIEWER_PAGE); }}
        summaryNode={
          (deferredQ || levelFilter !== 'all' || Boolean(bufferNote)) && (
            <span className="text-xs text-fg-muted">
              {deferredQ
                ? (filtered.length > displayed.length
                  ? t('logviewer.matchSummaryRanged', filtered.length, searchStart + 1, searchStart + displayed.length)
                  : t('logviewer.matchSummary', filtered.length))
                : t('logviewer.showSummary', displayed.length, filtered.length)}
              {[approximateNote, bufferNote].filter(Boolean).map((n) => ` · ${n}`).join('')}
            </span>
          )
        }
        wrapHint={autoWrapHint}
        wrapLines={wrapLines}
        onToggleWrap={toggleWrap}
        following={following}
        deferredQ={deferredQ}
        onJumpLatest={jumpToLatest}
        copiedAll={copiedAll}
        onCopyVisible={handleCopyVisible}
        copyLabel={copiedAll ? COPIED_LABEL : COPY_ALL_LABEL}
        copyDisabled={displayed.length === 0}
        extraTools={extraTools}
        exportTools={exportFilename ? <LogExportTools lines={displayed} filename={exportFilename} /> : undefined}
      />
      {notice && (
        <div
          className="border-b border-border-subtle bg-popover px-4 py-1.5 text-ui-sm text-fg-secondary"
          role="status"
        >
          {notice}
        </div>
      )}

      {/* Body: Terminal Viewport + Optional Files Drawer */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className="relative flex-1 min-w-0 flex flex-col bg-[var(--log-bg)]">
          <div
            className={cn(
              'log-viewer flex-1 overflow-auto py-3',
              LOG_LINE_LIST_CLASS,
              wrapLines ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
            )}
            ref={containerRef}
            tabIndex={0}
            onScroll={handleViewerScroll}
            onWheel={(event) => { if (event.deltaY < 0) { followRef.current = false; setFollowing(false); } }}
            onPointerDown={(event) => {
              if (event.clientX > event.currentTarget.getBoundingClientRect().right - 18) {
                followRef.current = false;
                setFollowing(false);
              }
            }}
            onKeyDown={(event) => {
              if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) { followRef.current = false; setFollowing(false); }
            }}
          >
            <LogViewerErrorBanner error={error} onRetry={onRetry} retryLabel={t('ui.retry')} />
            {!deferredQ && (
              <LogViewerLoadOlder
                hiddenCount={hiddenCount}
                label={t('logviewer.loadOlder', hiddenCount)}
                onClick={() => {
                  followRef.current = false;
                  setFollowing(false);
                  setVisibleCount((n) => n + LOG_VIEWER_PAGE);
                }}
              />
            )}
            <LogLineList
              lines={lines}
              displayed={displayed}
              query={deferredQ}
              currentIdx={deferredQ && matchedIndices.length ? matchedIndices[safeMatchIdx] : null}
              lineNumbers={lineNumbers}
              lineNoOffset={lineNoOffset}
              arriveAnimation={arriveAnimation}
              onOpenFile={onOpenFile}
              onOpenFileTitle={onOpenFileTitle}
            />
            <LogEmptyStates
              lines={lines}
              error={error}
              loading={loading}
              filteredCount={filtered.length}
              q={deferredQ}
              emptyState={emptyState}
              emptyFilteredState={emptyFilteredState}
            />
          </div>

          {!following && (
            <LogViewerNewPill
              count={newCount}
              label={t('logviewer.newPill', newCount)}
              onClick={jumpToLatest}
            />
          )}
        </div>

        {showFiles && filesPanel && (
          <aside className="w-72 shrink-0 border-l border-border-subtle bg-popover overflow-y-auto">
            {filesPanel}
          </aside>
        )}
      </div>
    </div>,
    document.body,
  );
}
