import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import { IconButton } from '../../ui';
import { statusConfigNumber, summarizeToday, type TodaySummaryRecord } from '../status/status-helpers';
// W31-C3：running/max 的权威口径（执行器 /health 投影）与回落判定都在这一个纯模块里。
import { pickConcurrencyInputs } from '../../concurrency-gauge';
// W31-C2：资源行的**阈值判定**复用主进程纯函数（渲染层不另立一套阈值；这里只做展示串）。
import {
  HEALTH_DISK_USAGE_WARN_PERCENT,
  HEALTH_RESOURCE_BAD_PERCENT,
  degradedDetailIds,
  resourcePercentState,
  workerPoolState,
} from '../../../main/health-panel';
import type { ExecutorHealthProjection } from '../../../main/executor-health-read';
import { openHistoryDeepLink } from '../../components/command-center/history-deep-link';
import { lt, type Lt } from './overview-texts';
import {
  FailureList, HealthMatrix, KpiRow, LogTail, StatusBelt,
  type AgentState, type FailureRowView, type HealthRowView, type HealthState, type OverviewState,
} from './overview-parts';

let updateBannerComponent: React.ComponentType | null = null;
const updateBannerListeners = new Set<() => void>();
// Dynamic import preserves strict require shims in overview.selftest.mjs while resolving immediately in Vite.
void import('../../components/UpdateBanner').then((mod) => {
  updateBannerComponent = mod.default;
  for (const listener of updateBannerListeners) listener();
}).catch(() => undefined);

