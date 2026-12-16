import { useEffect, useRef } from 'react';

/**
 * T2：历史记录读取失败（null）≠ 确认无运行中任务（[]）。
 * 停止执行器必须三路分流：unknown → 加确认（说明读不到列表）；
 * running → 原确认；empty → 单击即停。绝不把 unknown 当成 empty 直接停。
 */
export type StopActionGate = 'unknown' | 'running' | 'empty';

export function stopActionGate(records: ReadonlyArray<{ status?: string }> | null): StopActionGate {
  if (records === null) return 'unknown';
  return records.some((record) => record?.status === 'running') ? 'running' : 'empty';
}

/**
 * R3-P1：executor:status 的 config 在旧 preload 里可能缺失、为 null 或半字段。
 * 解包与默认值收在纯函数里，页面只读归一化后的值——缺字段时给中性默认值，
 * 不让 `undefined` 顺着渲染树炸到 ErrorBoundary。
 */
function configRecord(config: unknown): Record<string, unknown> | null {
  return config && typeof config === 'object' && !Array.isArray(config)
    ? (config as Record<string, unknown>)
    : null;
}

export function statusConfigText(config: unknown, key: string, fallback = ''): string {
  const raw = configRecord(config)?.[key];
  return typeof raw === 'string' ? raw : fallback;
}

