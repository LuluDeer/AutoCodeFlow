/**
 * C-FILES：本地工作台文件上下文。
 *
 * 纪律：
 * - 列表只回相对路径字符串数组，不含绝对路径、不列符号链接；默认不列隐藏文件，
 *   R20 起调用方可显式 showHidden 放行隐藏项（保留目录仍跳过）；
 * - 读取做 containment + 逐段符号链接拒绝 + 大小上限，任何逃逸直接抛错；
 * - 纯 Node 实现，不依赖 Electron，selftest 可直跑。
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseGitUpstreamRef } from './git-write';
import { isSystemRootPath } from './workspace-root-policy';

export const WORKSPACE_LIST_MAX = 200;
/** 调用方可注入更小的上限，但硬顶 500：超量路径列表不进 IPC / LLM 上下文。 */
export const WORKSPACE_LIST_HARD_CAP = 500;
/** 遍历时保留的候选样本上限；不影响 total（按全量命中计数）。 */
const WORKSPACE_SCAN_MAX = 5000;
export const WORKSPACE_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const WORKSPACE_READ_MAX_BYTES = 64 * 1024;

/** 默认列表跳过的目录（隐藏项另按 `.` 前缀统一跳过）。 */
const SKIP_DIRS = new Set(['node_modules', '.git']);
/**
 * R20：showHidden=true 时仍一律跳过的保留目录。`.git` 是版本库元数据、
 * `node_modules`/`dist`/`build` 是依赖与构建产物——即使显式要隐藏文件，也不该
 * 让它们进 IPC 列表或后续 grep 预检；集合与 renderer 的 `FILE_IGNORED_DIRS`
 * 对齐，形成双保险。
 */
const SHOW_HIDDEN_RESERVED_DIRS = new Set(['.git', 'node_modules', 'dist', 'build']);

/** 默认模式跳过 `.` 前缀与 SKIP_DIRS；showHidden 模式只跳过保留目录。 */
function shouldSkipEntry(name: string, showHidden: boolean): boolean {
  return showHidden ? SHOW_HIDDEN_RESERVED_DIRS.has(name) : name.startsWith('.') || SKIP_DIRS.has(name);
}

/**
 * DL-18：数组形态 + 元信息。truncated/total 刻意设为**可枚举**自有属性：
 * structuredClone 丢弃不可枚举属性但保留数组上的可枚举自有属性，故 preload
 * 能读到并继续向 renderer 转发；旧调用方仍把它当 string[] 用。
 */
export interface WorkspaceFileListMeta {
  truncated: boolean;
  total: number;
}
export type WorkspaceFileList = string[] & Partial<WorkspaceFileListMeta>;

function clampListMax(max: unknown): number {
  if (typeof max !== 'number' || !Number.isFinite(max)) return WORKSPACE_LIST_MAX;
  return Math.min(WORKSPACE_LIST_HARD_CAP, Math.max(1, Math.trunc(max)));
}

export interface WorkspaceFileRead {
  path: string;   // 归一化后的相对路径（/ 分隔）
  content: string;
  size: number;   // 字节数
  /** 二进制文件：正文保留供预览，但不应注入 prompt。仅命中时出现。 */
  binary?: true;
  /** 省略原因机读标签，与 UI chip / 注入文案共用。仅二进制时出现。 */
  omittedReason?: 'binary';
}

/**
 * 二进制判定（DL-20）：NUL 直接判二进制；U+FFFD / 除 \t\n\r 外的控制字符
 * 占比达到 10% 也判二进制。与 renderer 预览侧 looksBinaryText 同口径，
 * 保证「预览说二进制」与「不注入 prompt」不会各说各话。
 */
export function looksBinaryFileContent(value: string): boolean {
  if (!value) return false;
  if (value.includes('\u0000')) return true;
  let total = 0;
  let suspicious = 0;
  for (const ch of value) {
    total += 1;
    const code = ch.codePointAt(0) ?? 0;
    if (
      code === 0xfffd ||
      code === 0x7f ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
    ) {
      suspicious += 1;
    }
  }
  return total > 0 && suspicious / total >= 0.1;
}

