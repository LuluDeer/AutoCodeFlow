/**
 * 连接分区渲染层桥封装：不修改 electron-api.d.ts，使用局部类型断言访问新通道。
 * 旧版 preload 缺方法时 hasConnectionBridge() 为 false，调用点原位报错不炸树。
 *
 * P0 失败语义：程序列表只有「真数组」才算读成功；非数组/错误信封必须抛错，
 * 由 UI 显示原因 + 重试。空数组是诚实空态，绝不补占位设备。
 */
/**
 * `unknown` 只由渲染层归一化产生（桥返回了形状不合法的状态）；主进程从不返回它。
 * texts-connect 不为它提供文案，面板对它显示 connectionUnknownLabel()。
 */
import { followupLocale, tFollow, tFollowForLocale } from './followup-texts';

export type ConnectionState =
  | 'unconfigured'
  | 'connecting'
  | 'connected'
  | 'unreachable'
  | 'auth_invalid'
  | 'unknown';

export type ConnectionReason =
  | 'unconfigured'
  | 'not_probed'
  | 'ok'
  | 'network'
  | 'unauthorized'
  | 'version'
  | 'timeout';

export interface ConnectionStatus {
  state: ConnectionState;
  reason: ConnectionReason;
  message: string;
  checkedAt: string;
  baseUrlMasked: string;
  version: string;
}

export interface LocalProgram {
  id: string;
  name: string;
  status: string;
  address: string;
}

/** preload 白名单投影后的本机部署程序字段（不含 logPath/appRoot 等绝对路径）。 */
export interface LocalDeployedApp {
  appId: string;
  appName: string | null;
  deploymentId: string;
  version: string | null;
  releaseKey: string;
  isCurrent: boolean;
  hasLog: boolean;
  runMode: string | null;
}

export type LocalRunningMap = Record<string, { pid?: number; running?: boolean }>;

export interface LocalAppLog {
  lines: string[];
  totalLines?: number;
  missing?: boolean;
  error?: string;
  truncated?: boolean;
}

export interface LocalAppControlResult {
  ok: boolean;
  error?: string;
  /** 仅 503「执行器正在停机」时出现（严格 true）：语义是「稍后可以再点一次」。 */
  retryable?: true;
}

export type LocalRunningState = 'running' | 'stopped' | 'unknown';

export interface ConnectionApi {
  getConnectionStatus(): Promise<ConnectionStatus>;
  probeConnection(): Promise<ConnectionStatus>;
  listLocalPrograms(): Promise<LocalProgram[]>;
  /** 以下均为可选：旧 preload 缺方法时本机程序分区显示不可用，不影响中台连接分区。 */
  localAgentListDeployedApps?: () => Promise<unknown>;
  localAgentGetRunningApps?: () => Promise<unknown>;
  localAgentReadAppLog?: (input: {
    appId: string;
    releaseKey: string;
    fromLine?: number;
  }) => Promise<unknown>;
  localAgentStartApp?: (appId: string, releaseKey: string) => Promise<unknown>;
  localAgentStopApp?: (appId: string, releaseKey: string) => Promise<unknown>;
  localAgentGetExecutorStatus?: () => Promise<unknown>;
}

type Envelope<T> = { ok?: boolean; data?: T; error?: string };

type ConnectionBridge = ConnectionApi;

function bridge(): Partial<ConnectionBridge> | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { electronAPI?: Partial<ConnectionBridge> }).electronAPI ?? null;
}

function resolveBridge(api?: ConnectionApi): Partial<ConnectionBridge> | null {
  return api ?? bridge();
}

export function hasConnectionBridge(): boolean {
  const api = bridge();
  return !!api
    && typeof api.getConnectionStatus === 'function'
    && typeof api.probeConnection === 'function'
    && typeof api.listLocalPrograms === 'function';
}

