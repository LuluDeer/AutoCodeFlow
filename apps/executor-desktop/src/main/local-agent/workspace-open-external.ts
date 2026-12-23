/**
 * R31：用系统默认应用打开工作区内的普通文件（主进程真源，纯 Node，零 Electron 依赖）。
 *
 * 安全边界（与 localAgent:revealWorkspacePath 同口径，再叠加文件类型闸）：
 *  1. renderer 只传 sessionId + relPath；workspaceRoot 由 deps.resolveWorkspaceRoot
 *     从主进程权威来源解析（生产固定接 resolveIpcWorkspaceRoot({ sessionId })，
 *     带可信 root 白名单 + 系统目录兜底，绝不能让 renderer 自报 root）。
 *  2. relPath 形状与 ipc.ts 的 revealRelativePath 同口径：拒绝绝对路径/盘符、
 *     控制字符、`.`/`..`、`.` 开头的段（隐藏文件）、超长与空路径；另加严拒绝
 *     含 `:` 的段（Windows 盘符相对路径 / NTFS 备用数据流）。
 *  3. 逐段 lstat 拒绝符号链接（含中间目录），lexical + realpath 双重 containment；
 *     再复用 path-domain.checkPathWithinDomains 取得 realpath 后的绝对路径交给 I/O。
 *  4. 最终目标必须是普通文件：目录 / FIFO / 设备 / 套接字一律拒绝。
 *  5. 可执行/脚本后缀一律拒绝：先复用 path-safety.hasExecutableFileSuffix，再用
 *     扩展黑名单覆盖安装包 / 脚本 / 应用包，防止 shell.openPath 启动程序。
 *  6. openPath 返回非空错误串 / 抛异常一律回稳定 `open_failed`；返回与日志都不含
 *     绝对路径（失败串按已知路径与绝对路径 token 脱敏）。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkPathWithinDomains } from '../path-domain';
import { hasExecutableFileSuffix } from '../path-safety';
import { isSystemRootPath } from './workspace-root-policy';

export const WORKSPACE_OPEN_REL_PATH_MAX = 4096;

/**
 * 扩展的可执行/脚本后缀黑名单（小写，含前导点）。path-safety 既有 5 项
 * （.app/.exe/.bat/.cmd/.lnk）先由 hasExecutableFileSuffix 判定；本表是其超集，
 * 覆盖任务要求的最小集合及常见安装包 / 启动器 / 脚本类型。
 * 刻意不列 .js/.py/.ts 等常见源码后缀——工作区源码应保持可用默认应用打开；
 * 这里只拦「交给系统默认应用会直接启动 / 安装 / 执行」的类型。
 */
export const WORKSPACE_OPEN_BLOCKED_SUFFIXES: readonly string[] = [
  // 既有 path-safety 判据（显式列出便于审计；实际先调用 hasExecutableFileSuffix）
  '.app', '.exe', '.bat', '.cmd', '.lnk',
  // Windows 可执行 / 安装器 / 快捷方式 / 脚本
  '.com', '.msi', '.msp', '.mst', '.scr', '.pif', '.cpl', '.msc', '.reg', '.gadget',
  '.ps1', '.psm1', '.psd1', '.vbs', '.vbe', '.wsf', '.wsh', '.hta', '.jse',
  '.appref-ms', '.scf', '.inf', '.jnlp', '.tool', '.terminal',
  // Unix / macOS 脚本、应用包与磁盘镜像
  '.sh', '.bash', '.zsh', '.fish', '.ksh', '.csh', '.tcsh', '.command', '.run',
  '.dmg', '.pkg', '.mpkg', '.applescript', '.scpt', '.scptd', '.osa', '.workflow', '.action',
  // Linux 包 / 启动器
  '.appimage', '.deb', '.rpm', '.snap', '.flatpak', '.desktop',
  // 其他可直接执行的归档 / 二进制 / 快捷方式
  '.jar', '.apk', '.ipa', '.bin', '.elf', '.dll', '.dylib', '.so',
  '.url', '.webloc', '.website',
];

/**
 * 可执行/脚本后缀闸（大小写不敏感）。
 * 先复用 path-safety 既有判据；再处理 Windows 的尾随点/空格（"evil.exe." 仍按
 * .exe 处理）与 NTFS 备用数据流（"evil.exe:stream"）。
 */
