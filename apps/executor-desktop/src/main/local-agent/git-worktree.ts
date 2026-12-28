/**
 * R31：Git worktree 主进程契约（list / create / remove）。
 *
 * 安全边界（与 git-write.ts 同款纪律）：
 *  - 信任根是会话：ipc 层必须用 resolveIpcWorkspaceRoot({ sessionId }) 取
 *    workspaceRoot；本模块不接收 renderer 自报的 root/workspaceRoot 字段。
 *  - 全部输入先过白名单：action 三选一；create 只接受 name + branch；
 *    remove 只接受 name 或 `.worktrees/<name>` 形状的 path；force 等字段一律拒绝。
 *  - worktree 目录只允许 `<workspace>/.worktrees/<slug>`：name 走 slug 白名单，
 *    path 不接受绝对路径 / `..` / 反斜杠 / URL；落盘前再逐段 lstat 拒符号链接 +
 *    realpath 双重 containment（见 worktreeDirFor）。
 *  - create 固定 `git worktree add <dir> -b <branch>`，branch 复用
 *    validateGitWriteBranch；remove 先 `git worktree list --porcelain`，
 *    只有真实命中列表、且在 containment 内的目录才执行 `git worktree remove`，
 *    不传 --force（脏 worktree 由 git 如实拒绝，需用户手动清理）。
 *  - git 执行走可注入的 deps.runGit（默认 execFile 无 shell、timeout ≤ 15s、
 *    GIT_TERMINAL_PROMPT=0）；失败信息复用 sanitizeGitFailure（root →
 *    <workspace>、抹掉绝对路径/凭据、截断 ≤500 字）。
 *  - create/remove 成功后追加审计 step（审计失败不回滚已成功的 git 操作，
 *    返回 auditOk=false / auditStepId=''）；list 只读，不写审计。
 *  - 可选 isWriteEnabled：create/remove 在 parse 之后、resolve 之前检查，
 *    关闭时零副作用；list 是只读操作，不受写开关影响。
 */
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  GIT_WRITE_ERROR_MAX,
  GitWriteError,
  sanitizeGitFailure,
  validateGitWriteBranch,
} from './git-write';

export const GIT_WORKTREE_ACTIONS = ['list', 'create', 'remove'] as const;
export type GitWorktreeAction = (typeof GIT_WORKTREE_ACTIONS)[number];

/** worktree 根目录（工作区相对、固定一段）：`<workspace>/.worktrees/<name>`。 */
export const GIT_WORKTREE_DIR = '.worktrees';
export const GIT_WORKTREE_NAME_MAX = 64;
export const GIT_WORKTREE_PATH_MAX = 4096;
export const GIT_WORKTREE_TIMEOUT_MS = 15000;
export const GIT_WORKTREE_ERROR_MAX = GIT_WRITE_ERROR_MAX;
export const GIT_WORKTREE_BRANCH_MAX = 200;

/** 列表里出现但不属于当前工作区的路径一律只回这个占位符，绝不回绝对路径。 */
export const GIT_WORKTREE_EXTERNAL_PATH = '<path>';

const WORKTREE_RESERVED_NAMES = new Set<string>([
  'con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
]);

export interface GitWorktreeRequest {
  sessionId: string;
  action: GitWorktreeAction;
  name?: string;
  branch?: string;
  /** remove 专用：工作区相对 POSIX 路径 `.worktrees/<name>`。 */
  path?: string;
}

/** 列表条目：path 已脱敏（`<workspace>` / 相对 POSIX / `<path>`）。 */
export interface GitWorktreeEntry {
  path: string;
  branch: string;
  head: string;
  bare: boolean;
  detached: boolean;
}

/** 审计 detail 的结构化来源：只含相对路径，绝不含 root。 */
export interface GitWorktreeAudit {
  action: 'create' | 'remove';
  name: string;
  /** 工作区相对 POSIX 路径 `.worktrees/<name>`。 */
  path: string;
  /** create：新分支；remove：被移除 worktree 的分支（若有）。 */
  branch?: string;
}

