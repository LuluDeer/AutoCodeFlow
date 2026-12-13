/**
 * ALLOW: 连接分区同时承载失败态、空态、定位详情与本机程序安全启停，交互编排集中在本组件；
 * 纯判据/归一化已外提 connection-api，函数体超限是用户可验收路径的最小接线成本。
 */
import React, { useCallback, useEffect, useState } from 'react';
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

// 与 acf-console/components/shared.tsx 的 `t` 同源：仅用于复用「去配置平台地址」这一条
// 已有文案（acfConsole.guide.action），保证浮层与「中台操作」页的按钮文案是单一来源。
const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

/** 「去配置平台地址」：与 ConsoleHeader 未配置引导按钮逐字同序（切 tab → 打标 → 派发深链事件）。 */
export function openConnectionConfig(): void {
  requestTabSwitch('config');
  markConnectionConfigRequested(window as unknown as Record<string, unknown>);
  window.dispatchEvent(connectionConfigEvent());
}

/** 跳操作台入口：与行内「定位到此设备」分开，后者在本面板内真实展开详情卡。 */
export function openConsoleTab(): void {
  requestTabSwitch('console');
}

/** 兼容旧调用：显式把执行器 id 深链送进操作台；不再被行内定位按钮冒充成「已定位」。 */
export function locateExecutor(id: string, address = ''): void {
  requestTabSwitch('console', { executorId: id && id !== 'local-executor' ? id : address || id });
}

export interface ConnectionPanelProps {
  /** 测试替身；生产不传，走 window.electronAPI 新通道。 */
  api?: ConnectionApi;
  initialStatus?: ConnectionStatus;
  initialPrograms?: LocalProgram[];
  initialProgramsError?: string;
  initialFocusedProgramId?: string | null;
  initialDeployedApps?: LocalDeployedApp[];
  initialRunningApps?: LocalRunningMap;
  /** null/undefined = 未知；false = executor 明确未运行。 */
  initialExecutorRunning?: boolean | null;
  autoLoad?: boolean;
  autoLoadLocalApps?: boolean;
  /** 工作台首屏时收成窄状态条，把视觉让给「创建第一个会话」。 */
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
  // 入参同样过形状守卫：调用方若把信封或残缺对象当状态传入，也不会渲染出孤立的「·」。
  // 只有「未传」(undefined) 才用 EMPTY_STATUS；null 等非法值必须落未知态，而不是被 ?? 洗成「连接中」。
  const [status, setStatus] = useState<ConnectionStatus>(
    () => normalizeConnectionStatus(initialStatus === undefined ? EMPTY_STATUS : initialStatus),
  );
  // compact 条可展开看本机程序/设备；默认收起让首屏主行动突出。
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

  /** 读取失败必须显式落错误态并清空列表，绝不给占位设备留位置。 */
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

  /**
   * 本机程序分区：apps:list 失败 → 错误态；运行态/executor 状态失败 → running 未知，
   * 列表照常显示但启停禁用。绝不把「读不到」伪装成「已停止」。
   */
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
    // 必须经 getConnectionStatus 拆信封：桥返回的是 { ok, data }，直接 setStatus 会把整个
    // 信封当状态（state/reason 全空 ⇒ 状态行只剩一个「·」）。归一化在封装层完成。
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

  // exec 令牌与用户 JWT 是两种凭据：只按设备探活结果不伪称「已登录中台」。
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