export function hasBlockedWorkspaceOpenSuffix(filePath: string): boolean {
  if (typeof filePath !== 'string' || !filePath) return false;
  if (hasExecutableFileSuffix(filePath)) return true;
  let base = path.basename(filePath.replace(/[. ]+$/g, ''));
  if (process.platform === 'win32') base = base.split(':')[0];
  const ext = path.extname(base).toLowerCase();
  return ext.length > 0 && WORKSPACE_OPEN_BLOCKED_SUFFIXES.includes(ext);
}

// ── R33：revealWorkspacePath 的安全定位（纯 Node，零 Electron 依赖）──────────
export type RevealTargetResult =
  | { ok: true; target: string; dir: string }
  | { ok: false; error: string };

/** 与 ipc.ts 旧口径逐字一致：相对、无控制字符、无 `.`/`..`/隐藏段、超长拒绝。 */
function revealRelativePath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > WORKSPACE_OPEN_REL_PATH_MAX) return '';
  if (/[\u0000-\u001f\u007f-\u009f]/.test(raw)) return '';
  const value = raw.trim().replace(/\\/g, '/');
  if (value.startsWith('/') || value.startsWith('//') || path.isAbsolute(value) || path.win32.isAbsolute(value)) return '';
  const segments = value.split('/').filter((s) => s.length > 0);
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..' || s.startsWith('.'))) return '';
  return segments.join('/');
}

/**
 * 纯函数：renderer 只给相对路径，workspaceRoot 取主进程可信 root；
 * 形状闸 → 逐段 lstat 拒符号链接 → resolve containment → realpath 二次 containment。
 * 任一失败即返回稳定错误码，绝不把绝对路径交给 renderer。
 */
export function resolveRevealTarget(workspaceRoot: unknown, relPath: unknown): RevealTargetResult {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) return { ok: false, error: 'invalid_workspace' };
  const rel = revealRelativePath(relPath);
  if (!rel) return { ok: false, error: 'invalid_relative_path' };
  const base = path.resolve(workspaceRoot.trim());
  let stat: fs.Stats;
  try {
    stat = fs.statSync(base);
  } catch {
    return { ok: false, error: 'workspace_missing' };
  }
  if (!stat.isDirectory()) return { ok: false, error: 'invalid_workspace' };
  let cursor = base;
  for (const segment of rel.split('/')) {
    cursor = path.join(cursor, segment);
    let entry: fs.Stats;
    try {
      entry = fs.lstatSync(cursor);
    } catch {
      return { ok: false, error: 'file_not_found' };
    }
    if (entry.isSymbolicLink()) return { ok: false, error: 'symlink_not_allowed' };
  }
  const target = path.resolve(base, rel);
  const dir = path.dirname(target);
  if (!isContained(base, target) || !isContained(base, dir)) return { ok: false, error: 'outside_workspace' };
  let realBase: string;
  let realTarget: string;
  let realDir: string;
  try {
    realBase = fs.realpathSync(base);
    realTarget = fs.realpathSync(target);
    realDir = fs.realpathSync(dir);
  } catch {
    return { ok: false, error: 'file_not_found' };
  }
  if (!isContained(realBase, realTarget) || !isContained(realBase, realDir)) {
    return { ok: false, error: 'outside_workspace' };
  }
  return { ok: true, target, dir };
}

/**
 * relPath 形状闸：与同文件 `revealRelativePath` 同口径并加严：额外拒绝含 `:` 的段。
 * 空串表示非法。注意 `.` 开头的段（含隐藏文件）同 reveal 一样被拒绝；`\` 统一成
 * `/`；Windows 盘符绝对路径由 win32.isAbsolute 拒绝。
 */
export function normalizeWorkspaceExternalRelPath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > WORKSPACE_OPEN_REL_PATH_MAX) return '';
  if (/[\u0000-\u001f\u007f-\u009f]/.test(raw)) return '';
  const value = raw.trim().replace(/\\/g, '/');
  if (value.startsWith('/') || value.startsWith('//') || path.isAbsolute(value) || path.win32.isAbsolute(value)) return '';
  const segments = value.split('/').filter((s) => s.length > 0);
  // 拒绝 `:`：Windows 盘符相对路径（C:foo）与 NTFS 备用数据流（note.txt:evil.exe）。
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..' || s.startsWith('.') || s.includes(':'))) return '';
  return segments.join('/');
}