export interface GitWorktreeAuditReceipt {
  stepId: string;
  seq?: number;
}

export interface GitWorktreeRunOptions {
  timeoutMs: number;
}

export interface GitWorktreeRunResult {
  stdout: string;
  stderr?: string;
  /** 非 0 视为失败（stderr 用于脱敏后的错误信息）；缺省 0。 */
  code?: number;
}

/**
 * 可注入的 git 执行器：无 shell 执行 git argv，返回 stdout/stderr。
 * 失败可以直接 throw（错误对象上的 stderr/stdout/code/killed 会被读取），
 * 也可以 resolve 一个 code !== 0 的结果；两种都会被上层脱敏。
 */
export type GitWorktreeRunGit = (
  cwd: string,
  args: string[],
  options: GitWorktreeRunOptions,
) => GitWorktreeRunResult | Promise<GitWorktreeRunResult>;

export interface GitWorktreeDeps {
  /** 生产实现固定为 resolveIpcWorkspaceRoot({ sessionId })。 */
  resolveWorkspaceRoot: (sessionId: string) => Promise<string>;
  /** 缺省用 defaultGitWorktreeRunGit；selftest / 集成测试可注入替身。 */
  runGit?: GitWorktreeRunGit;
  /** 生产实现应为 localAgentService.recordGitWorktreeAudit（见 buildGitWorktreeAuditStep）。 */
  recordAudit: (sessionId: string, audit: GitWorktreeAudit) => Promise<GitWorktreeAuditReceipt>;
  log?: (message: string) => void;
  /**
   * 可选写开关：建议接线复用 readGitWriteEnabled/isGitWriteEnabled。
   * 只拦 create/remove（list 只读不拦）；缺省视为开启（保持与 git-write 旧桥兼容语义一致）。
   */
  isWriteEnabled?: () => boolean;
}

export interface GitWorktreeListData {
  action: 'list';
  worktrees: GitWorktreeEntry[];
  summary: string;
}

export interface GitWorktreeWriteData {
  action: 'create' | 'remove';
  name: string;
  /** 工作区相对 POSIX 路径 `.worktrees/<name>`（不含绝对 root）。 */
  path: string;
  branch?: string;
  summary: string;
  auditStepId: string;
  auditOk: boolean;
}

export type GitWorktreeData = GitWorktreeListData | GitWorktreeWriteData;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isEnoent(error: unknown): boolean {
  return Boolean(error) && typeof error === 'object'
    && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function isEexist(error: unknown): boolean {
  return Boolean(error) && typeof error === 'object'
    && (error as NodeJS.ErrnoException).code === 'EEXIST';
}

function isContained(realRoot: string, candidate: string): boolean {
  // Windows 路径大小写不敏感，native realpath 与 Node path.resolve 的盘符/短名
  // 展开也可能不同，统一归一后再比较前缀（POSIX 保持逐字比较）。
  const root = process.platform === 'win32' ? path.resolve(realRoot).toLowerCase() : path.resolve(realRoot);
  const child = process.platform === 'win32' ? path.resolve(candidate).toLowerCase() : path.resolve(candidate);
  return child === root || child.startsWith(root + path.sep);
}

function truncateChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : text;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : '';
}

function streamText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
  return '';
}

function stderrText(error: unknown): string {
  if (!error || typeof error !== 'object' || !('stderr' in error)) return '';
  return streamText((error as { stderr?: unknown }).stderr);
}

function stdoutText(error: unknown): string {
  if (!error || typeof error !== 'object' || !('stdout' in error)) return '';
  return streamText((error as { stdout?: unknown }).stdout);
}

function safeLog(deps: GitWorktreeDeps, message: string): void {
  try {
    deps.log?.(message);
  } catch {
    /* 日志回调异常不影响主流程 */
  }
}

