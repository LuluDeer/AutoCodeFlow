/**
 * 中台连接真实状态层：探活 / 断连原因归一 / 本机程序只读列举。
 *
 * 纪律：
 *  - 「配置存在」不再是 connected；只有 /api/health 真响应才置 connected。
 *  - 状态包络只含白名单字段；任何 token / apiKey / 路径都不跨 IPC。
 *  - 程序列表只读；本文件不提供部署、停止、卸载等写操作。
 */
// ---------------------------------------------------------------------------
// 公共类型（renderer 通过 preload 只拿这些字段）
// ---------------------------------------------------------------------------

export type ConnectionState =
  | 'unconfigured'
  | 'connecting'
  | 'connected'
  | 'unreachable'
  | 'auth_invalid';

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

export interface ConnectionConfig {
  adminApiUrl?: string;
  executorName?: string;
  executorHost?: string;
  executorPort?: number;
  executorAddressPublic?: string;
  platformExpectedVersion?: string;
  /** 仅在内存中用于探活请求，绝不进入 ConnectionStatus / LocalProgram。 */
  executorToken?: string;
}

export interface ProbeResponseLike {
  ok?: boolean;
  status?: number;
  text: () => Promise<string>;
  headers?: { get(name: string): string | null };
}

export type ProbeFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; signal?: AbortSignal },
) => Promise<ProbeResponseLike>;

export interface ConnectionDeps {
  readConfig?: () => ConnectionConfig;
  fetchImpl?: ProbeFetch;
  timeoutMs?: number;
  now?: () => string;
  listPlatformPrograms?: () => Promise<unknown>;
}

// ---------------------------------------------------------------------------
// 归一化纯函数（单测直接驱动）
// ---------------------------------------------------------------------------

const CONNECTION_STATES: readonly ConnectionState[] = [
  'unconfigured', 'connecting', 'connected', 'unreachable', 'auth_invalid',
];
const CONNECTION_REASONS: readonly ConnectionReason[] = [
  'unconfigured', 'not_probed', 'ok', 'network', 'unauthorized', 'version', 'timeout',
];

/** 凭据/路径绝不出现在断连原因里；命中敏感模式即替换为固定码。 */
export function redactConnectionText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(/Bearer\s+\S+/gi, 'Bearer ***')
    .replace(/(api[_-]?key|token|secret|password|authorization|credential)\s*[:=]?\s*[^\s,;}]+/gi, '$1=[redacted]')
    .replace(/(sk-|ghp_|github_pat_|eyJ)[A-Za-z0-9._~+/=-]{8,}/gi, '[redacted]')
    .split(/(\s+)/)
    .map((part) => (part.startsWith('/') || (part.length >= 3 && part[1] === ':' && (part[2] === '/' || part[2] === '\\')) ? '[path]' : part))
    .join('')
    .slice(0, 240);
  return cleaned;
}

/** URL 只回显 host，且 userinfo / query 一律丢弃。 */
export function maskBaseUrl(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') return '';
  try {
    const url = new URL(value.trim());
    return `${url.protocol}//${url.host}`;
  } catch {
    return '[invalid-url]';
  }
}

export function normalizeConnectionStatus(raw: unknown): ConnectionStatus {
  const rec = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const state = CONNECTION_STATES.includes(rec.state as ConnectionState)
    ? rec.state as ConnectionState
    : 'unreachable';
  const reasonRaw = CONNECTION_REASONS.includes(rec.reason as ConnectionReason)
    ? rec.reason as ConnectionReason
    : 'network';
  const reason: ConnectionReason = state === 'connected'
    ? 'ok'
    : state === 'auth_invalid'
      ? 'unauthorized'
      : state === 'unconfigured'
        ? 'unconfigured'
        : reasonRaw === 'ok' ? 'network' : reasonRaw;
  const version = typeof rec.version === 'string' ? rec.version.slice(0, 64) : '';
  const message = redactConnectionText(rec.message)
    || (state === 'connected' ? '中台连接正常' : '中台连接不可用');
  return {
    state,
    reason,
    message,
    checkedAt: typeof rec.checkedAt === 'string' ? rec.checkedAt.slice(0, 40) : '',
    baseUrlMasked: typeof rec.baseUrlMasked === 'string' ? rec.baseUrlMasked.slice(0, 240) : maskBaseUrl(rec.adminApiUrl),
    version,
  };
}

function versionMajor(value: string): number | null {
  const match = /(\d+)/.exec(value);
  return match ? Number(match[1]) : null;
}

function headerValue(res: ProbeResponseLike, name: string): string {
  try {
    return res.headers?.get(name) ?? '';
  } catch {
    return '';
  }
}

function responseVersion(res: ProbeResponseLike, body: string): string {
  const fromHeader = headerValue(res, 'x-acf-version') || headerValue(res, 'x-admin-version');
  if (fromHeader) return fromHeader.slice(0, 64);
  try {
    const parsed = JSON.parse(body) as unknown;
    const root = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
    const data = root.data && typeof root.data === 'object' ? root.data as Record<string, unknown> : {};
    const found = root.version ?? data.version ?? root.protocolVersion ?? data.protocolVersion;
    return typeof found === 'string' || typeof found === 'number' ? String(found).slice(0, 64) : '';
  } catch {
    return '';
  }
}

