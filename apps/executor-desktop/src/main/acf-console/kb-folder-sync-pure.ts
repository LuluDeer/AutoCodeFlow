/**
 * Wave 42 DESK-3 — 桌面端「本地文件夹 → 企业知识库」自动同步引擎的纯逻辑层。
 *
 * 职责边界（不 import electron，只用 node:fs / node:path / node:crypto / node:util，
 * 可裸 Node 导入并直接驱动真临时目录）：
 *  1. 安全扫描器 `scanKbFolder()`：
 *     - 只接受纯文本扩展名白名单 `.md .txt .json .yaml .yml .csv .rst`（大小写不敏感）；
 *     - 严格拒绝：符号链接（目录/文件，含打开时的 O_NOFOLLOW 防换包）、
 *       `.git` / `node_modules` / `.venv` 目录、`.env*`、`*secret*`、`*credential*`、
 *       `*.pem` / `*.key` 文件、二进制（NUL / 非法 UTF-8）、空文件、> 512KB 文件；
 *     - 单条规则最多收 200 个文件（超出截断并置 truncated，不静默无限膨胀）；
 *     - 每个文件记录 SHA-256（原文原始字节）+ 大小 + mtime + UTF-8 正文。
 *  2. 清单 schema + 防御性归一 `KbSyncManifest`（逐文件记录远端 kbDocId / version / 状态）。
 *  3. 纯 SHA-256 差异规划 `planKbSyncDiff(scannedFiles, prevManifest)`：
 *     - `toCreate`：本地新文件 / 上次创建失败（kbDocId 为空）的文件；
 *     - `toUpdate`：已有 kbDocId 且内容哈希变化（或上次状态为 pending / error / conflict
 *       需要重试）的文件；
 *     - `toArchive`：清单里已有 kbDocId 但本地已删除的文件；
 *     - `unchangedCount`：哈希一致且状态为 synced 的文件数。
 *  4. 与 admin-api `apps/admin-api/src/modules/knowledge-base/dto/kb-doc.dto.ts` 对齐的
 *     常量与归一：正文上限 20_000 字符（超出按字符截断并附截断标记）、标题上限 200、
 *     目录上限 500、可见范围 `private | authenticated`（UI 的 team → authenticated）。
 *  5. 409 乐观锁冲突 / 404 已删除错误文案判据（admin-api 错误体是
 *     `{ code, errorCode, message }`，acfRequest 只透出 message，故按 message 判据）。
 */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import { TextDecoder } from 'node:util';

/** 允许进入知识库的文本扩展名（小写，带点）。 */
export const KB_SYNC_ALLOWED_EXTENSIONS: readonly string[] = [
  '.md',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
  '.csv',
  '.rst',
];

/** 单文件大小上限 512KB（超出跳过，不读正文）。 */
export const KB_SYNC_MAX_FILE_BYTES = 512 * 1024;
/** 单条同步规则最多收 200 个文件（超出截断并置 truncated）。 */
export const KB_SYNC_MAX_FILES = 200;
/** 递归扫描最大深度（防目录环 / 超深目录拖垮扫描）。 */
export const KB_SYNC_MAX_DEPTH = 8;

/** 目录黑名单（逐段精确匹配，小写比较）。 */
export const KB_SYNC_DENIED_DIR_NAMES: readonly string[] = ['.git', 'node_modules', '.venv'];
/** 文件黑名单扩展名。 */
export const KB_SYNC_DENIED_EXTENSIONS: readonly string[] = ['.pem', '.key'];

/** 与 admin-api `KB_DOC_*_MAX_LENGTH` 对齐的上限（dto/kb-doc.dto.ts）。 */
export const KB_DOC_TITLE_MAX_CHARS = 200;
export const KB_DOC_CONTENT_MAX_CHARS = 20_000;
export const KB_DOC_FOLDER_MAX_CHARS = 500;
/** 标签单条上限（admin-api KB_DOC_TAG_MAX_LENGTH）。 */
export const KB_DOC_TAG_MAX_CHARS = 64;

/** 超长正文截断后缀（计入 20_000 字符上限内）。 */
export const KB_SYNC_TRUNCATION_SUFFIX = '\n\n[内容超过 20000 字符上限，已截断]';

export type KbSyncVisibility = 'private' | 'authenticated';
export const KB_SYNC_VISIBILITIES: readonly KbSyncVisibility[] = ['private', 'authenticated'];