function resolveRoot(root: unknown): string {
  if (typeof root !== 'string' || !root.trim()) throw new Error('invalid workspace root');
  const resolved = path.resolve(root.trim());
  // P2-B 防御纵深：白名单主闸在 IPC 层（workspace-root-policy），这里再拒一次
  // 系统目录根——即使某条内部调用绕过 IPC（tool-preflight / runner），也绝不把
  // `/`、`/etc` 当工作区根读。
  if (isSystemRootPath(resolved)) throw new Error('workspace root is a protected system directory');
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error('workspace root does not exist');
  }
  if (!stat.isDirectory()) throw new Error('workspace root is not a directory');
  // 符号链接指向系统目录时，字面路径可能不是黑名单项；用 realpath 真身再拒一次。
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(resolved);
  } catch {
    throw new Error('workspace root does not exist');
  }
  if (isSystemRootPath(realRoot)) throw new Error('workspace root is a protected system directory');
  return resolved;
}

function toRelative(root: string, full: string): string {
  return path.relative(root, full).split(path.sep).join('/');
}

/**
 * 只列普通文件；目录不单列。先对全量候选排序、再按 max 截断（不再因 DFS 顺序
 * 错过排序靠前的路径）。返回数组附 truncated/total：total 为全量命中数，
 * truncated=true 表示还有文件未列出（UI 应提示收窄范围）。
 *
 * R20：默认 `showHidden=false` 与旧行为逐字一致；`showHidden=true` 时放行
 * `.env`、`.github/**`、`.gitignore` 等隐藏文件/目录，但 `.git`/`node_modules`/
 * `dist`/`build` 仍一律跳过，符号链接仍不跟随，containment/大小/数量/
 * total/truncated 语义不变。只有严格布尔 true 才放行（由 IPC 层归一）。
 */
export function listWorkspaceFiles(
  root: string,
  max: number = WORKSPACE_LIST_MAX,
  showHidden = false,
): WorkspaceFileList {
  const base = resolveRoot(root);
  const cap = clampListMax(max);
  const found: string[] = [];
  let total = 0;
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (shouldSkipEntry(entry.name, showHidden)) continue;
      // 符号链接一律跳过：列表阶段就不给逃逸或环留出入口。
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const stat = fs.statSync(full);
        if (stat.size > WORKSPACE_FILE_MAX_BYTES) continue;
        total += 1;
        if (found.length < WORKSPACE_SCAN_MAX) found.push(toRelative(base, full));
      } catch {
        // 读取失败的文件直接跳过，不让单个坏文件拖垮整棵树。
      }
    }
  };
  walk(base);
  found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const files = found.slice(0, cap) as WorkspaceFileList;
  Object.defineProperties(files, {
    truncated: { value: total > files.length, enumerable: true, configurable: true },
    total: { value: total, enumerable: true, configurable: true },
  });
  return files;
}

function normalizeRelative(relPath: unknown): string {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.length > 4096) {
    throw new Error('invalid relative path');
  }
  const raw = relPath.trim().replace(/\\/g, '/');
  if (raw.startsWith('/') || raw.startsWith('//') || path.isAbsolute(raw) || path.win32.isAbsolute(raw)) {
    throw new Error('absolute path not allowed');
  }
  const segments = raw.split('/').filter((s) => s.length > 0);
  if (segments.length === 0 || segments.some((s) => s === '..' || s === '.')) {
    throw new Error('path traversal not allowed');
  }
  return segments.join('/');
}

function assertContained(base: string, target: string): void {
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new Error('path escapes workspace root');
  }
}

export const WORKSPACE_DIR_MAX = 200;

export interface WorkspaceDirEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number;
}

export interface WorkspaceDirListing {
  entries: WorkspaceDirEntry[];
  truncated: boolean;
  total: number;
}

/**
 * R29：单层目录懒加载。relDir 为空串表示工作区根；非空时复用
 * normalizeRelative 的路径形状闸，并逐段 lstat 拒符号链接 + realpath containment。
 * 只回当前目录的直接子项（目录含空目录），按名称稳定排序，最多 WORKSPACE_DIR_MAX 条；
 * total 是过滤后的全量子项数，truncated 表示还有未列出项。路径一律相对 POSIX 形态。
 */
