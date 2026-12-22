import type { BridgeEnvelope } from './types';

export type BridgeMethod =
  | 'listSettingsTargets'
  | 'listMcpServers' | 'saveMcpServer' | 'deleteMcpServer'
  | 'listPlugins' | 'setPluginEnabled'
  | 'listSkills' | 'saveSkill' | 'deleteSkill'
  | 'listCommands' | 'saveCommand' | 'deleteCommand'
  | 'listHooks' | 'saveHook' | 'deleteHook'
  | 'listHookTrust' | 'setHookTrust'
  | 'getStorageUsage' | 'clearStorageCache';

type AsyncFn = (...args: unknown[]) => Promise<unknown>;
type BridgeLike = Record<string, unknown>;

export const NEWER_CLIENT = 'NEWER_CLIENT';

function currentBridge(): BridgeLike | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { electronAPI?: BridgeLike }).electronAPI;
  return api ?? null;
}

export function bridgeFunction(name: BridgeMethod, api?: BridgeLike | null): AsyncFn | null {
  const target = api === undefined ? currentBridge() : api;
  const value = target?.[name];
  return typeof value === 'function' ? (value as AsyncFn) : null;
}

export function isBridgeReady(names: readonly BridgeMethod[], api?: BridgeLike | null): boolean {
  return names.every((name) => bridgeFunction(name, api) !== null);
}

function boundedError(value: unknown): string {
  if (value instanceof Error) return value.message.slice(0, 240);
  return String(value ?? '').slice(0, 240);
}

/** preload 统一信封；非信封返回值按数据本身处理，兼容旧通道。 */
export function unwrapEnvelope<T>(raw: unknown): BridgeEnvelope<T> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: true, data: raw as T };
  }
  const record = raw as Record<string, unknown>;
  if (record.ok === false) return { ok: false, error: boundedError(record.error) || 'bridge_error' };
  if (record.ok === true) return { ok: true, data: record.data as T };
  return { ok: true, data: raw as T };
}

export async function callBridge<T>(
  name: BridgeMethod,
  args: readonly unknown[] = [],
  api?: BridgeLike | null,
): Promise<BridgeEnvelope<T>> {
  const fn = bridgeFunction(name, api);
  if (!fn) return { ok: false, error: NEWER_CLIENT };
  try {
    return unwrapEnvelope<T>(await fn(...args));
  } catch (err) {
    return { ok: false, error: boundedError(err) || 'bridge_error' };
  }
}