export const KB_FOLDER_SYNC_MANIFEST_VERSION = 1;

export type KbSkipReason =
  | 'symlink'
  | 'denied'
  | 'extension'
  | 'too_large'
  | 'binary'
  | 'empty'
  | 'unreadable'
  | 'not_file'
  | 'depth';

export interface ScannedKbFile {
  /** 相对规则根目录的 POSIX 风格路径（`docs/guide.md`），作为清单主键。 */
  relPath: string;
  absPath: string;
  sizeBytes: number;
  mtimeMs: number;
  /** 原始文件字节的 SHA-256（小写 hex，64 字符）。 */
  sha256: string;
  /** UTF-8 解码后的正文（未截断；上传前经 clampKbDocContent 收紧）。 */
  content: string;
}

export interface KbFolderScanResult {
  rootPath: string;
  files: ScannedKbFile[];
  skippedCount: number;
  skippedByReason: Partial<Record<KbSkipReason, number>>;
  truncated: boolean;
  /** 根目录不可用时的可读错误（此时 files 为空）；正常扫描为 null。 */
  error: string | null;
}

export interface KbFolderScanOptions {
  maxFiles?: number;
  maxFileBytes?: number;
  maxDepth?: number;
}

export type KbSyncEntryStatus = 'synced' | 'pending' | 'conflict' | 'error';

export interface KbSyncManifestEntry {
  /** 本地文件最后一次已知的 SHA-256。 */
  sha256: string;
  sizeBytes: number;
  mtimeMs: number;
  /** 远端知识文档 id；null = 尚未成功创建。 */
  kbDocId: string | null;
  /** 远端知识文档乐观锁版本号（PATCH 必填）；null = 未知/尚未创建。 */
  kbVersion: number | null;
  status: KbSyncEntryStatus;
  lastError: string | null;
  syncedAt: string | null;
  updatedAt: string | null;
}

export interface KbSyncManifest {
  version: typeof KB_FOLDER_SYNC_MANIFEST_VERSION;
  /** relPath → 条目。 */
  entries: Record<string, KbSyncManifestEntry>;
}

export interface KbSyncCreateItem {
  relPath: string;
  file: ScannedKbFile;
}

export interface KbSyncUpdateItem {
  relPath: string;
  file: ScannedKbFile;
  previous: KbSyncManifestEntry;
}

export interface KbSyncArchiveItem {
  relPath: string;
  entry: KbSyncManifestEntry;
}

export interface KbSyncDiffPlan {
  toCreate: KbSyncCreateItem[];
  toUpdate: KbSyncUpdateItem[];
  toArchive: KbSyncArchiveItem[];
  unchangedCount: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const n = Math.trunc(value);
  return Math.min(max, Math.max(min, n));
}

/** 是否允许的文本扩展名（大小写不敏感）。 */
export function isKbSyncAllowedExtension(fileName: string): boolean {
  if (typeof fileName !== 'string' || !fileName) return false;
  const ext = path.extname(fileName).toLowerCase();
  return KB_SYNC_ALLOWED_EXTENSIONS.includes(ext);
}

