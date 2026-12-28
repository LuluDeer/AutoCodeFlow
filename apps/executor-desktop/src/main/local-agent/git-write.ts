/**
 * R9/R10：Git 写操作主进程契约（stage / unstage / commit / push）。
 *
 * 安全边界：
 *  - 信任根是会话：ipc 层必须用 resolveIpcWorkspaceRoot({ sessionId }) 取
 *    workspaceRoot；本模块不接收 renderer 自报的 root/workspaceRoot 字段。
 *  - 先校验全部输入（action / 路径形状 / 消息 / 逐段 lstat + realpath
 *    containment），全部通过后才执行 git；任何校验或 git 失败都不写审计 step。
 *  - push 默认只接受 { sessionId, action }：remote/branch 由主进程从上游解析；
 *    显式目标可传 { sessionId, action, remote, branch }（必须成对），
 *    形状校验后精确命中 git remote / 本地分支列表；paths/message 等一律拒绝。
 *  - git 只用 execFileSync('git', argv)（不经 shell），timeout ≤ 8000ms；
 *    失败信息取 stderr，替换 root 为 <workspace>、抹掉绝对路径与凭据，截断 ≤ 500 字。
 */
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const GIT_WRITE_ACTIONS = [
  'stage',
  'unstage',
  'commit',
  'push',
  'switchBranch',
  'stageHunk',
  'unstageHunk',
  'revertHunk',
] as const;
export type GitWriteAction = (typeof GIT_WRITE_ACTIONS)[number];

export const GIT_WRITE_MAX_PATHS = 100;
export const GIT_WRITE_PATH_MAX = 4096;
export const GIT_WRITE_MESSAGE_MAX = 200;
export const GIT_WRITE_TIMEOUT_MS = 8000;
export const GIT_WRITE_ERROR_MAX = 500;
export const GIT_BRANCH_MAX = 200;
export const GIT_REMOTE_MAX = 200;
export const GIT_HUNK_PATCH_MAX_BYTES = 64 * 1024;

/**
 * 已按主进程口径脱敏/截断的错误；ipc 对这类错误直接回 clientMessage，
 * 不再套通用脱敏（通用脱敏会把 `<workspace>` 误判成 workspace 字段）。
 */
export class GitWriteError extends Error {
  readonly clientMessage: string;

  constructor(message: string) {
    super(message);
    this.name = 'GitWriteError';
    this.clientMessage = message;
  }
}

export interface GitWriteRequest {
  sessionId: string;
  action: GitWriteAction;
  paths?: string[];
  message?: string;
  branch?: string;
  remote?: string;
  /** R14 #3：单文件 hunk 补丁操作（stageHunk / unstageHunk / revertHunk）专用。 */
  path?: string;
  patch?: string;
}

/** 审计 detail 的结构化来源：只含相对路径（绝不含 root）。 */
export interface GitWriteAudit {
  action: GitWriteAction;
  paths?: string[];
  message?: string;
  /** 短 hash（审计用）。 */
  commit?: string;
  /** push 审计：只含 remote/branch；switchBranch 审计：只含 branch。均不含 root/URL。 */
  remote?: string;
  branch?: string;
}

export interface GitUpstream {
  remote: string;
  branch: string;
  target: string;
}

export interface GitWriteData {
  action: GitWriteAction;
  paths?: string[];
  commit?: string;
  target?: string;
  summary: string;
  auditStepId: string;
  auditOk: boolean;
}

export interface GitWriteAuditReceipt {
  stepId: string;
  seq?: number;
}

export interface GitWriteDeps {
  /** 生产实现固定为 resolveIpcWorkspaceRoot({ sessionId })。 */
  resolveWorkspaceRoot: (sessionId: string) => Promise<string>;
  /** 生产实现固定为 localAgentService.recordGitWriteAudit。 */
  recordAudit: (sessionId: string, audit: GitWriteAudit) => Promise<GitWriteAuditReceipt>;
  /**
   * R14：Git 写操作总开关（生产从 ConfigStore 读，缺省/非布尔按 true）。
   * 在 parseGitWriteRequest 之后、resolveWorkspaceRoot 之前检查；关闭时直接
   * 抛可读错误，不解析信任根、不执行 git、不写审计。
   */
  isWriteEnabled: () => boolean;
  log?: (message: string) => void;
}