function isTimeout(err: unknown): boolean {
  const name = err && typeof err === 'object' ? (err as { name?: unknown }).name : '';
  const msg = redactConnectionText(err instanceof Error ? err.message : String(err)).toLowerCase();
  return name === 'AbortError' || msg.includes('timeout') || msg.includes('timed out') || msg.includes('aborted');
}

function buildHealthUrl(base: string): string {
  const clean = base.trim().replace(/\/+$/, '');
  return clean.endsWith('/api') ? `${clean}/health` : `${clean}/api/health`;
}

// ---------------------------------------------------------------------------
// 默认依赖（生产主进程）；测试一律注入，避免 Electron / 网络副作用
// ---------------------------------------------------------------------------

type RawConfigStore = {
  getAll?: () => Record<string, unknown>;
  get?: (key: string) => unknown;
  getDecryptedToken?: () => string;
};

function defaultReadConfig(): ConnectionConfig {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('../config-store') as typeof import('../config-store');
  const cs = new mod.ConfigStore() as unknown as RawConfigStore;
  const all = typeof cs.getAll === 'function' ? cs.getAll() : {};
  const get = typeof cs.get === 'function' ? cs.get.bind(cs) : (key: string): unknown => all[key];
  const text = (key: string): string => {
    const value = get(key);
    return typeof value === 'string' ? value.trim() : '';
  };
  const port = Number(get('executorPort'));
  return {
    adminApiUrl: text('adminApiUrl'),
    executorName: text('executorName'),
    executorHost: text('executorHost'),
    executorPort: Number.isFinite(port) && port > 0 ? port : undefined,
    executorAddressPublic: text('executorAddressPublic'),
    platformExpectedVersion: text('platformExpectedVersion'),
    executorToken: typeof cs.getDecryptedToken === 'function' ? cs.getDecryptedToken() : '',
  };
}

const defaultProbeFetch: ProbeFetch = (url, init) => {
  const globalFetch = (globalThis as unknown as {
    fetch?: (input: string, opts: unknown) => Promise<ProbeResponseLike>;
  }).fetch;
  if (typeof globalFetch !== 'function') {
    return Promise.reject(new Error('网络请求失败：fetch 不可用'));
  }
  return globalFetch(url, init);
};

async function defaultListPlatformPrograms(): Promise<unknown> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('../acf-console/operations') as typeof import('../acf-console/operations');
  return mod.listExecutors();
}

// ---------------------------------------------------------------------------
// 程序列表只读归一
// ---------------------------------------------------------------------------

function unwrapProgramRows(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  const rec = raw as Record<string, unknown>;
  if (rec.ok === false) return [];
  const data = rec.data !== undefined ? rec.data : rec;
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    for (const key of ['items', 'list', 'executors']) {
      if (Array.isArray(obj[key])) return obj[key] as unknown[];
    }
  }
  return [];
}

function boundText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function normalizeLocalPrograms(raw: unknown, config: ConnectionConfig = {}): LocalProgram[] {
  const identity = [
    config.executorName,
    config.executorAddressPublic,
    config.executorHost && config.executorPort ? `${config.executorHost}:${config.executorPort}` : '',
  ].map((v) => boundText(v, 200).toLowerCase()).filter(Boolean);

  const rows = unwrapProgramRows(raw)
    .map((item): LocalProgram | null => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const rec = item as Record<string, unknown>;
      const id = boundText(rec.id, 120);
      const name = boundText(rec.appName, 160) || boundText(rec.name, 160) || id;
      const address = boundText(rec.address, 240);
      if (!name && !address) return null;
      return {
        id: id || name,
        name,
        status: boundText(rec.status, 60) || 'unknown',
        address,
      };
    })
    .filter((item): item is LocalProgram => item !== null);

  if (identity.length === 0) return rows.slice(0, 100);
  const local = rows.filter((item) => {
    const haystack = `${item.id} ${item.name} ${item.address}`.toLowerCase();
    return identity.some((needle) => haystack.includes(needle));
  });
  return (local.length > 0 ? local : rows).slice(0, 100);
}

/**
 * 程序列表响应形状闸门：只有「真数组或明确的数据数组」才算读成功。
 * 非数组 / ok:false / 无法识别的嵌套形状一律视为读取失败，绝不降级成
 * 固定占位设备（那是 P0 假数据的根因）。
 */
function assertProgramListPayload(raw: unknown): void {
  if (Array.isArray(raw)) return;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (rec.ok === false) {
      throw new Error(boundText(rec.error, 240) || '中台返回失败');
    }
    const data = rec.data !== undefined ? rec.data : rec;
    if (Array.isArray(data)) return;
    if (data && typeof data === 'object') {
      const obj = data as Record<string, unknown>;
      if (['items', 'list', 'executors'].some((key) => Array.isArray(obj[key]))) return;
    }
  }
  throw new Error('响应不是程序列表');
}

// ---------------------------------------------------------------------------
// 服务
// ---------------------------------------------------------------------------

