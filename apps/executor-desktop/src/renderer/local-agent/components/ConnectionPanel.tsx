/**
 * ALLOW: 连接分区同时承载失败态、空态、定位详情与本机程序安全启停，交互编排集中在本组件；
 * 纯判据/归一化已外提 connection-api，函数体超限是用户可验收路径的最小接线成本。
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  Play,
  RefreshCw,
  Square,
} from 'lucide-react';
import {
  canControlDeployedApp,
  connectionApi,
  connectionUnknownLabel,
  copyText,
  deployedAppKey,
  getExecutorStatus,
  getConnectionStatus,
  getRunningApps,
  hasLocalAppsBridge,
  isConnectionState,
  listDeployedApps,
  listLocalPrograms,
  normalizeConnectionStatus,
  probeConnection,
  programKey,
  readLocalAppLog,
  runningStateOf,
  controlNoticeKey,
  startLocalApp,
  stopLocalApp,
  type ConnectionApi,
  type ConnectionStatus,
  type LocalDeployedApp,
  type LocalProgram,
  type LocalRunningMap,
} from '../connection-api';
import { tConn, type ConnTextKey } from '../texts-connect';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { requestTabSwitch } from '../../tab-switch';
import { Badge, Button, Separator, StatusDot, cn, type StatusTone } from '../../ui';
import { getSession, isAcfConsoleBridgeAvailable, listPendingApprovals } from '../../acf-console/api';
import {
  consoleLinkStageOf,
  pendingApprovalCountOf,
  sanitizeSessionView,
  type ConsoleLinkStage,
} from '../../acf-console/view-model';
import type { AcfSessionView } from '../../acf-console/types';
import {
  connectionConfigEvent,
  markConnectionConfigRequested,
} from '../../pages/config/local-model-form';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

export function openConnectionConfig(): void {
  requestTabSwitch('config');
  markConnectionConfigRequested(window as unknown as Record<string, unknown>);
  window.dispatchEvent(connectionConfigEvent());
}

export function openConsoleTab(): void {
  requestTabSwitch('console');
}

export function locateExecutor(id: string, address = ''): void {
  requestTabSwitch('console', { executorId: id && id !== 'local-executor' ? id : address || id });
}

export interface ConnectionPanelProps {
  api?: ConnectionApi;
  initialStatus?: ConnectionStatus;
  initialPrograms?: LocalProgram[];
  initialProgramsError?: string;
  initialFocusedProgramId?: string | null;
  initialDeployedApps?: LocalDeployedApp[];
  initialRunningApps?: LocalRunningMap;
  initialExecutorRunning?: boolean | null;
  autoLoad?: boolean;
  autoLoadLocalApps?: boolean;
  compact?: boolean;
}

const EMPTY_STATUS: ConnectionStatus = {
  state: 'connecting',
  reason: 'not_probed',
  message: '',
  checkedAt: '',
  baseUrlMasked: '',
  version: '',
};

function errText(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  return raw.trim() || fallback;
}

function connectionDotTone(state: ConnectionStatus['state']): StatusTone {
  if (state === 'connected') return 'success';
  if (state === 'connecting') return 'accent';
  if (state === 'unconfigured') return 'neutral';
  return 'warning';
}

export default function ConnectionPanel({
  api,
  initialStatus,
  initialPrograms,
  initialProgramsError,
  initialFocusedProgramId,
  initialDeployedApps,
  initialRunningApps,
  initialExecutorRunning,
  autoLoad = true,
  autoLoadLocalApps = true,
  compact = false,
}: ConnectionPanelProps): React.JSX.Element {
  const [status, setStatus] = useState<ConnectionStatus>(
    () => normalizeConnectionStatus(initialStatus === undefined ? EMPTY_STATUS : initialStatus),
  );
  const [expanded, setExpanded] = useState(!compact);
  const [programs, setPrograms] = useState<LocalProgram[]>(() => initialPrograms ?? []);
  const [programsError, setProgramsError] = useState<string | null>(initialProgramsError ?? null);
  const [focusedProgramId, setFocusedProgramId] = useState<string | null>(initialFocusedProgramId ?? null);
  const [copiedProgramId, setCopiedProgramId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [session, setSession] = useState<AcfSessionView | null>(null);
  const [approvalCount, setApprovalCount] = useState(0);

  const [deployedApps, setDeployedApps] = useState<LocalDeployedApp[]>(() => initialDeployedApps ?? []);
  const [runningApps, setRunningApps] = useState<LocalRunningMap>(() => initialRunningApps ?? {});
  const [executorRunning, setExecutorRunning] = useState<boolean | null>(
    initialExecutorRunning === undefined ? null : initialExecutorRunning,
  );
  const [localAppsLoaded, setLocalAppsLoaded] = useState(Boolean(initialDeployedApps));
  const [appsLoading, setAppsLoading] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [appsNotice, setAppsNotice] = useState<string | null>(null);
  const [controlBusy, setControlBusy] = useState<string | null>(null);
  const [logState, setLogState] = useState<{
    key: string;
    lines: string[];
    error: string | null;
  } | null>(null);

  const resolveApi = useCallback((): ConnectionApi | null => {
    if (api) return api;
    try {
      return connectionApi();
    } catch (err) {
      setInlineError(errText(err, tConn('connection.bridgeMissing')));
      return null;
    }
  }, [api]);

  const refreshPrograms = useCallback(async (target?: ConnectionApi): Promise<void> => {
    const bridge = target ?? resolveApi();
    if (!bridge) return;
    setListLoading(true);
    setInlineError(null);
    try {
      const rows = await listLocalPrograms(bridge);
      setPrograms(rows);
      setProgramsError(null);
    } catch (err) {
      setPrograms([]);
      setProgramsError(errText(err, tConn('connection.reason.network')));
    } finally {
      setListLoading(false);
    }
  }, [resolveApi]);

  const reloadStatus = useCallback(async (): Promise<void> => {
    const bridge = resolveApi();
    if (!bridge) return;
    setBusy(true);
    setInlineError(null);
    try {
      const next = await probeConnection(bridge);
      setStatus(next);
      if (next.state === 'connected') {
        setProgramsError(null);
        await refreshPrograms(bridge);
      } else {
        setPrograms([]);
        setProgramsError(tConn('connection.programs.notConnected'));
      }
    } catch (err) {
      const reason = errText(err, tConn('connection.reconnect'));
      setInlineError(reason);
      setPrograms([]);
      setProgramsError(reason);
      setStatus((prev) => ({
        ...prev,
        state: 'unreachable',
        reason: 'network',
        message: reason,
      }));
    } finally {
      setBusy(false);
    }
  }, [refreshPrograms, resolveApi]);

  const refreshLocalApps = useCallback(async (): Promise<void> => {
    const bridge = resolveApi();
    if (!bridge) return;
    setAppsLoading(true);
    setAppsError(null);
    setAppsNotice(null);
    try {
      const [appsResult, runningResult, executorResult] = await Promise.allSettled([
        listDeployedApps(bridge),
        getRunningApps(bridge),
        getExecutorStatus(bridge),
      ]);
      if (appsResult.status === 'rejected') throw appsResult.reason;
      setDeployedApps(appsResult.value);
      setRunningApps(runningResult.status === 'fulfilled' ? runningResult.value : {});
      const executor = executorResult.status === 'fulfilled' ? executorResult.value : null;
      setExecutorRunning(runningResult.status === 'rejected' ? null : executor);
      setLocalAppsLoaded(true);
    } catch (err) {
      setDeployedApps([]);
      setExecutorRunning(null);
      setAppsError(errText(err, tConn('connection.localApps.readFailed', 'unknown')));
    } finally {
      setAppsLoading(false);
    }
  }, [resolveApi]);

  useEffect(() => {
    if (!autoLoad || initialStatus) return;
    const bridge = resolveApi();
    if (!bridge) return;
    setBusy(true);
    void getConnectionStatus(bridge)
      .then(setStatus)
      .catch((err: unknown) => {
        setInlineError(errText(err, tConn('connection.bridgeMissing')));
      })
      .finally(() => setBusy(false));
  }, [autoLoad, initialStatus, resolveApi]);

  useEffect(() => {
    if (!autoLoad || !initialStatus || status.state !== 'connected') return;
    void refreshPrograms();
  }, [autoLoad, initialStatus, status.state, refreshPrograms]);

  useEffect(() => {
    if (!autoLoad) return;
    let alive = true;
    void (async () => {
      let view: AcfSessionView | null = null;
      try {
        if (isAcfConsoleBridgeAvailable()) view = sanitizeSessionView(await getSession());
      } catch {
        view = null;
      }
      if (alive) setSession(view);
    })();
    return () => { alive = false; };
  }, [autoLoad, status.state]);

  useEffect(() => {
    if (!autoLoadLocalApps || initialDeployedApps) return;
    void refreshLocalApps();
  }, [autoLoadLocalApps, initialDeployedApps, refreshLocalApps]);

  const connected = status.state === 'connected';
  const unconfigured = status.state === 'unconfigured';
  const linkStage: ConsoleLinkStage = consoleLinkStageOf({ connected, session });

  useEffect(() => {
    if (!autoLoad || linkStage !== 'console-ready') { setApprovalCount(0); return; }
    let alive = true;
    listPendingApprovals(50)
      .then((raw) => { if (alive) setApprovalCount(pendingApprovalCountOf(raw)); })
      .catch(() => { if (alive) setApprovalCount(0); });
    return () => { alive = false; };
  }, [autoLoad, linkStage]);

  const stateKnown = isConnectionState(status.state);
  const stateLabel = stateKnown ? tConn(`connection.state.${status.state}` as ConnTextKey) : '';
  const reasonLabel = stateKnown
    ? (status.reason === 'ok' && status.state === 'connected'
      ? tConn('connection.reason.ok')
      : tConn(`connection.reason.${status.reason}` as ConnTextKey))
    : '';
  const stateLine = [stateLabel, reasonLabel].filter((part) => part.trim() !== '');
  const stateText = stateLine.length > 0 ? stateLine.join(' · ') : connectionUnknownLabel();

  const focusedProgram = programs.find((item) => programKey(item) === focusedProgramId) ?? null;
  const hasLocalControl = hasLocalAppsBridge(api);
  const executorHint = executorRunning === false
    ? tConn('connection.localApps.executorDown')
    : executorRunning === null
      ? tConn('connection.localApps.executorUnknown')
      : null;

  const locateProgram = (program: LocalProgram): void => {
    setFocusedProgramId((prev) => (prev === programKey(program) ? null : programKey(program)));
    setCopiedProgramId(null);
  };

  const handleCopyProgramId = async (id: string): Promise<void> => {
    const result = await copyText(id);
    if (result.ok) setCopiedProgramId(id);
    else setAppsNotice(tConn('connection.programs.copyFailed', result.error ?? 'copy failed'));
  };

  const handleCopyAppId = async (id: string): Promise<void> => {
    const result = await copyText(id);
    setAppsNotice(result.ok
      ? tConn('connection.localApps.copied')
      : tConn('connection.programs.copyFailed', result.error ?? 'copy failed'));
  };

  const handleControl = async (app: LocalDeployedApp, action: 'start' | 'stop'): Promise<void> => {
    const bridge = resolveApi();
    if (!bridge || !app.releaseKey) return;
    if (!canControlDeployedApp({
      executorRunning,
      hasControl: hasLocalControl,
      busy: controlBusy !== null,
    })) return;
    const key = deployedAppKey(app);
    setControlBusy(key);
    setAppsNotice(null);
    try {
      const result = action === 'start'
        ? await startLocalApp(bridge, app.appId, app.releaseKey)
        : await stopLocalApp(bridge, app.appId, app.releaseKey);
      const noticeKey = controlNoticeKey(action, result);
      const noticeText = noticeKey === 'connection.localApps.controlRetryLater'
        ? tConn(noticeKey)
        : tConn(noticeKey, result.ok ? (app.appName ?? app.appId) : (result.error ?? 'unknown'));
      await refreshLocalApps();
      setAppsNotice(noticeText);
    } catch (err) {
      setAppsNotice(tConn('connection.localApps.controlFailed', errText(err, 'unknown')));
    } finally {
      setControlBusy(null);
    }
  };

  const handleViewLog = async (app: LocalDeployedApp): Promise<void> => {
    const bridge = resolveApi();
    if (!bridge || !app.hasLog) return;
    const key = deployedAppKey(app);
    setLogState({ key, lines: [], error: null });
    try {
      const result = await readLocalAppLog(bridge, app.appId, app.releaseKey, 0);
      setLogState({
        key,
        lines: result.lines,
        error: result.error ?? (result.missing ? tConn('connection.localApps.noLog') : null),
      });
    } catch (err) {
      setLogState({ key, lines: [], error: errText(err, tConn('connection.localApps.logError', 'unknown')) });
    }
  };

  return (
    <section
      className={cn('localwb-connection space-y-3.5 text-xs text-fg-primary', compact && 'is-compact')}
      data-state={status.state}
      data-compact={compact ? 'true' : 'false'}
      aria-label={tConn('connection.title')}
    >
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">{tConn('connection.title')}</h2>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-primary" data-testid="connection-state">
            <StatusDot tone={connectionDotTone(status.state)} pulse={status.state === 'connecting'} />
            <span>{stateText}</span>
          </span>
        </div>

        {(status.baseUrlMasked || status.version || status.checkedAt) ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
            {status.baseUrlMasked ? (
              <>
                <dt className="text-fg-muted">{tConn('connection.programs.address')}</dt>
                <dd className="truncate text-right font-mono text-fg-secondary" title={status.baseUrlMasked}>{status.baseUrlMasked}</dd>
              </>
            ) : null}
            {status.version ? (
              <>
                <dt className="text-fg-muted">{tConn('connection.localApps.version')}</dt>
                <dd className="truncate text-right font-mono text-fg-secondary tabular-nums">v{status.version}</dd>
              </>
            ) : null}
          </dl>
        ) : null}

        {status.message ? (
          <p className="text-xs leading-relaxed text-fg-secondary break-words" data-testid="connection-reason">{status.message}</p>
        ) : null}
        {status.checkedAt ? (
          <p className="text-xs text-fg-subtle tabular-nums">{tConn('connection.checkedAt', status.checkedAt)}</p>
        ) : null}
        {inlineError ? (
          <p className="rounded-lg border border-danger/30 bg-danger-soft/40 px-2.5 py-1.5 text-xs text-danger" role="alert" data-testid="connection-inline-error">
            {inlineError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {unconfigured ? (
          <Button
            type="button"
            variant="primary"
            size="sm"
            data-testid="connection-open-config"
            onClick={openConnectionConfig}
          >
            {t('acfConsole.guide.action')}
          </Button>
        ) : null}
        <Button
          type="button"
          variant={unconfigured ? 'secondary' : 'primary'}
          size="sm"
          className={!unconfigured && !compact ? 'flex-1' : undefined}
          data-testid="connection-reconnect"
          disabled={busy}
          loading={busy}
          onClick={() => void reloadStatus()}
        >
          {!busy && <RefreshCw className="size-3.5" />}
          {busy ? tConn('connection.reconnecting') : tConn(connected ? 'connection.reconnect' : 'connection.connect')}
        </Button>
        {compact ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="connection-expand"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            {expanded ? tConn('connection.collapse') : tConn('connection.expand')}
          </Button>
        ) : null}
      </div>

      <p className="text-xs text-fg-muted leading-relaxed" data-testid="connection-relay-hint">
        {tConn('connection.relayHint')}
      </p>

      {connected ? (
        <div
          className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3"
          data-testid="connection-console-link"
          data-stage={linkStage}
        >
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid="connection-open-console"
            onClick={() => openConsoleTab()}
          >
            <ExternalLink className="size-3" />
            <span>{tConn('connection.openConsole')}</span>
            {approvalCount > 0 ? (
              <Badge tone="warning" size="sm" className="ml-1" data-testid="connection-approval-badge">
                {approvalCount}
              </Badge>
            ) : null}
          </Button>
          <span className="text-xs text-fg-muted flex-1 min-w-[120px]" data-testid="connection-console-credential">
            {linkStage === 'console-ready'
              ? tConn('connection.credential.consoleReady', session?.username ?? '')
              : tConn('connection.credential.deviceOnly')}
          </span>
          {linkStage === 'device-only' ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="connection-login-console"
              onClick={() => openConsoleTab()}
            >
              {tConn('connection.loginConsole')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {!expanded ? null : (
        <div className="space-y-3.5 pt-0.5">
          <Separator />

          {/* Devices / Programs */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">{tConn('connection.programs.title')}</h3>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="text-fg-muted hover:text-fg-primary"
                data-testid="connection-refresh-programs"
                disabled={busy || listLoading}
                onClick={() => void (connected ? refreshPrograms() : reloadStatus())}
              >
                <RefreshCw className={cn('size-3', listLoading && 'animate-spin')} />
                {listLoading ? tConn('connection.programs.refreshing') : tConn('connection.programs.refresh')}
              </Button>
            </div>

            {programsError ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft/40 px-2.5 py-2 text-xs text-danger" role="alert" data-testid="connection-programs-error">
                <span className="min-w-0 break-words">{tConn('connection.programs.readFailed', programsError)}</span>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  data-testid="connection-programs-retry"
                  onClick={() => void (connected ? refreshPrograms() : reloadStatus())}
                >
                  {tConn('connection.programs.retry')}
                </Button>
              </div>
            ) : !connected ? (
              <p className="py-1 text-xs text-fg-muted" data-testid="connection-programs-not-connected">
                {tConn('connection.programs.notConnected')}
              </p>
            ) : programs.length === 0 ? (
              <p className="py-1 text-xs text-fg-muted" data-testid="connection-programs-empty">
                {tConn('connection.programs.empty')}
              </p>
            ) : (
              <ul className="divide-y divide-border-subtle/70" data-testid="connection-programs">
                {programs.map((program) => {
                  const key = programKey(program);
                  return (
                    <li
                      key={key}
                      className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                      data-testid={`connection-program-${program.id}`}
                      data-executor-id={program.id}
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <strong className="truncate text-xs font-medium text-fg-primary">{program.name}</strong>
                          <Badge tone="neutral" size="sm">{program.status}</Badge>
                        </div>
                        <span className="block truncate font-mono text-xs text-fg-muted">{program.address}</span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-fg-muted hover:text-fg-primary"
                        data-testid={`connection-locate-${program.id}`}
                        aria-expanded={focusedProgramId === key}
                        onClick={() => locateProgram(program)}
                      >
                        {tConn('connection.programs.locate')}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}

            {focusedProgram ? (
              <div
                className="rounded-xl bg-subtle/50 p-3 space-y-2"
                data-testid={`connection-detail-${programKey(focusedProgram)}`}
                data-executor-id={focusedProgram.id}
              >
                <strong className="block text-xs font-semibold text-fg-primary">{tConn('connection.programs.detail')}</strong>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
                  <dt className="text-fg-muted">{tConn('connection.programs.name')}</dt>
                  <dd className="truncate text-right text-fg-primary">{focusedProgram.name}</dd>
                  <dt className="text-fg-muted">{tConn('connection.programs.status')}</dt>
                  <dd className="text-right text-fg-primary">{focusedProgram.status}</dd>
                  <dt className="text-fg-muted">{tConn('connection.programs.address')}</dt>
                  <dd className="truncate text-right font-mono text-fg-secondary">{focusedProgram.address}</dd>
                  <dt className="text-fg-muted">{tConn('connection.programs.id')}</dt>
                  <dd className="truncate text-right font-mono text-fg-secondary" data-testid={`connection-detail-id-${focusedProgram.id}`}>
                    {focusedProgram.id}
                  </dd>
                </dl>
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    data-testid={`connection-copy-id-${focusedProgram.id}`}
                    onClick={() => void handleCopyProgramId(focusedProgram.id)}
                  >
                    <Copy className="size-3" />
                    {tConn('connection.programs.copyId')}
                  </Button>
                  {copiedProgramId === focusedProgram.id ? (
                    <span className="text-xs text-success">{tConn('connection.programs.copied')}</span>
                  ) : null}
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    data-testid={`connection-console-locate-${focusedProgram.id}`}
                    onClick={() => locateExecutor(focusedProgram.id, focusedProgram.address)}
                  >
                    <ExternalLink className="size-3" />
                    {tConn('connection.programs.openConsole')}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>

          <Separator />

          {/* Local Deployed Apps */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">{tConn('connection.localApps.title')}</h3>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="text-fg-muted hover:text-fg-primary"
                data-testid="connection-local-apps-refresh"
                disabled={appsLoading}
                onClick={() => void refreshLocalApps()}
              >
                <RefreshCw className={cn('size-3', appsLoading && 'animate-spin')} />
                {appsLoading ? tConn('connection.localApps.refreshing') : tConn('connection.localApps.refresh')}
              </Button>
            </div>

            {appsError ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-soft/40 px-2.5 py-2 text-xs text-danger" role="alert" data-testid="connection-local-apps-error">
                <span className="min-w-0 break-words">{tConn('connection.localApps.readFailed', appsError)}</span>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  data-testid="connection-local-apps-retry"
                  onClick={() => void refreshLocalApps()}
                >
                  {tConn('connection.localApps.retry')}
                </Button>
              </div>
            ) : null}
            {executorHint ? (
              <p className="rounded-lg bg-warning-soft/40 px-2.5 py-1.5 text-xs text-warning" data-testid="connection-local-apps-executor-hint">
                {executorHint}
              </p>
            ) : null}
            {!hasLocalControl ? (
              <p className="rounded-lg bg-warning-soft/40 px-2.5 py-1.5 text-xs text-warning" data-testid="connection-local-apps-control-missing">
                {tConn('connection.localApps.controlMissing')}
              </p>
            ) : null}
            {appsNotice ? (
              <p className="text-xs text-fg-secondary" role="status" data-testid="connection-local-apps-notice">
                {appsNotice}
              </p>
            ) : null}

            {!appsLoading && localAppsLoaded && deployedApps.length === 0 ? (
              <p className="py-1 text-xs text-fg-muted" data-testid="connection-local-apps-empty">
                {tConn('connection.localApps.empty')}
              </p>
            ) : (
              <ul className="divide-y divide-border-subtle/70" data-testid="connection-local-apps">
                {deployedApps.map((app, index) => {
                  const key = deployedAppKey(app);
                  const state = runningStateOf(runningApps, app.deploymentId, executorRunning);
                  const stateText = state === 'running'
                    ? tConn('connection.localApps.running')
                    : state === 'stopped'
                      ? tConn('connection.localApps.statusStopped')
                      : tConn('connection.localApps.unknown');
                  const stateTone: StatusTone = state === 'running' ? 'success' : state === 'stopped' ? 'neutral' : 'warning';
                  const disabled = !canControlDeployedApp({
                    executorRunning,
                    hasControl: hasLocalControl,
                    busy: controlBusy !== null,
                  }) || !app.releaseKey;
                  return (
                    <li
                      key={key}
                      className="py-2.5 first:pt-0 last:pb-0 space-y-2"
                      data-testid={`local-app-row-${app.appId}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <strong className="truncate text-xs font-medium text-fg-primary">{app.appName ?? app.appId}</strong>
                          <span className="font-mono text-xs text-fg-muted" data-testid={`local-app-version-${app.appId}-${index}`}>
                            {app.version ? `v${app.version}` : '—'}
                          </span>
                        </div>
                        <Badge tone={stateTone} size="sm" data-testid={`local-app-status-${app.appId}-${index}`}>
                          {stateText}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          data-testid={`local-app-copy-${app.appId}-${index}`}
                          onClick={() => void handleCopyAppId(app.appId)}
                        >
                          <Copy className="size-3" />
                          {tConn('connection.localApps.copy')}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          data-testid={`local-app-log-${app.appId}-${index}`}
                          disabled={!app.hasLog}
                          onClick={() => void handleViewLog(app)}
                        >
                          <FileText className="size-3" />
                          {app.hasLog ? tConn('connection.localApps.log') : tConn('connection.localApps.noLog')}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="xs"
                          data-testid={`local-app-start-${app.appId}-${index}`}
                          disabled={disabled || controlBusy === key}
                          onClick={() => void handleControl(app, 'start')}
                        >
                          <Play className="size-3" />
                          {tConn('connection.localApps.start')}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="xs"
                          data-testid={`local-app-stop-${app.appId}-${index}`}
                          disabled={disabled || controlBusy === key}
                          onClick={() => void handleControl(app, 'stop')}
                        >
                          <Square className="size-3" />
                          {tConn('connection.localApps.stop')}
                        </Button>
                      </div>
                      {logState && logState.key === key ? (
                        <pre
                          className="max-h-40 overflow-auto rounded-lg border border-border-subtle bg-app p-2 font-mono text-xs leading-relaxed text-fg-secondary"
                          data-testid={`local-app-log-view-${app.appId}-${index}`}
                        >
                          {logState.error
                            ? tConn('connection.localApps.logError', logState.error)
                            : logState.lines.length > 0
                              ? logState.lines.join('\n')
                              : tConn('connection.localApps.logEmpty')}
                        </pre>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
