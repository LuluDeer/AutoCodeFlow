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
import * as os from 'node:os';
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
  /**
   * 已经过主进程信任闸的会话 root（createSession 校验通过后登记，跨重启持久化）。
   * **绝不**直接读任意 session.workspaceRoot：那会让 renderer 自报的脏 root 自证信任。
   */
  getTrustedSessionRoots?: () => Promise<ReadonlyArray<unknown>> | ReadonlyArray<unknown>;
}

/**
 * 汇总真实可信 root：只有用户 pick 落盘的最近工作区 + 主进程登记的已验证会话 root。
 * 单个来源失败不阻断另一个；两者都失败时返回空表，上层据此 fail-closed。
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
    // 配置读取失败：已登记会话 root 仍可提供可信来源。
  }
  try {
    const registered = await sources.getTrustedSessionRoots?.();
    if (Array.isArray(registered)) {
      for (const root of registered) {
        if (typeof root === 'string' && root.trim()) roots.push(root);
      }
    }
  } catch {
    // 登记簿读取失败：recentWorkspaces 仍可提供可信来源；都失败即空表 fail-closed。
  }
  return roots;
}

/**
 * 持久化信任登记簿：只记录 pick/createSession 已过闸的 root；读取失败按空表。
 * 主进程是唯一写入口；renderer 无法写入，也不能从这里自证信任。
 */
export interface WorkspaceTrustRegistry {
  read: () => string[];
  remember: (root: string) => void;
}

export function createFileWorkspaceTrustRegistry(
  filePath: string,
  onError?: (message: string) => void,
): WorkspaceTrustRegistry {
  const read = (): string[] => {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
      const roots = parsed && typeof parsed === 'object' && Array.isArray((parsed as { roots?: unknown }).roots)
        ? (parsed as { roots: unknown[] }).roots
        : [];
      return roots.filter((root): root is string => typeof root === 'string' && !!root.trim())
        .map((root) => path.resolve(root.trim()));
    } catch {
      return [];
    }
  };
  return {
    read,
    remember(root: string): void {
      if (!path.isAbsolute(root)) return;
      const next = Array.from(new Set([...read(), path.resolve(root)])).slice(-200);
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, `${JSON.stringify({ version: 1, roots: next }, null, 2)}\n`, 'utf8');
      } catch (err) {
        onError?.(`localAgent trusted root registry write failed: ${String(err).slice(0, 120)}`);
      }
    },
  };
}

/**
 * E2E 测试专用注入：仅当 Playwright 以隔离 userData + 强制向导启动，且 root 落在
 * os.tmpdir() 内。生产不设这两个变量；即便误设，也拿不到用户目录/系统目录。
 */