function tryRealpath(target: string): string | null {
  try {
    // Windows 上 os.tmpdir() 常给 8.3 短名（RUNNER~1），而 git porcelain 输出长名；
    // realpathSync.native 走 Win32 GetFinalPathNameByHandleW 可展开短名，
    // 使 worktree 目录比较（sameWorktreeDir）与 containment 校验一致。
    const native = (fs.realpathSync as typeof fs.realpathSync & {
      native?: typeof fs.realpathSync;
    }).native;
    return (native ?? fs.realpathSync)(target);
  } catch {
    return null;
  }
}

/**
 * worktree 名称形状闸（纯 slug 白名单，不碰 git）：
 * trim 后 1..64 字符；只允许字母/数字开头结尾，中间可为字母、数字、`.`、`_`、`-`；
 * 拒绝 `..`、`/` `\`、控制字符、Windows 保留设备名（含 `con.txt` 这类带扩展名形态）。
 */
export function validateWorktreeName(raw: unknown): string {
  if (typeof raw !== 'string') throw new GitWriteError('worktree 名称必须是字符串');
  const name = raw.trim();
  if (!name || Array.from(name).length > GIT_WORKTREE_NAME_MAX) {
    throw new GitWriteError(`worktree 名称长度必须在 1..${GIT_WORKTREE_NAME_MAX} 字符之间`);
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new GitWriteError('worktree 名称包含非法控制字符');
  if (name.includes('/') || name.includes('\\')) throw new GitWriteError('worktree 名称不能包含路径分隔符');
  if (name.includes('..')) throw new GitWriteError('worktree 名称不能包含 ..');
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(name)) {
    throw new GitWriteError('worktree 名称只能包含字母、数字、点、下划线和连字符，且必须以字母或数字开头和结尾');
  }
  if (WORKTREE_RESERVED_NAMES.has(name.split('.')[0].toLowerCase())) {
    throw new GitWriteError('worktree 名称是系统保留名');
  }
  return name;
}

/**
 * 把 renderer 给的相对 path（只接受 `.worktrees/<name>`）解析为 slug。
 * 绝对路径 / `..` / 反斜杠 / URL / 其他目录形状一律拒绝。
 */
export function worktreeNameFromPath(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > GIT_WORKTREE_PATH_MAX) {
    throw new GitWriteError('无效的 worktree 路径');
  }
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw new GitWriteError('worktree 路径包含非法控制字符');
  if (raw.includes('\\')) throw new GitWriteError('worktree 路径必须使用 POSIX 分隔符');
  if (raw.startsWith('/') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw) || raw.includes('://')) {
    throw new GitWriteError('worktree 路径必须是工作区相对路径');
  }
  const segments = raw.split('/');
  if (segments.length !== 2 || segments[0] !== GIT_WORKTREE_DIR) {
    throw new GitWriteError(`worktree 路径必须是 ${GIT_WORKTREE_DIR}/<name>`);
  }
  const name = validateWorktreeName(segments[1]);
  if (name !== segments[1]) throw new GitWriteError('worktree 路径非法');
  return name;
}

/**
 * 计算受管 worktree 目录：`<workspaceRoot>/.worktrees/<name>`。
 *  - name 先过 validateWorktreeName（无分隔符 / ..）；
 *  - 词法 containment：结果必须严格位于 resolve(root) 之内；
 *  - 文件系统 containment：root 必须存在且为目录；`.worktrees` / `<name>` 若存在，
 *    必须是真目录（lstat 拒符号链接），且 realpath 仍在 realpath(root) 内。
 * 不要求叶子目录已存在（create 前调用）；不创建任何目录。
 */
