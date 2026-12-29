import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Package, RefreshCw } from 'lucide-react';
import { Button, IconButton } from '../../ui';
import EmptyState from '../../components/EmptyState';
import PageHeader from '../../components/PageHeader';
import { resolveRendererLocale } from '../../i18n';
import { ipcErrorMessage } from '../../ipc-error';
import { createAppsTexts, type AppsTextKey, type Lt } from './apps-texts';
import {
  AppListPane, AppLogPane, AppOverview, ReleasePane, bridgeOf,
  controlRelease, deleteBlockKey, groupEntries, levelOf, normalizeEntries, normalizeRunning,
  readLogView, resultError,
  type AppEntryView, type LogView, type PendingAction,
} from './apps-parts';
import { AdminAppsEntry } from './admin-apps-link';

const POLL_MS = 10000, LOG_POLL_MS = 3000, NOTICE_MS = 8000;
type ActionKind = 'start' | 'stop' | 'openApp' | 'openRelease' | 'uninstall' | 'deleteRelease';
const ACTION_KEY: Record<ActionKind, AppsTextKey> = {
  start: 'apps2.action.start', stop: 'apps2.action.stop', openApp: 'apps2.action.openApp',
  openRelease: 'apps2.action.openRelease', uninstall: 'apps2.action.uninstall', deleteRelease: 'apps2.action.deleteRelease',
};
interface Notice { kind: 'ok' | 'error'; text: string; retry?: () => void }
const lineText = (value: unknown): string => typeof value === 'string' ? value.trim().slice(0, 4096) : '';
function createEmptyLogView(key: string, hasLogPath: boolean): LogView {
  return { key, lines: [], total: 0, loading: hasLogPath, error: null, unavailable: !hasLogPath, truncated: false }; // mutation-residue-ok: 切换发布前的空日志初始占位，尚未读取日志行
}

