import React from 'react';
import { Check, Copy, FolderOpen, MoreHorizontal, Search, ScrollText, Trash2 } from 'lucide-react';
import {
  Badge, Button, Card, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  IconButton, Input, StatusDot, cn, type StatusTone,
} from '../../ui';
import EmptyState from '../../components/EmptyState';
import { formatLocaleDateTime } from '../../i18n';
import { classifyLogRead, type LogReadResultLike } from '../../log-read-classify';
import type { AppsTextKey, Lt } from './apps-texts';
import { AdminAppsEntry } from './admin-apps-link';

/* ── 数据与纯判定 ────────────────────────────────────────────────────────── */
export interface AppEntryView {
  appId: string; appName: string | null; deploymentId: string; version: string | null;
  releaseKey: string; isCurrent: boolean; deployedAt: number | null; hasLog: boolean;
  logPath: string; deployDir: string; appRoot: string; runMode: string | null;
}
export type RunningMap = Record<string, { running: boolean; pid?: number }>;
export type RunStatus = 'running' | 'stopped' | 'scheduled' | 'unknown';
export type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'plain';
export interface AppRow {
  appId: string; name: string | null; displayName: string; entries: readonly AppEntryView[];
  releaseCount: number; runningCount: number; status: RunStatus; newestAt: number;
  current: AppEntryView | null; runMode: string | null;
}
export interface LogLineView { id: number; text: string; level: LogLevel }
export interface LogView {
  key: string; lines: readonly LogLineView[]; total: number; loading: boolean;
  error: string | null; unavailable: boolean; truncated: boolean;
}
export type PendingAction =
  | { kind: 'stop'; appId: string; appName: string; release: AppEntryView }
  | { kind: 'uninstall'; appId: string; appName: string; count: number }
  | { kind: 'deleteRelease'; appId: string; appName: string; release: AppEntryView };
export interface AppsBridge {
  listApps?: () => Promise<unknown>; getRunningApps?: () => Promise<unknown>;
  readAppLog?: (logPath: string, fromLine?: number) => Promise<unknown>;
  openAppFolder?: (appId: string) => Promise<unknown>;
  openReleaseFolder?: (appId: string, releaseKey: string) => Promise<unknown>;
  startApp?: (appId: string, releaseKey: string) => Promise<unknown>;
  stopApp?: (appId: string, releaseKey: string) => Promise<unknown>;
  uninstallApp?: (appId: string) => Promise<unknown>;
  deleteAppRelease?: (appId: string, releaseKey: string, deploymentId: string) => Promise<unknown>;
  onAppLogLine?: (cb: (line: unknown) => void) => (() => void) | void;
}
const STATUS_KEY: Record<RunStatus, AppsTextKey> = { running: 'apps2.list.running', stopped: 'apps2.list.stopped', scheduled: 'apps2.list.scheduled', unknown: 'apps2.list.unknown' };
const STATUS_TONE: Record<RunStatus, StatusTone> = { running: 'success', stopped: 'neutral', scheduled: 'warning', unknown: 'neutral' };
const LEVEL_KEY: Record<LogLevel, AppsTextKey> = { error: 'apps2.log.level.error', warn: 'apps2.log.level.warn', info: 'apps2.log.level.info', debug: 'apps2.log.level.debug', plain: 'apps2.log.line' };
const LEVEL_CLASS: Record<LogLevel, string> = { error: 'text-danger', warn: 'text-warning', info: 'text-fg-primary', debug: 'text-fg-muted', plain: 'text-fg-secondary' };
const REASON_KEY = { log_missing_after_start: 'apps2.log.missingAfterStart', log_permission: 'apps2.log.permission' } as const satisfies Record<string, AppsTextKey>;
const rec = (v: unknown): Record<string, unknown> | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
const str = (v: unknown, max: number): string => typeof v === 'string' ? v.trim().slice(0, max) : '';
const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
export const shortId = (id: string): string => id.slice(0, 8);