/** 是否黑名单文件名：`.env*` / `*secret*` / `*credential*` / `*.pem` / `*.key`（大小写不敏感）。 */
export function isKbSyncDeniedFileName(name: string): boolean {
  if (typeof name !== 'string') return true;
  const lower = name.trim().toLowerCase();
  if (!lower) return true;
  if (lower === '.git' || lower === 'node_modules' || lower === '.venv') return true;
  if (lower.startsWith('.env')) return true;
  if (lower.includes('secret') || lower.includes('credential')) return true;
  if (KB_SYNC_DENIED_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
  return false;
}

/** 是否黑名单目录：`.git` / `node_modules` / `.venv`。 */
export function isKbSyncDeniedDirName(name: string): boolean {
  if (typeof name !== 'string') return true;
  const lower = name.trim().toLowerCase();
  return KB_SYNC_DENIED_DIR_NAMES.includes(lower);
}

/** 原始字节是否像文本：无 NUL 且能被严格 UTF-8 解码。 */
export function isKbTextBuffer(buffer: Uint8Array): boolean {
  if (!buffer || buffer.length === 0) return false;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === 0) return false;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

export function sha256Hex(buffer: Uint8Array): string {
  return createHash('sha256').update(buffer).digest('hex');
}

const O_NOFOLLOW_FLAG = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
const O_NONBLOCK_FLAG = typeof constants.O_NONBLOCK === 'number' ? constants.O_NONBLOCK : 0;

interface ExpectedFileIdentity {
  dev: bigint;
  ino: bigint;
}

function isRealPathInsideRoot(candidateReal: string, rootReal: string): boolean {
  const normRoot = process.platform === 'win32' ? rootReal.toLowerCase() : rootReal;
  const normCandidate = process.platform === 'win32' ? candidateReal.toLowerCase() : candidateReal;
  const rel = path.relative(normRoot, normCandidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

type ReadCandidate =
  | { ok: true; buffer: Buffer; text: string; sizeBytes: number; mtimeMs: number }
  | { ok: false; reason: KbSkipReason };

/**
 * 只读打开单个候选文件（O_NOFOLLOW + O_NONBLOCK + bigint fstat (dev, ino) 复核）：
 * - O_NONBLOCK 防 FIFO 命名管道 TOCTOU 永久挂起 open()；
 * - fstat({ bigint: true }) 核验 isFile() 与 lstat 时的 (dev, ino) 一致；
 * - 无 O_NOFOLLOW 平台（如 Windows）额外核验 realpath 仍在 rootReal 内，防软链/重解析点逃逸；
 * - 读后复核字节数（读取期间被改/被截断 ⇒ unreadable，不落半份内容）。
 */
async function readCandidateFile(
  absPath: string,
  maxFileBytes: number,
  expected: ExpectedFileIdentity,
  rootReal: string,
): Promise<ReadCandidate> {
  if (O_NOFOLLOW_FLAG === 0) {
    try {
      const resolvedBefore = await realpath(absPath);
      if (!isRealPathInsideRoot(resolvedBefore, rootReal)) return { ok: false, reason: 'symlink' };
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
  }
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(absPath, constants.O_RDONLY | O_NOFOLLOW_FLAG | O_NONBLOCK_FLAG);
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === 'ELOOP') return { ok: false, reason: 'symlink' };
    return { ok: false, reason: 'unreadable' };
  }
  try {
    const st = await handle.stat({ bigint: true });
    if (!st.isFile()) return { ok: false, reason: 'not_file' };
    if (O_NOFOLLOW_FLAG === 0) {
      const resolvedAfter = await realpath(absPath);
      if (!isRealPathInsideRoot(resolvedAfter, rootReal)) return { ok: false, reason: 'symlink' };
    }
    if (st.dev !== expected.dev || st.ino !== expected.ino) {
      return { ok: false, reason: 'unreadable' };
    }
    if (st.size <= 0n) return { ok: false, reason: 'empty' };
    if (st.size > BigInt(maxFileBytes)) return { ok: false, reason: 'too_large' };
    const sizeBytes = Number(st.size);
    const buffer = Buffer.allocUnsafe(sizeBytes);
    let offset = 0;
    while (offset < sizeBytes) {
      const { bytesRead } = await handle.read(buffer, offset, sizeBytes - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    if (offset !== sizeBytes) return { ok: false, reason: 'unreadable' };
    if (!isKbTextBuffer(buffer)) return { ok: false, reason: 'binary' };
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      return { ok: false, reason: 'binary' };
    }
    if (text.trim().length === 0) return { ok: false, reason: 'empty' };
    return { ok: true, buffer, text, sizeBytes, mtimeMs: Number(st.mtimeMs) };
  } catch {
    return { ok: false, reason: 'unreadable' };
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        /* 已关闭 */
      }
    }
  }
}

/**
 * 安全递归扫描一个本地文件夹。
 *
 * 拒绝符号链接（根目录本身 / 子目录 / 文件）、黑名单目录与文件名、非白名单扩展名、
 * 二进制、空文件、> maxFileBytes 文件；返回按 relPath 排序的结果，最多 maxFiles 个文件
 * （超出置 truncated=true，不抛异常）。
 */
export async function scanKbFolder(
  rootPath: string,
  options: KbFolderScanOptions = {},
): Promise<KbFolderScanResult> {
  const root = typeof rootPath === 'string' ? rootPath.trim() : '';
  const maxFiles = clampInt(options.maxFiles, KB_SYNC_MAX_FILES, 1, KB_SYNC_MAX_FILES);
  const maxFileBytes = clampInt(options.maxFileBytes, KB_SYNC_MAX_FILE_BYTES, 1, KB_SYNC_MAX_FILE_BYTES);
  const maxDepth = clampInt(options.maxDepth, KB_SYNC_MAX_DEPTH, 0, KB_SYNC_MAX_DEPTH);
  const files: ScannedKbFile[] = [];
  const skippedByReason: Partial<Record<KbSkipReason, number>> = {};
  let skippedCount = 0;
  let truncated = false;

  const empty = (error: string | null): KbFolderScanResult => ({
    rootPath: root,
    files,
    skippedCount,
    skippedByReason,
    truncated,
    error,
  });
  const skip = (reason: KbSkipReason): void => {
    skippedCount += 1;
    skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1;
  };

  if (!root || !path.isAbsolute(root)) return empty('文件夹路径必须是绝对路径');
  let rootStat;
  try {
    rootStat = await lstat(root);
  } catch {
    return empty('文件夹不存在或无法访问');
  }
  if (rootStat.isSymbolicLink()) return empty('不允许同步符号链接文件夹');
  if (!rootStat.isDirectory()) return empty('所选路径不是文件夹');
  let rootReal: string;
  try {
    rootReal = await realpath(root);
  } catch {
    return empty('文件夹不存在或无法访问');
  }

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (truncated) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      skip('unreadable');
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      const name = entry.name;
      const absPath = path.join(dir, name);
      const relPath = path.relative(root, absPath).split(path.sep).join('/');
      if (!relPath || relPath.startsWith('..') || path.isAbsolute(relPath)) {
        skip('unreadable');
        continue;
      }
      let st;
      try {
        st = await lstat(absPath, { bigint: true });
      } catch {
        skip('unreadable');
        continue;
      }
      if (st.isSymbolicLink()) {
        skip('symlink');
        continue;
      }
      if (st.isDirectory()) {
        if (isKbSyncDeniedDirName(name) || isKbSyncDeniedFileName(name)) {
          skip('denied');
          continue;
        }
        if (depth >= maxDepth) {
          skip('depth');
          continue;
        }
        if (O_NOFOLLOW_FLAG === 0) {
          try {
            const dirReal = await realpath(absPath);
            if (!isRealPathInsideRoot(dirReal, rootReal)) {
              skip('symlink');
              continue;
            }
          } catch {
            skip('unreadable');
            continue;
          }
        }
        await walk(absPath, depth + 1);
        continue;
      }
      if (!st.isFile()) {
        skip('not_file');
        continue;
      }
      if (isKbSyncDeniedFileName(name)) {
        skip('denied');
        continue;
      }
      if (!isKbSyncAllowedExtension(name)) {
        skip('extension');
        continue;
      }
      if (st.size <= 0n) {
        skip('empty');
        continue;
      }
      if (st.size > BigInt(maxFileBytes)) {
        skip('too_large');
        continue;
      }
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      const read = await readCandidateFile(
        absPath,
        maxFileBytes,
        { dev: st.dev, ino: st.ino },
        rootReal,
      );
      if (!read.ok) {
        skip(read.reason);
        continue;
      }
      files.push({
        relPath,
        absPath,
        sizeBytes: read.sizeBytes,
        mtimeMs: read.mtimeMs,
        sha256: sha256Hex(read.buffer),
        content: read.text,
      });
    }
  };

  await walk(root, 0);
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return empty(null);
}