export function worktreeDirFor(workspaceRoot: string, name: string): string {
  const clean = validateWorktreeName(name);
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim() || !path.isAbsolute(workspaceRoot)) {
    throw new GitWriteError('无效的工作区');
  }
  const base = path.resolve(workspaceRoot);
  if (path.dirname(base) === base) throw new GitWriteError('无效的工作区');
  let realBase: string;
  try {
    const stat = fs.statSync(base);
    if (!stat.isDirectory()) throw new GitWriteError('工作区不可用');
    realBase = tryRealpath(base) ?? fs.realpathSync(base);
  } catch (error) {
    if (error instanceof GitWriteError) throw error;
    throw new GitWriteError('工作区不可用');
  }
  const parent = path.resolve(base, GIT_WORKTREE_DIR);
  const dir = path.resolve(parent, clean);
  if (dir === base || path.dirname(dir) !== parent || !isContained(base, dir)) {
    throw new GitWriteError('worktree 目录越界');
  }
  let parentStat: fs.Stats | null = null;
  try {
    parentStat = fs.lstatSync(parent);
  } catch (error) {
    if (!isEnoent(error)) throw new GitWriteError('无法访问 worktree 根目录');
  }
  if (parentStat) {
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
      throw new GitWriteError('worktree 根目录不可用');
    }
    const realParent = tryRealpath(parent);
    if (!realParent || !isContained(realBase, realParent) || realParent === realBase) {
      throw new GitWriteError('worktree 目录越界');
    }
  }
  let leafStat: fs.Stats | null = null;
  try {
    leafStat = fs.lstatSync(dir);
  } catch (error) {
    if (!isEnoent(error)) throw new GitWriteError('无法访问 worktree 目录');
  }
  if (leafStat) {
    if (leafStat.isSymbolicLink() || !leafStat.isDirectory()) {
      throw new GitWriteError('worktree 目录不可用');
    }
    const realLeaf = tryRealpath(dir);
    if (!realLeaf || !isContained(realBase, realLeaf) || realLeaf === realBase) {
      throw new GitWriteError('worktree 目录越界');
    }
  }
  return dir;
}

/**
 * R37 D3：create 前显式建出 `.worktrees` 并复核，绝不把父目录创建留给 git。
 * 原实现在 `.worktrees` ENOENT 时直接放行，lstat 与 execFile('git') 之间
 * 工作区进程可把父目录换成软链，使 git 把 worktree 写到信任根之外。
 */
function ensureWorktreeParentDir(workspaceRoot: string): string {
  const base = path.resolve(workspaceRoot);
  let realBase: string;
  try {
    const stat = fs.statSync(base);
    if (!stat.isDirectory()) throw new GitWriteError('工作区不可用');
    realBase = tryRealpath(base) ?? fs.realpathSync(base);
  } catch (error) {
    if (error instanceof GitWriteError) throw error;
    throw new GitWriteError('工作区不可用');
  }
  const parent = path.resolve(base, GIT_WORKTREE_DIR);
  try {
    fs.mkdirSync(parent, { recursive: false });
  } catch (error) {
    if (!isEexist(error)) throw new GitWriteError('无法创建 worktree 根目录');
  }
  let parentStat: fs.Stats;
  try {
    parentStat = fs.lstatSync(parent);
  } catch {
    throw new GitWriteError('无法访问 worktree 根目录');
  }
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw new GitWriteError('worktree 根目录不可用');
  }
  const realParent = tryRealpath(parent);
  if (!realParent || !isContained(realBase, realParent) || realParent === realBase) {
    throw new GitWriteError('worktree 目录越界');
  }
  return realBase;
}

