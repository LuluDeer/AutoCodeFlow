/**
 * S1 侧栏可选桥接面（bridge agent 在别处实现，renderer 只做 typeof 守卫）。
 *
 * 任何方法缺失都返回 unsupported，不抛错、不伪造成功；调用方据此禁用按钮。
 * 本文件不能从 SessionRail / session-row / useWorkbenchAttention 静态 import——
 * 那些文件被 selftest 用固定依赖表加载，新增静态依赖会红；由 session-rail-parts
 * 动态装载后按需取用。
 */

export interface RailRpcResult {
  ok: boolean;
  unsupported?: boolean;
  canceled?: boolean;
  error?: string;
}

export interface RailDiagnosticsResult extends RailRpcResult {
  path?: string;
}

interface RailOptionalApi {
  markSessionRead?: (id: string) => Promise<unknown>;
  setSessionPinned?: (id: string, pinned: boolean) => Promise<unknown>;
  setSessionArchived?: (id: string, archived: boolean) => Promise<unknown>;
  setSessionGroup?: (id: string, groupId: string | null) => Promise<unknown>;
  reorderSession?: (id: string, beforeId: string | null) => Promise<unknown>;
  exportDiagnosticReport?: () => Promise<unknown>;
}

type MethodName = keyof RailOptionalApi;

function optionalApi(): RailOptionalApi {
  if (typeof window === 'undefined') return {};
  const api = (window as { electronAPI?: unknown }).electronAPI;
  return api && typeof api === 'object' ? api as RailOptionalApi : {};
}

export function hasRailMethod(name: MethodName): boolean {
  return typeof optionalApi()[name] === 'function';
}

function fail(message: string): RailRpcResult {
  return { ok: false, error: message };
}

function normalize(raw: unknown): RailRpcResult {
  if (raw == null) return { ok: true };
  if (typeof raw !== 'object') return { ok: true };
  const obj = raw as Record<string, unknown>;
  if (obj.ok === false) {
    if (obj.canceled === true) return { ok: false, canceled: true };
    const error = typeof obj.error === 'string' && obj.error.trim() !== ''
      ? obj.error.trim()
      : 'operation_rejected';
    return fail(error);
  }
  return { ok: true };
}

async function invoke(name: MethodName, args: unknown[]): Promise<RailRpcResult> {
  const fn = optionalApi()[name];
  if (typeof fn !== 'function') return { ok: false, unsupported: true };
  try {
    return normalize(await (fn as (...values: unknown[]) => Promise<unknown>)(...args));
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'operation_failed');
  }
}

export function markSessionReadRpc(id: string): Promise<RailRpcResult> {
  return invoke('markSessionRead', [id]);
}

export function setSessionPinnedRpc(id: string, pinned: boolean): Promise<RailRpcResult> {
  return invoke('setSessionPinned', [id, pinned]);
}

export function setSessionArchivedRpc(id: string, archived: boolean): Promise<RailRpcResult> {
  return invoke('setSessionArchived', [id, archived]);
}

export function setSessionGroupRpc(id: string, groupId: string | null): Promise<RailRpcResult> {
  return invoke('setSessionGroup', [id, groupId]);
}

export function reorderSessionRpc(id: string, beforeId: string | null): Promise<RailRpcResult> {
  return invoke('reorderSession', [id, beforeId]);
}

export async function exportDiagnosticsRpc(): Promise<RailDiagnosticsResult> {
  const fn = optionalApi().exportDiagnosticReport;
  if (typeof fn !== 'function') return { ok: false, unsupported: true };
  try {
    const raw = await fn();
    const base = normalize(raw);
    const path = raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>).path === 'string'
      ? (raw as Record<string, string>).path
      : undefined;
    return { ...base, ...(path ? { path } : {}) };
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'operation_failed');
  }
}