export interface GitWriteExecution {
  action: GitWriteAction;
  paths?: string[];
  commit?: string;
  target?: string;
  summary: string;
  audit: GitWriteAudit;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isGitWriteAction(value: unknown): value is GitWriteAction {
  return typeof value === 'string' && (GIT_WRITE_ACTIONS as readonly string[]).includes(value);
}

function isGitHunkAction(action: GitWriteAction): action is 'stageHunk' | 'unstageHunk' | 'revertHunk' {
  return action === 'stageHunk' || action === 'unstageHunk' || action === 'revertHunk';
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/;
const INDEX_HEADER_RE = /^index [0-9a-f]{4,64}\.\.[0-9a-f]{4,64}(?: (100644|100755))?$/i;

/**
 * R14 #3：单文件 hunk 补丁校验闸（纯结构，零文件系统/git 副作用）：
 *  - 严格 ≤64 KB（UTF-8 字节），拒 NUL 字节；
 *  - 必须且仅能包含目标文件 `--- a/<relPath>` 与 `+++ b/<relPath>` 头；
 *  - 拒绝多文件拼装、二进制补丁、rename/copy、mode 篡改（含 120000 符号链接/160000 子模块）；
 *  - 逐 hunk 精确校验 `@@ -a,b +c,d @@` 行计数，杜绝 hunk 结束后夹带第二个文件补丁。
 */
export function validateGitHunkPatch(rawPatch: unknown, relPath: string): string {
  if (typeof rawPatch !== 'string' || rawPatch.length === 0) {
    throw new GitWriteError('补丁内容不能为空');
  }
  if (rawPatch.includes('\u0000')) {
    throw new GitWriteError('补丁包含非法 NUL 字节');
  }
  if (Buffer.byteLength(rawPatch, 'utf8') > GIT_HUNK_PATCH_MAX_BYTES) {
    throw new GitWriteError(`补丁大小不能超过 ${GIT_HUNK_PATCH_MAX_BYTES / 1024} KB`);
  }

  const expectedDiff = `diff --git a/${relPath} b/${relPath}`;
  const expectedOld = `--- a/${relPath}`;
  const expectedNew = `+++ b/${relPath}`;

  const rawLines = rawPatch.split('\n');
  if (rawPatch.endsWith('\n')) rawLines.pop();
  const lines = rawLines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));

  let state: 'header' | 'hunk' = 'header';
  let seenDiff = false;
  let seenIndex = false;
  let seenOld = false;
  let seenNew = false;
  let hunkCount = 0;
  let hasChange = false;
  let oldRemaining = 0;
  let newRemaining = 0;
  let canExpectNoNewline = false;

