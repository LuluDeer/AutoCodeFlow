/**
 * C-FILES：本地工作台文件上下文。
 *
 * 纪律：
 * - 列表只回相对路径字符串数组，不含绝对路径、不列符号链接、不列隐藏文件；
 * - 读取做 containment + 逐段符号链接拒绝 + 大小上限，任何逃逸直接抛错；
 * - 纯 Node 实现，不依赖 Electron，selftest 可直跑。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isSystemRootPath } from './workspace-root-policy';

export const WORKSPACE_LIST_MAX = 200;
export const WORKSPACE_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const WORKSPACE_READ_MAX_BYTES = 64 * 1024;

const SKIP_DIRS = new Set(['node_modules', '.git']);

export interface WorkspaceFileRead {
  path: string;   // 归一化后的相对路径（/ 分隔）
  content: string;
  size: number;   // 字节数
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

/** 只列普通文件；目录不单列。结果按相对路径排序，最多 200 项。 */
export function listWorkspaceFiles(root: string): string[] {
  const base = resolveRoot(root);
  const found: string[] = [];
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= WORKSPACE_LIST_MAX) return;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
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
        if (stat.size <= WORKSPACE_FILE_MAX_BYTES) found.push(toRelative(base, full));
      } catch {
        // 读取失败的文件直接跳过，不让单个坏文件拖垮整棵树。
      }
    }
  };
  walk(base);
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).slice(0, WORKSPACE_LIST_MAX);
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

  return {
    path: normalized,
    content: fs.readFileSync(target, 'utf8'),
    size: stat.size,
  };
}