  // 审批待办徽标：未登录/桥不可用时静默归零，不打断连接分区主流程。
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
  // 片段过滤后再拼接：任一片段为空都不留下孤立的「·」；state 非法时显示安全的「未知」态。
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
      // 文案键由 controlNoticeKey 统一裁决（纯函数，selftest 直接驱动）：
      // retryable = 执行器正在停机（503）⇒「稍后重试」，刻意**不做自动重试**。
      const noticeKey = controlNoticeKey(action, result);
      const noticeText = noticeKey === 'connection.localApps.controlRetryLater'
        ? tConn(noticeKey)
        : tConn(noticeKey, result.ok ? (app.appName ?? app.appId) : (result.error ?? 'unknown'));
      // 顺序不可换：refreshLocalApps() 开头就 setAppsNotice(null)（刷新按钮的
      // 语义是「清掉旧提示」）。先设提示再刷新会在同一 tick 里被清成 null——
      // 真机实测「执行器正在停机，请稍后重试」一次都没渲染出来（Round 10
      // local-app-retryable e2e 发现）。所以必须**先刷新列表，再落提示**。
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
      className={`localwb-connection${compact ? ' is-compact' : ''}`}
      data-state={status.state}
      data-compact={compact ? 'true' : 'false'}
      aria-label={tConn('connection.title')}
    >
      <h2>{tConn('connection.title')}</h2>
      <p className="localwb-connection-state" data-testid="connection-state">
        {stateText}
      </p>
      {status.message ? (
        <p className="localwb-connection-detail" data-testid="connection-reason">{status.message}</p>
      ) : null}
      {status.checkedAt ? (
        <p className="localwb-connection-hint is-checked-at">{tConn('connection.checkedAt', status.checkedAt)}</p>
      ) : null}
      {inlineError ? (
        <p className="localwb-alert is-error" role="alert" data-testid="connection-inline-error">{inlineError}</p>
      ) : null}
      {unconfigured ? (
        <button
          type="button"
          className="btn btn-sm btn-primary"
          data-testid="connection-open-config"
          onClick={openConnectionConfig}
        >
          {t('acfConsole.guide.action')}
        </button>
      ) : null}
      <button
        type="button"
        className="btn btn-sm btn-outline"
        data-testid="connection-reconnect"
        disabled={busy}
        onClick={() => void reloadStatus()}
      >
        {busy ? tConn('connection.reconnecting') : tConn(connected ? 'connection.reconnect' : 'connection.connect')}
      </button>
      {compact ? (
        <button
          type="button"
          className="btn btn-sm btn-outline"
          data-testid="connection-expand"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? tConn('connection.collapse') : tConn('connection.expand')}
        </button>
      ) : null}
      <p className="localwb-connection-hint" data-testid="connection-relay-hint">{tConn('connection.relayHint')}</p>
      {connected ? (
        <div className="localwb-console-link" data-testid="connection-console-link" data-stage={linkStage}>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-testid="connection-open-console"
            onClick={() => openConsoleTab()}
          >
            {tConn('connection.openConsole')}
            {approvalCount > 0 ? (
              <span className="localwb-badge" data-testid="connection-approval-badge">{approvalCount}</span>
            ) : null}
          </button>
          <span className="localwb-connection-hint" data-testid="connection-console-credential">
            {linkStage === 'console-ready'
              ? tConn('connection.credential.consoleReady', session?.username ?? '')
              : tConn('connection.credential.deviceOnly')}
          </span>
          {linkStage === 'device-only' ? (
            <button
              type="button"
              className="btn btn-sm btn-outline"
              data-testid="connection-login-console"
              onClick={() => openConsoleTab()}
            >
              {tConn('connection.loginConsole')}
            </button>
          ) : null}
        </div>
      ) : null}

      {!expanded ? null : (
        <>
          <h3>{tConn('connection.programs.title')}</h3>
      <button
        type="button"
        className="btn btn-sm btn-outline"
        data-testid="connection-refresh-programs"
        disabled={busy || listLoading}
        onClick={() => void (connected ? refreshPrograms() : reloadStatus())}
      >
        {listLoading ? tConn('connection.programs.refreshing') : tConn('connection.programs.refresh')}
      </button>
      {programsError ? (
        <div className="localwb-alert is-error" role="alert" data-testid="connection-programs-error">
          <span>{tConn('connection.programs.readFailed', programsError)}</span>
          <button
            type="button"
            className="btn btn-sm btn-outline"
            data-testid="connection-programs-retry"
            onClick={() => void (connected ? refreshPrograms() : reloadStatus())}
          >
            {tConn('connection.programs.retry')}
          </button>
        </div>
      ) : !connected ? (
        <p className="localwb-empty" data-testid="connection-programs-not-connected">
          {tConn('connection.programs.notConnected')}
        </p>
      ) : programs.length === 0 ? (
        <p className="localwb-empty" data-testid="connection-programs-empty">{tConn('connection.programs.empty')}</p>
      ) : (
        <ul className="localwb-program-list" data-testid="connection-programs">
          {programs.map((program) => {
            const key = programKey(program);
            return (
              <li
                key={key}
                className="localwb-program-item"
                data-testid={`connection-program-${program.id}`}
                data-executor-id={program.id}
              >
                <strong>{program.name}</strong>
                <span>{program.status}</span>
                <span>{program.address}</span>
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  data-testid={`connection-locate-${program.id}`}
                  aria-expanded={focusedProgramId === key}
                  onClick={() => locateProgram(program)}
                >
                  {tConn('connection.programs.locate')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {focusedProgram ? (
        <div
          className="localwb-program-detail"
          data-testid={`connection-detail-${programKey(focusedProgram)}`}
          data-executor-id={focusedProgram.id}
        >
          <strong>{tConn('connection.programs.detail')}</strong>
          <dl>
            <dt>{tConn('connection.programs.name')}</dt><dd>{focusedProgram.name}</dd>
            <dt>{tConn('connection.programs.status')}</dt><dd>{focusedProgram.status}</dd>
            <dt>{tConn('connection.programs.address')}</dt><dd>{focusedProgram.address}</dd>
            <dt>{tConn('connection.programs.id')}</dt>
            <dd data-testid={`connection-detail-id-${focusedProgram.id}`}>{focusedProgram.id}</dd>
          </dl>
          <button
            type="button"
            className="btn btn-sm btn-outline"
            data-testid={`connection-copy-id-${focusedProgram.id}`}
            onClick={() => void handleCopyProgramId(focusedProgram.id)}
          >
            {tConn('connection.programs.copyId')}
          </button>
          {copiedProgramId === focusedProgram.id ? (
            <span className="localwb-connection-hint">{tConn('connection.programs.copied')}</span>
          ) : null}
          <button
            type="button"
            className="btn btn-sm btn-outline"
            data-testid={`connection-console-locate-${focusedProgram.id}`}
            onClick={() => locateExecutor(focusedProgram.id, focusedProgram.address)}
          >
            {tConn('connection.programs.openConsole')}
          </button>
        </div>
      ) : null}

      <h3>{tConn('connection.localApps.title')}</h3>
      <button
        type="button"
        className="btn btn-sm btn-outline"
        data-testid="connection-local-apps-refresh"
        disabled={appsLoading}
        onClick={() => void refreshLocalApps()}
      >
        {appsLoading ? tConn('connection.localApps.refreshing') : tConn('connection.localApps.refresh')}
      </button>
      {appsError ? (
        <div className="localwb-alert is-error" role="alert" data-testid="connection-local-apps-error">
          <span>{tConn('connection.localApps.readFailed', appsError)}</span>
          <button
            type="button"
            className="btn btn-sm btn-outline"
            data-testid="connection-local-apps-retry"
            onClick={() => void refreshLocalApps()}
          >
            {tConn('connection.localApps.retry')}
          </button>
        </div>
      ) : null}
      {executorHint ? (
        <p className="localwb-alert" data-testid="connection-local-apps-executor-hint">{executorHint}</p>
      ) : null}
      {!hasLocalControl ? (
        <p className="localwb-alert" data-testid="connection-local-apps-control-missing">
          {tConn('connection.localApps.controlMissing')}
        </p>
      ) : null}
      {appsNotice ? (
        <p className="localwb-connection-hint" role="status" data-testid="connection-local-apps-notice">{appsNotice}</p>
      ) : null}
      {!appsLoading && localAppsLoaded && deployedApps.length === 0 ? (
        <p className="localwb-empty" data-testid="connection-local-apps-empty">
          {tConn('connection.localApps.empty')}
        </p>
      ) : (
        <ul className="localwb-program-list" data-testid="connection-local-apps">
          {deployedApps.map((app, index) => {
            const key = deployedAppKey(app);
            const state = runningStateOf(runningApps, app.deploymentId, executorRunning);
            const stateText = state === 'running'
              ? tConn('connection.localApps.running')
              : state === 'stopped'
                ? tConn('connection.localApps.statusStopped')
                : tConn('connection.localApps.unknown');
            const disabled = !canControlDeployedApp({
              executorRunning,
              hasControl: hasLocalControl,
              busy: controlBusy !== null,
            }) || !app.releaseKey;
            return (
              <li key={key} className="localwb-program-item" data-testid={`local-app-row-${app.appId}`}>
                <strong>{app.appName ?? app.appId}</strong>
                <span data-testid={`local-app-version-${app.appId}-${index}`}>
                  {app.version ? `v${app.version}` : '—'}
                </span>
                <span data-testid={`local-app-status-${app.appId}-${index}`}>{stateText}</span>
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  data-testid={`local-app-copy-${app.appId}-${index}`}
                  onClick={() => void handleCopyAppId(app.appId)}
                >
                  {tConn('connection.localApps.copy')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  data-testid={`local-app-log-${app.appId}-${index}`}
                  disabled={!app.hasLog}
                  onClick={() => void handleViewLog(app)}
                >
                  {app.hasLog ? tConn('connection.localApps.log') : tConn('connection.localApps.noLog')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  data-testid={`local-app-start-${app.appId}-${index}`}
                  disabled={disabled || controlBusy === key}
                  onClick={() => void handleControl(app, 'start')}
                >
                  {tConn('connection.localApps.start')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  data-testid={`local-app-stop-${app.appId}-${index}`}
                  disabled={disabled || controlBusy === key}
                  onClick={() => void handleControl(app, 'stop')}
                >
                  {tConn('connection.localApps.stop')}
                </button>
                {logState && logState.key === key ? (
                  <pre className="localwb-app-log" data-testid={`local-app-log-view-${app.appId}-${index}`}>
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
        </>
      )}
    </section>
  );
}