export function statusConfigNumber(config: unknown, key: string, fallback = 0): number {
  const raw = configRecord(config)?.[key];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

/**
 * 格式化右栏「最近失败」时间：
 *  · 今日显示 `HH:mm`；
 *  · 跨日（非今日）显示 `MM/DD HH:mm`，避免历史记录排在今日下方看似乱序；
 *  · 非有限时间戳返回 `'—'`。
 */
export function formatFailureTime(ms: number | undefined, nowMs: number = Date.now()): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  const now = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isToday) return hhmm;
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${hhmm}`;
}

/** 完整本地日期时间 `YYYY-MM-DD HH:mm`（用于 tooltip 悬停核对）。 */
export function formatFullDateTime(ms: number | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface FailureTitleInput {
  startTime?: number;
  taskName?: string;
  errorMessage?: string;
}

/** 构造「最近失败」条目的完整 tooltip：完整日期 + 任务名 + 错误摘要。 */
export function formatFailureTitle(
  record: FailureTitleInput,
  unnamedTask: string,
  fallbackTitle: string,
): string {
  const fullDate = formatFullDateTime(record.startTime);
  const name = record.taskName?.trim() || unnamedTask;
  const err = record.errorMessage?.trim() || '';
  const head = fullDate ? `${fullDate} · ${name}` : name;
  if (err) return `${head} — ${err}`;
  return head || fallbackTitle;
}

/** 构造活动条运行中任务的完整 tooltip（任务名 + 运行时长）。 */
export function formatRunningTaskTitle(name: string, durationText: string | null): string {
  return durationText ? `${name} · ${durationText}` : name;
}

/**
 * T4：运行中任务时长。不足 1 分钟显示 `<1m`（原实现 Math.max(1, ...) 把
 * 40s 谎报成 1m）；≥60s 保留既有 `Nm` / `Nh Nm` 口径。
 */
export function formatRunningMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return '<1m';
  const totalMin = Math.floor(ms / 60_000);
  if (totalMin < 60) return `${totalMin}m`;
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
}

/** 格式化活动条单个运行中任务的持续时长文案。 */
export function formatRunningDuration(
  since: number | null,
  formatMs: (ms: number) => string,
  formatLabel: (dur: string) => string,
  nowMs: number = Date.now(),
): string | null {
  if (since === null) return null;
  return formatLabel(formatMs(nowMs - since));
}

/** 复制反馈读屏播报文案（idle 时返回空串，避免复位回「复制」时产生误报）。 */
export function formatCopyLiveText(
  state: 'idle' | 'copied' | 'error',
  copiedText: string,
  errorText: string,
): string {
  if (state === 'copied') return copiedText;
  if (state === 'error') return errorText;
  return '';
}

/** 判断事件目标或焦点元素是否为可编辑输入控件（避免 Ctrl+F 劫持输入框原生查找）。 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * 状态页 `Ctrl+F` / `Cmd+F` 快捷打开全屏日志搜索：
 * 仅当状态页激活、未开全屏且焦点不在可编辑控件内时触发。
 */
export function useStatusCtrlF(
  active: boolean,
  fullscreen: boolean,
  onOpen: () => void,
): void {
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  useEffect(() => {
    if (!active || fullscreen) return;
    const handler = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'f') return;
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
      e.preventDefault();
      onOpenRef.current();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [active, fullscreen]);
}

// ── 中台连接状态（StatusWindow 右栏）───────────────────────────────────────
// getHealthPanel() 的返回是三段投影（runtime/health/workDir），未必带 adminApiUrl、
// 探针结果或最近成功时刻。这里只认可选字段，缺一段就降级为 unknown，
// 不改 preload、不在渲染层发新 IPC。
export type ConnectionState = 'ok' | 'bad' | 'warn' | 'unknown';
export type AgentPollingState = 'on' | 'off' | 'unknown';
export type AppControlVisibility = 'buttons' | 'guidance';

export interface ConnectionCenterInput {
  adminApiUrl?: unknown;
  /** window.electronAPI.getHealthPanel() 的返回值（原样传入，内部逐字段守卫）。 */
  panel?: unknown;
  /** window.electronAPI.testConnection() 的返回值（可选）。 */
  probe?: unknown;
  /** window.electronAPI.getAgentStatus() 的返回值（可选字段守卫）。 */
  agentStatus?: unknown;
  /** getAgentStatus() 的读取错误（可选）。 */
  agentError?: unknown;
  /** 面板读取失败的补充错误（可选）。 */
  panelError?: unknown;
}

export interface ConnectionCenterView {
  configured: boolean;
  offlineMode: boolean;
  adminApiMasked: string | null;
  adminApi: ConnectionState;
  adminRegistration: ConnectionState;
  heartbeat: ConnectionState;
  heartbeatLastSuccessAt: number | null;
  agentPolling: AgentPollingState;
  recentError: string | null;
  overall: ConnectionState;
}

const PLACEHOLDER_URLS = new Set(['', '—', '-', 'none', 'null', 'n/a']);
const SENSITIVE_PATH_SEGMENT_RE = /(token|secret|credential|password|passwd|apikey|api-key)/i;
// ST-05：关键字之外的两类高风险末段——带 tok_/sk_/Bearer 前缀，或 ≥16 位
// 混合字母数字（令牌/哈希常见形态）。纯数字版本号、短路径段不误伤。
const SENSITIVE_PATH_PREFIX_RE = /^(?:tok_|sk_|bearer)/i;

function isSensitivePathSegment(segment: string): boolean {
  if (SENSITIVE_PATH_SEGMENT_RE.test(segment) || segment.length > 64) return true;
  if (SENSITIVE_PATH_PREFIX_RE.test(segment)) return true;
  const alnum = segment.replace(/[^a-z0-9]/gi, '');
  return alnum.length >= 16 && /[a-z]/i.test(alnum) && /\d/.test(alnum);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function truncateError(value: string): string {
  return value.length > 240 ? `${value.slice(0, 240)}…` : value;
}

/**
 * 中台地址只展示 origin + 末段路径：
 *  · userinfo（user:pass@host）、query、hash 一律丢掉——token 常藏在这里；
 *  · 末尾敏感词、tok_/sk_/Bearer 前缀与 ≥16 位混合字母数字一律 redact（ST-05），不猜“这段是不是凭据”；
 *  · 非法地址返回 null，宁可不显示，也不把整串原样贴进截图。
 */
export function maskAdminApiUrl(raw: unknown): string | null {
  const value = asString(raw);
  if (!value || PLACEHOLDER_URLS.has(value.toLowerCase())) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!url.host) return null;
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length === 0) return url.origin;
  const lastRaw = segments[segments.length - 1];
  let last = lastRaw;
  try { last = decodeURIComponent(lastRaw); } catch { /* 保留编码形态即可 */ }
  const safe = isSensitivePathSegment(last)
    ? '[redacted]'
    : last.replace(/[/?#]/g, '');
  return `${url.origin}/…/${safe || '[redacted]'}`;
}

function normalizeConnectionState(value: unknown): ConnectionState {
  if (typeof value === 'boolean') return value ? 'ok' : 'bad';
  const raw = asString(value)?.toLowerCase();
  if (!raw) return 'unknown';
  if (['ok', 'online', 'alive', 'healthy', 'reachable', 'registered', 'true'].includes(raw)) return 'ok';
  if (['bad', 'error', 'failed', 'offline', 'unhealthy', 'unreachable', 'false'].includes(raw)) return 'bad';
  return 'warn';
}

function normalizeHeartbeatState(value: unknown): ConnectionState {
  if (typeof value === 'boolean') return value ? 'ok' : 'bad';
  const raw = asString(value)?.toLowerCase();
  if (!raw) return 'unknown';
  if (['ok', 'online', 'alive', 'healthy', 'success'].includes(raw)) return 'ok';
  if (['failed', 'error', 'offline', 'bad', 'dead'].includes(raw)) return 'bad';
  return 'warn';
}

function timestampOf(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  const raw = asString(value);
  if (!raw) return null;
  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) return parsed;
  const numeric = Number(raw);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

function firstTimestamp(source: Record<string, unknown> | null, keys: readonly string[]): number | null {
  if (!source) return null;
  for (const key of keys) {
    const ts = timestampOf(source[key]);
    if (ts !== null) return ts;
  }
  return null;
}

function firstError(source: Record<string, unknown> | null, keys: readonly string[]): string | null {
  if (!source) return null;
  for (const key of keys) {
    const msg = asString(source[key]);
    if (msg) return truncateError(msg);
  }
  return null;
}

function heartbeatOverall(states: readonly ConnectionState[]): ConnectionState {
  if (states.includes('bad')) return 'bad';
  if (states.includes('warn')) return 'warn';
  if (states.includes('ok')) return 'ok';
  return 'unknown';
}

/** 连接状态 → i18n 键（文案只在双语表维护，避免两处硬编码漂移）。 */
export function connectionStatusLabelKey(state: ConnectionState): string {
  return `status.centerState.${state}`;
}

/** Agent 轮询状态 → i18n 键。 */
export function agentPollingLabelKey(state: AgentPollingState): string {
  return `status.centerPolling.${state}`;
}

/**
 * 把 getHealthPanel/testConnection/getAgentStatus 的**可选**字段收成一张视图。
 * 未配置中台时 offlineMode=true，调用方应显示「离线工作台模式」而不是错误。
 */
export function normalizeConnectionCenter(input: ConnectionCenterInput): ConnectionCenterView {
  const rawUrl = asString(input.adminApiUrl);
  const configured = Boolean(rawUrl && !PLACEHOLDER_URLS.has(rawUrl.toLowerCase()));
  const panel = asRecord(input.panel);
  const panelReport = asRecord(panel?.report);
  const health = asRecord(panelReport?.health);
  const probe = asRecord(input.probe);
  const agent = asRecord(input.agentStatus);

  const adminApi: ConnectionState = !configured ? 'unknown'
    : probe ? normalizeConnectionState(probe.ok) : 'unknown';
  const adminRegistration = normalizeConnectionState(health?.adminRegistration);
  const heartbeat = normalizeHeartbeatState(health?.heartbeatStatus);
  const heartbeatLastSuccessAt = firstTimestamp(health, [
    'heartbeatLastSuccessAt', 'lastHeartbeatSuccessAt', 'lastSuccessAt',
    'lastHeartbeatAt', 'heartbeatAt',
  ]) ?? firstTimestamp(panelReport, ['heartbeatLastSuccessAt', 'lastSuccessAt']);
  const agentPolling: AgentPollingState = !agent ? 'unknown'
    : agent.polling === true ? 'on'
      : agent.enabled === false ? 'off'
        : agent.polling === false ? 'off' : 'unknown';

  const recentError = !configured ? null
    : (panel && panel.ok === false ? firstError(panel, ['error']) : null)
      ?? (probe && probe.ok === false ? firstError(probe, ['message', 'error']) : null)
      ?? firstError(health, ['recentError', 'lastError', 'error'])
      ?? firstError(asRecord(input.agentError), ['message', 'error'])
      ?? (asString(input.agentError) ? truncateError(asString(input.agentError)!) : null)
      ?? (asString(input.panelError) ? truncateError(asString(input.panelError)!) : null);

  return {
    configured,
    offlineMode: !configured,
    adminApiMasked: configured ? maskAdminApiUrl(rawUrl) : null,
    adminApi,
    adminRegistration,
    heartbeat,
    heartbeatLastSuccessAt,
    agentPolling,
    recentError,
    overall: !configured ? 'unknown' : heartbeatOverall([adminApi, adminRegistration, heartbeat]),
  };
}

/**
 * 应用级启停按钮的可见性判据。当前 preload 只暴露 list/running/uninstall，
 * 没有 startApp/stopApp 也没有通用 executor 请求通道 ⇒ 返回 guidance，
 * UI 必须给「到状态窗控制执行器」的真实引导，不放假按钮。
 */
export function appControlVisibility(api: unknown): AppControlVisibility {
  const record = asRecord(api);
  if (!record) return 'guidance';
  const hasStart = ['startApp', 'appStart'].some((key) => typeof record[key] === 'function');
  const hasStop = ['stopApp', 'appStop'].some((key) => typeof record[key] === 'function');
  return hasStart && hasStop ? 'buttons' : 'guidance';
}

/**
 * ST-01/02/03/06 + LV-01：状态页的单一事实入口。
 * · running 只认 getStatus 的权威布尔值；推送 offline 后置 null（未知），
 *   绝不由状态字符串反推「进程仍在运行」；
 * · statusReadError 与「未加载」分开，读取失败不回落「已停止」；
 * · 中心连接态异常时在线 hero 不宣称「正在接收任务」；
 * · 日志总数与渲染缓冲分离，total > loaded 才算截断。
 */
type StatusViewInput = {
  status: string;
  running: boolean | null;
  statusLoaded: boolean;
  statusReadError: string | null;
  pendingAction: 'start' | 'stop' | null;
  centerOverall: ConnectionState;
  totalLines: number;
  loadedLines: number;
};

export function resolveStatusView(input: StatusViewInput): {
  hero: 'reading' | 'readError' | 'stopping' | 'offlineUnknown' | 'offlineRunning'
    | 'degradedOnline' | 'normal';
  control: 'loading' | 'retry' | 'stopping' | 'refresh' | 'stop' | 'start';
  logTruncated: boolean;
} {
  const { status, running, statusLoaded, statusReadError, pendingAction, centerOverall } = input;
  const hero = !statusLoaded ? 'reading'
    : statusReadError ? 'readError'
      : status === 'pending' && pendingAction === 'stop' ? 'stopping'
        : status === 'offline' && running === true ? 'offlineRunning'
          : status === 'offline' ? 'offlineUnknown'
            : status === 'online' && (centerOverall === 'bad' || centerOverall === 'warn') ? 'degradedOnline'
              : 'normal';
  const control = !statusLoaded ? 'loading'
    : statusReadError ? 'retry'
      : pendingAction === 'stop' ? 'stopping'
        : running === null ? 'refresh'
          : running ? 'stop' : 'start';
  return {
    hero,
    control,
    logTruncated: input.totalLines > input.loadedLines,
  };
}

/**
 * B-02 今日概览的纯汇总口（R16 ST-08 从 StatusWindow 外提，便于真执行断言）。
 *
 * 口径：
 *   · running 明细按**全量**收集（运行中任务可能从昨天延续）；
 *   · 有时间且落在今天 00:00 之后的 success/failed/running 计入「今日 N 次执行」；
 *   · ST-08：running 但**缺 startTime** 的记录仍算「今日进行中」——此前
 *     `startTime === null → continue` 会把整条记录藏掉，概览谎报「今日暂无执行记录」；
 *   · 「最近失败」只取今天最近一条 failed 的 startTime；
 *   · 本函数不读 IPC / i18n / Date.now（now 由调用方注入），缺名任务文案也由参数注入。
 */
export interface TodaySummaryRecord {
  startTime?: number;
  status?: 'running' | 'success' | 'failed';
  taskName?: string;
  executionId?: string;
  errorMessage?: string;
}

export interface TodaySummary {
  total: number;
  success: number;
  failed: number;
  running: number;
  lastFailedClock: string | null;
  runningTasks: Array<{ id: string; name: string; since: number | null }>;
}

export function summarizeToday(
  records: readonly TodaySummaryRecord[],
  unnamedTask: string,
  now: Date = new Date(),
): TodaySummary {
  const since = new Date(now);
  since.setHours(0, 0, 0, 0);
  const sinceTs = since.getTime();
  const summary: TodaySummary = {
    total: 0, success: 0, failed: 0, running: 0, lastFailedClock: null, runningTasks: [],
  };
  let lastFailedAt = 0;
  for (const record of records) {
    // 脏条目（null / 非对象）直接跳过：停止分流计数侧已用 r?. 守卫，汇总侧不能
    // 再裸访问 record.status / record.startTime 抛错炸整树。
    if (!record || typeof record !== 'object') continue;
    // 单一归一化表达式再判（TS 收窄与 R7 类型门禁的既有做法）。
    const startTime = typeof record.startTime === 'number' && Number.isFinite(record.startTime)
      ? record.startTime : null;
    if (record.status === 'running') {
      summary.runningTasks.push({
        id: record.executionId || `idx-${summary.runningTasks.length}`,
        name: record.taskName || unnamedTask,
        since: startTime,
      });
    }
    if (startTime === null) {
      // ST-08：无开始时间的运行中任务没有可比对的日期，按「今日进行中」计入。
      if (record.status === 'running') {
        summary.total += 1;
        summary.running += 1;
      }
      continue;
    }
    if (startTime < sinceTs) continue;
    if (record.status !== 'success' && record.status !== 'failed' && record.status !== 'running') continue;
    summary.total += 1;
    summary[record.status] += 1;
    if (record.status === 'failed' && startTime >= lastFailedAt) lastFailedAt = startTime;
  }
  if (lastFailedAt > 0) {
    const d = new Date(lastFailedAt);
    const p = (n: number) => String(n).padStart(2, '0');
    summary.lastFailedClock = `${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  return summary;
}