// ── 清单 schema ──────────────────────────────────────────────────────────────

export function createEmptyKbSyncManifest(): KbSyncManifest {
  return { version: KB_FOLDER_SYNC_MANIFEST_VERSION, entries: {} };
}

/** relPath 归一：统一 `/`、拒绝绝对路径 / `..` / 控制字符 / 空串。 */
export function normalizeKbSyncRelPath(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim().replace(/\\/g, '/');
  if (!raw || raw.length > 1024) return '';
  if (raw.startsWith('/') || /[\0-\x1f\x7f]/.test(raw)) return '';
  const segments = raw.split('/').filter((s) => s.length > 0 && s !== '.');
  if (segments.length === 0 || segments.some((s) => s === '..')) return '';
  return segments.join('/');
}

function normalizeManifestEntry(raw: unknown): KbSyncManifestEntry | null {
  if (!isRecord(raw)) return null;
  const sha256 = typeof raw.sha256 === 'string' && /^[0-9a-f]{64}$/.test(raw.sha256) ? raw.sha256 : '';
  if (!sha256) return null;
  const kbDocId =
    typeof raw.kbDocId === 'string' && raw.kbDocId.trim() ? raw.kbDocId.trim().slice(0, 128) : null;
  const kbVersion =
    typeof raw.kbVersion === 'number' && Number.isFinite(raw.kbVersion) && raw.kbVersion >= 1
      ? Math.trunc(raw.kbVersion)
      : null;
  const status: KbSyncEntryStatus =
    raw.status === 'synced' || raw.status === 'pending' || raw.status === 'conflict' || raw.status === 'error'
      ? raw.status
      : kbDocId
        ? 'synced'
        : 'pending';
  const sizeBytes =
    typeof raw.sizeBytes === 'number' && Number.isFinite(raw.sizeBytes) && raw.sizeBytes >= 0
      ? Math.trunc(raw.sizeBytes)
      : 0;
  const mtimeMs =
    typeof raw.mtimeMs === 'number' && Number.isFinite(raw.mtimeMs) && raw.mtimeMs >= 0
      ? raw.mtimeMs
      : 0;
  const lastError =
    typeof raw.lastError === 'string' && raw.lastError.trim() ? raw.lastError.trim().slice(0, 300) : null;
  const syncedAt = typeof raw.syncedAt === 'string' && raw.syncedAt ? raw.syncedAt.slice(0, 40) : null;
  const updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt.slice(0, 40) : null;
  return { sha256, sizeBytes, mtimeMs, kbDocId, kbVersion, status, lastError, syncedAt, updatedAt };
}