export function listWorkspaceDir(
  root: string,
  relDir: unknown = '',
  max: number = WORKSPACE_DIR_MAX,
  showHidden = false,
): WorkspaceDirListing {
  const base = resolveRoot(root);
  let relativeDir = '';
  if (typeof relDir === 'string') {
    const trimmed = relDir.trim().replace(/\\/g, '/');
    if (trimmed !== '') relativeDir = normalizeRelative(trimmed);
  } else if (relDir !== undefined && relDir !== null) {
    throw new Error('invalid relative directory');
  }
  if (relativeDir.split('/').some((segment) => segment !== '' && shouldSkipEntry(segment, showHidden))) {
    // 默认口径下隐藏 / 保留目录不可通过显式 relDir 绕过（与全量列表同一白名单）。
    return { entries: [], truncated: false, total: 0 };  // mutation-residue-ok: 空目录早退：零条目零总量且未截断，属正常返回形状
  }
  let dir = base;
  for (const segment of relativeDir.split('/')) {
    if (!segment) continue;
    dir = path.join(dir, segment);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(dir);
    } catch {
      throw new Error('directory not found');
    }
    if (stat.isSymbolicLink()) throw new Error('symbolic link not allowed');
    if (!stat.isDirectory()) throw new Error('not a directory');
  }
  if (relativeDir !== '') {
    const target = path.resolve(base, relativeDir);
    assertContained(base, target);
    assertContained(fs.realpathSync(base), fs.realpathSync(target));
  }
  const cap = clampListMax(max);
  let dirents: fs.Dirent[] = [];
  try {
    dirents = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    dirents = [];
  }
  const entries: WorkspaceDirEntry[] = [];
  let total = 0;
  for (const entry of dirents) {
    if (shouldSkipEntry(entry.name, showHidden)) continue;
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += 1;
      if (entries.length < cap) entries.push({ name: entry.name, path: toRelative(base, full), type: 'dir' });
      continue;
    }
    if (!entry.isFile()) continue;
    try {
      const stat = fs.statSync(full);
      if (stat.size > WORKSPACE_FILE_MAX_BYTES) continue;
      total += 1;
      if (entries.length < cap) {
        entries.push({ name: entry.name, path: toRelative(base, full), type: 'file', size: stat.size });
      }
    } catch {
      // 读取失败的文件跳过，不让单个坏文件拖垮目录列举。
    }
  }
  return { entries, truncated: total > entries.length, total };  // mutation-residue-ok: 截断派生比较 total 与已列数，方向未翻转，非变异体
}

/**
 * 读取工作区内单个文件。校验顺序：顶层 root → 相对路径形状 → 逐段 lstat →
 * realpath 双重 containment → 大小上限。任一步失败即抛，不给半份内容。
 * maxBytes 默认 64KB；grep 之类需要全文扫描的调用方可显式放宽到 2MB，
 * containment 与逐段符号链接闸门完全不变。
 */
export function readWorkspaceFile(
  root: string,
  relPath: unknown,
  maxBytes: number = WORKSPACE_READ_MAX_BYTES,
): WorkspaceFileRead {
  const base = resolveRoot(root);
  const normalized = normalizeRelative(relPath);

  // 逐级 lstat：任何一段是符号链接就拒（包括中间目录），杜绝软链换根。
  let cursor = base;
  for (const segment of normalized.split('/')) {
    cursor = path.join(cursor, segment);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(cursor);
    } catch {
      throw new Error('file not found');
    }
    if (stat.isSymbolicLink()) throw new Error('symbolic link not allowed');
  }

  const target = path.resolve(base, normalized);
  assertContained(base, target);

  // realpath 再校一次：root 自身含符号链接父目录时仍以真实路径为准。
  const realBase = fs.realpathSync(base);
  const realTarget = fs.realpathSync(target);
  assertContained(realBase, realTarget);

  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch {
    throw new Error('file not found');
  }
  if (!stat.isFile()) throw new Error('not a regular file');
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : WORKSPACE_READ_MAX_BYTES;
  if (stat.size > limit) throw new Error('file too large');

  const content = fs.readFileSync(target, 'utf8');
  const result: WorkspaceFileRead = { path: normalized, content, size: stat.size };
  // 普通文本返回形状逐字节不变（既有 selftest 用 deepEqual 钉住三字段）；
  // 只在判为二进制时补机读标签，桥原样透传，renderer 据标 chip 并拒绝注入正文。
  if (looksBinaryFileContent(content)) {
    result.binary = true;
    result.omittedReason = 'binary';
  }
  return result;
}

export interface WorkspaceGitFileEntry {
  path: string;
  status: string;
  staged: boolean;
}

export interface WorkspaceGitStatus {
  isGitRepo: boolean;
  branch: string;
  dirtyCount: number;
  ahead?: number;
  behind?: number;
  upstream?: string;
  /** 本地分支列表（git for-each-ref refs/heads/）；读取失败时保持缺字段。 */
  branches?: string[];
  /** remote 列表（git remote）；读取失败时保持缺字段。 */
  remotes?: string[];
  /** R14：Git 写操作是否开启（IPC 层从 ConfigStore 合并；缺字段按旧桥兼容视为可用）。 */
  writesEnabled?: boolean;
  entries: WorkspaceGitFileEntry[];
}