/** R37 D3：git 返回后复核最终 worktree（含父目录）仍在可信根内，堵住调用期替换。 */
function assertCreatedWorktreeContained(dir: string, realBase: string): void {
  const parent = path.dirname(dir);
  let parentStat: fs.Stats;
  let leafStat: fs.Stats;
  try {
    parentStat = fs.lstatSync(parent);
    leafStat = fs.lstatSync(dir);
  } catch {
    throw new GitWriteError('worktree 目录越界');
  }
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()
    || leafStat.isSymbolicLink() || !leafStat.isDirectory()) {
    throw new GitWriteError('worktree 目录越界');
  }
  const realParent = tryRealpath(parent);
  const realLeaf = tryRealpath(dir);
  if (!realParent || !realLeaf
    || !isContained(realBase, realParent) || realParent === realBase
    || !isContained(realParent, realLeaf) || realLeaf === realParent) {
    throw new GitWriteError('worktree 目录越界');
  }
}

/** 把 git 输出的绝对路径转成 `<workspace>` / 相对 POSIX 路径 / `<path>`。 */
export function displayWorktreePath(rawPath: string, workspaceRoot: string): string {
  const root = path.resolve(workspaceRoot);
  const roots = new Set<string>([root]);
  const realRoot = tryRealpath(root);
  if (realRoot) roots.add(realRoot);
  const candidates = new Set<string>([path.resolve(rawPath)]);
  const realCandidate = tryRealpath(rawPath);
  if (realCandidate) candidates.add(realCandidate);
  for (const base of roots) {
    for (const candidate of candidates) {
      if (candidate === base) return '<workspace>';
      const rel = path.relative(base, candidate);
      if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
        return rel.split(path.sep).join('/');
      }
    }
  }
  return GIT_WORKTREE_EXTERNAL_PATH;
}

/**
 * 解析 `git worktree list --porcelain`。
 * 传入 workspaceRoot 时把 path 脱敏为 `<workspace>` / 工作区相对 POSIX / `<path>`；
 * 不传则保留 git 输出的原始路径（仅模块内部 remove 命中校验使用）。
 */
export function parseWorktreePorcelain(raw: unknown, workspaceRoot?: string): GitWorktreeEntry[] {
  const text = typeof raw === 'string' ? raw : '';
  const entries: GitWorktreeEntry[] = [];
  let current: GitWorktreeEntry | null = null;
  const flush = (): void => {
    if (current && current.path) entries.push(current);
    current = null;
  };
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line === '') {
      flush();
      continue;
    }
    if (line.startsWith('worktree ')) {
      flush();
      const value = line.slice('worktree '.length).trim();
      if (value) current = { path: value, branch: '', head: '', bare: false, detached: false };
      continue;
    }
    if (!current) continue;
    if (line.startsWith('HEAD ')) {
      const sha = line.slice('HEAD '.length).trim();
      current.head = /^[0-9a-f]{7,64}$/i.test(sha) ? sha : '';
    } else if (line.startsWith('branch ')) {
      let branch = line.slice('branch '.length).trim().replace(/[\u0000-\u001f\u007f]/g, '');
      if (branch.startsWith('refs/heads/')) branch = branch.slice('refs/heads/'.length);
      current.branch = truncateChars(branch, GIT_WORKTREE_BRANCH_MAX);
    } else if (line === 'bare' || line.startsWith('bare ')) {
      current.bare = true;
    } else if (line === 'detached' || line.startsWith('detached ')) {
      current.detached = true;
      current.branch = '';
    }
    /* locked / prunable / 未知行忽略，不影响其他字段 */
  }
  flush();
  if (typeof workspaceRoot === 'string' && workspaceRoot.trim()) {
    return entries.map((entry) => ({ ...entry, path: displayWorktreePath(entry.path, workspaceRoot) }));
  }
  return entries;
}

/** 审计 step 的 summary / detail 单一事实源；detail 只含 name/相对 path/branch。 */
export function buildGitWorktreeAuditStep(audit: GitWorktreeAudit): { summary: string; detail: string } {
  const name = typeof audit.name === 'string' ? audit.name : '';
  const rel = typeof audit.path === 'string' ? audit.path : '';
  const branch = typeof audit.branch === 'string' ? audit.branch : '';
  if (audit.action === 'create') {
    return {
      summary: name ? `Git worktree 新建：${name}` : 'Git worktree 新建',
      detail: JSON.stringify({ action: 'create', name, path: rel, ...(branch ? { branch } : {}) }),
    };
  }
  return {
    summary: name ? `Git worktree 移除：${name}` : 'Git worktree 移除',
    detail: JSON.stringify({ action: 'remove', name, path: rel, ...(branch ? { branch } : {}) }),
  };
}