  for (const line of lines) {
    if (state === 'header') {
      if (line === expectedDiff) {
        if (seenDiff || seenIndex || seenOld || seenNew) {
          throw new GitWriteError('补丁只允许包含单个文件头');
        }
        seenDiff = true;
        continue;
      }
      if (INDEX_HEADER_RE.test(line)) {
        if (seenIndex || seenOld || seenNew) {
          throw new GitWriteError('补丁 index 头位置或数量非法');
        }
        seenIndex = true;
        continue;
      }
      if (line === expectedOld) {
        if (seenOld || seenNew) {
          throw new GitWriteError('补丁只允许包含单个目标文件');
        }
        seenOld = true;
        continue;
      }
      if (line === expectedNew) {
        if (!seenOld || seenNew) {
          throw new GitWriteError('补丁 +++ 文件头顺序非法');
        }
        seenNew = true;
        continue;
      }
      const hunkMatch = HUNK_HEADER_RE.exec(line);
      if (hunkMatch) {
        if (!seenOld || !seenNew) {
          throw new GitWriteError(`补丁缺少目标文件头（--- a/${relPath} / +++ b/${relPath}）`);
        }
        oldRemaining = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
        newRemaining = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
        if (
          !Number.isSafeInteger(oldRemaining)
          || !Number.isSafeInteger(newRemaining)
          || (oldRemaining === 0 && newRemaining === 0)
        ) {
          throw new GitWriteError('补丁 hunk 行计数非法');
        }
        state = 'hunk';
        hunkCount += 1;
        canExpectNoNewline = false;
        continue;
      }
      throw new GitWriteError('补丁包含不受支持的文件头或目标路径不匹配');
    }

    // state === 'hunk'
    if (oldRemaining === 0 && newRemaining === 0) {
      if (line === '\\ No newline at end of file' && canExpectNoNewline) {
        canExpectNoNewline = false;
        continue;
      }
      const nextHunk = HUNK_HEADER_RE.exec(line);
      if (!nextHunk) {
        throw new GitWriteError('补丁 hunk 结束后存在非法内容或多文件片段');
      }
      oldRemaining = nextHunk[2] !== undefined ? Number(nextHunk[2]) : 1;
      newRemaining = nextHunk[4] !== undefined ? Number(nextHunk[4]) : 1;
      if (
        !Number.isSafeInteger(oldRemaining)
        || !Number.isSafeInteger(newRemaining)
        || (oldRemaining === 0 && newRemaining === 0)
      ) {
        throw new GitWriteError('补丁 hunk 行计数非法');
      }
      hunkCount += 1;
      canExpectNoNewline = false;
      continue;
    }

    if (line === '\\ No newline at end of file') {
      if (!canExpectNoNewline) throw new GitWriteError('补丁换行标记位置非法');
      canExpectNoNewline = false;
      continue;
    }
    if (line.startsWith(' ')) {
      if (oldRemaining <= 0 || newRemaining <= 0) {
        throw new GitWriteError('补丁上下文行超出 hunk 行数声明');
      }
      oldRemaining -= 1;
      newRemaining -= 1;
      canExpectNoNewline = true;
      continue;
    }
    if (line.startsWith('-')) {
      if (oldRemaining <= 0) {
        throw new GitWriteError('补丁删除行超出 hunk 行数声明');
      }
      oldRemaining -= 1;
      hasChange = true;
      canExpectNoNewline = true;
      continue;
    }
    if (line.startsWith('+')) {
      if (newRemaining <= 0) {
        throw new GitWriteError('补丁新增行超出 hunk 行数声明');
      }
      newRemaining -= 1;
      hasChange = true;
      canExpectNoNewline = true;
      continue;
    }
    throw new GitWriteError('补丁 hunk 内存在非法前缀行');
  }

  if (!seenOld || !seenNew) {
    throw new GitWriteError(`补丁缺少目标文件头（--- a/${relPath} / +++ b/${relPath}）`);
  }
  if (hunkCount === 0 || !hasChange) {
    throw new GitWriteError('补丁缺少有效变更块');
  }
  if (oldRemaining !== 0 || newRemaining !== 0) {
    throw new GitWriteError('补丁 hunk 行数不完整');
  }
  return rawPatch.endsWith('\n') ? rawPatch : `${rawPatch}\n`;
}

/** 单个相对路径的形状闸（纯结构，不碰文件系统）。 */
function validateGitWritePath(value: unknown, index: number): string {
  if (typeof value !== 'string') throw new GitWriteError(`第 ${index + 1} 个路径必须是字符串`);
  if (value.length < 1 || value.length > GIT_WRITE_PATH_MAX) {
    throw new GitWriteError(`第 ${index + 1} 个路径长度必须在 1..${GIT_WRITE_PATH_MAX} 字符之间`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new GitWriteError(`第 ${index + 1} 个路径包含非法控制字符`);
  if (value.includes('\\')) throw new GitWriteError(`第 ${index + 1} 个路径必须使用 POSIX 分隔符`);
  if (value.startsWith('/')) throw new GitWriteError(`第 ${index + 1} 个路径不能是绝对路径`);
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) || value.includes('://')) {
    throw new GitWriteError(`第 ${index + 1} 个路径不能是 URL 或协议形式`);
  }
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new GitWriteError(`第 ${index + 1} 个路径包含空段或 . / .. 段`);
  }
  if (segments.some((segment) => segment === '.git')) {
    throw new GitWriteError(`第 ${index + 1} 个路径不能指向 .git 内部`);
  }
  return value;
}

/** paths 形状闸：必填非空数组、≤100 条、每条 1..4096 字符、POSIX 相对路径。 */
export function validateGitWritePaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new GitWriteError('paths 必须是字符串数组');
  if (raw.length === 0) throw new GitWriteError('paths 不能为空');
  if (raw.length > GIT_WRITE_MAX_PATHS) throw new GitWriteError(`paths 最多 ${GIT_WRITE_MAX_PATHS} 条`);
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const clean = validateGitWritePath(raw[i], i);
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/**
 * 分支名形状闸（纯结构，不碰 git）：trim 后 1..200 字符；只接受本地分支名，
 * 拒绝绝对路径 / 控制字符 / 前导 `-` / 空段 / `.` `..` / `refs/` / URL 协议。
 */
