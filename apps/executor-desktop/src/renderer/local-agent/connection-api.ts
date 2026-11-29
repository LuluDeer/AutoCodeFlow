/**
 * 中台连接渲染层桥封装：不修改 electron-api.d.ts，使用局部类型断言访问新通道。
 * 旧版 preload 缺方法时 hasConnectionBridge() 为 false，调用点原位报错不炸树。
 */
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

export interface ConnectionApi {
  getConnectionStatus(): Promise<ConnectionStatus>;
  probeConnection(): Promise<ConnectionStatus>;
  listLocalPrograms(): Promise<LocalProgram[]>;
}

type Envelope<T> = { ok?: boolean; data?: T; error?: string };

type ConnectionBridge = ConnectionApi;

function bridge(): Partial<ConnectionBridge> | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { electronAPI?: Partial<ConnectionBridge> }).electronAPI ?? null;
}

export function hasConnectionBridge(): boolean {
  const api = bridge();
  return !!api
    && typeof api.getConnectionStatus === 'function'
    && typeof api.probeConnection === 'function'
    && typeof api.listLocalPrograms === 'function';
}

export function connectionApi(): ConnectionApi {
  const api = bridge();
  if (!api || !hasConnectionBridge()) {
    throw new Error('中台连接桥不可用：请更新执行器桌面端');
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

export async function getConnectionStatus(api?: ConnectionApi): Promise<ConnectionStatus> {
  const target = api ?? connectionApi();
  return call<ConnectionStatus>(() => target.getConnectionStatus(), '连接状态读取失败');
}

export async function probeConnection(api?: ConnectionApi): Promise<ConnectionStatus> {
  const target = api ?? connectionApi();
  return call<ConnectionStatus>(() => target.probeConnection(), '中台探活失败');
}

export async function listLocalPrograms(api?: ConnectionApi): Promise<LocalProgram[]> {
  const target = api ?? connectionApi();
  const raw = await call<unknown>(() => target.listLocalPrograms(), '本机程序列表读取失败');
  return Array.isArray(raw) ? raw as LocalProgram[] : [];
}