export function e2eTrustedWorkspaceRootFor(
  rawRoot: unknown,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (!env.ELECTRON_USER_DATA_DIR || env.ACF_FORCE_WIZARD !== '1') return [];
  if (typeof rawRoot !== 'string' || !path.isAbsolute(rawRoot.trim())) return [];
  const resolved = path.resolve(rawRoot.trim());
  const rel = path.relative(path.resolve(os.tmpdir()), resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return [];
  return [resolved];
}

export interface IpcTrustedRootCollection {
  getRecentWorkspaces: () => string[];
  getRegisteredRoots: () => Promise<ReadonlyArray<unknown>> | ReadonlyArray<unknown>;
  rawRoot?: unknown;
  allowE2e?: boolean;
}

/** IPC 侧可信 root 汇总：只有 pick/recent/已登记 root；E2E 注入仅 createSession。 */
export async function collectIpcTrustedWorkspaceRoots(
  options: IpcTrustedRootCollection,
): Promise<string[]> {
  const roots = await collectTrustedWorkspaceRoots({
    getRecentWorkspaces: options.getRecentWorkspaces,
    getTrustedSessionRoots: options.getRegisteredRoots,
  });
  return options.allowE2e
    ? [...roots, ...e2eTrustedWorkspaceRootFor(options.rawRoot)]
    : roots;
}

/**
 * 信任闸统一解析：绝对路径 + 无 `..` 穿越 + 非系统根 + 必须精确命中可信 root。
 * `label` 只用于错误文案定位，不回显路径（错误由 IPC 层统一脱敏）。
 */
function resolveTrustedRoot(
  rawRoot: unknown,
  trustedRoots: ReadonlyArray<unknown>,
  label: 'workspaceRoot' | 'session workspaceRoot',
): string {
  if (typeof rawRoot !== 'string' || !rawRoot.trim()) throw new Error(`invalid ${label}`);
  const raw = rawRoot.trim();
  if (raw.includes('\0')) throw new Error(`invalid ${label}`);
  if (!path.isAbsolute(raw)) throw new Error(`${label} must be absolute`);
  // `trusted/../secret` 必须拒绝；同一目录的 `root/sub/..` 也没有安全收益，一律拒绝穿越写法。
  if (raw.replace(/\\/g, '/').split('/').includes('..')) {
    throw new Error(`${label} path traversal is not allowed`);
  }
  const resolved = path.resolve(raw);
  if (isSystemRootPath(resolved) || isSystemRootPath(canonicalWorkspacePath(resolved))) {
    throw new Error(`${label} is a protected system directory`);
  }
  if (!isTrustedWorkspaceRoot(resolved, trustedRoots)) {
    throw new Error(`${label} is not in the trusted list`);
  }
  return resolved;
}

/** createSession 入口：renderer 自报 root 只能「命中」可信 root，不能自己成为信任依据。 */
export function resolveCreateSessionWorkspaceRoot(
  rawRoot: unknown,
  trustedRoots: ReadonlyArray<unknown>,
): string {
  return resolveTrustedRoot(rawRoot, trustedRoots, 'workspaceRoot');
}

/** 存量会话分支：session.workspaceRoot 也必须过同一信任闸，脏历史不被无条件信任。 */
export function resolveTrustedSessionWorkspaceRoot(
  rawRoot: unknown,
  trustedRoots: ReadonlyArray<unknown>,
): string {
  return resolveTrustedRoot(rawRoot, trustedRoots, 'session workspaceRoot');
}

export interface IpcWorkspaceRootResolutionDeps {
  getSession: (id: string) => Promise<{ workspaceRoot?: string } | null>;
  getRecentWorkspaces: () => string[];
  getTrustedSessionRoots?: () => Promise<ReadonlyArray<unknown>> | ReadonlyArray<unknown>;
}

function inputRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid input');
  return value as Record<string, unknown>;
}

/** IPC workspaceRoot 解析真源：会话记录也必须命中可信 root 列表。 */
export async function resolveIpcWorkspaceRootFromSources(
  value: unknown,
  deps: IpcWorkspaceRootResolutionDeps,
): Promise<string> {
  const input = typeof value === 'string' ? { workspaceRoot: value } : inputRecord(value);
  const sessionId = typeof input.sessionId === 'string' && input.sessionId ? input.sessionId : '';
  const rawRoot = [input.workspaceRoot, input.root]
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0);
  const trustedRootsFor = (raw: unknown, allowE2e = false) => collectIpcTrustedWorkspaceRoots({
    getRecentWorkspaces: deps.getRecentWorkspaces,
    getRegisteredRoots: deps.getTrustedSessionRoots ?? (() => []),
    rawRoot: raw,
    allowE2e,
  });
  if (sessionId) {
    const session = await deps.getSession(sessionId);
    if (!session?.workspaceRoot) throw new Error('invalid session');
    if (rawRoot && path.resolve(rawRoot) !== path.resolve(session.workspaceRoot)) {
      throw new Error('workspaceRoot mismatch');
    }
    return resolveTrustedSessionWorkspaceRoot(session.workspaceRoot, await trustedRootsFor(session.workspaceRoot));
  }
  if (!rawRoot) throw new Error('invalid workspaceRoot');
  return resolveNoSessionWorkspaceRoot(rawRoot, await trustedRootsFor(rawRoot));
}

/** createSession 真源：renderer 自报 root 只能命中可信 root；子会话继承可信父 root。 */
export async function resolveCreateSessionWorkspaceRootFromSources(
  value: unknown,
  deps: IpcWorkspaceRootResolutionDeps,
): Promise<string> {
  const input = inputRecord(value);
  const parentId = typeof input.parentId === 'string' && input.parentId.trim() ? input.parentId.trim() : '';
  if (parentId) return resolveIpcWorkspaceRootFromSources({ sessionId: parentId }, deps);
  const raw = input.workspaceRoot;
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 1024 * 1024) {
    throw new Error('invalid workspaceRoot');
  }
  const trusted = await collectIpcTrustedWorkspaceRoots({
    getRecentWorkspaces: deps.getRecentWorkspaces,
    getRegisteredRoots: deps.getTrustedSessionRoots ?? (() => []),
    rawRoot: raw,
    allowE2e: true,
  });
  return resolveCreateSessionWorkspaceRoot(raw, trusted);
}