export function validateGitWriteBranch(value: unknown): string {
  if (typeof value !== 'string') throw new GitWriteError('分支名必须是字符串');
  const branch = value.trim();
  if (!branch || Array.from(branch).length > GIT_BRANCH_MAX) {
    throw new GitWriteError(`分支名长度必须在 1..${GIT_BRANCH_MAX} 字符之间`);
  }
  if (/[\u0000-\u001f\u007f]/.test(branch)) throw new GitWriteError('分支名包含非法控制字符');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch)) throw new GitWriteError('分支名包含非法字符');
  if (branch.startsWith('-') || branch.startsWith('refs/')) throw new GitWriteError('分支名非法');
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(branch) || branch.includes('://')) {
    throw new GitWriteError('分支名不能是 URL 或协议形式');
  }
  const segments = branch.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new GitWriteError('分支名包含空段或 . / .. 段');
  }
  return branch;
}

/**
 * remote 形状闸（纯结构，不碰 git）：trim 后 1..200 字符；字母/数字开头，
 * 只含字母、数字、`.` `_` `/` `-`，拒绝 `..` 与控制字符。
 */
export function validateGitWriteRemote(value: unknown): string {
  if (typeof value !== 'string') throw new GitWriteError('remote 名必须是字符串');
  const remote = value.trim();
  if (!remote || Array.from(remote).length > GIT_REMOTE_MAX) {
    throw new GitWriteError(`remote 名长度必须在 1..${GIT_REMOTE_MAX} 字符之间`);
  }
  if (/[\u0000-\u001f\u007f]/.test(remote)) throw new GitWriteError('remote 名包含非法控制字符');
  if (remote.startsWith('-')) throw new GitWriteError('remote 名非法');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(remote) || remote.includes('..')) {
    throw new GitWriteError('remote 名非法');
  }
  return remote;
}

/** 输入形状闸：push 额外允许成对的 remote/branch；禁止自报 root。 */
export function parseGitWriteRequest(input: unknown): GitWriteRequest {
  if (!isRecord(input)) throw new GitWriteError('无效的 Git 操作请求');
  if ('workspaceRoot' in input || 'root' in input) throw new GitWriteError('不接受自报工作目录');
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
  if (!sessionId || sessionId.length > 256) throw new GitWriteError('缺少会话标识');
  if (!isGitWriteAction(input.action)) throw new GitWriteError('不支持的 Git 操作');
  const action = input.action;
  if (action === 'push') {
    const extra = Object.keys(input).find((key) => (
      key !== 'sessionId' && key !== 'action' && key !== 'remote' && key !== 'branch'
    ));
    if (extra) throw new GitWriteError(`push 不接受 ${extra} 字段`);
    const hasRemote = input.remote !== undefined;
    const hasBranch = input.branch !== undefined;
    if (hasRemote !== hasBranch) throw new GitWriteError('remote 与 branch 必须同时提供');
    if (!hasRemote) return { sessionId, action };
    return {
      sessionId,
      action,
      remote: validateGitWriteRemote(input.remote),
      branch: validateGitWriteBranch(input.branch),
    };
  }
  if (action === 'switchBranch') {
    const extra = Object.keys(input).find((key) => key !== 'sessionId' && key !== 'action' && key !== 'branch');
    if (extra) throw new GitWriteError(`switchBranch 不接受 ${extra} 字段`);
    return { sessionId, action, branch: validateGitWriteBranch(input.branch) };
  }
  if (isGitHunkAction(action)) {
    const extra = Object.keys(input).find((key) => (
      key !== 'sessionId' && key !== 'action' && key !== 'path' && key !== 'patch'
    ));
    if (extra) throw new GitWriteError(`${action} 不接受 ${extra} 字段`);
    const relPath = validateGitWritePath(input.path, 0);
    const patch = validateGitHunkPatch(input.patch, relPath);
    return { sessionId, action, path: relPath, patch };
  }
  if (action === 'commit') {
    if (typeof input.message !== 'string') throw new GitWriteError('提交信息不能为空');
    if (input.message.includes('\u0000')) throw new GitWriteError('提交信息包含非法字符');
    const message = input.message.trim();
    if (!message) throw new GitWriteError('提交信息不能为空');
    if (Array.from(message).length > GIT_WRITE_MESSAGE_MAX) {
      throw new GitWriteError(`提交信息不能超过 ${GIT_WRITE_MESSAGE_MAX} 个字符`);
    }
    return { sessionId, action, message };
  }
  return { sessionId, action, paths: validateGitWritePaths(input.paths) };
}

