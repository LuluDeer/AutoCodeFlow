/**
 * P2-B：IPC workspaceRoot 信任策略（纯 Node，无 Electron 依赖，selftest 可直跑）。
 *
 * 背景（2026-12-07 主进程安全审计）：`localAgent:readWorkspaceFile` /
 * `localAgent:listWorkspaceFiles` 在无 sessionId 时直接接受 renderer 传入的
 * 任意绝对路径，而 workspace.ts 的 containment 只相对于这个调用方自选 root，
 * 于是 `{workspaceRoot: "/", path: "etc/passwd"}` 可读任意 ≤64KB 文件。
 *
 * 两道闸：
 *  1. **主闸：可信 root 白名单**。只接受主进程已经持久化的用户选择：
 *     - ConfigStore.recentWorkspaces（`pickWorkspace` 成功后落盘）；
 *     - 已有会话记录里的 workspaceRoot（正常产品路径同样由 pickWorkspace 选择）。
 *     renderer 现传的路径只能「命中」白名单，不能自己成为信任依据。
 *  2. **兜底：系统目录黑名单**。即使脏历史/人为写入让 `/`、`/etc` 等进入了
 *     白名单，也绝不当工作区根。白名单是主闸，黑名单只是防御纵深。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * 系统目录根（统一 `\` → `/`、posix normalize、小写后逐字比较）。
 * 只拒「根本身」，其子目录（如 `/etc/project`）不在此表，由白名单决定。
 */
const SYSTEM_ROOT_DENYLIST = new Set<string>([
  '/',
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib64',
  '/System',
  '/Library',
  '/private',
  '/private/etc',
  '/private/System',
  '/private/Library',
  '/var',
  '/private/var',
  '/boot',
  '/dev',
  '/proc',
  '/sys',
  // Windows 系统目录（盘符大小写不敏感；任意盘符根由下方正则另行兜底）。
  'c:/',
  'c:/windows',
  'c:/windows/system32',
  'c:/program files',
  'c:/program files (x86)',
  'c:/programdata',
  'c:/users',
].map((rootPath) => rootPath.toLowerCase()));

/** 是否系统目录根（防御纵深；白名单才是主闸）。 */
export function isSystemRootPath(raw: unknown): boolean {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const normalized = path.posix.normalize(raw.trim().replace(/\\/g, '/')).toLowerCase();
  // 任意盘符根（C:/、D:\）都是整盘可读入口，直接拒绝（须在去尾斜杠前判断）。
  if (/^[a-z]:\/?$/.test(normalized)) return true;
  // path.posix.normalize 会保留尾斜杠（'/etc/' → '/etc/'），比较前去掉。
  const trimmed = normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
  return SYSTEM_ROOT_DENYLIST.has(trimmed);
}

/** 规范化用于比较的绝对路径：能 realpath 就用真实路径，失败则退回 resolve。 */
function canonicalWorkspacePath(raw: string): string {
  const resolved = path.resolve(raw.trim());
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function workspacePathKey(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const canonical = canonicalWorkspacePath(raw);
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

/** root 是否命中可信白名单（路径规范化 + 平台大小写归一后全等，不做前缀匹配）。 */
export function isTrustedWorkspaceRoot(
  raw: unknown,
  trustedRoots: ReadonlyArray<unknown>,
): boolean {
  const key = workspacePathKey(raw);
  if (!key) return false;
  return (Array.isArray(trustedRoots) ? trustedRoots : []).some((root) => (
    workspacePathKey(root) === key
  ));
}

/**
 * 无 sessionId 时的 root 解析：白名单优先 + 系统目录兜底。
 * 返回规范化绝对路径；任何不在白名单的路径一律拒绝（fail-closed）。
 */
export function resolveNoSessionWorkspaceRoot(
  rawRoot: unknown,
  trustedRoots: ReadonlyArray<unknown>,
): string {
  if (typeof rawRoot !== 'string' || !rawRoot.trim()) throw new Error('invalid workspaceRoot');
  const resolved = path.resolve(rawRoot.trim());
  // 同时看「字面规范化」与「realpath 真身」：root 本身是符号链接时，指向系统
  // 目录的链接也必须拒绝（否则 containment 会以真实系统目录为 base 放行）。
  if (isSystemRootPath(resolved) || isSystemRootPath(canonicalWorkspacePath(resolved))) {
    throw new Error('workspaceRoot is a protected system directory');
  }
  if (!isTrustedWorkspaceRoot(resolved, trustedRoots)) {
    throw new Error('workspaceRoot is not in the trusted list');
  }
  return resolved;
}

export interface TrustedWorkspaceRootSources {
  /** ConfigStore.getRecentWorkspaces：pickWorkspace 成功后的持久化列表。 */
  getRecentWorkspaces: () => string[];
  /** 会话存储：已有会话记录里的 workspaceRoot（含软删，恢复后仍可信）。 */
  listSessions: (options?: { includeDeleted?: boolean }) => Promise<ReadonlyArray<{ workspaceRoot?: unknown }>>;
}

/**
 * 汇总现有持久化里的可信 root。单个来源失败不阻断另一个；两者都失败时返回空表，
 * 上层据此 fail-closed（绝不因为配置坏了就退回「接受任意路径」）。
 */
export async function collectTrustedWorkspaceRoots(
  sources: TrustedWorkspaceRootSources,
): Promise<string[]> {
  const roots: string[] = [];
  try {
    const recent = sources.getRecentWorkspaces();
    if (Array.isArray(recent)) {
      for (const root of recent) {
        if (typeof root === 'string' && root.trim()) roots.push(root);
      }
    }
  } catch {
    // 配置读取失败：会话记录仍可提供可信来源。
  }
  try {
    const sessions = await sources.listSessions({ includeDeleted: true });
    if (Array.isArray(sessions)) {
      for (const session of sessions) {
        if (typeof session?.workspaceRoot === 'string' && session.workspaceRoot.trim()) {
          roots.push(session.workspaceRoot);
        }
      }
    }
  } catch {
    // 会话列表读取失败：recentWorkspaces 仍可提供可信来源；都失败即空表 fail-closed。
  }
  return roots;
}