/** 启停四方法齐全才算真桥；缺一即 fail-closed，不渲染可点的假按钮。 */
export function hasLocalAppsBridge(api?: ConnectionApi): boolean {
  const target = resolveBridge(api);
  return !!target
    && typeof target.localAgentListDeployedApps === 'function'
    && typeof target.localAgentGetRunningApps === 'function'
    && typeof target.localAgentStartApp === 'function'
    && typeof target.localAgentStopApp === 'function';
}

export function connectionApi(): ConnectionApi {
  const api = bridge();
  if (!api || !hasConnectionBridge()) {
    throw new Error(tFollow('followup.conn.bridgeMissing'));
  }
  return api as ConnectionApi;
}

function errorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  return raw.trim() || fallback;
}

async function call<T>(fn: () => Promise<unknown>, fallback: string): Promise<T> {
  const raw = await fn();
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const env = raw as Envelope<T>;
    if (env.ok === false) throw new Error(errorMessage(env.error, fallback));
    if (env.ok === true && env.data !== undefined) return env.data;
  }
  return raw as T;
}

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function rowsOf(raw: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const rec = raw as Record<string, unknown>;
  const data = rec.data !== undefined ? rec.data : rec;
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(obj[key])) return obj[key] as unknown[];
    }
  }
  return [];
}

const CONNECTION_STATES: readonly string[] = [
  'unconfigured', 'connecting', 'connected', 'unreachable', 'auth_invalid',
];
const CONNECTION_REASONS: readonly string[] = [
  'unconfigured', 'not_probed', 'ok', 'network', 'unauthorized', 'version', 'timeout',
];

/** state 是否是桥可能返回的真实状态（不含仅由渲染层产生的 `unknown`）。 */
export function isConnectionState(value: unknown): value is Exclude<ConnectionState, 'unknown'> {
  return typeof value === 'string' && CONNECTION_STATES.includes(value);
}

/**
 * 状态显示文案的兜底语言：未知态只有「未知 / Unknown」一条，且 texts-connect.ts
 * 不提供该键（连接分区文案表的 zh/en 键位由 selftest 钉死逐字成对，本文件不改它）。
 * 判定与 texts-connect 的 isEnglish 同口径（显式设置优先，其次 navigator.language）。
 */
export type ConnStatusLocale = 'zh' | 'en';
let statusLocale: ConnStatusLocale | null = null;

/** 测试/宿主可固定未知态文案语言；不传时跟随 navigator.language（默认中文）。 */
export function setConnStatusLocale(locale: ConnStatusLocale | null): void {
  statusLocale = locale;
}

/** 未知态文案（state 不合法时显示，绝不渲染孤立的分隔符）。 */
export function connectionUnknownLabel(): string {
  const locale: ConnStatusLocale = statusLocale ?? followupLocale();
  return tFollowForLocale(locale, 'followup.conn.unknownState');
}

/**
 * 状态形状守卫：信封拆开后 `state` / `reason` 仍可能缺失或不在联合类型内
 *（旧 preload、桥返回裸对象、或把整个信封误当状态传入）。这里归一成一份
 * 可渲染的 ConnectionStatus：state 非法 ⇒ `state: 'unknown'`（调用方据此显示
 * 「未知」），不抛错、不猜成「已连接」或「未配置」。
 */
export function normalizeConnectionStatus(raw: unknown): ConnectionStatus {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return unknownStatus();
  const rec = raw as Record<string, unknown>;
  if (!isConnectionState(rec.state)) return unknownStatus(boundedText(rec.message, 240));
  return {
    state: rec.state,
    // reason 非法时回落 not_probed；但「未配置」不能配「配置已保存，等待首次探活」这种自相矛盾的原因。
    reason: typeof rec.reason === 'string' && CONNECTION_REASONS.includes(rec.reason)
      ? rec.reason as ConnectionReason
      : rec.state === 'unconfigured' ? 'unconfigured' : 'not_probed',
    message: boundedText(rec.message, 240),
    checkedAt: boundedText(rec.checkedAt, 64),
    baseUrlMasked: boundedText(rec.baseUrlMasked, 240),
    version: boundedText(rec.version, 64),
  };
}