/** 输入形状闸：只接受 sessionId/action 及对应 action 的专用字段；禁止自报 root。 */
export function parseGitWorktreeRequest(input: unknown): GitWorktreeRequest {
  if (!isRecord(input)) throw new GitWriteError('无效的 Git worktree 请求');
  if ('workspaceRoot' in input || 'root' in input) throw new GitWriteError('不接受自报工作目录');
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
  if (!sessionId || sessionId.length > 256) throw new GitWriteError('缺少会话标识');
  const action = input.action;
  if (action !== 'list' && action !== 'create' && action !== 'remove') {
    throw new GitWriteError('不支持的 Git worktree 操作');
  }
  if (action === 'list') {
    const extra = Object.keys(input).find((key) => key !== 'sessionId' && key !== 'action');
    if (extra) throw new GitWriteError(`list 不接受 ${extra} 字段`);
    return { sessionId, action };
  }
  if (action === 'create') {
    const extra = Object.keys(input).find(
      (key) => key !== 'sessionId' && key !== 'action' && key !== 'name' && key !== 'branch',
    );
    if (extra) throw new GitWriteError(`create 不接受 ${extra} 字段`);
    const name = validateWorktreeName(input.name);
    const branch = validateGitWriteBranch(input.branch);
    return { sessionId, action, name, branch, path: `${GIT_WORKTREE_DIR}/${name}` };
  }
  const extra = Object.keys(input).find(
    (key) => key !== 'sessionId' && key !== 'action' && key !== 'name' && key !== 'path',
  );
  if (extra) throw new GitWriteError(`remove 不接受 ${extra} 字段`);
  const hasName = input.name !== undefined;
  const hasPath = input.path !== undefined;
  if (!hasName && !hasPath) throw new GitWriteError('remove 需要提供 name 或 path');
  const fromName = hasName ? validateWorktreeName(input.name) : '';
  const fromPath = hasPath ? worktreeNameFromPath(input.path) : '';
  if (fromName && fromPath && fromName !== fromPath) throw new GitWriteError('name 与 path 不一致');
  const name = fromName || fromPath;
  return { sessionId, action, name, path: `${GIT_WORKTREE_DIR}/${name}` };
}

function actionLabel(action: GitWorktreeAction): string {
  if (action === 'list') return 'Git worktree 列表读取失败';
  if (action === 'create') return 'Git worktree 新建失败';
  return 'Git worktree 移除失败';
}

function gitFailure(error: unknown, root: string, action: GitWorktreeAction): GitWriteError {
  const label = actionLabel(action);
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  if (code === 'ENOENT') return new GitWriteError('未找到 git 可执行文件');
  const killed = Boolean(error) && typeof error === 'object' && (error as { killed?: unknown }).killed === true;
  if (code === 'ETIMEDOUT' || killed) return new GitWriteError(`${label}：操作超时`);
  const raw = stderrText(error).trim() || stdoutText(error).trim() || errorText(error).trim();
  const detail = sanitizeGitFailure(raw, root, GIT_WORKTREE_ERROR_MAX);
  const message = detail ? `${label}：${detail}` : label;
  return new GitWriteError(truncateChars(message, GIT_WORKTREE_ERROR_MAX));
}

/**
 * 生产默认 git 执行器：execFile('git', argv) 不经 shell；timeout 由 options 给，
 * GIT_TERMINAL_PROMPT=0 防交互挂起；失败时把 stderr/stdout 挂到 error 上抛给上层脱敏。
 */