/** 把磁盘/不可信来源的清单归一为合法结构（坏条目丢弃，永不抛）。 */
export function normalizeKbSyncManifest(raw: unknown): KbSyncManifest {
  const manifest = createEmptyKbSyncManifest();
  if (!isRecord(raw) || !isRecord(raw.entries)) return manifest;
  for (const [key, value] of Object.entries(raw.entries)) {
    const relPath = normalizeKbSyncRelPath(key);
    if (!relPath) continue;
    const entry = normalizeManifestEntry(value);
    if (entry) manifest.entries[relPath] = entry;
  }
  return manifest;
}

/** 清单状态计数：synced / pending / error（conflict 计入 error）。 */
export function countKbSyncManifestStatuses(manifest: KbSyncManifest): {
  syncedCount: number;
  pendingCount: number;
  errorCount: number;
} {
  let syncedCount = 0;
  let pendingCount = 0;
  let errorCount = 0;
  for (const entry of Object.values(manifest.entries)) {
    if (entry.status === 'synced' && entry.kbDocId) syncedCount += 1;
    else if (entry.status === 'pending') pendingCount += 1;
    else errorCount += 1;
  }
  return { syncedCount, pendingCount, errorCount };
}

// ── 纯 SHA-256 差异规划 ──────────────────────────────────────────────────────

/**
 * 对比「本次扫描快照」与「上一次清单」，产出待创建 / 待更新 / 待归档集合。
 *
 *  - 清单里没有该 relPath，或条目 kbDocId 为空（上次创建未成功） ⇒ toCreate；
 *  - 有 kbDocId：哈希一致且状态为 synced ⇒ unchangedCount；否则（哈希变了，或上次
 *    状态是 pending / error / conflict 需要重试）⇒ toUpdate（previous 带旧条目）；
 *  - 清单里有 kbDocId 但本次扫描不存在 ⇒ toArchive；
 *  - 清单里 kbDocId 为空且本次扫描不存在（创建从未成功）⇒ 静默丢弃，不产生归档调用。
 */
export function planKbSyncDiff(
  scannedFiles: readonly ScannedKbFile[],
  prevManifest: KbSyncManifest | null | undefined,
): KbSyncDiffPlan {
  const entries = prevManifest?.entries ?? {};
  const toCreate: KbSyncCreateItem[] = [];
  const toUpdate: KbSyncUpdateItem[] = [];
  const toArchive: KbSyncArchiveItem[] = [];
  let unchangedCount = 0;
  const seen = new Set<string>();

  for (const file of scannedFiles) {
    if (!file || typeof file.relPath !== 'string' || !file.relPath) continue;
    seen.add(file.relPath);
    const entry = entries[file.relPath];
    if (!entry || !entry.kbDocId) {
      toCreate.push({ relPath: file.relPath, file });
      continue;
    }
    if (entry.status === 'synced' && entry.sha256 === file.sha256) {
      unchangedCount += 1;
      continue;
    }
    toUpdate.push({ relPath: file.relPath, file, previous: entry });
  }

  for (const [relPath, entry] of Object.entries(entries)) {
    if (seen.has(relPath)) continue;
    if (!entry.kbDocId) continue;
    toArchive.push({ relPath, entry });
  }

  toCreate.sort((a, b) => a.relPath.localeCompare(b.relPath));
  toUpdate.sort((a, b) => a.relPath.localeCompare(b.relPath));
  toArchive.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { toCreate, toUpdate, toArchive, unchangedCount };
}

