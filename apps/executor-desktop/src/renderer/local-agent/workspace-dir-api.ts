/**
 * R29 目录懒加载的 renderer API 薄封装。
 *
 * 独立成模块：api.ts 已接近 size-cap 900 行，新通道的归一化/请求放这里，
 * 由 api.ts 原样 re-export（调用方仍 `import * as api from '../api'`）。
 * 缺桥时 hasWorkspaceDirBridge=false，hook 退回既有 listWorkspaceFiles 全量。
 */
import { ipcErrorMessage } from '../ipc-error';
import type { WorkspaceDirEntry, WorkspaceDirListInput, WorkspaceDirListing } from './types';

const WORKSPACE_DIR_MAX = 200;
const WORKSPACE_DIR_IGNORED = new Set(['node_modules', '.git', 'dist', 'build']);

interface WorkspaceDirBridgeLike {
  listWorkspaceDir?: (
    input: WorkspaceDirListInput,
  ) => Promise<{ ok?: boolean; error?: string; data?: unknown }>;
}

function dirBridge(): WorkspaceDirBridgeLike | null {
  const g = globalThis as unknown as { electronAPI?: WorkspaceDirBridgeLike };
  return g.electronAPI ?? null;
}

/** R29：目录懒加载能力是否可用；缺桥时调用方退回 listWorkspaceFiles 全量。 */
export function hasWorkspaceDirBridge(): boolean {
  return typeof dirBridge()?.listWorkspaceDir === 'function';
}

function requireWorkspaceDirPath(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string' || raw.length > 4096) throw new Error('目录路径格式错误');
  const value = raw.trim().replace(/\\/g, '/');
  if (value === '') return '';
  if (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) throw new Error('目录路径必须是相对路径');
  const parts = value.split('/').filter((part) => part.length > 0);
  if (parts.length === 0 || parts.some((part) => part === '.' || part === '..')) {
    throw new Error('目录路径不合法');
  }
  return parts.join('/');
}

/**
 * R29：目录懒加载结果归一化。只认 relDir 的直接子项（单段 name 与 path 最后一段
 * 一致），拒绝对路径 / `..` / 保留目录；showHidden=false 时丢弃任何 `.` 段；
 * 每层最多 max 条，truncated 由服务端标记或 total 推导。
 */
export function normalizeWorkspaceDirListing(
  raw: unknown,
  relDir: string,
  showHidden = false,
  max = WORKSPACE_DIR_MAX,
): WorkspaceDirListing {
  const prefix = relDir === '' ? '' : `${relDir}/`;
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as { entries?: unknown; total?: unknown; truncated?: unknown }
    : null;
  const list = Array.isArray(source?.entries) ? source.entries : [];
  const entries: WorkspaceDirEntry[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.path !== 'string' || typeof rec.name !== 'string') continue;
    const type = rec.type === 'dir' ? 'dir' : rec.type === 'file' ? 'file' : null;
    if (!type) continue;
    const path = rec.path.trim().replace(/\\/g, '/');
    if (!path || path.length > 512 || path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)) continue;
    const parts = path.split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || WORKSPACE_DIR_IGNORED.has(part))) continue;
    if (!showHidden && parts.some((part) => part.startsWith('.'))) continue;
    const name = rec.name;
    if (!name || name.length > 255 || name.includes('/') || name.includes('\\')) continue;
    if (name !== parts[parts.length - 1]) continue;
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    if (!rest || rest.includes('/') || seen.has(path)) continue;
    seen.add(path);
    const entry: WorkspaceDirEntry = { name, path, type };
    if (type === 'file' && typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size >= 0) {
      entry.size = Math.trunc(rec.size);
    }
    entries.push(entry);
    if (entries.length >= max) break;
  }
  const totalRaw = typeof source?.total === 'number' && Number.isFinite(source.total) && source.total >= 0
    ? Math.trunc(source.total)
    : entries.length;
  const total = Math.max(totalRaw, entries.length);
  return { entries, truncated: source?.truncated === true || total > entries.length, total };  // mutation-residue-ok: 截断派生比较 total 与已列数，方向未翻转，非变异体
}

/**
 * R29：按目录懒加载（只读）。relDir 空串 = 根目录；showHidden 只有严格 true 才进
 * payload（缺字段=旧桥=false 降级），归一化同步放行隐藏项。
 */
export async function listWorkspaceDir(input: WorkspaceDirListInput): Promise<WorkspaceDirListing> {
  const relDir = requireWorkspaceDirPath(input?.relDir);
  const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
  if (!sessionId) throw new Error('会话 ID不能为空');
  const payload: Record<string, string | boolean> = { sessionId, relDir };
  if (typeof input?.root === 'string' && input.root.trim() !== '') payload.root = input.root.trim();
  if (typeof input?.workspaceRoot === 'string' && input.workspaceRoot.trim() !== '') {
    payload.workspaceRoot = input.workspaceRoot.trim();
  }
  if (input?.showHidden === true) payload.showHidden = true;
  const bridge = dirBridge();
  if (typeof bridge?.listWorkspaceDir !== 'function') {
    throw new Error('本地工作台接口不可用：electronAPI.listWorkspaceDir 缺失');
  }
  let raw: unknown;
  try {
    raw = await bridge.listWorkspaceDir(payload as unknown as WorkspaceDirListInput);
  } catch (err) {
    throw new Error(ipcErrorMessage(err) || '工作区目录读取失败');
  }
  if (!raw || typeof raw !== 'object' || (raw as { ok?: unknown }).ok !== true) {
    const message = raw && typeof raw === 'object' && typeof (raw as { error?: unknown }).error === 'string'
      ? (raw as { error: string }).error.trim()
      : '';
    throw new Error(message || '工作区目录读取失败');
  }
  const data = (raw as { data?: unknown }).data;
  if (data === undefined) throw new Error('工作区目录读取失败');
  return normalizeWorkspaceDirListing(data, relDir, input?.showHidden === true);
}
