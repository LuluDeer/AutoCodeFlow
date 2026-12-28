/**
 * Wave 42 DESK-2 — 影子 git 检查点 IPC 注册（由 lead 在 registerLocalAgentIpcHandlers 里一行接入）。
 *
 * 三条字面量受保护通道：
 *   localAgent:listCheckpoints     { sessionId }
 *   localAgent:diffCheckpoint      { sessionId, ref }
 *   localAgent:restoreCheckpoint   { sessionId, ref, force? }
 *
 * 安全纪律：
 *  - 只接受 sessionId + ref（+ force 布尔）；renderer 不传 workspaceRoot，主进程按
 *    sessionId 走可信 root 闸（deps.resolveWorkspaceRoot）并二次校验与 session 记录一致。
 *  - ref 只接受 7-64 位十六进制 sha（不接受任意 ref 名/选项样式字符串）。
 *  - 返回统一信封 { ok:true, data } | { ok:false, error }；错误只回稳定短码，
 *    绝不携带绝对路径 / stderr。
 *  - 冲突（restore 返回 { ok:false, conflicts }）属于业务结果，用 ok:true 信封包住 data 下发，
 *    避免被通用错误路径吞掉冲突清单。
 */
import * as path from 'node:path';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { localAgentService } from './service';
import {
  diffCheckpoint,
  listCheckpoints,
  restoreCheckpoint,
  type CheckpointDiffResult,
  type CheckpointListItem,
  type RestoreCheckpointResult,
} from './git-checkpoint';

type LocalAgentResponse<T> = { ok: true; data: T } | { ok: false; error: string };

export interface GitCheckpointSession {
  id?: string;
  workspaceRoot?: string;
}

export interface GitCheckpointIpcDeps {
  /**
   * 生产固定为 (sessionId) => resolveIpcWorkspaceRoot({ sessionId }, deps)：
   * 只接受可信 root（会话记录 + 可信白名单 + 非系统目录）。
   */
  resolveWorkspaceRoot: (sessionId: string) => Promise<string> | string;
  /** 缺省走 localAgentService.getSession。 */
  getSession?: (id: string) => Promise<GitCheckpointSession | null>;
  /** 测试注入点：缺省用 git-checkpoint.ts 的真实现。 */
  listCheckpoints?: typeof listCheckpoints;
  diffCheckpoint?: typeof diffCheckpoint;
  restoreCheckpoint?: typeof restoreCheckpoint;
  log?: (message: string) => void;
}

