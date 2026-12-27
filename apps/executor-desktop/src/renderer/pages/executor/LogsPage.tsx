// ALLOW: Wave 44–58 功能与测试集中本文件（LogsPage@L28 函数体 321 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 执行器模式「日志中心」独立页：左侧日志文件栏 + 右侧全宽日志视图。
 * 页面只做数据编排；行渲染复用 LogLineList，规范化/合并复用 status/log-lines。
 * 全屏 LogViewer 仅由工具条按钮以模态唤起，不内嵌进页面主体。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import PageHeader from '../../components/PageHeader';
import LogViewer from '../../components/LogViewer';
import {
  mergeHistoryWithLive,
  normalizeLogLine,
  retainRecentLogs,
  type LogLine,
} from '../status/log-lines';
import { resolveRendererLocale } from '../../i18n';
import LogsFileRail from './logs-file-rail';
import LogsViewerPane from './logs-viewer-pane';
import {
  asRecord, bridge, fileBasename, filterLogLines, HISTORY_LIMIT, linesOf,
  safeFilename, SEARCH_PAGE, sortFiles, unsubscribe,
  type LogFile, type LogsLevelFilter, type NoticeKind,
} from './logs-data';
import { createLogsTexts } from './logs-texts';

export { filterLogLines } from './logs-data';