export default function AppsPageV2({ active }: { active: boolean }): React.JSX.Element {
  const t = useMemo<Lt>(() => createAppsTexts(resolveRendererLocale(() => typeof navigator === 'undefined' ? '' : navigator.language)), []);
  const [entries, setEntries] = useState<readonly AppEntryView[]>([]);
  const [running, setRunning] = useState<Record<string, { running: boolean; pid?: number }>>({});
  const [runningUnknown, setRunningUnknown] = useState(true);
  const [listError, setListError] = useState<string | null>(null), [loading, setLoading] = useState(true);
  const [query, setQuery] = useState(''), [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedReleaseKey, setSelectedReleaseKey] = useState<string | null>(null);
  const [log, setLog] = useState<LogView>(createEmptyLogView('', false));
  const [expanded, setExpanded] = useState(true), [busy, setBusy] = useState<ActionKind | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null), [notice, setNotice] = useState<Notice | null>(null);
  const listInFlight = useRef(false), logInFlight = useRef(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAction = useRef<(() => void) | null>(null);
  const logKeyRef = useRef(''), logTotalRef = useRef(0);

  const showNotice = useCallback((kind: Notice['kind'], text: string, retry?: () => void) => {
    setNotice({ kind, text, retry });
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS);
  }, []);
  const refresh = useCallback(async (background = false) => {
    if (listInFlight.current) return;
    const api = bridgeOf();
    if (typeof api?.listApps !== 'function') {
      setListError(t('apps2.bridgeMissing')); setLoading(false);
    } else {
      listInFlight.current = true; if (!background) setLoading(true);
      try {
        const raw = await api.listApps();
        if (!Array.isArray(raw)) { setEntries([]); setListError(t('apps2.list.shapeError')); }
        else { setEntries(normalizeEntries(raw)); setListError(null); }
      } catch (err) {
        setEntries([]); setListError(ipcErrorMessage(err));
      } finally { listInFlight.current = false; if (!background) setLoading(false); }
    }
    if (typeof api?.getRunningApps === 'function') {
      try { setRunning(normalizeRunning(await api.getRunningApps())); setRunningUnknown(false); }
      catch { setRunning({}); setRunningUnknown(true); }
    } else { setRunning({}); setRunningUnknown(true); }
  }, [t]);
  const invoke = useCallback(async (kind: ActionKind, appId: string, release?: AppEntryView) => {
    const api = bridgeOf(), label = t(ACTION_KEY[kind]);
    const retry = () => { void invoke(kind, appId, release); };
    let call: Promise<unknown> | null = null;
    switch (kind) {
      case 'start': if (release && typeof api?.startApp === 'function') call = api.startApp(appId, release.releaseKey); break;
      case 'stop': if (release && typeof api?.stopApp === 'function') call = api.stopApp(appId, release.releaseKey); break;
      case 'openApp': if (typeof api?.openAppFolder === 'function') call = api.openAppFolder(appId); break;
      case 'openRelease': if (release && typeof api?.openReleaseFolder === 'function') call = api.openReleaseFolder(appId, release.releaseKey); break;
      case 'uninstall': if (typeof api?.uninstallApp === 'function') call = api.uninstallApp(appId); break;
      case 'deleteRelease':
        if (release && typeof api?.deleteAppRelease === 'function') call = api.deleteAppRelease(appId, release.releaseKey, release.deploymentId);
        break;
    }
    if (!call) { showNotice('error', t('apps2.notice.unsupported', label)); return; }
    setBusy(kind); lastAction.current = retry;
    try {
      const failed = resultError(await call, t('apps2.notice.failed', label, t('apps2.dash')));
      if (failed) showNotice('error', failed, retry);
      else {
        showNotice('ok', t('apps2.notice.done', label));
        if (kind !== 'openApp' && kind !== 'openRelease') void refresh(true);
      }
    } catch (err) { showNotice('error', t('apps2.notice.failed', label, ipcErrorMessage(err)), retry); }
    finally { setBusy(null); }
  }, [refresh, showNotice, t]);

  useEffect(() => {
    if (!active) return undefined;
    void refresh(false);
    const timer = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) void refresh(true); }, POLL_MS);
    const onVisible = () => { if (typeof document === 'undefined' || !document.hidden) void refresh(true); };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible); };
  }, [active, refresh]);
  useEffect(() => () => { if (noticeTimer.current !== null) clearTimeout(noticeTimer.current); }, []);
  useEffect(() => {
    if (!active && noticeTimer.current !== null) { clearTimeout(noticeTimer.current); noticeTimer.current = null; }
  }, [active]);

  const rows = useMemo(() => groupEntries(entries, running, runningUnknown, query), [entries, running, runningUnknown, query]);
  const selectedRow = rows.find((row) => row.appId === selectedId) ?? rows[0] ?? null;
  const selectedRelease = selectedRow
    ? selectedRow.entries.find((entry) => entry.releaseKey === selectedReleaseKey) ?? selectedRow.entries[0] ?? null
    : null;
  const logKey = selectedRelease ? `${selectedRelease.appId}\u0000${selectedRelease.releaseKey}` : '';
  const logPath = selectedRelease?.hasLog ? selectedRelease.logPath : '';
  logKeyRef.current = logKey; logTotalRef.current = log.key === logKey ? log.total : 0;
  useEffect(() => {
    setLog(createEmptyLogView(logKey, Boolean(logPath)));
  }, [logKey, logPath]);

  const loadLog = useCallback(async (from: number) => {
    const read = bridgeOf()?.readAppLog;
    if (!read || !logPath) { setLog((prev) => ({ ...prev, loading: false, error: null, unavailable: true })); return; }
    if (logInFlight.current) return;
    logInFlight.current = true;
    if (!from) setLog((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const raw = await read(logPath, from);
      setLog((prev) => prev.key === logKey ? readLogView(raw, from, t, logKey, prev) : prev);
    } catch (err) {
      setLog((prev) => prev.key === logKey ? { ...prev, loading: false, error: ipcErrorMessage(err) } : prev);
    } finally { logInFlight.current = false; }
  }, [logKey, logPath, t]);
  useEffect(() => {
    if (!active || !logPath) return undefined;
    void loadLog(0);
    const timer = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) void loadLog(logTotalRef.current); }, LOG_POLL_MS);
    const api = bridgeOf() as unknown as { onAppLogLine?: (cb: (line: unknown) => void) => (() => void) | void } | null;
    const subscribe = api?.onAppLogLine;
    const off = typeof subscribe === 'function' ? subscribe.call(api, (line: unknown) => {
      const value = lineText(line); if (!value || logKeyRef.current !== logKey) return;
      setLog((prev) => prev.key !== logKey ? prev : { ...prev,
        lines: [...prev.lines, { id: prev.total, text: value, level: levelOf(value) }].slice(-600), total: prev.total + 1 });
    }) : null;
    return () => { clearInterval(timer); if (typeof off === 'function') off(); };
  }, [active, logKey, logPath, loadLog]);

  const api = bridgeOf();
  const startEntry = selectedRow ? controlRelease(selectedRow, running, false) : null;
  const stopEntry = selectedRow ? controlRelease(selectedRow, running, true) : null;
  const canStart = Boolean(startEntry && typeof api?.startApp === 'function' && selectedRow?.status !== 'running');
  const canStop = Boolean(stopEntry && typeof api?.stopApp === 'function' && selectedRow?.status === 'running');
  const confirmText = pending?.kind === 'stop' ? t('apps2.confirm.stop', pending.appName)
    : pending?.kind === 'uninstall' ? t('apps2.confirm.uninstall', pending.appName, pending.count)
      : pending ? t('apps2.confirm.deleteRelease', pending.release.version ?? t('apps2.release.versionUnknown')) : '';
  const selectApp = (appId: string) => {
    setSelectedId(appId);
    const row = rows.find((item) => item.appId === appId);
    setSelectedReleaseKey(row?.current?.releaseKey ?? row?.entries[0]?.releaseKey ?? null);
  };
  const confirmPending = () => {
    if (!pending) return;
    if (pending.kind === 'stop') void invoke('stop', pending.appId, pending.release);
    if (pending.kind === 'uninstall') void invoke('uninstall', pending.appId);
    if (pending.kind === 'deleteRelease') void invoke('deleteRelease', pending.appId, pending.release);
    setPending(null);
  };

  return (
    <div data-testid="apps2-page" className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-panel text-ui-caption text-fg-primary">
      <div className="@container mx-auto flex min-h-0 w-full max-w-[1200px] flex-1 flex-col gap-4 px-6 py-5">
        <PageHeader
          variant="plain"
          className="shrink-0"
          icon={<Package className="size-4" aria-hidden="true" />}
          title={t('apps2.title')}
          meta={listError || loading ? undefined : t('apps2.list.count', rows.length)}
          description={t('apps2.subtitle')}
          actions={<IconButton size="sm" variant="ghost" label={t('apps2.refresh')} onClick={() => { void refresh(false); }} data-testid="apps2-refresh"><RefreshCw aria-hidden="true" /></IconButton>}
        />
        {pending ? <div role="alert" className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-card border border-warning/25 bg-warning-soft px-4 py-3 text-ui-caption text-fg-primary"><span className="min-w-0 flex-1">{confirmText}</span><Button size="xs" variant="secondary" onClick={confirmPending} data-testid="apps2-confirm-yes">{t('apps2.action.confirm')}</Button><Button size="xs" variant="ghost" onClick={() => setPending(null)}>{t('apps2.action.cancel')}</Button></div> : null}
        {notice ? <div role={notice.kind === 'error' ? 'alert' : 'status'} className={notice.kind === 'error' ? 'flex min-w-0 items-center justify-between gap-2 rounded-card border border-danger/25 bg-danger-soft px-4 py-3 text-ui-caption text-danger' : 'flex min-w-0 items-center justify-between gap-2 rounded-card border border-success/25 bg-success-soft px-4 py-3 text-ui-caption text-success'}><span className="min-w-0 truncate" title={notice.text}>{notice.text}</span>{notice.retry ? <Button size="xs" variant="ghost" onClick={notice.retry}>{t('apps2.retry')}</Button> : null}</div> : null}
        <div className="grid min-h-0 w-full min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(150px,42%)_minmax(0,1fr)] gap-4 @min-[650px]:grid-cols-[clamp(240px,32%,300px)_minmax(0,1fr)] @min-[650px]:grid-rows-1">
          <div className="flex min-h-0 min-w-0 flex-col overflow-y-auto">
            <AppListPane rows={rows} selectedId={selectedRow?.appId ?? null} query={query} loading={loading} error={listError}
              bridgeMissing={!api?.listApps || !api?.getRunningApps} onQuery={setQuery} onSelect={selectApp}
              onRetry={() => { void refresh(false); }} t={t} />
          </div>
          <div key={selectedRow?.appId} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto">
            {selectedRow ? (
              <>
                <AppOverview key={selectedRow.appId} app={selectedRow} running={running} runningUnknown={runningUnknown} busy={busy} canStart={canStart} canStop={canStop}
                  canUninstall={typeof api?.uninstallApp === 'function'}
                  onStart={() => { if (startEntry) void invoke('start', selectedRow.appId, startEntry); }}
                  onStop={() => { const target = stopEntry ?? startEntry; if (target) setPending({ kind: 'stop', appId: selectedRow.appId, appName: selectedRow.displayName, release: target }); }}
                  onOpenApp={() => void invoke('openApp', selectedRow.appId)}
                  onUninstall={() => setPending({ kind: 'uninstall', appId: selectedRow.appId, appName: selectedRow.displayName, count: selectedRow.releaseCount })} t={t} />
                <ReleasePane app={selectedRow} running={running} runningUnknown={runningUnknown} busy={busy}
                  selectedKey={selectedRelease?.releaseKey ?? null} canDelete={typeof api?.deleteAppRelease === 'function'}
                  onSelect={setSelectedReleaseKey}
                  onOpenFolder={(key) => { const item = selectedRow.entries.find((entry) => entry.releaseKey === key); if (item) void invoke('openRelease', selectedRow.appId, item); }}
                  onDelete={(release) => { if (deleteBlockKey(release, selectedRow, running, runningUnknown)) return; setPending({ kind: 'deleteRelease', appId: selectedRow.appId, appName: selectedRow.displayName, release }); }} t={t} />
                <AppLogPane log={log.key === logKey ? log : createEmptyLogView(logKey, Boolean(logPath))} expanded={expanded}
                  onToggle={() => setExpanded((value) => !value)} onRetry={() => void loadLog(0)} t={t} />
              </>
            ) : listError ? (
              <div role="alert" data-testid="apps2-detail-error"
                className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-card border border-danger/25 bg-danger-soft p-6 text-center text-ui-caption text-danger">
                <span>{t('apps2.list.failed')}</span>
                <Button size="xs" variant="secondary" onClick={() => { void refresh(false); }} data-testid="apps2-detail-retry">{t('apps2.retry')}</Button>
              </div>
            ) : (
              <EmptyState icon="box" size="large" title={t('apps2.detail.empty')} className="min-h-0 flex-1">
                <p>{t('apps2.detail.emptyHint')}</p>
                <AdminAppsEntry testId="apps2-admin-applications" />
              </EmptyState>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