function unknownStatus(message = ''): ConnectionStatus {
  return {
    state: 'unknown',
    reason: 'not_probed',
    message,
    checkedAt: '',
    baseUrlMasked: '',
    version: '',
  };
}

export async function getConnectionStatus(api?: ConnectionApi): Promise<ConnectionStatus> {
  const target = api ?? connectionApi();
  return normalizeConnectionStatus(
    await call<unknown>(() => target.getConnectionStatus(), tFollow('followup.conn.statusReadFailed')),
  );
}

export async function probeConnection(api?: ConnectionApi): Promise<ConnectionStatus> {
  const target = api ?? connectionApi();
  return normalizeConnectionStatus(
    await call<unknown>(() => target.probeConnection(), tFollow('followup.conn.probeFailed')),
  );
}

export async function listLocalPrograms(api?: ConnectionApi): Promise<LocalProgram[]> {
  const target = api ?? connectionApi();
  const raw = await call<unknown>(() => target.listLocalPrograms(), tFollow('followup.conn.programListReadFailed'));
  if (!Array.isArray(raw)) {
    throw new Error(tFollow('followup.conn.programListNotArray'));
  }
  return raw.slice(0, 100)
    .map((item): LocalProgram | null => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const rec = item as Record<string, unknown>;
      const id = boundedText(rec.id, 120);
      const name = boundedText(rec.name, 160) || id;
      const address = boundedText(rec.address, 240);
      if (!name && !address) return null;
      return {
        id,
        name,
        status: boundedText(rec.status, 60) || 'unknown',
        address,
      };
    })
    .filter((item): item is LocalProgram => item !== null);
}

function isDeployedListPayload(raw: unknown): boolean {
  if (Array.isArray(raw)) return true;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  if (rec.ok === false) return false;
  const data = rec.data !== undefined ? rec.data : rec;
  if (Array.isArray(data)) return true;
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    return ['items', 'list', 'apps', 'deployedApps'].some((key) => Array.isArray(obj[key]));
  }
  return false;
}

/** 把 apps:list（经 preload 投影）归一成可渲染的安全字段；失败形状直接抛错。 */
export function normalizeDeployedApps(raw: unknown): LocalDeployedApp[] {
  if (!isDeployedListPayload(raw)) throw new Error(tFollow('followup.conn.deployedListInvalid'));
  const rows = rowsOf(raw, ['items', 'list', 'apps', 'deployedApps']);
  return rows.slice(0, 200)
    .map((item): LocalDeployedApp | null => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const rec = item as Record<string, unknown>;
      const appId = boundedText(rec.appId, 120);
      if (!appId) return null;
      const appName = boundedText(rec.appName, 160) || null;
      const version = boundedText(rec.version, 80) || null;
      return {
        appId,
        appName,
        deploymentId: boundedText(rec.deploymentId, 120),
        version,
        releaseKey: boundedText(rec.releaseKey, 240),
        isCurrent: rec.isCurrent === true,
        hasLog: rec.hasLog === true,
        runMode: boundedText(rec.runMode, 40) || null,
      };
    })
    .filter((item): item is LocalDeployedApp => item !== null);
}

export async function listDeployedApps(api?: ConnectionApi): Promise<LocalDeployedApp[]> {
  const target = api ?? connectionApi();
  const fn = target.localAgentListDeployedApps;
  if (typeof fn !== 'function') {
    throw new Error(tFollow('followup.conn.deployedBridgeMissing'));
  }
  const raw = await call<unknown>(() => fn.call(target), tFollow('followup.conn.deployedListReadFailed'));
  return normalizeDeployedApps(raw);
}