const POLL_MS = 10_000;
const LOG_LINES = 500;
const GB = 1024 ** 3;
interface ApiResult { ok?: boolean; error?: string; }
interface OverviewApi {
  getStatus?: () => Promise<unknown>; getHealthPanel?: () => Promise<unknown>; getHistory?: () => Promise<unknown>;
  getAgentStatus?: () => Promise<unknown>; getTodayLogs?: () => Promise<{ lines?: readonly unknown[] } | null | undefined>;
  onStatusChange?: (cb: (status: string) => void) => (() => void) | void; onHistoryChanged?: (cb: () => void) => (() => void) | void;
  onLogLine?: (cb: (line: string) => void) => (() => void) | void; startExecutor?: () => Promise<ApiResult>; stopExecutor?: () => Promise<ApiResult>;
  /**
   * W31-C2/C3：主进程只读 IPC 的 `/health` 白名单投影。
   * 旧 preload 没有这条通道 ⇒ C3 回落既有算法并在并发表旁标「近似」。
   */
  getExecutorHealth?: () => Promise<unknown>;
}
function api(): OverviewApi { return typeof window === 'undefined' ? {} : (window.electronAPI ?? {}) as unknown as OverviewApi; }
function rec(value: unknown): Record<string, unknown> | null { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null; }
function str(value: unknown): string { return typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''; }
function num(value: unknown): number | null { return typeof value === 'number' && Number.isFinite(value) ? value : null; }
function dash(): string { return lt('overview.dash'); }
function clock(ms: number | null, locale: string): string {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return dash();
  return new Date(ms).toLocaleTimeString(locale === 'en' ? 'en-US' : 'zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
}
function healthSection(payload: unknown): Record<string, unknown> | null { const sections = rec(rec(rec(payload)?.report)?.sections); return rec(sections?.health); }
function checkedAtOf(payload: unknown, fallback: number): number {
  const root = rec(payload); const report = rec(root?.report);
  for (const candidate of [root?.checkedAt, report?.generatedAt, report?.checkedAt]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
    if (typeof candidate === 'string' && Number.isFinite(Date.parse(candidate))) return Date.parse(candidate);
  }
  return fallback;
}
function shortPath(value: string): string { return value.split(/[\\/]/).filter(Boolean).slice(-2).join('/'); }
function hostOf(value: string): string {
  if (!value.trim()) return '';
  try { const parsed = new URL(value); return parsed.hostname ? `${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}` : value.slice(0, 48); }
  catch { return value.split('/')[0].slice(0, 48); }
}
function toRecords(value: unknown): readonly TodaySummaryRecord[] | null {
  return Array.isArray(value) ? value.filter((item): item is TodaySummaryRecord => Boolean(item) && typeof item === 'object' && !Array.isArray(item)) : null;
}
function toLines(value: unknown): string[] {
  const lines = rec(value)?.lines;
  return Array.isArray(lines) ? lines.filter((line): line is string => typeof line === 'string' && line.trim().length > 0) : [];
}
function tail(lines: readonly string[]): string[] { return lines.slice(-LOG_LINES); }
function reasonSummary(value: string): string { return value.replace(/\s+/g, ' ').trim(); }
function errorText(err: unknown): string { return err instanceof Error && err.message ? err.message : str(err) || dash(); }
function failMessage(err: unknown, fallback: string): string {
  const detail = err instanceof Error && err.message ? err.message : str(err);
  return detail && detail !== dash() ? `${fallback} · ${detail}` : fallback;
}
function normalizeStatus(value: unknown): OverviewState {
  const raw = str(rec(value)?.status).toLowerCase(); const running = rec(value)?.running;
  if (raw === 'online' || raw === 'offline' || raw === 'pending' || raw === 'stopped') return raw;
  return running === true ? 'online' : running === false ? 'stopped' : 'unknown';
}
function normalizeAgent(value: unknown): AgentState {
  const snapshot = rec(value); if (!snapshot) return 'unknown';
  if (snapshot.working === true || snapshot.enabled === true) return 'on';
  return snapshot.working === false || snapshot.enabled === false ? 'off' : 'unknown';
}
function heartbeatState(value: string): HealthState {
  if (!value || value === 'unknown') return 'unknown';
  if (['ok', 'online', 'live'].includes(value)) return 'ok';
  return ['failed', 'offline', 'down', 'dead'].includes(value) ? 'bad' : 'warn';
}
function centerState(health: Record<string, unknown> | null): HealthState {
  const registration = str(health?.adminRegistration).toLowerCase(); const heartbeat = str(health?.heartbeatStatus).toLowerCase();
  const pulse = heartbeatState(heartbeat);
  if (registration === 'failed' || pulse === 'bad') return 'bad';
  if (!registration && !heartbeat) return 'unknown';
  return registration === 'registered' && (!heartbeat || pulse === 'ok') ? 'ok' : 'warn';
}
/**
 * W31-C2：主进程已做完白名单投影与归一 ⇒ 渲染层只做**类型收窄**。
 * 这里刻意不重跑一遍数值校验：那会变成第二套归一（漂移时两边各说各话）。
 * 脏值的安全网在消费端（resourcePercentState / pickConcurrencyInputs 都判不可用）。
 */
function asProjection(data: Record<string, unknown>): ExecutorHealthProjection {
  return data as unknown as ExecutorHealthProjection;
}

function healthValue(raw: string, t: Lt): string {
  const key = raw.trim().toLowerCase();
  const known: Record<string, Parameters<Lt>[0]> = {
    online: 'overview.health.value.online', offline: 'overview.health.value.offline', pending: 'overview.health.value.pending',
    stopped: 'overview.health.value.stopped', registered: 'overview.health.value.registered', failed: 'overview.health.value.failed',
    unknown: 'overview.health.value.unknown', live: 'overview.health.value.live', dead: 'overview.health.value.down',
    down: 'overview.health.value.down', true: 'overview.health.value.yes', false: 'overview.health.value.no',
  };
  return known[key] ? t(known[key]) : raw.trim() || t('overview.health.value.unknown');
}
function buildHealthRows(payload: unknown, checkedAt: number, t: Lt, locale: string): HealthRowView[] {
  const root = rec(payload);
  if (!root || root.ok !== true) return [];
  const sections = rec(rec(root.report)?.sections);
  const h = rec(sections?.health);
  const runtime = rec(sections?.runtime);
  const workDir = rec(sections?.workDir);
  if (!h && !runtime && !workDir) return [];
  const updated = clock(checkedAt, locale);
  const rows: HealthRowView[] = [];
  const push = (id: string, label: string, state: HealthState, value: string, detail = ''): void => {
    rows.push({ id, label, state, value, detail, updated });
  };
  if (h) {
    const raw = str(h.executorStatus).toLowerCase();
    const execState: HealthState = raw === 'online'
      ? (h.localHealthLive === false ? 'warn' : 'ok')
      : raw === 'offline' ? 'bad' : raw === 'pending' || raw === 'starting' ? 'warn' : 'unknown';
    const port = num(h.executorPort);
    push('executor', t('overview.health.item.executor'), execState, healthValue(str(h.executorStatus), t),
      port === null ? '' : t('overview.health.detail.port', port));
    const registration = str(h.adminRegistration).toLowerCase();
    push('registration', t('overview.health.item.registration'),
      registration === 'registered' ? 'ok' : registration === 'failed' ? 'bad' : registration ? 'warn' : 'unknown',
      healthValue(registration, t));
    const heartbeat = str(h.heartbeatStatus).toLowerCase();
    const pulse = heartbeatState(heartbeat);
    push('heartbeat', t('overview.health.item.heartbeat'), pulse,
      pulse === 'ok' ? t('overview.health.state.ok') : healthValue(heartbeat, t));
  }
  if (runtime) {
    const version = str(runtime.nodeVersion);
    push('runtime', t('overview.health.item.runtime'), version && version !== 'unknown' ? 'ok' : 'unknown',
      t('overview.health.detail.node', version || dash()));
  }
  if (workDir) {
    const exists = typeof workDir.exists === 'boolean' ? workDir.exists : null;
    const writable = typeof workDir.writable === 'boolean' ? workDir.writable : null;
    const state: HealthState = exists === false ? 'bad' : writable === false ? 'warn'
      : exists === true && writable === true ? 'ok' : 'unknown';
    push('workDir', t('overview.health.item.workDir'), state, shortPath(str(workDir.path)) || dash(),
      exists === false ? t('overview.health.detail.missing') : writable === false
        ? t('overview.health.detail.readOnly') : writable === true ? t('overview.health.detail.writable') : '');
    const freeBytes = num(workDir.freeBytes);
    const freeHuman = str(workDir.freeHuman);
    push('disk', t('overview.health.item.disk'),
      freeBytes === null ? 'unknown' : freeBytes < GB ? 'bad' : freeBytes < 3 * GB ? 'warn' : 'ok',
      freeHuman ? t('overview.health.detail.free', freeHuman) : dash());
  }
  return rows;
}


/**
 * W31-C2：`/health` 投影 → 资源面四行（CPU / 内存 / 系统盘 / worker 池）。
 *
 * 状态判定与阈值**全部来自 main/health-panel 的纯函数**（`resourcePercentState` /
 * `workerPoolState` / `degradedDetailIds`）；本函数只负责挑词与拼展示串。不可用（null）
 * 显示「指标不可用」——**绝不**画成 0%。
 */
function resourceRowsOf(health: ExecutorHealthProjection | null, updated: string, t: Lt): HealthRowView[] {
  const rows: HealthRowView[] = [];
  const push = (id: string, label: string, state: HealthState, value: string, detail = ''): void => {
    rows.push({ id, label, state, value, detail, updated });
  };
  const degraded = degradedDetailIds(health?.status, {
    cpu: resourcePercentState(health?.cpuUsage),
    mem: resourcePercentState(health?.memUsage),
    diskUsage: resourcePercentState(health?.diskUsage, HEALTH_DISK_USAGE_WARN_PERCENT, HEALTH_RESOURCE_BAD_PERCENT),
  });
  const degradedText = t('overview.health.detail.degraded');
  const percentText = (value: number | null): string =>
    typeof value === 'number' ? t('overview.health.value.percent', Math.round(value)) : t('overview.health.value.unavailable');
  const percentRow = (id: 'cpu' | 'mem' | 'diskUsage', label: string, value: number | null, warn?: number): void => {
    push(id, label, resourcePercentState(value, warn, HEALTH_RESOURCE_BAD_PERCENT), percentText(value),
      degraded.includes(id) ? degradedText : '');
  };
  percentRow('cpu', t('overview.health.item.cpu'), health?.cpuUsage ?? null);
  percentRow('mem', t('overview.health.item.mem'), health?.memUsage ?? null);
  percentRow('diskUsage', t('overview.health.item.diskUsage'), health?.diskUsage ?? null, HEALTH_DISK_USAGE_WARN_PERCENT);
  const pool = health?.workerStats ?? null;
  const running = health?.runningTasks ?? null;
  const max = health?.maxConcurrentTasks ?? null;
  const poolConcurrency = typeof running === 'number' && typeof max === 'number' && max > 0;
  push('workerPool', t('overview.health.item.workerPool'), workerPoolState(health),
    pool ? t('overview.health.value.workerPool', pool.entries, pool.queueSize) : t('overview.health.value.unavailable'),
    poolConcurrency ? t('overview.health.detail.workerConcurrency', running, max) : '');
  return rows;
}

export default function OverviewPage({ active }: { active: boolean }): React.JSX.Element {
  const alive = useRef(true);
  const [state, setState] = useState<OverviewState>('unknown'); const [running, setRunning] = useState<boolean | null>(null);
  const [config, setConfig] = useState<Record<string, unknown>>({}); const [healthRows, setHealthRows] = useState<HealthRowView[] | null>(null);
  const [healthCheckedAt, setHealthCheckedAt] = useState<number | null>(null); const [center, setCenter] = useState<HealthState>('unknown');
  const [port, setPort] = useState<number | null>(null); const [agent, setAgent] = useState<AgentState>('unknown');
  const [healthLoading, setHealthLoading] = useState(true);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [records, setRecords] = useState<readonly TodaySummaryRecord[] | null>(null); const [logs, setLogs] = useState<string[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [logsLoading, setLogsLoading] = useState(true);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [acting, setActing] = useState<'start' | 'stop' | null>(null); const [actionError, setActionError] = useState<string | null>(null);
  const [bridgeMissing, setBridgeMissing] = useState(false); const locale = getRendererLocale();
  const [, setUpdateBannerReady] = useState(0);
  useEffect(() => {
    const onReady = (): void => setUpdateBannerReady((tick) => tick + 1);
    updateBannerListeners.add(onReady);
    if (updateBannerComponent) onReady();
    return () => { updateBannerListeners.delete(onReady); };
  }, []);
  /**
   * W31-C2/C3：执行器 `/health` 的整份白名单投影（**一条只读 IPC，两个消费者**：
   * 并发表的权威分子分母 + 资源面四行）。null = 未取到（尚未探测/执行器没起/
   * 读取失败），此时并发口径回落既有算法并标「近似」、资源行显示「指标不可用」。
   */
  const [executorHealth, setExecutorHealth] = useState<ExecutorHealthProjection | null>(null);
  const loadStatus = useCallback(() => {
    const getStatus = api().getStatus;
    if (typeof getStatus !== 'function') return;
    void Promise.resolve().then(getStatus).then((snapshot) => {
      if (!alive.current) return;
      setState(normalizeStatus(snapshot));
      const snapshotRecord = rec(snapshot);
      setRunning(typeof snapshotRecord?.running === 'boolean' ? snapshotRecord.running as boolean : null);
      setConfig(rec(snapshotRecord?.config) ?? {});
    }).catch(() => { if (alive.current) { setState('unknown'); setRunning(null); setConfig({}); } });
  }, []);
  const loadHealth = useCallback(() => {
    const getHealthPanel = api().getHealthPanel;
    if (typeof getHealthPanel !== 'function') { setHealthLoading(false); setHealthError(null); return; }
    setHealthLoading(true); setHealthError(null);
    void Promise.resolve().then(getHealthPanel).then((payload) => {
      if (!alive.current) return;
      const checkedAt = checkedAtOf(payload, Date.now());
      setHealthCheckedAt(checkedAt);
      setHealthRows(buildHealthRows(payload, checkedAt, lt, getRendererLocale()));
      const health = healthSection(payload);
      setPort(num(health?.executorPort));
      setCenter(centerState(health));
      setHealthLoading(false);
      setHealthError(null);
    }).catch((err: unknown) => {
      if (alive.current) {
        setHealthRows(null); setHealthCheckedAt(null); setPort(null); setCenter('unknown');
        setHealthError(failMessage(err, lt('overview.health.loadFailed')));
        setHealthLoading(false);
      }
    });
  }, []);
  const loadHistory = useCallback(() => {
    const getHistory = api().getHistory;
    if (typeof getHistory !== 'function') { setHistoryLoading(false); setHistoryError(null); return; }
    setHistoryLoading(true); setHistoryError(null);
    void Promise.resolve().then(getHistory).then((data) => {
      if (alive.current) { setRecords(toRecords(data)); setHistoryError(null); }
    }).catch((err: unknown) => {
      if (alive.current) {
        setRecords(null);
        setHistoryError(failMessage(err, lt('overview.failure.loadFailed')));
      }
    }).finally(() => { if (alive.current) setHistoryLoading(false); });
  }, []);
  const loadAgent = useCallback(() => {
    const getAgentStatus = api().getAgentStatus;
    if (typeof getAgentStatus !== 'function') return;
    void Promise.resolve().then(getAgentStatus).then((snapshot) => {
      if (alive.current) setAgent(normalizeAgent(snapshot));
    }).catch(() => { if (alive.current) setAgent('unknown'); });
  }, []);
  /**
   * W31-C2/C3：读执行器 `/health` 投影（与设置页健康面板**同一条**只读 IPC）。
   *
   * `ok !== true` / 没接线 / 请求失败 → null（并发口径回落并标「近似」，资源行显式
   * 显示「指标不可用」）。刻意不在这里重算百分比或阈值：判定全在 main 侧的纯函数里。
   */
  const loadExecutorHealth = useCallback(() => {
    const readHealth = api().getExecutorHealth;
    if (typeof readHealth !== 'function') { setExecutorHealth(null); return; }
    void Promise.resolve().then(readHealth).then((result) => {
      if (!alive.current) return;
      const root = rec(result);
      const data = rec(root?.data);
      setExecutorHealth(root?.ok === true && data ? asProjection(data) : null);
    }).catch(() => { if (alive.current) setExecutorHealth(null); });
  }, []);
  const loadLogs = useCallback(() => {
    const getTodayLogs = api().getTodayLogs;
    if (typeof getTodayLogs !== 'function') { setLogsLoading(false); setLogsError(null); return; }
    setLogsLoading(true); setLogsError(null);
    void Promise.resolve().then(getTodayLogs).then((result) => {
      if (alive.current) { setLogs(tail(toLines(result))); setLogsError(null); }
    }).catch((err: unknown) => {
      if (alive.current) {
        setLogs([]);
        setLogsError(failMessage(err, lt('overview.logs.loadFailed')));
      }
    }).finally(() => { if (alive.current) setLogsLoading(false); });
  }, []);
  const refreshMetrics = useCallback(() => {
    loadStatus(); loadHealth(); loadHistory(); loadAgent(); loadExecutorHealth();
  }, [loadStatus, loadHealth, loadHistory, loadAgent, loadExecutorHealth]);
  const refreshAll = useCallback(() => { if (active) { refreshMetrics(); loadLogs(); } }, [active, refreshMetrics, loadLogs]);
  useEffect(() => {
    if (!active) return undefined;
    alive.current = true;
    const bridge = api();
    const readable = [bridge.getStatus, bridge.getHealthPanel, bridge.getHistory,
      bridge.getAgentStatus, bridge.getTodayLogs].some((fn) => typeof fn === 'function');
    setBridgeMissing(!readable);
    refreshAll();
    const offStatus = typeof bridge.onStatusChange === 'function'
      ? bridge.onStatusChange((next) => {
        if (!alive.current) return;
        setState(normalizeStatus({ status: next }));
        setRunning(next === 'stopped' ? false : next === 'online' ? true : null);
      }) : null;
    const offHistory = typeof bridge.onHistoryChanged === 'function'
      ? bridge.onHistoryChanged(() => { if (alive.current) loadHistory(); }) : null;
    const offLog = typeof bridge.onLogLine === 'function'
      ? bridge.onLogLine((line) => {
        if (alive.current && typeof line === 'string' && line.trim()) setLogs((prev) => tail([...prev, line]));
      }) : null;
    const timer = readable
      ? setInterval(() => { if (typeof document === 'undefined' || !document.hidden) refreshMetrics(); }, POLL_MS)
      : null;
    return () => {
      alive.current = false;
      if (typeof offStatus === 'function') offStatus();
      if (typeof offHistory === 'function') offHistory();
      if (typeof offLog === 'function') offLog();
      if (timer !== null) clearInterval(timer);
    };
  }, [active, refreshAll, refreshMetrics, loadHistory]);
  const handleAction = useCallback((kind: 'start' | 'stop') => {
    if (!active) return;
    const fn = kind === 'start' ? api().startExecutor : api().stopExecutor;
    if (typeof fn !== 'function') { setActionError(lt('overview.action.unavailable')); return; }
    setActing(kind); setActionError(null);
    void Promise.resolve().then(fn).then((result) => {
      if (!alive.current) return;
      if (result?.ok === false) setActionError(lt('overview.action.failed', str(result.error) || dash()));
      else refreshAll();
    }).catch((err: unknown) => {
      if (alive.current) setActionError(lt('overview.action.failed', errorText(err)));
    }).finally(() => { if (alive.current) setActing(null); });
  }, [active, refreshAll]);
  const openLogs = useCallback(() => {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('acf:open-executor-logs'));
  }, []);
  const openHistory = useCallback((executionId?: string) => {
    // 深链白名单：切到历史页并定位到该次执行（不再只发旧事件、丢掉 executionId）。
    openHistoryDeepLink(executionId);
  }, []);
  const summary = useMemo(
    () => (records === null ? null : summarizeToday(records, lt('overview.failure.unnamed'), new Date())),
    [records, locale],
  );
  const failures = useMemo<FailureRowView[]>(() => (records ?? [])
    .filter((record) => record && record.status === 'failed')
    .sort((a, b) => (num(b?.startTime) ?? 0) - (num(a?.startTime) ?? 0))
    .slice(0, 3)
    .map((record, index) => ({
      id: str(record?.executionId) || `${index}-${num(record?.startTime) ?? 0}`,
      name: str(record?.taskName) || lt('overview.failure.unnamed'),
      time: clock(num(record?.startTime), locale),
      reason: reasonSummary(str(record?.errorMessage)) || dash(),
    })), [records, locale]);
  const limit = statusConfigNumber(config, 'maxConcurrentTasks', 0);
  /**
   * W31-C3：并发表的分子分母**优先读权威面**（执行器 /health），取不到才回落
   * （`history:get` 运行中记录数 + 本地 ConfigStore 上限），回落时 approx=true。
   * `running > max` 的 over 判定保留（`concurrency-gauge` 的 `over` 分支不变）。
   */
  const concurrency = useMemo(
    () => pickConcurrencyInputs(
      executorHealth,
      { running: summary?.running ?? null, max: limit > 0 ? limit : null },
    ),
    [executorHealth, summary, limit],
  );
  const runningNow = state === 'online' || state === 'pending' || running === true;
  const bridge = api();
  const updated = clock(healthCheckedAt, locale);
  /**
   * W31-C2：资源面四行接在既有健康行之后（同一份 /health 投影、同一套阈值判定）。
   * 只在桥真的接了这条只读 IPC 时出现——旧 preload 没有该通道时不凭空添四行
   * 「指标不可用」（那是噪声，不是信息）。
   */
  const healthSurfaceWired = typeof bridge.getExecutorHealth === 'function';
  const matrixRows = useMemo<HealthRowView[] | null>(() => {
    if (healthRows === null) return null;
    if (!healthSurfaceWired) return healthRows;
    return [...healthRows, ...resourceRowsOf(executorHealth, updated, lt)];
  }, [healthRows, healthSurfaceWired, executorHealth, updated]);
  return (
    <div data-testid="overview-page"
      className="@container mx-auto flex w-full min-w-0 max-w-[1200px] flex-col gap-4 overflow-x-hidden px-6 py-5 text-ui-caption text-fg-primary">
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-ui-xl font-semibold tracking-tight text-fg-primary">{lt('overview.title')}</h1>
          <p className="mt-0.5 truncate text-ui-caption text-fg-muted">{lt('overview.subtitle')}</p>
        </div>
        <div className="app-no-drag flex shrink-0 items-center gap-2">
          <span className="text-ui-caption tabular-nums text-fg-muted">{lt('overview.updated', updated)}</span>
          <IconButton label={lt('overview.refresh')} variant="ghost" size="sm"
            onClick={() => refreshAll()} disabled={bridgeMissing} data-testid="overview-refresh">
            <RefreshCw aria-hidden="true" />
          </IconButton>
        </div>
      </header>
      {updateBannerComponent ? React.createElement(updateBannerComponent) : null}
      {actionError ? (
        <div role="alert" className="min-w-0 truncate text-ui-caption text-danger" title={actionError}>{actionError}</div>
      ) : null}
      <StatusBelt state={state} center={center} agent={agent} port={port}
        running={concurrency.running} limit={concurrency.max} approx={concurrency.approx}
        centerHost={hostOf(str(rec(config)?.adminApiUrl))}
        failed={summary?.failed ?? null}
        canStart={typeof bridge.startExecutor === 'function' && !runningNow}
        canStop={typeof bridge.stopExecutor === 'function' && runningNow}
        acting={acting}
        onStart={() => handleAction('start')} onStop={() => handleAction('stop')}
        t={lt} />
      {bridgeMissing ? (
        <div role="status" className="rounded-card border border-border-subtle bg-subtle p-4 text-ui-caption text-fg-muted">
          {lt('overview.degraded')}
        </div>
      ) : null}
      <KpiRow total={summary?.total ?? null} success={summary?.success ?? null}
        failed={summary?.failed ?? null} running={summary?.running ?? null} t={lt} />
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 @min-[650px]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <HealthMatrix rows={matrixRows} updated={updated} loading={healthLoading}
          error={healthError} onRetry={loadHealth} t={lt} />
        <FailureList rows={failures} loading={historyLoading} error={historyError}
          onRetry={loadHistory} onOpenHistory={openHistory} t={lt} />
      </div>
      <LogTail lines={logs} waiting={!runningNow} loading={logsLoading} error={logsError}
        onRetry={loadLogs} onOpen={openLogs} t={lt} />
    </div>
  );
}
