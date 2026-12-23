/**
 * 文件树 Git 状态纯函数（无 React / DOM / Electron 依赖）。
 *
 * 数据来自只读 getWorkspaceGitStatus().entries（WorkspaceGitFileEntry）：
 * 同一路径可能同时有 staged 与 unstaged 两条 entry（git status --porcelain=v1 的
 * x/y 两列）。本模块只做展示层归一：单条状态 → 六个展示字母、同路径合并、
 * 目录聚合与可读 title；不新增 IPC，不执行任何 git 写操作。
 */
import { ftForLocale, type FileTreeTextKey } from './file-tree-texts';

export type GitStatusCode = 'M' | 'A' | 'D' | 'R' | 'U' | '?';

/** 六类展示字母（只读展示，不改变 git 协议）。 */
export const GIT_STATUS_CODES: readonly GitStatusCode[] = ['M', 'A', 'D', 'R', 'U', '?'];

/**
 * 同路径多条 entry 与目录聚合的显示优先级（左高右低）：
 * 冲突 U > 删除 D > 重命名 R > 新增 A > 修改 M > 未跟踪 ?。
 */
export const GIT_STATUS_PRIORITY: readonly GitStatusCode[] = ['U', 'D', 'R', 'A', 'M', '?'];

/** WorkspaceGitFileEntry 的结构子集；字段故意放宽为 unknown，坏值不抛。 */
export interface GitStatusEntryLike {
  path?: unknown;
  status?: unknown;
  staged?: unknown;
}

function statusRank(code: GitStatusCode): number {
  return GIT_STATUS_PRIORITY.indexOf(code);
}

export function isGitStatusCode(value: unknown): value is GitStatusCode {
  return typeof value === 'string' && (GIT_STATUS_CODES as readonly string[]).includes(value);
}

/** 单字符 porcelain 码 → 六类展示字母。C/T 归入最近的语义类，其余未知码返回 null。 */
function normalizeStatusCodeToken(token: string): GitStatusCode | null {
  switch (token) {
    case 'M': return 'M';
    case 'A':
    case 'C': return 'A';
    case 'D': return 'D';
    case 'R': return 'R';
    case 'U': return 'U';
    case '?': return '?';
    case 'T': return 'M';
    default: return null;
  }
}

/** 任意值 → 状态字母（容忍小写、首尾空白、两列 porcelain 如 " M" / "??"）。坏值返回 null。 */
export function gitStatusCodeOf(entry: unknown): GitStatusCode | null {
  try {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const raw = (entry as { status?: unknown }).status;
    if (typeof raw !== 'string') return null;
    const value = raw.trim().toUpperCase();
    if (!value) return null;
    if (value.length === 1) return normalizeStatusCodeToken(value);
    let best: GitStatusCode | null = null;
    for (const token of value) {
      if (token === ' ' || token === '\t') continue;
      const code = normalizeStatusCodeToken(token);
      if (code === null) continue;
      if (best === null || statusRank(code) < statusRank(best)) best = code;
    }
    return best;
  } catch {
    return null;
  }
}

/**
 * 把 getWorkspaceGitStatus().entries 压成 path → 最高优先级状态字母。
 * 同路径的 staged/unstaged 两条 entry 都会参与，取 GIT_STATUS_PRIORITY 较高者。
 * 非数组、缺 path、未知 status 一律跳过；输入坏值不抛。
 */
export function gitStatusByPathOf(entries: unknown): Map<string, GitStatusCode> {
  const byPath = new Map<string, GitStatusCode>();
  if (!Array.isArray(entries)) return byPath;
  for (const entry of entries) {
    try {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rawPath = (entry as { path?: unknown }).path;
      if (typeof rawPath !== 'string') continue;
      const path = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').trim();
      if (!path) continue;
      const code = gitStatusCodeOf(entry);
      if (code === null) continue;
      const previous = byPath.get(path);
      if (previous === undefined || statusRank(code) < statusRank(previous)) byPath.set(path, code);
    } catch {
      continue;
    }
  }
  return byPath;
}

function asStatusCode(value: unknown): GitStatusCode | null {
  if (typeof value === 'string') return gitStatusCodeOf({ status: value });
  return gitStatusCodeOf(value);
}

/** 目录聚合：忽略空值/坏值，按 GIT_STATUS_PRIORITY 取最高项；没有有效叶子返回 null。 */
export function aggregateDirStatus(children: unknown): GitStatusCode | null {
  try {
    if (!Array.isArray(children)) return null;
    let best: GitStatusCode | null = null;
    for (const child of children) {
      const code = asStatusCode(child);
      if (code === null) continue;
      if (best === null || statusRank(code) < statusRank(best)) best = code;
    }
    return best;
  } catch {
    return null;
  }
}

const STATUS_TITLE_KEYS: Record<GitStatusCode, FileTreeTextKey> = {
  M: 'fileTree.status.M',
  A: 'fileTree.status.A',
  D: 'fileTree.status.D',
  R: 'fileTree.status.R',
  U: 'fileTree.status.U',
  '?': 'fileTree.status.?',
};

/**
 * 状态字母的可读 title（zh/en）。可选 staged：true/false 追加「已暂存 / 未暂存」；
 * 未知 code（含坏值）返回空串，不抛。
 */
export function statusTitleOf(
  code: unknown,
  locale?: string | null,
  staged?: unknown,
): string {
  if (!isGitStatusCode(code)) return '';
  const lang = locale === 'en' ? 'en' : 'zh';
  let title = ftForLocale(lang, STATUS_TITLE_KEYS[code]);
  if (code !== '?' && staged === true) title += ftForLocale(lang, 'fileTree.status.staged');
  else if (code !== '?' && staged === false) title += ftForLocale(lang, 'fileTree.status.unstaged');
  return title;
}