/** 桥缺失 / 无 window 时返回 null；调用点一律不直接摸 window.electronAPI。 */
export function bridgeOf(): AppsBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { electronAPI?: AppsBridge }).electronAPI;
  return api && typeof api === 'object' ? api : null;
}
/** 非数组返回空数组；listApps 形状异常由调用点另行提示。 */
export function normalizeEntries(raw: unknown): readonly AppEntryView[] {
  if (!Array.isArray(raw)) return [];
  const out: AppEntryView[] = [], seen = new Set<string>();
  for (const item of raw.slice(0, 600)) {
    const row = rec(item); if (!row) continue;
    const appId = str(row.appId, 160), releaseKey = str(row.releaseKey, 240), key = `${appId}\u0000${releaseKey}`;
    if (!appId || !releaseKey || seen.has(key)) continue;
    seen.add(key);
    out.push({ appId, appName: str(row.appName, 200) || null, deploymentId: str(row.deploymentId, 160) || releaseKey,
      version: str(row.version, 120) || null, releaseKey, isCurrent: row.isCurrent === true, deployedAt: num(row.deployedAt),
      hasLog: row.hasLog === true, logPath: str(row.logPath, 800), deployDir: str(row.deployDir, 800),
      appRoot: str(row.appRoot, 800), runMode: str(row.runMode, 60) || null });
  }
  return out;
}
export function normalizeRunning(raw: unknown): RunningMap {
  const source = rec(raw); if (!source) return {};
  const out: RunningMap = {}; let count = 0;
  for (const [key, value] of Object.entries(source)) {
    if (count >= 400 || !key || key.length > 160) break;
    const item = rec(value); if (!item) continue;
    const pid = num(item.pid);
    out[key] = { running: item.running === true, ...(pid !== null && pid >= 0 ? { pid: Math.trunc(pid) } : {}) };
    count += 1;
  }
  return out;
}
export function groupEntries(entries: readonly AppEntryView[], running: RunningMap, unknown: boolean, query: string): AppRow[] {
  const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const byId = new Map<string, AppEntryView[]>();
  for (const entry of entries) byId.set(entry.appId, [...(byId.get(entry.appId) ?? []), entry]);
  const rows: AppRow[] = [];
  for (const [appId, unsorted] of byId) {
    const sorted = [...unsorted].sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent)
      || Number(running[b.deploymentId]?.running === true) - Number(running[a.deploymentId]?.running === true)
      || (b.deployedAt ?? 0) - (a.deployedAt ?? 0));
    const name = sorted.find((entry) => entry.appName)?.appName ?? null;
    const searchable = `${name ?? ''} ${appId} ${sorted.map((e) => `${e.version ?? ''} ${e.releaseKey} ${e.deploymentId}`).join(' ')}`.toLocaleLowerCase();
    if (tokens.length && !tokens.every((token) => searchable.includes(token))) continue;
    const runningCount = sorted.filter((entry) => running[entry.deploymentId]?.running === true).length;
    const runMode = sorted[0]?.runMode ?? null;
    rows.push({ appId, name, displayName: name || shortId(appId), entries: sorted, releaseCount: sorted.length,
      runningCount, runMode, current: sorted.find((entry) => entry.isCurrent) ?? null,
      status: unknown ? 'unknown' : runningCount > 0 ? 'running' : runMode === 'scheduled' ? 'scheduled' : 'stopped',
      newestAt: sorted.reduce((max, entry) => Math.max(max, entry.deployedAt ?? 0), 0) });
  }
  return rows.sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.newestAt - a.newestAt || a.displayName.localeCompare(b.displayName));
}
export function controlRelease(row: AppRow, running: RunningMap, stop: boolean): AppEntryView | null {
  const active = row.entries.find((entry) => running[entry.deploymentId]?.running === true) ?? null;
  return (stop ? active : null) ?? row.current ?? active ?? row.entries[0] ?? null;
}
export function deleteBlockKey(entry: AppEntryView, row: AppRow, running: RunningMap, unknown: boolean): AppsTextKey | null {
  if (entry.isCurrent || row.current?.releaseKey === entry.releaseKey) return 'apps2.release.blockedCurrent';
  if (unknown) return 'apps2.release.blockedUnknown';
  return running[entry.deploymentId]?.running === true ? 'apps2.release.blockedRunning' : null;
}
export function resultError(raw: unknown, fallback: string): string | null {
  const item = rec(raw); return item?.ok === false ? str(item.error, 300) || fallback : null;
}
export function levelOf(line: string): LogLevel {
  const lower = line.toLocaleLowerCase();
  if (/\b(fatal|error|exception)\b|\bfailed\b|\berr\b/.test(lower)) return 'error';
  if (/\bwarn(ing)?\b/.test(lower)) return 'warn';
  if (/\[info\]|\binfo\b/.test(lower)) return 'info';
  return /\[debug\]|\bdebug\b/.test(lower) ? 'debug' : 'plain';
}
export function readLogView(raw: unknown, previous: number, t: Lt, key: string, current?: LogView): LogView {
  const empty: LogView = { key, lines: [], total: previous, loading: false, error: null, unavailable: false, truncated: false };
  const verdict = classifyLogRead(rec(raw) as LogReadResultLike | null, previous);
  if (verdict.kind === 'error') return { ...empty, error: 'reason' in verdict ? t(REASON_KEY[verdict.reason]) : verdict.message };
  if (verdict.kind === 'missing') return empty;
  const all = verdict.lines.filter((line) => typeof line === 'string' && line.trim()).slice(-600);
  const first = Math.max(0, verdict.totalLines - verdict.lines.length) + verdict.lines.length - all.length;
  const incoming = all.map((text, i) => ({ id: first + i, text, level: levelOf(text) }));
  // 增量轮询可能只返回空数组；保留同一发布的已读行。轮转、换发布和首读都重建窗口。
  const append = previous > 0 && verdict.kind === 'append' && current?.key === key;
  const lines = append ? [...current.lines.filter((line) => line.id < first), ...incoming,
    ...current.lines.filter((line) => line.id >= verdict.totalLines)] : incoming;
  return { ...empty, lines: lines.slice(-600), total: append ? Math.max(current.total, verdict.totalLines) : verdict.totalLines,
    truncated: verdict.truncated || lines.length > 600 || all.length < verdict.lines.length || (append && current.truncated) }; // mutation-residue-ok: 600 行滑窗截断判定（严格 >600 与 <原批长），非边界翻转
}
function formatTime(ms: number | null, dash: string): string {
  if (ms === null) return dash;
  return formatLocaleDateTime(ms, { ...(new Date(ms).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/* ── 纯视图子组件 ────────────────────────────────────────────────────────── */
const RELEASE_GRID = 'grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(5rem,0.9fr)_minmax(5.5rem,0.8fr)_60px] items-center gap-2';

export function AppListPane(props: {
  rows: readonly AppRow[]; selectedId: string | null; query: string; loading: boolean;
  error: string | null; bridgeMissing: boolean; onQuery(value: string): void;
  onSelect(appId: string): void; onRetry(): void; t: Lt;
}): React.JSX.Element {
  const { t, rows } = props;
  return (
    <Card data-testid="apps2-list" className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-border-subtle p-3">
        <div className="relative"><Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-muted" /><Input type="search" data-testid="apps2-search" value={props.query} onChange={(e) => props.onQuery(e.target.value)} placeholder={t('apps2.list.search')} aria-label={t('apps2.list.search')} className="h-8 w-full pl-8 text-ui-caption" /></div>
      </div>
      {props.error ? <div role="alert" data-testid="apps2-list-error" className="flex items-center justify-between gap-2 border-b border-danger/25 bg-danger-soft px-3 py-2 text-ui-xs text-danger"><span className="min-w-0 truncate" title={props.error}>{props.error}</span><Button size="xs" variant="ghost" onClick={props.onRetry} data-testid="apps2-list-retry">{t('apps2.retry')}</Button></div> : null}
      {props.bridgeMissing ? <div role="status" className="border-b border-border-subtle bg-subtle px-3 py-2 text-ui-xs text-fg-muted">{t('apps2.bridgeMissing')}</div> : null}
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-2">
        {props.error ? null : props.loading && rows.length === 0 ? <div role="status" className="py-6 text-center text-ui-caption text-fg-muted">{t('apps2.loading')}</div> : rows.length === 0 ? <EmptyState icon="box" title={t('apps2.list.empty')} className="mx-1 my-1" /> : rows.map((row) => (
          <button key={row.appId} type="button" data-testid={`apps2-app-${row.appId}`} aria-pressed={props.selectedId === row.appId} onClick={() => props.onSelect(row.appId)} title={row.displayName}
            className={cn('flex w-full min-w-0 shrink-0 items-center gap-2 rounded-control border px-3 py-2 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring', props.selectedId === row.appId ? 'border-accent/40 bg-card-selected' : 'border-transparent hover:border-border-subtle hover:bg-menu-hover')}>
            <span className="min-w-0 flex-1"><span className="block truncate text-ui-base font-medium text-fg-primary">{row.displayName}</span><span className="mt-0.5 block truncate font-mono text-ui-xs text-fg-muted" title={row.appId}>{row.appId}</span></span>
            <span className="flex shrink-0 flex-col items-end gap-1"><Badge tone={STATUS_TONE[row.status]} size="sm"><StatusDot tone={STATUS_TONE[row.status]} className="size-1.5" />{t(STATUS_KEY[row.status])}</Badge><span className="tabular-nums text-ui-xs text-fg-muted">{t('apps2.list.releases', row.releaseCount)}</span></span>
          </button>
        ))}
      </div>
    </Card>
  );
}
export function AppOverview(props: {
  app: AppRow; running: RunningMap; runningUnknown: boolean; busy: string | null;
  canStart: boolean; canStop: boolean; canUninstall: boolean; onStart(): void;
  onStop(): void; onOpenApp(): void; onUninstall(): void; t: Lt;
}): React.JSX.Element {
  const { t, app } = props;
  const release = controlRelease(app, props.running, false);
  const currentVersion = release?.version ? `v${release.version.replace(/^v/i, '')}` : t('apps2.release.versionUnknown');
  const rootPath = app.entries[0]?.appRoot ?? '';
  const [copied, setCopied] = React.useState(false);
  const copyRoot = () => {
    if (!rootPath || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(rootPath).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => undefined);
  };
  return (
    <Card data-testid="apps2-overview" className="min-w-0 shrink-0 p-4 [overflow-wrap:anywhere]">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-[1_1_220px]">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="min-w-0 text-ui-lg font-semibold leading-tight text-fg-primary" title={app.name ?? app.appId}>{app.displayName}</h2>
            <Badge tone={STATUS_TONE[app.status]} size="sm" className="shrink-0"><StatusDot tone={STATUS_TONE[app.status]} className="size-1.5" />{t(STATUS_KEY[app.status])}</Badge>
            <span className="text-ui-caption text-fg-muted">{t('apps2.detail.current')} <span className="font-mono font-medium text-fg-primary">{currentVersion}</span></span>
          </div>
          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-fg-muted">
            <span className="min-w-0 break-all font-mono" title={app.appId}>{app.appId}</span>
            <span className="tabular-nums">{t('apps2.list.releases', app.releaseCount)}</span>
            <span>{t('apps2.detail.runMode')} {app.runMode ?? t('apps2.dash')}</span>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {app.status === 'running' ? (
            <Button size="sm" variant="danger-subtle" onClick={props.onStop} disabled={!props.canStop || props.busy !== null} data-testid="apps2-stop" aria-label={t('apps2.action.stop')}>{props.busy === 'stop' ? t('apps2.action.stopping') : t('apps2.action.stop')}</Button>
          ) : (
            <Button size="sm" variant="primary" onClick={props.onStart} disabled={!props.canStart || props.busy !== null} data-testid="apps2-start" aria-label={t('apps2.action.start')}>{props.busy === 'start' ? t('apps2.action.starting') : t('apps2.action.start')}</Button>
          )}
          <Button size="sm" variant="ghost" onClick={props.onOpenApp} data-testid="apps2-open-app" aria-label={t('apps2.action.openApp')}><FolderOpen aria-hidden="true" />{t('apps2.action.openApp')}</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton size="sm" variant="ghost" label={t('apps2.action.more')} data-testid="apps2-overview-more"><MoreHorizontal aria-hidden="true" /></IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem danger disabled={!props.canUninstall || props.busy !== null} onSelect={() => props.onUninstall()} data-testid="apps2-uninstall" aria-label={t('apps2.action.uninstall')}><Trash2 aria-hidden="true" className="size-3.5" />{t('apps2.action.uninstall')}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="mt-3 flex min-w-0 items-center gap-2 border-t border-border-subtle pt-2">
        <span className="shrink-0 text-ui-xs text-fg-muted">{t('apps2.detail.root')}</span>
        <span className="min-w-0 flex-1 break-all font-mono text-ui-xs leading-relaxed text-fg-secondary" title={rootPath}>{rootPath || t('apps2.dash')}</span>
        <IconButton size="sm" variant="ghost" label={copied ? t('apps2.action.copied') : t('apps2.action.copyPath')} onClick={copyRoot} disabled={!rootPath} data-testid="apps2-copy-root">{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}</IconButton>
      </div>
      {props.runningUnknown ? <p role="note" className="mt-3 rounded-card border border-warning/25 bg-warning-soft px-3 py-2 text-ui-xs text-warning">{t('apps2.detail.statusHint')}</p> : null}
    </Card>
  );
}
export function ReleasePane(props: {
  app: AppRow; running: RunningMap; runningUnknown: boolean; busy: string | null;
  selectedKey: string | null; canDelete: boolean; onSelect(key: string): void;
  onOpenFolder(key: string): void; onDelete(release: AppEntryView): void; t: Lt;
}): React.JSX.Element {
  const { t, app } = props;
  return (
    <Card data-testid="apps2-releases" className="min-w-0 shrink-0 p-4">
      <div className="flex items-center justify-between gap-2"><h3 className="truncate text-ui-sm font-semibold text-fg-primary">{t('apps2.release.title')}</h3><Badge tone="neutral" size="sm" className="tabular-nums">{t('apps2.list.releases', app.releaseCount)}</Badge></div>
      <div className={cn(RELEASE_GRID, 'mt-2 border-b border-border-subtle pb-2 text-ui-xs font-medium text-fg-muted')}><span>{t('apps2.release.column.version')}</span><span className="hidden sm:block">{t('apps2.release.column.time')}</span><span>{t('apps2.release.column.status')}</span><span className="text-right">{t('apps2.release.column.actions')}</span></div>
      {app.entries.length === 0 ? <EmptyState icon="box" title={t('apps2.release.empty')} className="mt-2" /> : app.entries.map((entry) => {
        const blocked = deleteBlockKey(entry, app, props.running, props.runningUnknown), isRunning = props.running[entry.deploymentId]?.running === true;
        return (
          <div key={entry.releaseKey} data-testid={`apps2-release-${entry.releaseKey}`} className={cn('-mx-2 border-b border-border-subtle py-1 last:border-0', props.selectedKey === entry.releaseKey && 'rounded-sm bg-card-selected')}>
            <div className={cn(RELEASE_GRID, 'px-2')}>
            <button type="button" onClick={() => props.onSelect(entry.releaseKey)} aria-pressed={props.selectedKey === entry.releaseKey} title={entry.releaseKey} className="col-span-3 grid min-h-[28px] min-w-0 grid-cols-subgrid items-center rounded-sm py-1.5 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
              <span className="truncate font-mono text-ui-caption text-fg-primary">{entry.version ? `v${entry.version.replace(/^v/i, '')}` : t('apps2.release.versionUnknown')}</span>
              <span className="hidden truncate text-ui-xs text-fg-muted sm:block">{formatTime(entry.deployedAt, t('apps2.dash'))}</span>
              <span className="flex min-w-0 flex-wrap items-center gap-1 text-ui-xs">{entry.isCurrent ? <Badge tone="accent" size="sm">{t('apps2.release.current')}</Badge> : null}{isRunning ? <Badge tone="success" size="sm">{t('apps2.release.running')}</Badge> : null}{!entry.isCurrent && !isRunning ? <Badge tone="neutral" size="sm">{t('apps2.release.stopped')}</Badge> : null}</span>
            </button>
            <div className="flex shrink-0 items-center justify-end gap-1">
              <IconButton size="sm" variant="ghost" label={t('apps2.action.openRelease')} onClick={() => props.onOpenFolder(entry.releaseKey)} data-testid={`apps2-open-release-${entry.releaseKey}`}><FolderOpen aria-hidden="true" /></IconButton>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton size="sm" variant="ghost" label={t('apps2.action.more')} data-testid={`apps2-release-menu-${entry.releaseKey}`}><MoreHorizontal aria-hidden="true" /></IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem danger onSelect={() => props.onDelete(entry)} disabled={!props.canDelete || blocked !== null || props.busy !== null} title={blocked ? t(blocked) : t('apps2.action.deleteRelease')} aria-label={t('apps2.action.deleteRelease')} data-testid={`apps2-delete-${entry.releaseKey}`}>{t('apps2.action.deleteRelease')}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            </div>
          </div>
        );
      })}
      {app.entries.length > 0 && app.entries.some((entry) => deleteBlockKey(entry, app, props.running, props.runningUnknown) === 'apps2.release.blockedCurrent') ? (
        <div role="note" className="mt-3 rounded-card border border-border-subtle bg-subtle/40 px-3 py-2">
          <p className="text-ui-xs text-fg-muted">{t('apps2.release.blockedCurrent')}</p>
          <AdminAppsEntry testId="apps2-release-admin-applications" compact className="mt-1" />
        </div>
      ) : null}
    </Card>
  );
}
export function AppLogPane(props: {
  log: LogView; expanded: boolean; onToggle(): void; onRetry(): void; t: Lt;
}): React.JSX.Element {
  const { t, log } = props;
  const empty = log.error || log.loading || (!log.unavailable && log.lines.length > 0) ? null : log.unavailable ? t('apps2.log.unavailable') : t('apps2.log.empty');
  return (
    <Card data-testid="apps2-log" className={cn('flex min-w-0 flex-col', props.expanded ? 'min-h-44 flex-1' : 'shrink-0')}>
      <div className="flex min-w-0 items-center justify-between gap-2 px-4 py-3"><h3 className="truncate text-ui-sm font-semibold text-fg-primary">{t('apps2.log.title')}</h3><Button size="xs" variant="ghost" onClick={props.onToggle} data-testid="apps2-log-toggle" aria-label={props.expanded ? t('apps2.log.collapse') : t('apps2.log.expand')}><ScrollText aria-hidden="true" />{props.expanded ? t('apps2.log.collapse') : t('apps2.log.expand')}</Button></div>
      {props.expanded ? (
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto border-t border-border-subtle px-4 py-3">
          {log.loading ? <div role="status" className="py-4 text-center text-ui-xs text-fg-muted">{t('apps2.log.loading')}</div> : null}
          {log.error ? <div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-danger/25 bg-danger-soft px-2 py-2 text-ui-xs text-danger"><span className="min-w-0 truncate" title={log.error}>{log.error}</span><Button size="xs" variant="ghost" onClick={props.onRetry}>{t('apps2.retry')}</Button></div> : null}
          {empty ? <div className="py-4 text-center text-ui-caption text-fg-muted">{empty}</div> : null}
          {log.lines.length > 0 ? <div className="min-w-0 font-mono text-ui-caption leading-relaxed">{log.lines.map((line) => (
            <div key={line.id} role="row" aria-label={`${t(LEVEL_KEY[line.level])} ${t('apps2.log.line', line.id + 1)}`} className="flex min-w-0 gap-2 rounded-sm px-1 py-0.5 even:bg-subtle/40"><span className="shrink-0 select-none tabular-nums text-fg-muted">{line.id + 1}</span><span className={cn('min-w-0 whitespace-pre-wrap break-words', LEVEL_CLASS[line.level])}>{line.text}</span></div>
          ))}</div> : null}
          {log.truncated ? (
            <p className="mt-2 text-ui-xs text-fg-muted">{t('apps2.log.truncated', log.lines.length)}</p>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