export default function LogsPage({ active }: { active: boolean }): React.JSX.Element {
  const locale = useMemo(() => resolveRendererLocale(() => navigator.language), []);
  const t = useMemo(() => createLogsTexts(locale), [locale]);
  const [files, setFiles] = useState<readonly LogFile[]>([]);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [fileQuery, setFileQuery] = useState('');
  const [selected, setSelected] = useState<LogFile | null>(null);
  const [historyLines, setHistoryLines] = useState<LogLine[]>([]);
  /** 历史行归属的文件 key（''=当天实时日志）；与当前选择不符时一律不渲染，避免换文件闪旧日志。 */
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [liveLines, setLiveLines] = useState<LogLine[]>([]);
  const [loading, setLoading] = useState(false);
  const [viewError, setViewError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [notice, setNotice] = useState<{ kind: NoticeKind; text: string } | null>(null);
  const [level, setLevel] = useState<LogsLevelFilter>('all');
  const [query, setQuery] = useState('');
  const [following, setFollowing] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fullViewerOpen, setFullViewerOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNotice = useCallback((kind: NoticeKind, text: string) => {
    setNotice({ kind, text });
    if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 6000);
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
  }, []);

  useEffect(() => { if (!active) setFullViewerOpen(false); }, [active]);

  useEffect(() => {
    if (active || noticeTimerRef.current === null) return;
    clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = null;
  }, [active]);

  const loadFiles = useCallback(() => {
    const listLogFiles = bridge().listLogFiles;
    if (typeof listLogFiles !== 'function') {
      setFilesError(t('logs.files.unsupported'));
      return;
    }
    setFilesError(null);
    void Promise.resolve()
      .then(() => listLogFiles())
      .then((result) => {
        setFiles(Array.isArray(result) ? sortFiles(result) : []);
      })
      .catch(() => { setFilesError(t('logs.files.failed')); });
  }, [t]);

  useEffect(() => {
    if (!active) return;
    loadFiles();
  }, [active, loadFiles]);

  const historyKey = selected ? selected.path : '';

  // 选中文件时优先 readLogFile（主进程按路径尾窗读），单测替身缺失时回退 readLog；老桥均无端点则明确降级，不伪造文件内容。
  useEffect(() => {
    if (!active) return undefined;
    const api = bridge();
    let cancelled = false;
    // 切换文件（或重试）先清掉上一个文件的旧行与旧错误，避免 B 文件名下展示 A 的日志。
    setHistoryLines([]);
    setHistoryFor(historyKey);
    setViewError(null);
    if (selected) {
      const readApi = api as typeof api & {
        readLogFile?: (filePath: string, fromLine?: number) => Promise<unknown>;
      };
      const readLogFile = readApi.readLogFile;
      const readLog = api.readLog;
      const reader = typeof readLogFile === 'function'
        ? () => readLogFile.call(readApi, selected.path, 0)
        : typeof readLog === 'function'
          ? () => readLog.call(api, selected.path)
          : null;
      if (!reader) {
        setViewError(t('logs.files.unavailable'));
        setLoading(false);
        return undefined;
      }
      setLoading(true);
      void Promise.resolve()
        .then(() => reader())
        .then((result) => {
          if (cancelled) return;
          const rec = asRecord(result);
          const errMsg = typeof rec?.error === 'string' && rec.error.trim().length > 0
            ? rec.error.trim()
            : null;
          if (errMsg) {
            setHistoryLines([]);
            setHistoryFor(historyKey);
            setViewError(errMsg);
            return;
          }
          if (rec?.missing === true) {
            setHistoryLines([]);
            setHistoryFor(historyKey);
            setViewError(
              rec.reason === 'permission'
                ? (locale === 'en' ? 'Permission denied while reading this log file.' : '没有权限读取该日志文件')
                : (locale === 'en' ? 'Log file is missing or no longer available.' : '日志文件不存在或已被移除'),
            );
            return;
          }
          const raw = linesOf(result);
          setHistoryLines(raw.map(normalizeLogLine));
          setHistoryFor(historyKey);
          setViewError(null);
          if (raw.length === HISTORY_LIMIT || rec?.truncated === true) {
            showNotice('info', t('logs.files.tooMany'));
          }
        })
        .catch(() => { if (!cancelled) setViewError(t('logs.files.failed')); })
        .finally(() => { if (!cancelled) setLoading(false); });
      return () => { cancelled = true; };
    }
    const getTodayLogs = api.getTodayLogs;
    if (typeof getTodayLogs !== 'function') {
      setViewError(t('logs.notice.liveOnly'));
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    void Promise.resolve()
      .then(() => getTodayLogs())
      .then((result) => {
        if (cancelled) return;
        const raw = linesOf(result);
        setHistoryLines(raw.map(normalizeLogLine));
        setHistoryFor(historyKey);
        setViewError(null);
        if (raw.length === HISTORY_LIMIT) showNotice('info', t('logs.notice.historyFallback'));
      })
      .catch(() => { if (!cancelled) setViewError(t('logs.notice.liveOnly')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [active, selected, historyKey, showNotice, t, locale, reloadKey]);

  useEffect(() => {
    if (!active) return undefined;
    const onLogLine = bridge().onLogLine;
    if (typeof onLogLine !== 'function') return undefined;
    const off = onLogLine((line) => {
      if (typeof line !== 'string' || !line.trim()) return;
      setLiveLines((prev) => retainRecentLogs([...prev, normalizeLogLine(line)]));
    });
    return () => unsubscribe(off);
  }, [active]);

  // effect 清空发生在绘制之后；用归属 key 做渲染期守卫，切换当帧也不显示旧文件的行。
  const visibleHistory = historyFor === historyKey ? historyLines : [];
  const lines = useMemo(
    () => retainRecentLogs(mergeHistoryWithLive(visibleHistory, selected ? [] : liveLines)),
    [visibleHistory, liveLines, selected],
  );
  const q = query.trim().toLowerCase();
  const matched = useMemo(() => filterLogLines(lines, level, q), [lines, level, q]);
  const displayed = useMemo(() => matched.slice(-SEARCH_PAGE), [matched]);
  const exportFilename = useMemo(() => `${safeFilename(selected)}-logs.txt`, [selected]);

  useEffect(() => {
    if (!following || q || !viewportRef.current) return;
    viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
  }, [lines, following, q, level]);

  useEffect(() => {
    if (!active) return undefined;
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [active]);

  const handleCopyAll = useCallback(() => {
    const text = displayed.map(({ line }) => line.text).join('\n');
    if (!text) return;
    const write = bridge().writeClipboardText;
    const fallback = (): Promise<boolean> =>
      typeof navigator !== 'undefined' && navigator.clipboard
        ? navigator.clipboard.writeText(text).then(() => true).catch(() => false)
        : Promise.resolve(false);
    void Promise.resolve(typeof write === 'function'
      ? write(text).then((result) => asRecord(result)?.ok !== false)
      : fallback())
      .then((ok) => {
        setCopied(ok);
        setTimeout(() => setCopied(false), 1500);
      });
  }, [displayed]);

  const handleExport = useCallback(() => {
    const content = displayed.map(({ line }) => line.text).join('\n');
    if (!content) return;
    const exportTextFile = bridge().exportTextFile;
    if (typeof exportTextFile !== 'function') {
      showNotice('error', t('logs.viewer.exportFailed'));
      return;
    }
    void Promise.resolve()
      .then(() => exportTextFile({ content, suggestedFilename: exportFilename }))
      .then((result) => {
        if (result?.canceled) return;
        if (result?.ok) showNotice('info', t('logs.viewer.exported', result.path ?? exportFilename));
        else showNotice('error', t('logs.viewer.exportFailed'));
      })
      .catch(() => showNotice('error', t('logs.viewer.exportFailed')));
  }, [displayed, exportFilename, showNotice, t]);

  const handleOpenFile = useCallback(() => {
    if (!selected) return;
    const openLogFile = bridge().openLogFile;
    if (typeof openLogFile !== 'function') {
      showNotice('error', t('logs.files.unavailable'));
      return;
    }
    void Promise.resolve(openLogFile(selected.path))
      .then((result) => { if (result?.ok === false) showNotice('error', t('logs.files.openFailed')); })
      .catch(() => showNotice('error', t('logs.files.openFailed')));
  }, [selected, showNotice, t]);

  const handleRefresh = useCallback(() => {
    setSelected(null);
    setLiveLines([]);
    setReloadKey((value) => value + 1);
    loadFiles();
  }, [loadFiles]);

  return (
    <div data-testid="logs-page" className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-app text-fg-primary">
      <div className="mx-auto flex min-h-0 w-full max-w-[1200px] flex-1 flex-col gap-4 px-6 py-5">
        <div className="shrink-0 [&_.page-header]:border-b-0 [&_.page-header]:bg-transparent [&_.page-header]:px-0 [&_.page-header]:py-0 [&_.page-header-description]:text-ui-caption [&_.page-header-title]:text-ui-xl">
          <PageHeader
            icon={<FileText className="size-4" aria-hidden="true" />}
            title={t('logs.title')}
            description={<span className="text-ui-caption">{t('logs.subtitle')}</span>}
            meta={`${selected ? fileBasename(selected) : t('logs.live.label')} · ${t('logs.files.lines', lines.length)}`}
          />
        </div>
        {notice ? (
          <div
            role={notice.kind === 'error' ? 'alert' : 'status'}
            className={notice.kind === 'error'
              ? 'shrink-0 rounded-card border border-danger/25 bg-danger-soft px-4 py-2 text-ui-xs text-danger'
              : 'shrink-0 rounded-card border border-border-subtle bg-subtle px-4 py-2 text-ui-xs text-fg-secondary'}
          >
            {notice.text}
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1 overflow-hidden rounded-card border border-border-subtle bg-surface">
          <LogsFileRail
            t={t}
            files={files}
            filesError={filesError}
            fileQuery={fileQuery}
            selected={selected}
            liveCount={liveLines.length}
            lineCount={lines.length}
            onQueryChange={setFileQuery}
            onSelect={setSelected}
            onRetry={loadFiles}
          />
          <LogsViewerPane
            t={t}
            lines={lines}
            displayed={displayed}
            loading={loading}
            error={viewError}
            query={query}
            level={level}
            following={following}
            wrap={wrap}
            copied={copied}
            matchedCount={matched.length}
            hasSelectedFile={Boolean(selected)}
            searchRef={searchRef}
            viewportRef={viewportRef}
            onQueryChange={setQuery}
            onLevelChange={setLevel}
            onToggleFollow={() => setFollowing((v) => !v)}
            onStopFollow={() => setFollowing(false)}
            onToggleWrap={() => setWrap((v) => !v)}
            onCopyAll={handleCopyAll}
            onExport={handleExport}
            onOpenFile={handleOpenFile}
            onRefresh={handleRefresh}
            onRetry={() => setReloadKey((value) => value + 1)}
            onOpenFullViewer={() => setFullViewerOpen(true)}
          />
        </div>
      </div>
      {fullViewerOpen && active ? (
        <LogViewer
          title={t('logs.title')}
          onClose={() => setFullViewerOpen(false)}
          lines={lines}
          loading={loading}
          showIssuesChip
          filesPanel={null}
          showFilesButton={false}
          exportFilename={exportFilename}
          bufferNote={t('logs.notice.lineLimit')}
        />
      ) : null}
    </div>
  );
}
