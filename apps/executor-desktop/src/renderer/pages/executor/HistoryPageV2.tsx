/**
 * 执行器模式 · 任务历史 V2（独立主从详情页 / zcode 风格）。
 *
 * 所有历史数据只经 window.electronAPI；本页不接线、不改既有组件。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History, MoreHorizontal, Trash2 } from 'lucide-react';
import PageHeader from '../../components/PageHeader';
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader,
  DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '../../ui';
import { historyV2T } from './history-texts';
import { historyV2Bridge as bridge, historyV2ErrorMessage as errorMessage } from './history-v2-bridge';
import {
  type HistoryStatusFilter, type HistoryV2Record,
  detailText, logLinesOf, matchesRecord, normalizeHistoryPage,
} from './history-v2-data';
import { HistoryDetail, HistoryRail } from './history-parts';
import { useHistoryV2DeepLink } from './use-history-v2-deep-link';

export default function HistoryPageV2({ active }: { active: boolean }): React.JSX.Element { // ALLOW: 历史页 V2 的分页/筛选/深链/详情选中状态集中在本组件，拆分属独立重构任务。
  const [records, setRecords] = useState<HistoryV2Record[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<HistoryStatusFilter>('all');
  const [cursor, setCursor] = useState<string | number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [bridgeMissing, setBridgeMissing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [logLoading, setLogLoading] = useState(false);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logError, setLogError] = useState<string | null>(null);
  const [noticeTimer] = useState<{ current: ReturnType<typeof setTimeout> | null }>({ current: null });
  const inFlight = useRef(false);
  const pendingReload = useRef(false);
  const recordsRef = useRef<HistoryV2Record[]>([]);

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 6000);
  }, [noticeTimer]);

  useEffect(() => () => {
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
  }, []);

  const loadRef = useRef<(append: boolean) => Promise<void>>(async () => {});

  const load = useCallback(async (append: boolean) => {
    const api = bridge();
    const loader = append ? api.getHistoryBefore : api.getHistory;
    if (typeof loader !== 'function') {
      setBridgeMissing(true);
      setLoading(false);
      return;
    }
    if (inFlight.current) {
      // 在途期间到来的 onHistoryChanged / 重试不能丢：记下来，等本次结束后再刷新一次。
      pendingReload.current = true;
      return;
    }
    inFlight.current = true;
    setLoading(true);
    try {
      const raw = append
        ? await (loader as (before: number | string) => Promise<unknown>)(cursor as number | string)
        : await (loader as () => Promise<unknown>)();
      const result = normalizeHistoryPage(raw);
      const nextRecords = append ? [...recordsRef.current, ...result.records] : result.records;
      recordsRef.current = nextRecords;
      setRecords(nextRecords);
      setSelectedId((current) => {
        if (current !== null && nextRecords.some((record) => record.executionId === current)) return current;
        return nextRecords.length > 0 ? nextRecords[0].executionId : null;
      });
      setCursor(result.nextBefore);
      setHasMore(result.hasMore);
      setLoadError(null);
      setBridgeMissing(false);
    } catch (err) {
      setLoadError(errorMessage(err) || historyV2T('historyV2.loadFailed'));
    } finally {
      inFlight.current = false;
      setLoading(false);
      if (pendingReload.current) {
        pendingReload.current = false;
        void loadRef.current(false);
      }
    }
  }, [cursor]);
  loadRef.current = load;

  useEffect(() => {
    if (!active) return;
    void loadRef.current(false);
    const api = bridge();
    const off = typeof api.onHistoryChanged === 'function'
      ? api.onHistoryChanged(() => { void loadRef.current(false); })
      : undefined;
    return () => { if (typeof off === 'function') off(); };
  }, [active]);

  useHistoryV2DeepLink({
    active, records, cursor, recordsRef,
    setRecords, setCursor, setHasMore, setStatus, setQuery, setSelectedId,
  });

  const selected = useMemo(
    () => records.find((record) => record.executionId === selectedId) ?? null,
    [records, selectedId],
  );
  const visible = useMemo(
    () => records.filter((record) => matchesRecord(record, query, status)),
    [records, query, status],
  );

  useEffect(() => {
    setLogOpen(false);
    setLogLines([]);
    setLogError(null);
  }, [selectedId]);

  useEffect(() => {
    if (!active || !selected || !logOpen) return;
    const api = bridge();
    if (typeof api.readLog !== 'function') {
      setLogError(historyV2T('historyV2.detail.log.unavailable'));
      return;
    }
    let cancelled = false;
    setLogLoading(true);
    void Promise.resolve()
      .then(() => api.readLog!(selected.executionId, 0))
      .then((result) => { if (!cancelled) setLogLines(logLinesOf(result)); })
      .catch((err) => { if (!cancelled) setLogError(errorMessage(err) || historyV2T('historyV2.detail.log.failed')); })
      .finally(() => { if (!cancelled) setLogLoading(false); });
    return () => { cancelled = true; };
  }, [active, selected, logOpen]);

  async function handleClear() {
    const api = bridge();
    if (typeof api.clearHistory !== 'function') {
      setClearDialogOpen(false);
      showNotice(historyV2T('historyV2.clearUnavailable'));
      return;
    }
    try {
      const result = await api.clearHistory();
      if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
        showNotice(historyV2T('historyV2.clearFailed'));
        return;
      }
      recordsRef.current = [];
      setRecords([]);
      setSelectedId(null);
      setCursor(null);
      setHasMore(false);
      setClearDialogOpen(false);
      showNotice(historyV2T('historyV2.cleared'));
    } catch {
      showNotice(historyV2T('historyV2.clearFailed'));
    }
  }

  async function handleCopy() {
    if (!selected) return;
    const text = detailText(selected);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        showNotice(historyV2T('historyV2.detail.copied'));
        return;
      } catch { /* fall through to bridge */ }
    }
    const api = bridge();
    if (typeof api.writeClipboardText !== 'function') {
      showNotice(historyV2T('historyV2.detail.copyUnavailable'));
      return;
    }
    try {
      const result = await api.writeClipboardText(text);
      showNotice(result && typeof result === 'object' && (result as { ok?: unknown }).ok === false
        ? historyV2T('historyV2.detail.copyFailed') : historyV2T('historyV2.detail.copied'));
    } catch {
      showNotice(historyV2T('historyV2.detail.copyFailed'));
    }
  }

  async function handleReveal() {
    if (!selected) return;
    const api = bridge();
    if (typeof api.revealExecLog !== 'function') {
      showNotice(historyV2T('historyV2.detail.revealUnavailable'));
      return;
    }
    try {
      const result = await api.revealExecLog(selected.executionId);
      if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
        showNotice(historyV2T('historyV2.detail.log.failed'));
      }
    } catch {
      showNotice(historyV2T('historyV2.detail.log.failed'));
    }
  }

  function handleSession() {
    if (!selected?.sessionId) {
      showNotice(historyV2T('historyV2.detail.sessionNone'));
      return;
    }
    try {
      window.dispatchEvent(new Event('acf:open-local-workbench'));
      window.dispatchEvent(new CustomEvent('acf:focus-session', { detail: selected.sessionId }));
      showNotice(historyV2T('historyV2.detail.sessionSent'));
    } catch {
      showNotice(historyV2T('historyV2.detail.sessionNone'));
    }
  }

  function handleGoWorkbench() {
    try {
      window.dispatchEvent(new Event('acf:open-local-workbench'));
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          if (typeof document !== 'undefined') {
            (document.querySelector('[data-testid="wb-new-session"]') as HTMLElement | null)?.click();
          }
        });
      }
    } catch { /* ignore */ }
  }

  const detailNotice = [notice, logError].filter(Boolean).join(' · ');
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-panel" data-testid="history-v2-page">
      <div className="mx-auto flex min-h-0 w-full max-w-[1200px] flex-1 flex-col gap-4 px-6 py-5">
        <div className="shrink-0 [&_.page-header]:border-b-0 [&_.page-header]:bg-transparent [&_.page-header]:px-0 [&_.page-header]:py-0 [&_.page-header-description]:text-ui-caption [&_.page-header-title]:text-ui-xl">
          <PageHeader
            icon={<History className="size-4" aria-hidden="true" />}
            title={historyV2T('historyV2.title')}
            description={historyV2T('historyV2.subtitle')}
            meta={historyV2T('historyV2.count', records.length)}
            actions={(
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={historyV2T('historyV2.more')}
                    title={historyV2T('historyV2.more')}
                    data-testid="history-v2-more"
                  >
                    <MoreHorizontal className="size-4" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem danger onSelect={() => setClearDialogOpen(true)} data-testid="history-v2-clear">
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    <span>{historyV2T('historyV2.clear')}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          />
        </div>
        {bridgeMissing ? <p className="text-ui-caption text-warning" role="alert">{historyV2T('historyV2.bridgeMissing')}</p> : null}
        {loadError ? (
          <div className="flex items-center justify-between gap-2 rounded-control border border-danger/25 bg-danger-soft px-3 py-2 text-ui-caption text-danger" role="alert">
            <span className="min-w-0 truncate">{loadError}</span>
            <Button type="button" size="xs" variant="ghost" disabled={loading}
              onClick={() => { void load(false); }} data-testid="history-v2-retry">{historyV2T('historyV2.retry')}</Button>
          </div>
        ) : null}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <HistoryRail
            records={visible}
            selectedId={selectedId}
            query={query}
            status={status}
            busy={loading}
            hasMore={hasMore}
            hasAnyRecords={records.length > 0}
            onQuery={setQuery}
            onStatus={setStatus}
            onSelect={(record) => setSelectedId(record.executionId)}
            onOlder={() => { void load(true); }}
            onClearFilters={() => { setQuery(''); setStatus('all'); }}
          />
          <HistoryDetail
            record={selected}
            notice={detailNotice}
            logOpen={logOpen}
            logLoading={logLoading}
            logLines={logLines}
            hasRecords={records.length > 0}
            onToggleLog={() => setLogOpen((open) => !open)}
            onCopy={() => { void handleCopy(); }}
            onReveal={() => { void handleReveal(); }}
            onSession={handleSession}
            onGoWorkbench={handleGoWorkbench}
          />
        </div>
      </div>
      <Dialog open={clearDialogOpen} onOpenChange={setClearDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{historyV2T('historyV2.clearDialog.title')}</DialogTitle>
            <DialogDescription>{historyV2T('historyV2.clearDialog.description')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" size="sm" variant="secondary" onClick={() => setClearDialogOpen(false)}>
              {historyV2T('historyV2.clearDialog.cancel')}
            </Button>
            <Button type="button" size="sm" variant="danger" onClick={() => { void handleClear(); }} data-testid="history-v2-clear-confirm">
              {historyV2T('historyV2.clearDialog.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