function isEnoent(error: unknown): boolean {
  return Boolean(error) && typeof error === 'object'
    && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function isContained(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || candidate.startsWith(realRoot + path.sep);
}

/**
 * 逐段 lstat 拒符号链接 + resolve/realpath 双重 containment；路径必须存在。
 * 返回的仍是 POSIX 相对路径（给 git argv 用），不把绝对路径外传。
 */
export function resolveGitWritePaths(workspaceRoot: string, paths: readonly string[]): string[] {
  const base = path.resolve(workspaceRoot);
  let realBase: string;
  try {
    const stat = fs.statSync(base);
    if (!stat.isDirectory()) throw new GitWriteError('not a directory');
    realBase = fs.realpathSync(base);
  } catch {
    throw new GitWriteError('工作区不可用');
  }
  const out: string[] = [];
  for (let i = 0; i < paths.length; i += 1) {
    const rel = paths[i];
    const target = path.resolve(base, ...rel.split('/'));
    if (!isContained(base, target) || target === base) throw new GitWriteError(`第 ${i + 1} 个路径越界`);
    let cursor = base;
    for (const segment of rel.split('/')) {
      cursor = path.join(cursor, segment);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(cursor);
      } catch (error) {
        if (isEnoent(error)) throw new GitWriteError(`路径不存在：${rel}`);
        throw new GitWriteError(`无法访问路径：${rel}`);
      }
      if (stat.isSymbolicLink()) throw new GitWriteError(`不允许符号链接：${rel}`);
    }
    let realTarget: string;
    try {
      realTarget = fs.realpathSync(target);
    } catch (error) {
      if (isEnoent(error)) throw new GitWriteError(`路径不存在：${rel}`);
      throw new GitWriteError(`无法访问路径：${rel}`);
    }
    if (!isContained(realBase, realTarget)) throw new GitWriteError(`第 ${i + 1} 个路径越界`);
    out.push(rel);
  }
  return out;
}

function truncateChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : text;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : '';
}

function stderrText(error: unknown): string {
  if (!error || typeof error !== 'object' || !('stderr' in error)) return '';
  const raw = (error as { stderr?: unknown }).stderr;
  if (typeof raw === 'string') return raw;
  if (raw instanceof Uint8Array) return Buffer.from(raw).toString('utf8');
  return '';
}

/**
 * 失败信息脱敏：root → <workspace>，绝对路径 → <path>，凭据 → [redacted]，
 * 空白压成单行，最终截断到 maxChars（默认 500）。导出供 selftest 直测。
 */