/**
 * R14：把 Git 写开关合并进只读状态（IPC 层从 ConfigStore 读取后调用）。
 * 缺失/非布尔按 true（保持既有行为）；false 才表示写入口关闭。
 */
export function withGitWriteEnabled(status: WorkspaceGitStatus, enabled: unknown): WorkspaceGitStatus {
  return { ...status, writesEnabled: enabled !== false };
}

const GIT_STATUS_MAX_ENTRIES = 200;
const GIT_CMD_TIMEOUT_MS = 2500;
/** 单文件 diff 的 IPC 上限：约 1600 行 / 512 KiB，超出即标记 truncated。 */
const GIT_DIFF_MAX_LINES = 1600;
const GIT_DIFF_MAX_BYTES = 512 * 1024;

const EMPTY_GIT_STATUS: WorkspaceGitStatus = {
  isGitRepo: false,
  branch: '',
  dirtyCount: 0,
  entries: [],
};

function runGitReadOnly(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      timeout: GIT_CMD_TIMEOUT_MS,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function normalizeGitPorcelainPath(raw: string): string {
  let value = raw.replace(/\r$/, '');
  const arrowIdx = value.indexOf(' -> ');
  if (arrowIdx >= 0) {
    value = value.slice(arrowIdx + 4);
  }
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return value.replace(/\\/g, '/').trim();
}

export interface WorkspaceGitDiff {
  path: string;
  diff: string;
  truncated?: boolean;
  totalLines?: number;
}

/** 对已存在的每一段做 lstat 拒软链；缺失段用最近存在祖先的 realpath 做 containment。 */
function assertDiffTargetContained(base: string, relative: string): void {
  const target = path.resolve(base, relative);
  assertContained(base, target);
  const realBase = fs.realpathSync(base);
  const segments = relative.split('/');
  let cursor = base;
  for (let i = 0; i < segments.length; i += 1) {
    cursor = path.join(cursor, segments[i]);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(cursor);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      // 已删除/尚未创建的文件：用最近存在祖先的真实路径 + 剩余相对段校验，
      // 既允许 git diff 返回删除/新增差异，又不给不存在的路径开逃逸口子。
      const realAncestor = fs.realpathSync(path.dirname(cursor));
      assertContained(realBase, path.resolve(realAncestor, ...segments.slice(i)));
      return;
    }
    if (stat.isSymbolicLink()) throw new Error('symbolic link not allowed');
  }
  assertContained(realBase, fs.realpathSync(target));
}

/** 按 UTF-8 字节上限安全截断：按码点累加，绝不切出半个代理对。 */
function clipDiffByBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

/**
 * 只读读取单个工作区文件的 Git diff。
 *
 * 安全边界：root 走 resolveRoot（系统目录/软链根拒绝）；相对路径逐段 lstat +
 * resolve/realpath 双重 containment，拒绝软链与 `..` 逃逸；git 参数固定为
 * 数组，路径以 `--` 后的独立 argv 传入，绝不拼 shell 命令串。
 */
export function readWorkspaceGitDiff(
  root: unknown,
  relPath: unknown,
  staged = false,
): WorkspaceGitDiff {
  const cwd = resolveRoot(root);
  const base = path.resolve(cwd);
  // 复用 workspace 同款形状闸：拒绝对路径、盘符、`.`/`..`、空段与超长输入。
  const relative = normalizeRelative(relPath);
  assertDiffTargetContained(base, relative);

  const args = staged
    ? ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--', relative]
    : ['diff', '--no-ext-diff', '--no-textconv', '--', relative];
  let raw: string;
  try {
    raw = execFileSync('git', args, {
      cwd,
      timeout: GIT_CMD_TIMEOUT_MS,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: GIT_DIFF_MAX_BYTES * 8,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat' },
    });
  } catch (err) {
    // 超缓冲不是 git 失败：按截断降级返回，不让超限输入变成整块错误。
    if ((err as NodeJS.ErrnoException).code === 'ENOBUFS') {
      return { path: relative, diff: '', truncated: true };
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`git diff failed: ${detail.slice(0, 200)}`);
  }

  const totalLines = raw === '' ? 0 : raw.split('\n').length - (raw.endsWith('\n') ? 1 : 0);
  const bytes = Buffer.byteLength(raw, 'utf8');
  const truncated = totalLines > GIT_DIFF_MAX_LINES || bytes > GIT_DIFF_MAX_BYTES;
  if (!truncated) return { path: relative, diff: raw };

  const lines = raw.split('\n');
  const kept = clipDiffByBytes(lines.slice(0, GIT_DIFF_MAX_LINES).join('\n'), GIT_DIFF_MAX_BYTES);
  return {
    path: relative,
    diff: kept,
    truncated: true,
    totalLines,
  };
}