export function normalizeRunningApps(raw: unknown): LocalRunningMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(tFollow('followup.conn.runningInvalid'));
  }
  const rec = raw as Record<string, unknown>;
  const out: LocalRunningMap = {};
  let count = 0;
  for (const [key, value] of Object.entries(rec)) {
    if (count >= 200 || key.length === 0 || key.length > 120) break;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    const pid = typeof item.pid === 'number' && Number.isFinite(item.pid) && item.pid >= 0
      ? Math.trunc(item.pid)
      : undefined;
    out[key] = {
      running: item.running === true,
      ...(pid !== undefined ? { pid } : {}),
    };
    count += 1;
  }
  return out;
}

export async function getRunningApps(api?: ConnectionApi): Promise<LocalRunningMap> {
  const target = api ?? connectionApi();
  const fn = target.localAgentGetRunningApps;
  if (typeof fn !== 'function') throw new Error(tFollow('followup.conn.runningBridgeMissing'));
  const raw = await call<unknown>(() => fn.call(target), tFollow('followup.conn.runningReadFailed'));
  return normalizeRunningApps(raw);
}

/** 只取 executor 进程是否运行；读不到即 null（未知），绝不猜 false。 */
export async function getExecutorStatus(api?: ConnectionApi): Promise<boolean | null> {
  const target = api ?? bridge();
  const fn = target?.localAgentGetExecutorStatus;
  if (typeof fn !== 'function') return null;
  try {
    const raw = await call<unknown>(() => fn.call(target as ConnectionApi), tFollow('followup.conn.executorStatusReadFailed'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return (raw as Record<string, unknown>).running === true;
  } catch {
    return null;
  }
}

export function normalizeAppLog(raw: unknown): LocalAppLog {
  const rec = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const lines = Array.isArray(rec.lines)
    ? rec.lines.slice(0, 300).map((line) => boundedText(line, 4096)).filter(Boolean)
    : [];
  const totalLines = typeof rec.totalLines === 'number' && Number.isFinite(rec.totalLines)
    ? Math.trunc(rec.totalLines)
    : undefined;
  return {
    lines,
    ...(totalLines !== undefined ? { totalLines } : {}),
    ...(rec.missing === true ? { missing: true } : {}),
    ...(typeof rec.error === 'string' ? { error: boundedText(rec.error, 240) } : {}),
    ...(rec.truncated === true ? { truncated: true } : {}), // mutation-residue-ok: 条件投影仅在原值为 true 时透出，不是把派生字段钉成常量
  };
}

export async function readLocalAppLog(
  api: ConnectionApi,
  appId: string,
  releaseKey: string,
  fromLine = 0,
): Promise<LocalAppLog> {
  const fn = api.localAgentReadAppLog;
  if (typeof fn !== 'function') throw new Error(tFollow('followup.conn.logBridgeMissing'));
  const raw = await call<unknown>(
    () => fn.call(api, { appId, releaseKey, fromLine }),
    tFollow('followup.conn.logReadFailed'),
  );
  return normalizeAppLog(raw);
}

function normalizeControlResult(raw: unknown): LocalAppControlResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(tFollow('followup.conn.controlInvalid'));
  }
  const rec = raw as Record<string, unknown>;
  return {
    ok: rec.ok === true,
    ...(typeof rec.error === 'string' ? { error: boundedText(rec.error, 240) } : {}),
    // 严格真值：`"false"` 字符串不得被真值化（Boolean() 会把它变成 true）。
    ...(rec.retryable === true ? { retryable: true } : {}),
  };
}

/**
 * 解 preload 的 `LocalAgentResult` 信封并归一成启停结果。
 *
 * **刻意不用 `call()`**：`call()` 在 `ok:false` 时直接抛 Error（错误文本仍是
 * 好用的），但那样会**丢掉失败支上的 `retryable`** —— 而 retryable 恰恰只在
 * 失败支出现。所以这里只拆信封、把失败原样交给 normalizeControlResult。
 * 形状非法（非对象/数组）仍抛错，与 call() 的既有失败语义一致。
 */