const MAX_SESSION_ID_LENGTH = 256;
const REF_RE = /^[0-9a-fA-F]{7,64}$/;
const SAFE_ERROR_CODES = new Set([
  'invalid_input',
  'checkpoint_not_found',
  'git_unavailable',
  'git_error',
  'checkpoint_failed',
  'diff_failed',
  'restore_failed',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanSessionId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_SESSION_ID_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function cleanRef(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!REF_RE.test(trimmed)) return null;
  return trimmed;
}

function errorEnvelope(error: string): LocalAgentResponse<never> {
  return { ok: false, error: SAFE_ERROR_CODES.has(error) ? error : 'invalid_input' };
}

function mapReason(reason: string | undefined, fallback: string): string {
  switch (reason) {
    case 'checkpoint_not_found': return 'checkpoint_not_found';
    case 'git_unavailable': return 'git_unavailable';
    case 'invalid_ref':
    case 'invalid_session':
    case 'invalid_workspace':
    case 'internal_error': return 'invalid_input';
    case 'git_error': return fallback;
    case 'restore_failed': return 'restore_failed';
    default: return fallback;
  }
}

function sameResolvedRoot(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

async function resolveVerifiedRoot(
  sessionId: string,
  deps: GitCheckpointIpcDeps,
  getSession: (id: string) => Promise<GitCheckpointSession | null>,
): Promise<{ ok: true; root: string } | { ok: false; error: string }> {
  let session: GitCheckpointSession | null;
  try {
    session = await getSession(sessionId);
  } catch {
    return { ok: false, error: 'invalid_input' };
  }
  const sessionRoot = session && typeof session.workspaceRoot === 'string' ? session.workspaceRoot.trim() : '';
  if (!session || !sessionRoot) return { ok: false, error: 'invalid_input' };
  let resolved: unknown;
  try {
    resolved = await deps.resolveWorkspaceRoot(sessionId);
  } catch {
    return { ok: false, error: 'invalid_input' };
  }
  if (typeof resolved !== 'string' || !resolved.trim()) return { ok: false, error: 'invalid_input' };
  if (!sameResolvedRoot(sessionRoot, resolved)) return { ok: false, error: 'invalid_input' };
  return { ok: true, root: path.resolve(resolved.trim()) };
}

export function registerGitCheckpointIpc(ipcMain: GuardedIpcMain, deps: GitCheckpointIpcDeps): void {
  const getSession = deps.getSession ?? ((id: string) => localAgentService.getSession(id));
  const runList = deps.listCheckpoints ?? listCheckpoints;
  const runDiff = deps.diffCheckpoint ?? diffCheckpoint;
  const runRestore = deps.restoreCheckpoint ?? restoreCheckpoint;

  ipcMain.handle('localAgent:listCheckpoints', async (_event, input: unknown): Promise<LocalAgentResponse<CheckpointListItem[]>> => {
    try {
      const value = isRecord(input) ? input : null;
      const sessionId = cleanSessionId(value?.sessionId);
      if (!value || !sessionId) return errorEnvelope('invalid_input');
      const verified = await resolveVerifiedRoot(sessionId, deps, getSession);
      if (!verified.ok) return errorEnvelope(verified.error);
      const items = await runList(sessionId);
      return { ok: true as const, data: items };
    } catch {
      deps.log?.('localAgent:listCheckpoints failed');
      return errorEnvelope('checkpoint_failed');
    }
  });

  ipcMain.handle('localAgent:diffCheckpoint', async (_event, input: unknown): Promise<LocalAgentResponse<CheckpointDiffResult>> => {
    try {
      const value = isRecord(input) ? input : null;
      const sessionId = cleanSessionId(value?.sessionId);
      const ref = cleanRef(value?.ref);
      if (!value || !sessionId || !ref) return errorEnvelope('invalid_input');
      const verified = await resolveVerifiedRoot(sessionId, deps, getSession);
      if (!verified.ok) return errorEnvelope(verified.error);
      const result = await runDiff(verified.root, sessionId, ref);
      if (result.error) return errorEnvelope(mapReason(result.error, 'diff_failed'));
      const data: CheckpointDiffResult = result.truncated
        ? { files: result.files, truncated: true } // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
        : { files: result.files };
      return { ok: true as const, data };
    } catch {
      deps.log?.('localAgent:diffCheckpoint failed');
      return errorEnvelope('diff_failed');
    }
  });

  ipcMain.handle('localAgent:restoreCheckpoint', async (_event, input: unknown): Promise<LocalAgentResponse<RestoreCheckpointResult>> => {
    try {
      const value = isRecord(input) ? input : null;
      const sessionId = cleanSessionId(value?.sessionId);
      const ref = cleanRef(value?.ref);
      if (!value || !sessionId || !ref) return errorEnvelope('invalid_input');
      if (value.force !== undefined && typeof value.force !== 'boolean') return errorEnvelope('invalid_input');
      const force = value.force === true;
      const verified = await resolveVerifiedRoot(sessionId, deps, getSession);
      if (!verified.ok) return errorEnvelope(verified.error);
      const result = await runRestore(verified.root, sessionId, ref, { force });
      if (result.ok) return { ok: true as const, data: result };
      if (result.conflicts.length > 0) {
        // 冲突是业务结果：ok 信封 + data.ok=false + conflicts[] 完整下发。
        return { ok: true as const, data: { ok: false, conflicts: result.conflicts } };
      }
      return errorEnvelope(mapReason(result.reason, 'restore_failed'));
    } catch {
      deps.log?.('localAgent:restoreCheckpoint failed');
      return errorEnvelope('restore_failed');
    }
  });
}

/** 供 lead 接线参考的通道字面量（测试/文档锚点）。 */
export const GIT_CHECKPOINT_IPC_CHANNELS = [
  'localAgent:listCheckpoints',
  'localAgent:diffCheckpoint',
  'localAgent:restoreCheckpoint',
] as const;