/**
 * 只读查询工作区 Git 分支与变更状态：
 * - 复用 resolveRoot 做安全路径校验；
 * - 仅调用只读 git 子命令，超时 2.5s，最多返回 200 条变更；
 * - 非 git 仓库、未安装 git 或路径非法时安全返回空状态，绝不抛未捕获异常。
 */
export function readWorkspaceGitStatus(root: unknown): WorkspaceGitStatus {
  let cwd: string;
  try {
    cwd = resolveRoot(root);
  } catch {
    return { ...EMPTY_GIT_STATUS, entries: [] };
  }

  let branch = '';
  const abbrev = runGitReadOnly(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (abbrev !== null) {
    branch = abbrev.trim();
  } else {
    const inside = runGitReadOnly(cwd, ['rev-parse', '--is-inside-work-tree']);
    if (!inside || inside.trim() !== 'true') {
      return { ...EMPTY_GIT_STATUS, entries: [] };
    }
    const sym = runGitReadOnly(cwd, ['symbolic-ref', '--short', 'HEAD']);
    branch = sym ? sym.trim() : 'HEAD';
  }

  const porcelain = runGitReadOnly(cwd, ['status', '--porcelain=v1']);
  if (porcelain === null) {
    return { ...EMPTY_GIT_STATUS, entries: [] };
  }

  const entries: WorkspaceGitFileEntry[] = [];
  let dirtyCount = 0;

  for (const rawLine of porcelain.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    if (x === '!' && y === '!') continue;
    const filePath = normalizeGitPorcelainPath(line.slice(3));
    if (!filePath) continue;

    if (x === '?' && y === '?') {
      dirtyCount += 1;
      if (entries.length < GIT_STATUS_MAX_ENTRIES) {
        entries.push({ path: filePath, status: '?', staged: false });
      }
      continue;
    }

    if (x !== ' ' && x !== '?') {
      dirtyCount += 1;
      if (entries.length < GIT_STATUS_MAX_ENTRIES) {
        entries.push({ path: filePath, status: x, staged: true });
      }
    }
    if (y !== ' ' && y !== '?') {
      dirtyCount += 1;
      if (entries.length < GIT_STATUS_MAX_ENTRIES) {
        entries.push({ path: filePath, status: y, staged: false });
      }
    }
  }

  let ahead: number | undefined;
  let behind: number | undefined;
  const aheadBehind = runGitReadOnly(cwd, ['rev-list', '--left-right', '--count', '@{u}...HEAD']);
  if (aheadBehind !== null) {
    const parts = aheadBehind.trim().split(/\s+/);
    if (parts.length === 2) {
      const behindNum = Number.parseInt(parts[0], 10);
      const aheadNum = Number.parseInt(parts[1], 10);
      if (Number.isFinite(behindNum) && behindNum >= 0) behind = behindNum;
      if (Number.isFinite(aheadNum) && aheadNum >= 0) ahead = aheadNum;
    }
  }

  // remote 列表只读解析；失败保持缺字段，不影响 upstream / 分支 / 变更条目。
  const remotesRaw = runGitReadOnly(cwd, ['remote']);
  const remotes = remotesRaw === null
    ? undefined
    : remotesRaw.split('\n').map((line) => line.replace(/\r$/, '')).filter(Boolean);

  // 与 push 共用上游解析；任一步失败都保持字段缺失，不影响已有状态。
  let upstream: string | undefined;
  const upstreamRaw = runGitReadOnly(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (upstreamRaw !== null && remotes !== undefined) {
    const parsed = parseGitUpstreamRef(upstreamRaw, remotes);
    if (parsed) upstream = parsed.target;
  }

  // 分支选择器：与 switchBranch 共用同一条只读 for-each-ref；失败保持缺字段。
  const refsRaw = runGitReadOnly(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']);
  const branches = refsRaw === null
    ? undefined
    : refsRaw.split('\n').map((line) => line.trim()).filter(Boolean)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  return {
    isGitRepo: true,
    branch,
    dirtyCount,
    ...(ahead !== undefined ? { ahead } : {}),
    ...(behind !== undefined ? { behind } : {}),
    ...(upstream ? { upstream } : {}),
    ...(branches !== undefined ? { branches } : {}),
    ...(remotes !== undefined ? { remotes } : {}),
    entries,
  };
}