function controlResultOf(raw: unknown, fallback: string): LocalAppControlResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(tFollow('followup.conn.controlInvalid'));
  }
  const env = raw as { ok?: unknown; data?: unknown; error?: unknown; retryable?: unknown };
  if (env.ok === false) {
    return normalizeControlResult({
      ok: false,
      ...(env.error !== undefined ? { error: errorMessage(env.error, fallback) } : {}),
      ...(env.retryable === true ? { retryable: true } : {}),
    });
  }
  if (env.ok === true && env.data !== undefined) return normalizeControlResult(env.data);
  return normalizeControlResult(raw);
}

/**
 * 启停结果 → 提示文案的**键**（不含插值）：纯函数，UI 与 selftest 同源。
 *
 * retryable（503 停机拒绝）走「稍后重试」而不是「失败」——语义是让用户知道
 * **可以再点一次**，不是无限自动重试（本仓刻意不做自动重试）。
 */
export function controlNoticeKey(
  action: 'start' | 'stop',
  result: LocalAppControlResult,
): 'connection.localApps.started' | 'connection.localApps.stoppedDone'
  | 'connection.localApps.controlRetryLater' | 'connection.localApps.controlFailed' {
  if (result.ok) return action === 'start' ? 'connection.localApps.started' : 'connection.localApps.stoppedDone';
  return result.retryable === true
    ? 'connection.localApps.controlRetryLater'
    : 'connection.localApps.controlFailed';
}

export async function startLocalApp(
  api: ConnectionApi,
  appId: string,
  releaseKey: string,
): Promise<LocalAppControlResult> {
  const fn = api.localAgentStartApp;
  if (typeof fn !== 'function') throw new Error(tFollow('followup.conn.startBridgeMissing'));
  return controlResultOf(await fn.call(api, appId, releaseKey), tFollow('followup.conn.startFailed'));
}

export async function stopLocalApp(
  api: ConnectionApi,
  appId: string,
  releaseKey: string,
): Promise<LocalAppControlResult> {
  const fn = api.localAgentStopApp;
  if (typeof fn !== 'function') throw new Error(tFollow('followup.conn.stopBridgeMissing'));
  return controlResultOf(await fn.call(api, appId, releaseKey), tFollow('followup.conn.stopFailed'));
}

export async function copyText(text: string): Promise<{ ok: boolean; error?: string }> {
  const api = typeof window === 'undefined'
    ? null
    : (window as unknown as {
      electronAPI?: { writeClipboardText?: (value: string) => Promise<unknown> };
    }).electronAPI;
  const fn = api?.writeClipboardText;
  if (typeof fn !== 'function') return { ok: false, error: tFollow('followup.conn.copyBridgeMissing') };
  try {
    const raw = await fn.call(api, text.slice(0, 4096));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
    const rec = raw as Record<string, unknown>;
    return {
      ok: rec.ok === true,
      ...(typeof rec.error === 'string' ? { error: boundedText(rec.error, 120) } : {}),
    };
  } catch (err) {
    return { ok: false, error: errorMessage(err, tFollow('followup.conn.copyFailed')) };
  }
}

/** running 未知（executor 未响应 / 状态桥缺失）时统一返回 unknown，禁止谎报 stopped。 */
export function runningStateOf(
  running: LocalRunningMap,
  deploymentId: string,
  executorRunning: boolean | null,
): LocalRunningState {
  if (executorRunning !== true) return 'unknown';
  return running[deploymentId]?.running === true ? 'running' : 'stopped';
}

/** 启停闸门：桥缺失、executor 未响应或已有操作在途时一律禁用。 */
export function canControlDeployedApp(input: {
  executorRunning: boolean | null;
  hasControl: boolean;
  busy?: boolean;
}): boolean {
  return input.hasControl && input.executorRunning === true && input.busy !== true;
}

export function programKey(program: LocalProgram): string {
  return program.id || program.address || program.name;
}

export function deployedAppKey(app: LocalDeployedApp): string {
  return `${app.appId}::${app.releaseKey || 'pending'}`;
}