export function sanitizeGitFailure(raw: unknown, root: string, maxChars = GIT_WRITE_ERROR_MAX): string {
  let text = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
  text = text.replace(/\r\n?/g, '\n').trim();
  const roots = new Set<string>();
  if (typeof root === 'string' && root.length > 0) {
    roots.add(root);
    roots.add(path.resolve(root));
    try {
      roots.add(fs.realpathSync(root));
    } catch {
      /* root 不存在时只做字符串级替换 */
    }
    for (const item of [...roots]) {
      if (item.includes('\\')) roots.add(item.replace(/\\/g, '/'));
    }
  }
  for (const item of [...roots].filter((value) => value.length > 1).sort((a, b) => b.length - a.length)) {
    text = text.split(item).join('<workspace>');
  }
  text = text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>]+/gi, '<url>')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/(sk-|ghp_|github_pat_|eyJ)[A-Za-z0-9._~+/=-]{8,}/gi, '[redacted]')
    .replace(/\b(api[_-]?key|token|secret|password|authorization|credential)\s*[:=]\s*[^\s,;}]+/gi, '$1=[redacted]')
    .replace(/(['"])(\/[^'"\r\n]+)\1/g, '$1<path>$1')
    .replace(/(^|[\s(\[=:])(\/[^\s'")\]]+)/gm, '$1<path>')
    .replace(/(^|[\s(\[=:])[A-Za-z]:[\\/][^\s'")\]]*/gm, '$1<path>');
  text = text.replace(/\s+/g, ' ').trim();
  return truncateChars(text, maxChars);
}

function gitExecOptions(
  root: string,
  input?: string,
): ExecFileSyncOptionsWithStringEncoding {
  return {
    cwd: root,
    timeout: GIT_WRITE_TIMEOUT_MS,
    encoding: 'utf8',
    windowsHide: true,
    stdio: [input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    ...(input !== undefined ? { input } : {}),
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', GIT_EDITOR: 'true' },
  };
}

function isValidUpstreamPart(value: string): boolean {
  return value.length > 0
    && !/\s/.test(value)
    && !/[\u0000-\u001f\u007f]/.test(value)
    && !value.includes('..')
    && !value.startsWith('-');
}

/**
 * `@{u}` 输出解析：只接受已存在于 `git remote` 列表的 remote 前缀，
 * 且 remote/branch 都非空、无空格/控制字符/..、不以 `-` 开头。
 * 任何异常都返回 null，由调用方统一报「未配置上游分支」。
 */
export function parseGitUpstreamRef(raw: unknown, remotes: readonly string[]): GitUpstream | null {
  const target = typeof raw === 'string' ? raw.replace(/\r?\n$/, '') : '';
  if (!isValidUpstreamPart(target) || target.indexOf('/') <= 0) return null;
  const candidates = (Array.isArray(remotes) ? remotes : [])
    .filter((item): item is string => typeof item === 'string' && item.length > 0)
    .filter((item) => target.startsWith(`${item}/`))
    .sort((a, b) => b.length - a.length);
  const remote = candidates[0];
  if (!remote || !isValidUpstreamPart(remote)) return null;
  const branch = target.slice(remote.length + 1);
  if (!isValidUpstreamPart(branch)) return null;
  return { remote, branch, target: `${remote}/${branch}` };
}

/** 主进程可信解析上游；read-only git 调用，失败不改变仓库。 */
export function resolvePushUpstream(root: string): GitUpstream {
  let upstreamRaw: string;
  try {
    upstreamRaw = execFileSync(
      'git',
      ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
      gitExecOptions(root),
    );
  } catch {
    throw new GitWriteError('未配置上游分支');
  }
  const remotesRaw = runGit(root, ['remote'], 'push');
  const remotes = remotesRaw.split('\n').map((line) => line.replace(/\r$/, '')).filter(Boolean);
  const upstream = parseGitUpstreamRef(upstreamRaw, remotes);
  if (!upstream) throw new GitWriteError('未配置上游分支');
  return upstream;
}

function gitActionLabel(action: GitWriteAction): string {
  if (action === 'stage') return 'Git 暂存失败';
  if (action === 'unstage') return 'Git 取消暂存失败';
  if (action === 'commit') return 'Git 提交失败';
  if (action === 'switchBranch') return 'Git 切换分支失败';
  if (action === 'stageHunk') return 'Git 暂存代码块失败';
  if (action === 'unstageHunk') return 'Git 取消暂存代码块失败';
  if (action === 'revertHunk') return 'Git 撤销代码块失败';
  return 'Git 推送失败';
}

function gitFailure(error: unknown, root: string, action: GitWriteAction): Error {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  if (code === 'ENOENT') return new GitWriteError('未找到 git 可执行文件');
  if (code === 'ETIMEDOUT') return new GitWriteError(`${gitActionLabel(action)}：操作超时`);
  const raw = stderrText(error).trim() || errorText(error);
  const detail = sanitizeGitFailure(raw, root, GIT_WRITE_ERROR_MAX);
  const message = detail ? `${gitActionLabel(action)}：${detail}` : gitActionLabel(action);
  return new GitWriteError(truncateChars(message, GIT_WRITE_ERROR_MAX));
}

function runGit(root: string, args: string[], action: GitWriteAction, input?: string): string {
  try {
    return execFileSync('git', args, gitExecOptions(root, input));
  } catch (error) {
    throw gitFailure(error, root, action);
  }
}

/** `git diff --cached --quiet`：0=无暂存变更，1=有暂存变更，其余=错误。 */
function hasStagedChanges(root: string): boolean {
  try {
    execFileSync(
      'git',
      ['diff', '--cached', '--quiet', '--no-ext-diff', '--no-textconv'],
      gitExecOptions(root),
    );
    return false;
  } catch (error) {
    const status = error && typeof error === 'object' ? (error as { status?: unknown }).status : undefined;
    if (status === 1) return true;
    throw gitFailure(error, root, 'commit');
  }
}

/** 审计 step 的 summary / detail 单一事实源；detail 只含相对路径、message、短 hash。 */
export function buildGitWriteAuditStep(audit: GitWriteAudit): { summary: string; detail: string } {
  if (audit.action === 'push') {
    const remote = typeof audit.remote === 'string' ? audit.remote : '';
    const branch = typeof audit.branch === 'string' ? audit.branch : '';
    return {
      summary: remote && branch ? `Git 推送：${remote}/${branch}` : 'Git 推送',
      detail: JSON.stringify({ action: 'push', remote, branch }),
    };
  }
  if (audit.action === 'switchBranch') {
    const branch = typeof audit.branch === 'string' ? audit.branch : '';
    return {
      summary: branch ? `Git 切换分支：${branch}` : 'Git 切换分支',
      detail: JSON.stringify({ action: 'switchBranch', branch }),
    };
  }
  if (audit.action === 'commit') {
    const short = typeof audit.commit === 'string' ? audit.commit.slice(0, 12) : '';
    const message = typeof audit.message === 'string' ? audit.message : '';
    return {
      summary: short ? `Git 提交：${short}` : 'Git 提交',
      detail: JSON.stringify({
        action: 'commit',
        ...(message ? { message } : {}),
        ...(short ? { commit: short } : {}),
      }),
    };
  }
  const paths = Array.isArray(audit.paths) ? audit.paths.slice(0, GIT_WRITE_MAX_PATHS) : [];
  if (isGitHunkAction(audit.action)) {
    const fileLabel = paths[0] ?? '';
    const prefix =
      audit.action === 'stageHunk'
        ? 'Git 暂存代码块'
        : audit.action === 'unstageHunk'
          ? 'Git 取消暂存代码块'
          : 'Git 撤销代码块';
    return {
      summary: fileLabel ? `${prefix}：${fileLabel}` : prefix,
      detail: JSON.stringify({ action: audit.action, paths }),
    };
  }
  const summary = audit.action === 'stage'
    ? `Git 暂存：${paths.length} 个文件`
    : `Git 取消暂存：${paths.length} 个文件`;
  return { summary, detail: JSON.stringify({ action: audit.action, paths }) };
}

/**
 * 执行 git 写操作（不写审计）。调用前 request 已过 parseGitWriteRequest；
 * 这里再次做 containment（resolveGitWritePaths）后才真正碰 git。
 */
export function executeGitWrite(workspaceRoot: string, request: GitWriteRequest): GitWriteExecution {
  const root = path.resolve(workspaceRoot);
  if (request.action === 'switchBranch') {
    const branch = request.branch ?? '';
    // 本地分支白名单：只读列出 refs/heads/，精确命中才切换；未知分支零副作用。
    const branches = runGit(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], 'switchBranch')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    if (!branches.includes(branch)) throw new GitWriteError(`未知分支：${branch}`);
    // 不 stash、不 force；失败由 runGit → gitFailure 如实脱敏返回。
    runGit(root, ['switch', branch], 'switchBranch');
    const audit: GitWriteAudit = { action: 'switchBranch', branch };
    return {
      action: 'switchBranch',
      target: branch,
      summary: buildGitWriteAuditStep(audit).summary,
      audit,
    };
  }
  if (request.action === 'push') {
    if (request.remote !== undefined && request.branch !== undefined) {
      const remote = request.remote;
      const branch = request.branch;
      const remotes = runGit(root, ['remote'], 'push')
        .split('\n')
        .map((line) => line.replace(/\r$/, ''))
        .filter(Boolean);
      if (!remotes.includes(remote)) throw new GitWriteError(`未知 remote：${remote}`);
      const branches = runGit(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], 'push')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      if (!branches.includes(branch)) throw new GitWriteError(`未知分支：${branch}`);
      runGit(root, ['push', remote, branch], 'push');
      const audit: GitWriteAudit = { action: 'push', remote, branch };
      return {
        action: 'push',
        target: `${remote}/${branch}`,
        summary: buildGitWriteAuditStep(audit).summary,
        audit,
      };
    }
    const upstream = resolvePushUpstream(root);
    runGit(root, ['push', upstream.remote, upstream.branch], 'push');
    const audit: GitWriteAudit = { action: 'push', remote: upstream.remote, branch: upstream.branch };
    return {
      action: 'push',
      target: upstream.target,
      summary: buildGitWriteAuditStep(audit).summary,
      audit,
    };
  }
  if (request.action === 'commit') {
    const message = request.message ?? '';
    if (!hasStagedChanges(root)) throw new GitWriteError('没有可提交的暂存变更');
    runGit(root, ['commit', '-m', message], 'commit');
    let commit = '';
    try {
      commit = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], gitExecOptions(root)).trim();
    } catch {
      commit = '';
    }
    const short = commit.slice(0, 7);
    const audit: GitWriteAudit = {
      action: 'commit',
      message,
      ...(short ? { commit: short } : {}),
    };
    return {
      action: 'commit',
      ...(commit ? { commit } : {}),
      summary: buildGitWriteAuditStep(audit).summary,
      audit,
    };
  }
  if (isGitHunkAction(request.action)) {
    const relPath = request.path ?? '';
    const patch = validateGitHunkPatch(request.patch, relPath);
    const verifiedPaths = resolveGitWritePaths(root, [relPath]);
    const args =
      request.action === 'stageHunk'
        ? ['apply', '--cached', '--unidiff-zero', '-']
        : request.action === 'unstageHunk'
          ? ['apply', '--cached', '--reverse', '--unidiff-zero', '-']
          : ['apply', '--reverse', '--unidiff-zero', '-'];
    runGit(root, args, request.action, patch);
    const audit: GitWriteAudit = { action: request.action, paths: verifiedPaths };
    return {
      action: request.action,
      paths: verifiedPaths,
      summary: buildGitWriteAuditStep(audit).summary,
      audit,
    };
  }
  const paths = resolveGitWritePaths(root, request.paths ?? []);
  if (request.action === 'stage') {
    runGit(root, ['add', '--', ...paths], 'stage');
  } else {
    runGit(root, ['restore', '--staged', '--', ...paths], 'unstage');
  }
  const audit: GitWriteAudit = { action: request.action, paths };
  return {
    action: request.action,
    paths,
    summary: buildGitWriteAuditStep(audit).summary,
    audit,
  };
}

/**
 * IPC 入口：输入校验 → 写开关 → 会话信任根 → git 执行 → 追加审计 step。
 * 写开关在 parse 之后、resolve 之前：关闭时零副作用、不建审计。
 * 审计失败不回滚已成功的 git 操作：返回 ok 数据，auditOk=false / auditStepId=''。
 */
export async function gitWriteFromIpc(input: unknown, deps: GitWriteDeps): Promise<GitWriteData> {
  const request = parseGitWriteRequest(input);
  if (!deps.isWriteEnabled()) {
    throw new GitWriteError('Git 写操作已在设置中关闭');
  }
  const workspaceRoot = await deps.resolveWorkspaceRoot(request.sessionId);
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim() || !path.isAbsolute(workspaceRoot)) {
    throw new GitWriteError('无效的工作区');
  }
  const execution = executeGitWrite(workspaceRoot, request);
  let auditStepId = '';
  let auditOk = false;
  try {
    const receipt = await deps.recordAudit(request.sessionId, execution.audit);
    auditStepId = receipt && typeof receipt.stepId === 'string' ? receipt.stepId : '';
    auditOk = auditStepId.length > 0;
    if (!auditOk) deps.log?.('审计步骤未返回 stepId');
  } catch (error) {
    try {
      deps.log?.(`审计步骤写入失败：${errorText(error).slice(0, 200)}`);
    } catch {
      /* 日志回调异常不影响已成功的 git 结果 */
    }
  }
  return {
    action: execution.action,
    ...(execution.paths ? { paths: execution.paths } : {}),
    ...(execution.commit ? { commit: execution.commit } : {}),
    ...(execution.target ? { target: execution.target } : {}),
    summary: execution.summary,
    auditStepId,
    auditOk,
  };
}