export const defaultGitWorktreeRunGit: GitWorktreeRunGit = (
  cwd: string,
  args: string[],
  options: GitWorktreeRunOptions,
) => new Promise<GitWorktreeRunResult>((resolve, reject) => {
  execFile(
    'git',
    args,
    {
      cwd,
      timeout: options && typeof options.timeoutMs === 'number' ? options.timeoutMs : GIT_WORKTREE_TIMEOUT_MS,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', GIT_EDITOR: 'true' },
    },
    (error, stdout, stderr) => {
      if (error) {
        const enriched = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
        enriched.stdout = typeof stdout === 'string' ? stdout : streamText(stdout);
        enriched.stderr = typeof stderr === 'string' ? stderr : streamText(stderr);
        reject(enriched);
        return;
      }
      resolve({
        stdout: typeof stdout === 'string' ? stdout : streamText(stdout),
        stderr: typeof stderr === 'string' ? stderr : streamText(stderr),
        code: 0,
      });
    },
  );
});

async function runGitChecked(
  deps: GitWorktreeDeps,
  root: string,
  args: string[],
  action: GitWorktreeAction,
): Promise<GitWorktreeRunResult> {
  const runner = typeof deps.runGit === 'function' ? deps.runGit : defaultGitWorktreeRunGit;
  let result: GitWorktreeRunResult;
  try {
    result = await runner(root, args, { timeoutMs: GIT_WORKTREE_TIMEOUT_MS });
  } catch (error) {
    throw gitFailure(error, root, action);
  }
  if (!result || typeof result !== 'object') {
    throw gitFailure(new Error('git 返回了无效结果'), root, action);
  }
  const stdout = streamText(result.stdout);
  const stderr = streamText(result.stderr);
  const code = typeof result.code === 'number' ? result.code : 0;
  if (code !== 0) {
    throw gitFailure({ stderr, stdout, code }, root, action);
  }
  return { stdout, stderr, code };
}

function sameWorktreeDir(a: string, b: string): boolean {
  // Windows 文件系统大小写不敏感，且 git porcelain 可能输出短名/不同大小写的盘符路径，
  // 与 Node path.resolve 的结果逐字不等 ⇒ worktree remove 误判「未被 git 登记」。
  const norm = (value: string): string =>
    process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  if (norm(a) === norm(b)) return true;
  const ra = tryRealpath(a);
  const rb = tryRealpath(b);
  if (!ra || !rb) return false;
  return process.platform === 'win32'
    ? ra.toLowerCase() === rb.toLowerCase()
    : ra === rb;
}

async function recordAuditSafely(
  deps: GitWorktreeDeps,
  sessionId: string,
  audit: GitWorktreeAudit,
  root: string,
): Promise<{ auditStepId: string; auditOk: boolean }> {
  let auditStepId = '';
  let auditOk = false;
  try {
    const receipt = await deps.recordAudit(sessionId, audit);
    auditStepId = receipt && typeof receipt.stepId === 'string' ? receipt.stepId : '';
    auditOk = auditStepId.length > 0;
    if (!auditOk) safeLog(deps, '审计步骤未返回 stepId');
  } catch (error) {
    safeLog(deps, `审计步骤写入失败：${sanitizeGitFailure(errorText(error), root, 200)}`);
  }
  return { auditStepId, auditOk };
}

/**
 * IPC 入口：输入校验 →（create/remove）写开关 → 会话信任根 → git 执行 →
 * （create/remove）追加审计 step。list 只读，不写审计、不受写开关影响。
 * 审计失败不回滚已成功的 git 操作：返回 ok 数据，auditOk=false / auditStepId=''。
 */