export interface ConnectionService {
  getStatus(): Promise<ConnectionStatus>;
  probe(): Promise<ConnectionStatus>;
  listPrograms(): Promise<LocalProgram[]>;
}

export function createConnectionService(deps: ConnectionDeps = {}): ConnectionService {
  const readConfig = deps.readConfig ?? defaultReadConfig;
  const fetchImpl = deps.fetchImpl ?? defaultProbeFetch;
  const timeoutMs = Number.isFinite(deps.timeoutMs) && (deps.timeoutMs ?? 0) > 0
    ? Number(deps.timeoutMs)
    : 5_000;
  const now = deps.now ?? (() => new Date().toISOString());
  const listPlatformPrograms = deps.listPlatformPrograms ?? defaultListPlatformPrograms;
  let cached: ConnectionStatus | null = null;

  const statusOf = (input: Record<string, unknown>): ConnectionStatus => normalizeConnectionStatus({
    checkedAt: now(),
    ...input,
  });

  return {
    async getStatus(): Promise<ConnectionStatus> {
      if (cached) return { ...cached };
      let config: ConnectionConfig;
      try {
        config = readConfig();
      } catch {
        return statusOf({ state: 'unconfigured', reason: 'unconfigured', message: '中台配置读取失败' });
      }
      if (!boundText(config.adminApiUrl, 2_000)) {
        return statusOf({ state: 'unconfigured', reason: 'unconfigured', message: '尚未配置中台地址' });
      }
      return statusOf({
        state: 'connecting',
        reason: 'not_probed',
        message: '配置已保存，等待首次探活',
        baseUrlMasked: maskBaseUrl(config.adminApiUrl),
      });
    },

    async probe(): Promise<ConnectionStatus> {
      let config: ConnectionConfig;
      try {
        config = readConfig();
      } catch {
        cached = statusOf({ state: 'unconfigured', reason: 'unconfigured', message: '中台配置读取失败' });
        return { ...cached };
      }
      const baseUrl = boundText(config.adminApiUrl, 2_000);
      const baseUrlMasked = maskBaseUrl(baseUrl);
      if (!baseUrl) {
        cached = statusOf({ state: 'unconfigured', reason: 'unconfigured', message: '尚未配置中台地址', baseUrlMasked });
        return { ...cached };
      }

      cached = statusOf({ state: 'connecting', reason: 'not_probed', message: '正在探活中台…', baseUrlMasked });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const token = boundText(config.executorToken, 8_192);
        const res = await fetchImpl(buildHealthUrl(baseUrl), {
          method: 'GET',
          headers: {
            accept: 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          signal: controller.signal,
        });
        const status = typeof res.status === 'number' ? res.status : 0;
        if (status === 401) {
          cached = statusOf({
            state: 'auth_invalid',
            reason: 'unauthorized',
            message: '中台鉴权失败（401），请检查执行器令牌或登录态',
            baseUrlMasked,
          });
          return { ...cached };
        }
        if (!res.ok || status < 200 || status >= 300) {
          cached = statusOf({
            state: 'unreachable',
            reason: 'network',
            message: `中台探活失败（HTTP ${status || '无响应'}）`,
            baseUrlMasked,
          });
          return { ...cached };
        }

        const raw = await res.text();
        const version = responseVersion(res, raw);
        const expected = boundText(config.platformExpectedVersion, 64);
        if (expected && version && versionMajor(expected) !== versionMajor(version)) {
          cached = statusOf({
            state: 'unreachable',
            reason: 'version',
            message: `中台版本不兼容：期望 ${expected}，实际 ${version}`,
            baseUrlMasked,
            version,
          });
          return { ...cached };
        }
        cached = statusOf({
          state: 'connected',
          reason: 'ok',
          message: '中台连接正常',
          baseUrlMasked,
          version,
        });
        return { ...cached };
      } catch (err) {
        const detail = redactConnectionText(err instanceof Error ? err.message : String(err));
        cached = statusOf({
          state: 'unreachable',
          reason: isTimeout(err) ? 'timeout' : 'network',
          message: isTimeout(err)
            ? `连接中台超时（${timeoutMs}ms）`
            : `网络不可达：${detail || '请求失败'}`,
          baseUrlMasked,
        });
        return { ...cached };
      } finally {
        clearTimeout(timer);
      }
    },

    async listPrograms(): Promise<LocalProgram[]> {
      let config: ConnectionConfig;
      try {
        config = readConfig();
      } catch {
        config = {};
      }
      try {
        const raw = await listPlatformPrograms();
        assertProgramListPayload(raw);
        return normalizeLocalPrograms(raw, config);
      } catch (err) {
        const detail = redactConnectionText(err instanceof Error ? err.message : String(err));
        throw new Error(`中台程序列表读取失败：${detail || '请求失败'}`);
      }
    },
  };
}

let defaultService: ConnectionService | null = null;
export function connectionService(): ConnectionService {
  if (!defaultService) defaultService = createConnectionService();
  return defaultService;
}

/** relay UI 标注用：仅表达「经中台转发」，不暴露任何凭据。 */
export const RELAY_FORWARD_HINT = '经中台转发';
