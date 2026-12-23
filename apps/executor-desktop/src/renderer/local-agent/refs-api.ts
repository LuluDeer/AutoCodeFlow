/**
 * R31：Git worktree 与「外部打开工作区文件」的 renderer API 包装。
 * 从 api.ts 拆出以避免该文件越过 size-cap；对外仍由 api.ts 重导出。
 *
 * 与 api.ts 同一契约：桥缺失 / 形状错 / IPC 失败都归一成可读结果，不把
 * 绝对路径交给 renderer（信任根与 containment 全在主进程）。
 */
import { ipcErrorMessage } from '../ipc-error';
import type {
  GitWorktreeInput,
  GitWorktreeResult,
  LocalAgentBridge,
} from './types';
import { bridgeHasMethod, normalizeEnvelope, readEnvelopeData } from './view-model';

export type {
  GitWorktreeAction,
  GitWorktreeEntry,
  GitWorktreeInput,
  GitWorktreeListData,
  GitWorktreeResult,
  GitWorktreeWriteData,
} from './types';

function bridge(): Partial<LocalAgentBridge> | null {
  const g = globalThis as unknown as { electronAPI?: Partial<LocalAgentBridge> };
  return g.electronAPI ?? null;
}

function nonempty(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') throw new Error(`${label}不能为空`);
  return text;
}

/** 调用一次 localAgent:gitWorktree 并归一返回值（与 api.ts invoke 同口径）。 */
async function invokeGitWorktree<T>(payload: unknown, fallback: string): Promise<T> {
  const api = bridge();
  if (!bridgeHasMethod(api, 'gitWorktree')) {
    throw new Error('本地工作台接口不可用：electronAPI.gitWorktree 缺失');
  }
  const fn = api?.gitWorktree as unknown as (value: unknown) => Promise<unknown>;
  let raw: unknown;
  try {
    raw = await fn.call(api, payload);
  } catch (err) {
    throw new Error(ipcErrorMessage(err) || fallback);
  }
  normalizeEnvelope<T>(raw, fallback);
  return readEnvelopeData<T>(raw, fallback);
}

/** R31 Git worktree（list / create / remove）；形状闸失败不发 IPC，成功返回 data。 */
export async function gitWorktree(input: GitWorktreeInput): Promise<GitWorktreeResult> {
  const raw: Record<string, unknown> = input !== null && typeof input === 'object' && !Array.isArray(input)
    ? input as unknown as Record<string, unknown>
    : {};
  if ('workspaceRoot' in raw || 'root' in raw) throw new Error('不接受自报工作目录');
  const sessionId = nonempty(raw.sessionId, '会话 ID');
  const action = raw.action;
  if (action !== 'list' && action !== 'create' && action !== 'remove') throw new Error('不支持的 Git worktree 操作');
  const payload: GitWorktreeInput = { sessionId, action };
  if (action === 'list') {
    const extra = Object.keys(raw).find((key) => key !== 'sessionId' && key !== 'action');
    if (extra) throw new Error(`list 不接受 ${extra} 字段`);
  } else if (action === 'create') {
    const extra = Object.keys(raw).find((key) => (
      key !== 'sessionId' && key !== 'action' && key !== 'name' && key !== 'branch'
    ));
    if (extra) throw new Error(`create 不接受 ${extra} 字段`);
    payload.name = nonempty(raw.name, 'worktree 名称');
    payload.branch = nonempty(raw.branch, '分支名');
  } else {
    const extra = Object.keys(raw).find((key) => (
      key !== 'sessionId' && key !== 'action' && key !== 'name' && key !== 'path'
    ));
    if (extra) throw new Error(`remove 不接受 ${extra} 字段`);
    if (raw.name === undefined && raw.path === undefined) throw new Error('remove 需要提供 name 或 path');
    if (raw.name !== undefined) payload.name = nonempty(raw.name, 'worktree 名称');
    if (raw.path !== undefined) payload.path = nonempty(raw.path, 'worktree 路径');
  }
  const data = await invokeGitWorktree<GitWorktreeResult>(payload, 'Git worktree 操作失败');
  if (!data || typeof data !== 'object' || data.action !== action || typeof data.summary !== 'string') {
    throw new Error('Git worktree 返回格式错误');
  }
  if (data.action === 'list') {
    if (!Array.isArray(data.worktrees)) throw new Error('Git worktree 返回格式错误');
  } else if (
    typeof data.name !== 'string'
    || typeof data.path !== 'string'
    || typeof data.auditStepId !== 'string'
    || typeof data.auditOk !== 'boolean'
  ) {
    throw new Error('Git worktree 返回格式错误');
  }
  return data;
}

/** R31：外部打开桥是否可用。 */
export function hasOpenWorkspaceFileExternalBridge(): boolean {
  return typeof bridge()?.openWorkspaceFileExternal === 'function';
}

/**
 * R31：用系统默认应用打开工作区普通文件。renderer 只传 sessionId + 相对路径；
 * 权威 workspaceRoot、containment 与可执行后缀闸都在主进程，失败回稳定错误码。
 */
export async function openWorkspaceFileExternal(input: {
  sessionId: string;
  relPath: string;
}): Promise<{ ok: boolean; error?: string }> {
  const api = bridge();
  const fn = api?.openWorkspaceFileExternal;
  if (typeof fn !== 'function') return { ok: false, error: 'open_external_bridge_unavailable' };
  const payload = {
    sessionId: nonempty(input?.sessionId, '会话 ID'),
    relPath: nonempty(input?.relPath, '文件路径').slice(0, 4096),
  };
  let raw: unknown;
  try {
    raw = await fn.call(api, payload);
  } catch (err) {
    return { ok: false, error: ipcErrorMessage(err) || 'open_external_failed' };
  }
  try {
    const data = readEnvelopeData<Record<string, unknown>>(raw, '打开文件失败');
    if (data?.opened === false) {
      return { ok: false, error: typeof data.error === 'string' ? data.error.slice(0, 120) : 'open_external_failed' };
    }
    return { ok: data?.opened === true };
  } catch (err) {
    return { ok: false, error: ipcErrorMessage(err) || 'open_external_failed' };
  }
}