export async function gitWorktreeFromIpc(input: unknown, deps: GitWorktreeDeps): Promise<GitWorktreeData> {
  const request = parseGitWorktreeRequest(input);
  if (request.action !== 'list' && typeof deps.isWriteEnabled === 'function' && deps.isWriteEnabled() === false) {
    throw new GitWriteError('Git 写操作已在设置中关闭');
  }
  const workspaceRoot = await deps.resolveWorkspaceRoot(request.sessionId);
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim() || !path.isAbsolute(workspaceRoot)) {
    throw new GitWriteError('无效的工作区');
  }
  const root = path.resolve(workspaceRoot);

  if (request.action === 'list') {
    const result = await runGitChecked(deps, root, ['worktree', 'list', '--porcelain'], 'list');
    const worktrees = parseWorktreePorcelain(result.stdout, root);
    return { action: 'list', worktrees, summary: `Git worktree：${worktrees.length} 个` };
  }

  if (request.action === 'create') {
    const name = request.name ?? '';
    const branch = request.branch ?? '';
    const realBase = ensureWorktreeParentDir(root);
    const dir = worktreeDirFor(root, name);
    let existing: fs.Stats | null = null;
    try {
      existing = fs.lstatSync(dir);
    } catch (error) {
      if (!isEnoent(error)) throw new GitWriteError('无法访问 worktree 目录');
    }
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) throw new GitWriteError('worktree 目录不可用');
      throw new GitWriteError('worktree 目录已存在');
    }
    await runGitChecked(deps, root, ['worktree', 'add', dir, '-b', branch], 'create');
    try {
      assertCreatedWorktreeContained(dir, realBase);
    } catch (error) {
      // git 已执行但落点越界：best-effort 清理登记/目录，绝不写审计、绝不返回成功。
      try {
        await runGitChecked(deps, root, ['worktree', 'remove', '--force', '--', dir], 'create');
      } catch { /* 清理失败不掩盖安全错误 */ }
      throw error;
    }
    const relPath = `${GIT_WORKTREE_DIR}/${name}`;
    const audit: GitWorktreeAudit = { action: 'create', name, path: relPath, branch };
    const { auditStepId, auditOk } = await recordAuditSafely(deps, request.sessionId, audit, root);
    return {
      action: 'create',
      name,
      path: relPath,
      branch,
      summary: buildGitWorktreeAuditStep(audit).summary,
      auditStepId,
      auditOk,
    };
  }

  const name = request.name ?? '';
  const dir = worktreeDirFor(root, name);
  let leafStat: fs.Stats | null = null;
  try {
    leafStat = fs.lstatSync(dir);
  } catch (error) {
    if (!isEnoent(error)) throw new GitWriteError('无法访问 worktree 目录');
  }
  if (!leafStat) throw new GitWriteError('worktree 目录不存在');
  if (leafStat.isSymbolicLink() || !leafStat.isDirectory()) throw new GitWriteError('worktree 目录不可用');
  const listResult = await runGitChecked(deps, root, ['worktree', 'list', '--porcelain'], 'remove');
  const listed = parseWorktreePorcelain(listResult.stdout);
  const entry = listed.find((item) => sameWorktreeDir(item.path, dir));
  if (!entry) throw new GitWriteError('worktree 未被 git 登记，拒绝移除');
  if (entry.bare) throw new GitWriteError('不允许移除 bare 仓库');
  if (sameWorktreeDir(entry.path, root)) throw new GitWriteError('不允许移除主工作区');
  await runGitChecked(deps, root, ['worktree', 'remove', '--', dir], 'remove');
  const relPath = `${GIT_WORKTREE_DIR}/${name}`;
  const audit: GitWorktreeAudit = {
    action: 'remove',
    name,
    path: relPath,
    ...(entry.branch ? { branch: entry.branch } : {}),
  };
  const { auditStepId, auditOk } = await recordAuditSafely(deps, request.sessionId, audit, root);
  return {
    action: 'remove',
    name,
    path: relPath,
    ...(entry.branch ? { branch: entry.branch } : {}),
    summary: buildGitWorktreeAuditStep(audit).summary,
    auditStepId,
    auditOk,
  };
}