// ── 字段归一 & admin-api 错误判据 ─────────────────────────────────────────────

export function normalizeKbSyncVisibility(value: unknown): KbSyncVisibility | null {
  if (value === 'private') return 'private';
  if (value === 'authenticated' || value === 'team') return 'authenticated';
  return null;
}

/** KB 目录路径归一：去首尾空白、`\`→`/`、剔除空段与 `.`/`..`、限长 500。 */
export function normalizeKbSyncFolder(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim().replace(/\\/g, '/');
  if (!raw) return '';
  const segments = raw
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..' && !/[\0-\x1f\x7f]/.test(s));
  const joined = segments.join('/');
  return joined.length > KB_DOC_FOLDER_MAX_CHARS ? joined.slice(0, KB_DOC_FOLDER_MAX_CHARS) : joined;
}

/** 默认 KB 目录：`本地同步/<文件夹名>`（文件夹名不可得时回落 `本地同步/folder`）。 */
export function defaultKbFolderForPath(folderPath: string): string {
  const base = normalizeKbSyncFolder(path.basename(typeof folderPath === 'string' ? folderPath : ''));
  return normalizeKbSyncFolder(`本地同步/${base || 'folder'}`);
}

const RULE_ID_SHAPE = /^[A-Za-z0-9_-]{6,80}$/;
export function isKbSyncRuleId(value: unknown): value is string {
  return typeof value === 'string' && RULE_ID_SHAPE.test(value);
}

/** 文档标题：相对路径（截断到 200 字符，保留尾部文件名）。 */
export function kbSyncDocTitleForFile(relPath: string): string {
  const clean = (typeof relPath === 'string' ? relPath : '').replace(/\\/g, '/');
  if (clean.length <= KB_DOC_TITLE_MAX_CHARS) return clean || 'untitled';
  return `…${clean.slice(-(KB_DOC_TITLE_MAX_CHARS - 1))}`;
}

/**
 * 正文归一：超过 20_000 字符按字符上限截断并附截断后缀（不切代理对），
 * 空正文回退占位串（admin-api Create/Update DTO content 为 @IsNotEmpty）。
 */
export function clampKbDocContent(raw: string): string {
  const text = typeof raw === 'string' ? raw : '';
  if (text.length <= KB_DOC_CONTENT_MAX_CHARS) {
    return text.trim().length > 0 ? text : '（空文件）';
  }
  const keep = Math.max(0, KB_DOC_CONTENT_MAX_CHARS - KB_SYNC_TRUNCATION_SUFFIX.length);
  let slice = text.slice(0, keep);
  const lastCode = slice.charCodeAt(slice.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) slice = slice.slice(0, -1);
  return `${slice}${KB_SYNC_TRUNCATION_SUFFIX}`;
}

/** 同步自动写入的固定标签（≤ 64 字符）。 */
export const KB_SYNC_DOC_TAG = 'desktop-folder-sync';

/**
 * 409 乐观锁冲突判据：admin-api HttpExceptionFilter 的错误体 message
 * zh「知识文档 #id 已被他人修改，请刷新后重试（当前版本 N）」/
 * en "was modified by someone else; refresh and retry"，或带业务码原文。
 */
export function isKbDocVersionConflictMessage(error: unknown): boolean {
  if (typeof error !== 'string' || !error) return false;
  return /KB_DOC_VERSION_CONFLICT|已被他人修改|modified by someone else|当前版本|refresh and retry/i.test(
    error,
  );
}

/** 404 / 已归档判据（文档在远端已不存在：归档视为完成，更新则重建）。 */
export function isKbDocNotFoundMessage(error: unknown): boolean {
  if (typeof error !== 'string' || !error) return false;
  return /KB_DOC_NOT_FOUND|不存在|does not exist|not be visible|not visible/i.test(error);
}