function comparablePath(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function isContained(root: string, target: string): boolean {
  const r = comparablePath(root);
  const t = comparablePath(target);
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

export type WorkspaceExternalFileVerdict =
  | { ok: true; target: string }
  | { ok: false; error: string };

/**
 * 纯 helper：把 (workspaceRoot, relPath) 解析为可交给 shell.openPath 的真实绝对路径。
 * 失败回稳定错误码（不携带任何绝对路径），成功只返回 realpath 后的绝对路径。
 */
export function resolveWorkspaceExternalFile(
  workspaceRoot: unknown,
  relPath: unknown,
): WorkspaceExternalFileVerdict {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
    return { ok: false, error: 'invalid_workspace' };
  }
  const rel = normalizeWorkspaceExternalRelPath(relPath);
  if (!rel) return { ok: false, error: 'invalid_relative_path' };

  const base = path.resolve(workspaceRoot.trim());
  if (isSystemRootPath(base)) return { ok: false, error: 'invalid_workspace' };
  let baseStat: fs.Stats;
  try {
    baseStat = fs.statSync(base);
  } catch {
    return { ok: false, error: 'workspace_missing' };
  }
  if (!baseStat.isDirectory()) return { ok: false, error: 'invalid_workspace' };

  // 与 resolveRevealTarget 同款：逐段 lstat，任一组件是符号链接即拒绝。
  let cursor = base;
  for (const segment of rel.split('/')) {
    cursor = path.join(cursor, segment);
    let entry: fs.Stats;
    try {
      entry = fs.lstatSync(cursor);
    } catch {
      return { ok: false, error: 'file_not_found' };
    }
    if (entry.isSymbolicLink()) return { ok: false, error: 'symlink_not_allowed' };
  }

  const target = path.resolve(base, rel);
  const dir = path.dirname(target);
  if (!isContained(base, target) || !isContained(base, dir)) {
    return { ok: false, error: 'outside_workspace' };
  }

  let realBase: string;
  let realTarget: string;
  let realDir: string;
  try {
    realBase = fs.realpathSync(base);
    realTarget = fs.realpathSync(target);
    realDir = fs.realpathSync(dir);
  } catch {
    return { ok: false, error: 'file_not_found' };
  }
  if (isSystemRootPath(realBase)) return { ok: false, error: 'invalid_workspace' };
  if (!isContained(realBase, realTarget) || !isContained(realBase, realDir)) {
    return { ok: false, error: 'outside_workspace' };
  }

  // 复用 path-domain 既有判据：realpath + containment，并返回真正用于 I/O 的
  // 绝对路径（绝不把 renderer 传入的原始 relPath 拼串直接交给 shell）。
  const domain = checkPathWithinDomains(realTarget, [realBase]);
  if (!domain.ok || !domain.resolvedPath) {
    return { ok: false, error: 'outside_workspace' };
  }
  const resolved = domain.resolvedPath;

  let finalStat: fs.Stats;
  try {
    finalStat = fs.lstatSync(resolved);
  } catch {
    return { ok: false, error: 'file_not_found' };
  }
  if (finalStat.isSymbolicLink()) return { ok: false, error: 'symlink_not_allowed' };
  if (finalStat.isDirectory()) return { ok: false, error: 'directory_not_allowed' };
  if (!finalStat.isFile()) return { ok: false, error: 'not_a_regular_file' };
  // 无后缀但带 POSIX exec 位的文件（如 0755 的 runme、.app/Contents/MacOS/tool）
  // 同样会被 shell.openPath 直接启动；Windows 以扩展名判定，不适用 mode 位。
  if (process.platform !== 'win32' && (finalStat.mode & 0o111) !== 0) {
    return { ok: false, error: 'executable_not_allowed' };
  }
  if (hasBlockedWorkspaceOpenSuffix(resolved)) {
    return { ok: false, error: 'executable_not_allowed' };
  }
  return { ok: true, target: resolved };
}

export type OpenWorkspaceFileExternalResult =
  | { opened: true }
  | { opened: false; error: string };

export interface OpenWorkspaceFileExternalDeps {
  /**
   * 生产固定为 (sessionId) => resolveIpcWorkspaceRoot({ sessionId })：会话记录 +
   * 可信 root 白名单 + 系统目录兜底都在那一层；未知会话会抛错（本函数映射成
   * invalid_session）。selftest 注入临时目录替身。
   */
  resolveWorkspaceRoot: (sessionId: string) => Promise<string> | string;
  /** 生产固定为 (absPath) => shell.openPath(absPath)：成功回空串，失败回非空错误串。 */
  openPath: (absPath: string) => Promise<string>;
  log?: (msg: string) => void;
}

function safeLog(log: ((msg: string) => void) | undefined, message: string): void {
  if (!log) return;
  try {
    log(message);
  } catch {
    // 日志失败绝不能影响 IPC 返回值。
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 脱敏 openPath 返回的失败串：抹掉已知绝对路径（目标/工作区）与残留的 POSIX /
 * Windows 绝对路径 token，压平控制字符并截断。仅用于主进程日志；返回值固定为
 * `open_failed`，绝不把 shell 原始错误串回给 renderer。
 */
export function sanitizeOpenExternalFailure(
  failure: unknown,
  knownPaths: readonly string[] = [],
): string {
  let text = typeof failure === 'string' ? failure : '';
  text = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
  for (const p of knownPaths) {
    if (typeof p !== 'string' || p.length < 2) continue;
    text = text.replace(new RegExp(escapeRegExp(p), 'gi'), '[path]');
  }
  text = text.replace(/(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"'`<>]+/g, '[path]');
  text = text.replace(/\s+/g, ' ').trim();
  return text.slice(0, 120);
}

/**
 * IPC 侧主函数：入参 `{ sessionId, relPath }`，返回 `{ opened: true }` 或
 * `{ opened: false, error: <稳定错误码> }`。任何失败分支都不调用 openPath。
 */
export async function openWorkspaceFileExternal(
  input: unknown,
  deps: OpenWorkspaceFileExternalDeps,
): Promise<OpenWorkspaceFileExternalResult> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { opened: false, error: 'invalid_input' };
  }
  const value = input as Record<string, unknown>;
  const sessionId = typeof value.sessionId === 'string' ? value.sessionId : '';
  if (!sessionId || sessionId.length > 256 || /[\u0000-\u001f\u007f-\u009f]/.test(sessionId)) {
    return { opened: false, error: 'invalid_session' };
  }

  let workspaceRoot: unknown;
  try {
    workspaceRoot = await deps.resolveWorkspaceRoot(sessionId);
  } catch {
    safeLog(deps.log, 'localAgent:openWorkspaceFileExternal session root resolution failed');
    return { opened: false, error: 'invalid_session' };
  }
  const root = typeof workspaceRoot === 'string' ? workspaceRoot.trim() : '';
  if (!root || !path.isAbsolute(root)) {
    return { opened: false, error: 'invalid_workspace' };
  }

  const verdict = resolveWorkspaceExternalFile(root, value.relPath ?? value.path);
  if (!verdict.ok) {
    safeLog(deps.log, `localAgent:openWorkspaceFileExternal rejected: ${verdict.error}`);
    return { opened: false, error: verdict.error };
  }

  let failure: unknown;
  try {
    failure = await deps.openPath(verdict.target);
  } catch {
    safeLog(deps.log, 'localAgent:openWorkspaceFileExternal open failed: open_failed');
    return { opened: false, error: 'open_failed' };
  }
  // shell.openPath 只在成功时返回空串；非字符串 / undefined / 纯空白一律 fail-closed。
  if (failure !== '') {
    const safeFailure = sanitizeOpenExternalFailure(failure, [verdict.target, root]);
    safeLog(deps.log, `localAgent:openWorkspaceFileExternal open failed: ${safeFailure || 'open_failed'}`);
    return { opened: false, error: 'open_failed' };
  }
  return { opened: true };
}

// ── R33：revealWorkspacePath / openWorkspaceFolder 的主进程入口 ──────────────

export interface RevealWorkspacePathInput {
  sessionId: string;
  relPath?: unknown;
}

export interface RevealWorkspacePathDeps {
  /**
   * 生产固定为 (sessionId) => resolveIpcWorkspaceRoot({ sessionId })：会话记录 +
   * 可信 root 白名单 + 系统目录兜底都在那一层；未知/未登记会话会抛错。
   */
  resolveWorkspaceRoot: (sessionId: string) => Promise<string> | string;
  /**
   * 生产固定为 shell.showItemInFolder：**只定位、不执行**。绝不把路径交给
   * shell.openPath——macOS 上工作区内的 Foo.app 包会被当作应用直接启动。
   */
  revealItem: (target: string) => void;
  log?: (msg: string) => void;
}

export type RevealWorkspacePathResult = { ok: true } | { ok: false; error: string };

/**
 * IPC 侧真源：root 先过可信闸（不再直接读 session.workspaceRoot），再做
 * containment/符号链接/realpath 校验，最后用只定位不执行的 showItemInFolder。
 * 失败只回稳定错误码（不携带绝对路径）。
 */
export async function revealWorkspacePathFromIpc(
  input: RevealWorkspacePathInput,
  deps: RevealWorkspacePathDeps,
): Promise<RevealWorkspacePathResult> {
  let workspaceRoot: string;
  try {
    workspaceRoot = await deps.resolveWorkspaceRoot(input.sessionId);
  } catch {
    safeLog(deps.log, 'localAgent:revealWorkspacePath session root resolution failed');
    return { ok: false, error: 'invalid_session' };
  }
  const resolved = resolveRevealTarget(workspaceRoot, input.relPath);
  if (!resolved.ok) {
    safeLog(deps.log, `localAgent:revealWorkspacePath rejected: ${resolved.error}`);
    return { ok: false, error: resolved.error };
  }
  try {
    deps.revealItem(resolved.target);
  } catch {
    safeLog(deps.log, 'localAgent:revealWorkspacePath reveal failed: open_failed');
    return { ok: false, error: 'open_failed' };
  }
  return { ok: true };
}

/**
 * openWorkspaceFolder 的目录安全闸：可信 root 仍可能是 `.app` 等包目录，
 * macOS 的 shell.openPath 会把它当应用启动。只有「真实目录 + 非可执行包后缀」
 * 才返回 realpath 供 shell 打开；root 自身是软链时按真实路径判定并打开。
 */
export function resolveWorkspaceFolderOpenTarget(rawRoot: unknown): WorkspaceExternalFileVerdict {
  if (typeof rawRoot !== 'string' || !rawRoot.trim()) return { ok: false, error: 'invalid_workspace' };
  const root = path.resolve(rawRoot.trim());
  if (isSystemRootPath(root)) return { ok: false, error: 'invalid_workspace' };
  let stat: fs.Stats;
  try {
    stat = fs.statSync(root);
  } catch {
    return { ok: false, error: 'workspace_missing' };
  }
  if (!stat.isDirectory()) return { ok: false, error: 'invalid_workspace' };
  let real: string;
  try {
    real = fs.realpathSync(root);
  } catch {
    return { ok: false, error: 'workspace_missing' };
  }
  if (isSystemRootPath(real)) return { ok: false, error: 'invalid_workspace' };
  if (hasBlockedWorkspaceOpenSuffix(real)) return { ok: false, error: 'executable_not_allowed' };
  return { ok: true, target: real };
}

export interface OpenWorkspaceFolderInput {
  workspaceRoot: string;
}

export interface OpenWorkspaceFolderDeps {
  /** 生产固定为 (rawRoot) => resolveIpcWorkspaceRoot({ workspaceRoot: rawRoot })：只接受可信 root。 */
  resolveWorkspaceRoot: (rawRoot: string) => Promise<string> | string;
  /** 生产固定为 (absPath) => shell.openPath(absPath)：成功回空串，失败回非空错误串。 */
  openPath: (absPath: string) => Promise<string>;
  log?: (msg: string) => void;
}

/**
 * IPC 侧真源：root 先过可信闸，再由目录后缀闸拒绝 `.app` 等可执行包，
 * 最后才 shell.openPath；失败回稳定错误码且日志不带绝对路径。
 */
export async function openWorkspaceFolderFromIpc(
  input: OpenWorkspaceFolderInput,
  deps: OpenWorkspaceFolderDeps,
): Promise<RevealWorkspacePathResult> {
  let root: string;
  try {
    root = await deps.resolveWorkspaceRoot(input.workspaceRoot);
  } catch {
    safeLog(deps.log, 'localAgent:openWorkspaceFolder root resolution failed');
    return { ok: false, error: 'invalid_workspace' };
  }
  const verdict = resolveWorkspaceFolderOpenTarget(root);
  if (!verdict.ok) {
    safeLog(deps.log, `localAgent:openWorkspaceFolder rejected: ${verdict.error}`);
    return { ok: false, error: verdict.error };
  }
  let failure: unknown;
  try {
    failure = await deps.openPath(verdict.target);
  } catch {
    safeLog(deps.log, 'localAgent:openWorkspaceFolder open failed: open_failed');
    return { ok: false, error: 'open_failed' };
  }
  if (failure !== '') {
    const safeFailure = sanitizeOpenExternalFailure(failure, [verdict.target, root]);
    safeLog(deps.log, `localAgent:openWorkspaceFolder open failed: ${safeFailure || 'open_failed'}`);
    return { ok: false, error: 'open_failed' };
  }
  return { ok: true };
}
