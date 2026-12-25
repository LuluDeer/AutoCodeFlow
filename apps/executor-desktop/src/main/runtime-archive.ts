/**
 * 桌面运行时清单的 **archive 条目解压内核**（P1「桌面安装包瘦身」C7「归档解压」）。
 *
 * ## 为什么需要它
 *
 * `runtime-provisioner.ts` 过去把清单条目一律当普通文件落盘（`<revision>/<name>`），
 * 而 Chromium 的 registry 产物是 **zip 归档**：CDN 不提供「已解压的普通文件」这种粒度。
 * 缺一个解压器，playwright 的按需下载就永远落不了地（清单只能描述随包分发的已解压文件）。
 * 本模块就是补上这一环：给一段 zip 字节 + 一个落点目录，**安全地**解出文件并回报
 * 每个文件的相对路径、字节数与 sha256，供 provisioner 与清单声明逐文件比对。
 *
 * ## 与 executor-node/src/zip-safety.ts 的关系（只对齐口径，不反向依赖）
 *
 * `zip-safety.ts` 面向「用户上传的整包」，是 zip-guard（炸弹审查）+ safety（落盘位置）
 * 两道闸门；desktop 不能反向依赖 `apps/executor-node`（那是执行器引擎侧的包，依赖会把
 * 引擎的日志/环境变量口径带进主进程）。因此本文件**自洽实现**同一套语义，只对齐
 * 违规命名（`path_traversal` / `unsupported_method` / `duplicate_entry` / `symlink_entry`
 * 等）：同一个畸形归档在两侧得到同名结论，排障时不必两套术语对照。
 *
 * ## 闸门清单（全部在**写出任何字节之前**判定，除非注明「逐条目」）
 *
 *   ① 结构：EOCD 缺失 / 中央目录越界 / 本地头缺失 / 条目数据越界 / 尺寸声明与实际不符
 *      ⇒ `bad_archive`（截断的 buffer 走这一条）。
 *   ② 加密（GP flag bit0 或方法 99）⇒ `encrypted_entry`；ZIP64（EOCD 哨兵值或
 *      0x0001 extra field）⇒ `zip64_unsupported`（本模块只认 32 位字段，明确报错
 *      而不是按错位的偏移读出垃圾）。
 *   ③ 压缩方法只认 stored(0) / deflate(8)，其余 ⇒ `unsupported_method`（node 标准库
 *      没有 bzip2/lzma/deflate64 解码器；接受等于把未校验的字节落盘）。
 *   ④ 条目类型：符号链接 ⇒ `symlink_entry`；有 unix mode 但不是普通文件/目录
 *      （设备/FIFO/socket）⇒ `non_regular_entry`。
 *   ⑤ 路径：NUL、绝对路径（`/` 或 `\` 开头）、盘符（含驱动器相对 `C:foo`）、
 *      `..` 片段（`/` 与 `\` 双分隔符切分）、反斜杠逃逸 ⇒ `path_traversal`；
 *      解析后不在 `targetDir` 之内（realpath 兜底）同样 `path_traversal`。
 *   ⑥ 重复条目：按 Windows 落盘语义归一（分隔符、尾随点/空格、大小写折叠）后同键
 *      ⇒ `duplicate_entry`（否则解出内容取决于条目顺序）。
 *   ⑦ 限额：条目数 / 单文件声明与**实际**字节 / 整包总字节 ⇒ `too_large`；
 *      压缩比（整包与逐条目）⇒ `compression_ratio`。声明尺寸是**攻击者可控元数据**，
 *      因此 deflate 的 `maxOutputLength` 钉在声明值上：声明 1KB 实际 10GB 时 zlib 直接
 *      抛错，而不是把磁盘写满（然后按 `bad_archive` 归类）。
 *   ⑧ CRC32（中央目录声明值）与解出的字节不符 ⇒ `checksum_mismatch`。
 *
 * ## 落盘纪律
 *
 *   · 只写 `targetDir` 之内：逐文件解析后 rel 判定 + 父目录 realpath 复核；末级目标
 *     已存在（含符号链接）一律拒绝（`open(..., 'wx')` 的排他创建语义）。
 *   · 归档声明的 unix 权限位（低 9 位）落到文件上：`chrome-headless-shell` 必须保有
 *     `+x`，否则 playwright spawn 会 EACCES；setuid/setgid 位被掩掉（运行时归档没有
 *     提权用例）。
 *   · 调用方（provisioner）传的是** staging 目录**：解压全部成功并逐文件校验通过后，
 *     才做一次原子换入（单目录 rename / 顶层子项迁移），因此 readyDir 永远不会指向
 *     半成品。本模块失败时只清理自己写出的文件，不递归删除调用方的目录。
 *   · 目录条目按声明顺序 mkdir；文件条目逐条 fsync 后 close（不会漏 fd）。
 *
 * 纯 Node 模块（**不 import electron**），与 runtime-downloader.ts / provisioner 同组织
 * 理由：能在 `npm run test:main` 的裸 Node 进程里自检（见 runtime-archive.selftest.ts）。
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { chmod, lstat, mkdir, open, realpath, readdir, rename, rm, unlink } from 'node:fs/promises';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

/* ─────────────────────────── 公开类型 ─────────────────────────── */

/** 限额（全部可选；非法值按配置错误拒绝，不静默回退）。 */
export interface RuntimeArchiveLimits {
  /** 条目数上限（含目录条目）。 */
  readonly maxEntries?: number;
  /** 单文件解压后字节上限。 */
  readonly maxEntryBytes?: number;
  /** 整包解压后总字节上限。 */
  readonly maxUncompressedBytes?: number;
  /** 压缩比上限（未压缩 / 压缩；整包与逐条目都查）。 */
  readonly maxCompressionRatio?: number;
}

export interface NormalizedRuntimeArchiveLimits {
  readonly maxEntries: number;
  readonly maxEntryBytes: number;
  readonly maxUncompressedBytes: number;
  readonly maxCompressionRatio: number;
}

/**
 * 桌面运行时归档的默认限额。
 *
 * 取值依据：`chromium_headless_shell-<rev>` 解压后约 250–320 MB（单文件最大
 * `chrome-headless-shell` 约 130 MB），条目数约 100 个量级。上限留 6 倍余量既挡住
 * zip 炸弹，又不会在下一个 revision 变大时误杀。压缩比 100 与执行器侧 zip-guard
 * 的默认值同源（两者对同一个包给出同一结论）。
 */
export const RUNTIME_ARCHIVE_DEFAULT_LIMITS: NormalizedRuntimeArchiveLimits = {
  maxEntries: 2_000,
  maxEntryBytes: 512 * 1024 * 1024,
  maxUncompressedBytes: 2 * 1024 * 1024 * 1024,
  maxCompressionRatio: 100,
};

/**
 * 失败分类（按「谁能修」分，供 provisioner 映射到 RuntimeDownloadFailure）。
 *
 *   · `config`：调用方参数/清单声明非法（不是归档内容的问题）；
 *   · `cancelled`：用户/上层取消；
 *   · `disk`：本地写失败（ENOSPC/EACCES/...）；
 *   · 其余：**归档内容**不可信或不可解析（对应 reason=integrity，重试同一 URL 无用）。
 */
export type RuntimeArchiveFailure =
  | 'config'
  | 'cancelled'
  | 'disk'
  | 'bad_archive'
  | 'unsupported_method'
  | 'encrypted_entry'
  | 'zip64_unsupported'
  | 'path_traversal'
  | 'duplicate_entry'
  | 'symlink_entry'
  | 'non_regular_entry'
  | 'too_large'
  | 'compression_ratio'
  | 'checksum_mismatch';

/** 解压失败一律抛这个类型：调用方按 `code` 分类，不解析文案。 */
export class RuntimeArchiveError extends Error {
  constructor(
    public readonly code: RuntimeArchiveFailure,
    message: string,
  ) {
    super(message);
    this.name = 'RuntimeArchiveError';
  }
}

/** 一个解出的普通文件（`path` 是相对 `targetDir` 的 POSIX 路径）。 */
export interface ExtractedArchiveFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface RuntimeArchiveExtraction {
  readonly files: readonly ExtractedArchiveFile[];
  /** 解出的字节合计（= 各文件 bytes 之和）。 */
  readonly totalBytes: number;
  /** 归档里的条目数（含目录条目）。 */
  readonly entries: number;
}

export interface ExtractZipOptions extends RuntimeArchiveLimits {
  /** 落点根目录（provisioner 传 staging 目录；不存在会被创建）。 */
  readonly targetDir: string;
  /** 取消信号：逐条目检查，命中即抛 `cancelled`。 */
  readonly signal?: AbortSignal;
}

/** 清单声明的逐文件期望（`path` 相对归档根）。 */
export interface ArchiveContentExpectation {
  readonly path: string;
  readonly sha256: string;
  readonly sizeBytes?: number;
}

/** 逐文件校验结果：`ok=false` 时 message 已说明哪个文件、期望与实际的差异。 */
export type ArchiveContentVerdict =
  | { readonly ok: true; readonly extraPaths: readonly string[] }
  | { readonly ok: false; readonly message: string };

/* ─────────────────────────── 路径口径 ─────────────────────────── */

const SHA256_RE = /^[0-9a-f]{64}$/i;

/**
 * 把清单/归档里的相对路径归一到 POSIX 形态；**不安全一律返回 null**。
 *
 * 口径（与 executor-node zip-safety 的 `resolveEntryTarget` 对齐）：
 *   · 空串与 `.` 归一为空串（对 `target` 表示「revision 目录本身」）；
 *   · `/` 与 `\` 都当分隔符（Windows 打包工具常混用，只按 `/` 切会让
 *     `..\..\evil` 变成一个无害「文件名」）；
 *   · 拒绝 NUL、绝对路径、盘符（含驱动器相对 `C:foo`）、`..` 片段。
 *
 * 这是**纯字符串**判定；真正的落点还会在解压时用 realpath 复核（见 extract）。
 */
export function normalizeArchiveRelativePath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (raw === '') return '';
  if (raw.includes('\0')) return null;
  if (raw.startsWith('/') || raw.startsWith('\\')) return null;
  if (/^[A-Za-z]:/.test(raw)) return null;
  const segments = raw.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.');
  if (segments.some((segment) => segment === '..')) return null;
  return segments.join('/');
}

/** 规范化逐文件期望里的 sha256（大小写不敏感；非法返回 null）。 */
export function normalizeArchiveSha256(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return SHA256_RE.test(trimmed) ? trimmed : null;
}

/* ─────────────────────────── 内部类型与常量 ─────────────────────────── */

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const EOCD_FIXED_SIZE = 22;
/** EOCD 之后最多允许 64 KiB 注释（zip 规范上限）。 */
const EOCD_SCAN_WINDOW = 65_536;

const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_TYPE_REGULAR = 0o100000;
const UNIX_TYPE_DIRECTORY = 0o040000;
const UNIX_TYPE_SYMLINK = 0o120000;

const ZIPFLAG_ENCRYPTED = 0x0001;
const EXTRA_FIELD_ZIP64 = 0x0001;

const WINDOWS_RESERVED_DEVICE_NAMES: ReadonlySet<string> = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 9 }, (_, index) => `com${String(index + 1)}`),
  ...Array.from({ length: 9 }, (_, index) => `lpt${String(index + 1)}`),
]);

interface ParsedArchiveEntry {
  readonly name: string;
  /** 相对 targetDir 的 POSIX 路径（已过 `normalizeArchiveRelativePath` 判定）。 */
  readonly relativePath: string;
  readonly method: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localOffset: number;
  readonly isDirectory: boolean;
  /**
   * 归档声明的 unix 权限位（仅低 9 位；0 = 归档没带 mode，保持系统默认）。
   *
   * 必须落地：Chromium 的 `chrome-headless-shell` 是**可执行文件**，按默认 0o666
   * 写出来的二进制无法 spawn（playwright 端到端会以 EACCES 失败）。setuid/setgid
   * 位（0o4000/0o2000）在这里被掩掉——清单是可信配置，但没必要把一个"运行时归档"
   * 能带来的权限面扩大到提权位。
   */
  readonly mode: number;
}

function fail(code: RuntimeArchiveFailure, message: string): RuntimeArchiveError {
  return new RuntimeArchiveError(code, message);
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errnoCode(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : null;
}

function readU16(buf: Buffer, offset: number): number {
  if (offset < 0 || offset + 2 > buf.length) throw fail('bad_archive', '归档数据结构越界（u16）');
  return buf.readUInt16LE(offset);
}

function readU32(buf: Buffer, offset: number): number {
  if (offset < 0 || offset + 4 > buf.length) throw fail('bad_archive', '归档数据结构越界（u32）');
  return buf.readUInt32LE(offset);
}

const CRC32_TABLE: readonly number[] = (() => {
  const table: number[] = [];
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table.push(value >>> 0);
  }
  return table;
})();

function crc32Of(buf: Buffer): number {
  let value = 0xffffffff;
  for (let index = 0; index < buf.length; index += 1) {
    value = CRC32_TABLE[(value ^ buf[index]) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

/**
 * Windows 落盘语义下的重复键：分隔符归一 → 逐段裁掉尾随点/空格 → 大小写折叠。
 *
 * `..` 段原样保留（它已被路径闸门拒绝，这里不再制造第二套语义）。
 */
function archiveDuplicateKey(relativePath: string): string {
  return relativePath
    .split('/')
    .map((segment) => (segment === '..' ? segment : segment.replace(/[. ]+$/, '').toLowerCase()))
    .join('/');
}

function findEocd(buf: Buffer): number {
  if (buf.length < EOCD_FIXED_SIZE) throw fail('bad_archive', '归档小于一条 EOCD 记录（被截断）');
  const minStart = buf.length - EOCD_FIXED_SIZE;
  const scanStart = Math.max(0, buf.length - (EOCD_SCAN_WINDOW + EOCD_FIXED_SIZE));
  for (let offset = minStart; offset >= scanStart; offset -= 1) {
    if (readU32(buf, offset) === SIG_EOCD) return offset;
  }
  throw fail('bad_archive', '未找到 EOCD 签名（归档被截断或不是 zip）');
}

/** 扫描 extra field，命中 0x0001 即 ZIP64（本模块不认 64 位字段）。 */
function assertNoZip64Extra(buf: Buffer, start: number, end: number, entryName: string): void {
  let offset = start;
  while (offset + 4 <= end) {
    const id = readU16(buf, offset);
    const size = readU16(buf, offset + 2);
    if (id === EXTRA_FIELD_ZIP64) {
      throw fail('zip64_unsupported', `条目 ${entryName} 带 ZIP64 扩展字段，本解压器不支持 ZIP64`);
    }
    offset += 4 + size;
  }
}

function normalizeLimits(limits: RuntimeArchiveLimits | undefined): NormalizedRuntimeArchiveLimits {
  const pick = (value: number | undefined, fallback: number, field: string): number => {
    if (value === undefined) return fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw fail('config', `解压限额 ${field} 非法：须为正数（收到 ${String(value)}）`);
    }
    return value;
  };
  return {
    maxEntries: pick(limits?.maxEntries, RUNTIME_ARCHIVE_DEFAULT_LIMITS.maxEntries, 'maxEntries'),
    maxEntryBytes: pick(limits?.maxEntryBytes, RUNTIME_ARCHIVE_DEFAULT_LIMITS.maxEntryBytes, 'maxEntryBytes'),
    maxUncompressedBytes: pick(
      limits?.maxUncompressedBytes,
      RUNTIME_ARCHIVE_DEFAULT_LIMITS.maxUncompressedBytes,
      'maxUncompressedBytes',
    ),
    maxCompressionRatio: pick(
      limits?.maxCompressionRatio,
      RUNTIME_ARCHIVE_DEFAULT_LIMITS.maxCompressionRatio,
      'maxCompressionRatio',
    ),
  };
}

/** 导出给 provisioner 复用：清单限额同样按「非法即配置错误」拒绝。 */
export function normalizeRuntimeArchiveLimits(
  limits?: RuntimeArchiveLimits,
): NormalizedRuntimeArchiveLimits {
  return normalizeLimits(limits);
}

/**
 * 解析中央目录并做**写出前**的全部闸门。返回逐条目计划；任何违规直接抛。
 *
 * 为什么先解析再写：重复条目、压缩比、条目类型这些是**整包**性质，逐条目写到一半
 * 才发现就只剩「谁覆盖谁」这一种收场；路径逃逸同理（一旦 `path.join(targetDir, name)`
 * 参与运算，决策权就交给了平台语义）。
 */
function parseArchive(buffer: Buffer, limits: NormalizedRuntimeArchiveLimits): ParsedArchiveEntry[] {
  const eocdOffset = findEocd(buffer);
  const entryCount = readU16(buffer, eocdOffset + 10);
  const centralSize = readU32(buffer, eocdOffset + 12);
  const centralOffset = readU32(buffer, eocdOffset + 16);

  if (centralOffset === 0xffffffff || entryCount === 0xffff || centralSize === 0xffffffff) {
    throw fail('zip64_unsupported', 'EOCD 使用 ZIP64 哨兵值，本解压器不支持 ZIP64');
  }
  if (centralOffset + centralSize > buffer.length) {
    throw fail('bad_archive', '中央目录越出归档范围（归档被截断）');
  }

  const entries: ParsedArchiveEntry[] = [];
  const duplicateKeys = new Set<string>();
  let cursor = centralOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (readU32(buffer, cursor) !== SIG_CENTRAL) {
      throw fail('bad_archive', `中央目录记录 ${String(index)} 缺失或已损坏`);
    }
    const flags = readU16(buffer, cursor + 8);
    const method = readU16(buffer, cursor + 10);
    const crc32 = readU32(buffer, cursor + 16);
    const compressedSize = readU32(buffer, cursor + 20);
    const uncompressedSize = readU32(buffer, cursor + 24);
    const nameLength = readU16(buffer, cursor + 28);
    const extraLength = readU16(buffer, cursor + 30);
    const commentLength = readU16(buffer, cursor + 32);
    const externalAttrs = readU32(buffer, cursor + 38);
    const localOffset = readU32(buffer, cursor + 42);
    const nameStart = cursor + CENTRAL_HEADER_SIZE;
    const extraStart = nameStart + nameLength;
    if (extraStart + extraLength > buffer.length) {
      throw fail('bad_archive', '中央目录条目名越过归档范围');
    }
    const rawName = buffer.toString('utf8', nameStart, extraStart);

    if ((flags & ZIPFLAG_ENCRYPTED) !== 0) {
      throw fail('encrypted_entry', `条目 ${rawName} 已加密（GP flag bit0），本解压器不支持加密归档`);
    }
    assertNoZip64Extra(buffer, extraStart, extraStart + extraLength, rawName);
    if (method !== 0 && method !== 8) {
      throw fail(
        'unsupported_method',
        `条目 ${rawName} 使用了压缩方法 ${String(method)}（只支持 stored(0)/deflate(8)，请用 deflate 重新打包）`,
      );
    }

    const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\');
    const unixMode = (externalAttrs >>> 16) & 0xffff;
    const unixType = unixMode & UNIX_FILE_TYPE_MASK;
    if (unixType === UNIX_TYPE_SYMLINK) {
      throw fail('symlink_entry', `归档包含符号链接条目：${rawName}`);
    }
    if (unixType !== 0 && unixType !== UNIX_TYPE_REGULAR && unixType !== UNIX_TYPE_DIRECTORY) {
      throw fail('non_regular_entry', `归档包含非普通文件条目（mode 0o${unixType.toString(8)}）：${rawName}`);
    }

    const segmentSource = rawName.endsWith('/') || rawName.endsWith('\\') ? rawName.slice(0, -1) : rawName;
    const relativePath = normalizeArchiveRelativePath(segmentSource);
    if (relativePath === null) {
      throw fail(
        'path_traversal',
        `归档条目名不安全（NUL / 绝对路径 / 盘符 / ".." / 反斜杠逃逸）：${JSON.stringify(rawName)}`,
      );
    }
    if (relativePath === '') {
      throw fail('path_traversal', `归档条目名为空：${JSON.stringify(rawName)}`);
    }
    for (const segment of relativePath.split('/')) {
      const stem = segment.split('.')[0].toLowerCase();
      if (WINDOWS_RESERVED_DEVICE_NAMES.has(stem)) {
        throw fail('path_traversal', `归档条目使用了 Windows 保留设备名：${rawName}`);
      }
    }

    const duplicateKey = archiveDuplicateKey(isDirectory ? relativePath + '/' : relativePath);
    if (duplicateKeys.has(duplicateKey)) {
      throw fail('duplicate_entry', `归档中存在解压到同一目标的重复条目：${rawName}`);
    }
    duplicateKeys.add(duplicateKey);

    if (uncompressedSize > limits.maxEntryBytes) {
      throw fail(
        'too_large',
        `条目 ${rawName} 声明 ${String(uncompressedSize)} 字节（单文件上限 ${String(limits.maxEntryBytes)}）`,
      );
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > limits.maxCompressionRatio) {
      throw fail(
        'compression_ratio',
        `条目 ${rawName} 压缩比 ${(uncompressedSize / compressedSize).toFixed(1)} 超过上限 ${String(limits.maxCompressionRatio)}`,
      );
    }

    entries.push({
      name: rawName,
      relativePath,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      localOffset,
      isDirectory,
      mode: unixMode & 0o777,
    });
    cursor = extraStart + extraLength + commentLength;
  }

  if (entries.length > limits.maxEntries) {
    throw fail(
      'too_large',
      `归档声明 ${String(entries.length)} 个条目（上限 ${String(limits.maxEntries)}）`,
    );
  }

  // 整包总量与压缩比：按**声明值**汇总，在写出任何字节之前判定。
  let declaredUncompressed = 0;
  let declaredCompressed = 0;
  for (const entry of entries) {
    declaredUncompressed += entry.uncompressedSize;
    declaredCompressed += entry.compressedSize;
  }
  if (declaredUncompressed > limits.maxUncompressedBytes) {
    throw fail(
      'too_large',
      `归档声明未压缩总字节 ${String(declaredUncompressed)}（上限 ${String(limits.maxUncompressedBytes)}）`,
    );
  }
  if (declaredCompressed > 0 && declaredUncompressed / declaredCompressed > limits.maxCompressionRatio) {
    throw fail(
      'compression_ratio',
      `归档整体压缩比 ${(declaredUncompressed / declaredCompressed).toFixed(1)} 超过上限 ${String(limits.maxCompressionRatio)}`,
    );
  }

  return entries;
}

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
  const rel = path.relative(rootReal, candidateReal);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

/** 读条目的原始（仍压缩的）字节；本地头的 name/extra 长度可能与中央目录不同，必须读本地头。 */
function entryPayload(buffer: Buffer, entry: ParsedArchiveEntry): Buffer {
  if (entry.localOffset + LOCAL_HEADER_SIZE > buffer.length) {
    throw fail('bad_archive', `条目 ${entry.name} 缺少本地文件头（归档被截断）`);
  }
  if (readU32(buffer, entry.localOffset) !== SIG_LOCAL) {
    throw fail('bad_archive', `条目 ${entry.name} 的本地文件头签名非法`);
  }
  const nameLength = readU16(buffer, entry.localOffset + 26);
  const extraLength = readU16(buffer, entry.localOffset + 28);
  const dataStart = entry.localOffset + LOCAL_HEADER_SIZE + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataStart > buffer.length || dataEnd > buffer.length) {
    throw fail('bad_archive', `条目 ${entry.name} 的数据越出归档范围（归档被截断）`);
  }
  return buffer.subarray(dataStart, dataEnd);
}

/**
 * 解出条目内容。`maxOutputLength` 钉在**声明**的未压缩尺寸上：一个声明 1KB 实际
 * 10GB 的条目会让 zlib 抛错，而不是把磁盘写满。
 */
function inflateEntry(payload: Buffer, entry: ParsedArchiveEntry, limits: NormalizedRuntimeArchiveLimits): Buffer {
  if (entry.method === 0) {
    if (payload.length !== entry.uncompressedSize) {
      throw fail(
        'bad_archive',
        `stored 条目 ${entry.name} 声明 ${String(entry.uncompressedSize)} 字节但实际 ${String(payload.length)}`,
      );
    }
    return Buffer.from(payload);
  }
  let output: Buffer;
  try {
    output = zlib.inflateRawSync(payload, {
      maxOutputLength: Math.min(Math.max(entry.uncompressedSize, 1), limits.maxEntryBytes),
    });
  } catch (err) {
    throw fail(
      'bad_archive',
      `条目 ${entry.name} 与其声明的尺寸不符或已损坏：${errText(err)}`,
    );
  }
  if (output.length !== entry.uncompressedSize) {
    throw fail(
      'bad_archive',
      `条目 ${entry.name} 声明 ${String(entry.uncompressedSize)} 字节但解出 ${String(output.length)}`,
    );
  }
  return output;
}

interface WriteContext {
  readonly root: string;
  readonly rootReal: string;
  readonly limits: NormalizedRuntimeArchiveLimits;
  readonly signal: AbortSignal | undefined;
  /** 相对 targetDir 的已写出路径（失败清理用）。 */
  readonly written: string[];
  readonly files: ExtractedArchiveFile[];
  totalBytes: number;
}

/** 逐文件落盘：父目录复核 → 末级排他创建 → 写入 → fsync → close。 */
async function writeArchiveFile(
  ctx: WriteContext,
  entry: ParsedArchiveEntry,
  content: Buffer,
  sha256: string,
): Promise<ExtractedArchiveFile> {
  if (ctx.signal?.aborted === true) throw fail('cancelled', '归档解压已被取消');
  const target = path.join(ctx.root, ...entry.relativePath.split('/'));
  const parent = path.dirname(target);
  await mkdir(parent, { recursive: true });

  // realpath 复核：path.resolve 是纯字符串操作，对「父目录在断言之后被换成符号链接」零防护。
  let parentReal: string;
  try {
    parentReal = await realpath(parent);
  } catch (err) {
    throw fail('path_traversal', `条目 ${entry.name}：无法解析父目录 ${parent}：${errText(err)}`);
  }
  if (!isInsideRoot(ctx.rootReal, parentReal)) {
    throw fail('path_traversal', `条目 ${entry.name} 会被写到目标目录之外：${target}`);
  }

  let targetExists = false;
  try {
    const existing = await lstat(target);
    targetExists = true;
    if (existing.isSymbolicLink()) {
      throw fail('path_traversal', `条目 ${entry.name} 的落盘目标已是符号链接，拒绝跟随写入`);
    }
  } catch (err) {
    if (err instanceof RuntimeArchiveError) throw err;
    if (errnoCode(err) !== 'ENOENT') {
      throw fail('disk', `条目 ${entry.name}：无法检查落盘目标 ${target}：${errText(err)}`);
    }
  }
  if (targetExists) {
    throw fail('duplicate_entry', `条目 ${entry.name} 的落盘目标已存在，拒绝覆盖：${target}`);
  }

  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(target, 'wx');
    await handle.write(content);
    await handle.sync();
    await handle.close();
    handle = undefined;
  } catch (err) {
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch {
        /* 已关闭 */
      }
    }
    try {
      await unlink(target);
    } catch {
      /* 没写成 / 已被清理：都不是本路径的失败面 */
    }
    if (errnoCode(err) === 'EEXIST') {
      throw fail('duplicate_entry', `条目 ${entry.name} 的落盘目标已存在，拒绝覆盖`);
    }
    throw fail('disk', `条目 ${entry.name} 落盘失败：${errText(err)}`);
  }

  // 权限位（Chromium 的可执行文件必须保留 +x，否则 playwright 起进程会 EACCES）。
  // 落地失败不改写"内容已校验通过"这一事实：Windows 上 chmod 语义本就有限。
  if (entry.mode !== 0) {
    try {
      await chmod(target, entry.mode);
    } catch {
      /* 权限位落地失败不是内容失败 */
    }
  }

  ctx.written.push(entry.relativePath);
  return { path: entry.relativePath, bytes: content.length, sha256 };
}

/**
 * 解压 zip 字节到 `options.targetDir`，返回逐文件 `{path, bytes, sha256}`。
 *
 * 顺序：结构/加密/ZIP64/方法/类型/路径/重复/限额（**全部在写出前**）→ 逐条目
 * mkdir 或落盘（过程中按**实际**字节再查单文件与总量上限）→ CRC 与声明尺寸核对。
 * 任何失败：删掉本次已写出的文件（不递归删 targetDir，那是调用方的 staging），
 * 然后抛 `RuntimeArchiveError`。
 */
export async function extractZipArchive(
  buffer: Buffer,
  options: ExtractZipOptions,
): Promise<RuntimeArchiveExtraction> {
  if (!Buffer.isBuffer(buffer)) {
    throw fail('config', 'extractZipArchive 需要 Buffer（收到非 Buffer 值）');
  }
  if (!options || typeof options.targetDir !== 'string' || options.targetDir.trim() === '') {
    throw fail('config', 'extractZipArchive 缺 targetDir');
  }
  const limits = normalizeLimits(options);
  const entries = parseArchive(buffer, limits);

  const root = path.resolve(options.targetDir);
  let rootReal: string;
  try {
    await mkdir(root, { recursive: true });
    rootReal = await realpath(root);
  } catch (err) {
    throw fail('disk', `创建/解析解压目标目录失败：${errText(err)}`);
  }

  const ctx: WriteContext = {
    root,
    rootReal,
    limits,
    signal: options.signal,
    written: [],
    files: [],
    totalBytes: 0,
  };

  try {
    for (const entry of entries) {
      if (options.signal?.aborted === true) throw fail('cancelled', '归档解压已被取消');
      if (entry.isDirectory) {
        const dirTarget = path.join(root, ...entry.relativePath.split('/'));
        await mkdir(dirTarget, { recursive: true });
        continue;
      }
      const content = inflateEntry(entryPayload(buffer, entry), entry, limits);
      if (content.length > limits.maxEntryBytes) {
        throw fail(
          'too_large',
          `条目 ${entry.name} 解压后 ${String(content.length)} 字节（单文件上限 ${String(limits.maxEntryBytes)}）`,
        );
      }
      ctx.totalBytes += content.length;
      if (ctx.totalBytes > limits.maxUncompressedBytes) {
        throw fail(
          'too_large',
          `已解压总字节 ${String(ctx.totalBytes)} 超过上限 ${String(limits.maxUncompressedBytes)}`,
        );
      }
      const actualCrc = crc32Of(content);
      if (actualCrc !== entry.crc32) {
        throw fail(
          'checksum_mismatch',
          `条目 ${entry.name} 的 CRC32 与中央目录声明不符（期望 ${entry.crc32.toString(16)}，实际 ${actualCrc.toString(16)}）`,
        );
      }
      const sha256 = createHash('sha256').update(content).digest('hex');
      const written = await writeArchiveFile(ctx, entry, content, sha256);
      ctx.files.push(written);
    }
  } catch (err) {
    // 只删本次写出的文件：targetDir 可能是调用方的 staging，递归删除会越权。
    for (const writtenPath of ctx.written) {
      try {
        await unlink(path.join(root, ...writtenPath.split('/')));
      } catch {
        /* 清理失败不掩盖原始违规 */
      }
    }
    throw err;
  }

  return {
    files: ctx.files,
    totalBytes: ctx.totalBytes,
    entries: entries.length,
  };
}

/**
 * 逐文件比对清单声明：每个声明都必须解出、sha256 与（可选的）sizeBytes 一致。
 *
 * 多出的（未声明的）文件不算失败——清单是**子集**声明（如只钉关键二进制），但调用方
 * 会把 `extraPaths` 记入日志，避免「清单漏了一堆文件却无声」。声明了却解不出 = 失败：
 * 这说明归档与清单不是同一份产物。
 */
export function verifyExtractedArchive(
  files: readonly ExtractedArchiveFile[],
  contents: readonly ArchiveContentExpectation[],
): ArchiveContentVerdict {
  const byPath = new Map<string, ExtractedArchiveFile>();
  for (const file of files) {
    const key = normalizeArchiveRelativePath(file.path);
    if (key === null || key === '') return { ok: false, message: `解压结果含非法相对路径：${file.path}` };
    byPath.set(key, file);
  }
  for (const expected of contents) {
    const key = normalizeArchiveRelativePath(expected.path);
    if (key === null || key === '') {
      return { ok: false, message: `清单声明了非法归档路径：${String(expected.path)}` };
    }
    const expectedSha = normalizeArchiveSha256(expected.sha256);
    if (expectedSha === null) {
      return { ok: false, message: `清单为 ${key} 声明的 sha256 非法` };
    }
    const actual = byPath.get(key);
    if (!actual) {
      return { ok: false, message: `归档里没有清单声明的文件：${key}` };
    }
    if (actual.sha256 !== expectedSha) {
      return {
        ok: false,
        message: `解压文件 sha256 与清单不符：${key}（期望 ${expectedSha}，实际 ${actual.sha256}）`,
      };
    }
    if (typeof expected.sizeBytes === 'number' && actual.bytes !== expected.sizeBytes) {
      return {
        ok: false,
        message: `解压文件字节数与清单不符：${key}（期望 ${String(expected.sizeBytes)}，实际 ${String(actual.bytes)}）`,
      };
    }
  }
  const declared = new Set<string>();
  for (const expected of contents) {
    const key = normalizeArchiveRelativePath(expected.path);
    if (key !== null) declared.add(key);
  }
  const extraPaths: string[] = [];
  for (const key of byPath.keys()) {
    if (!declared.has(key)) extraPaths.push(key);
  }
  return { ok: true, extraPaths };
}

/* ───────────────────── 供 provisioner 使用的目录换入助手 ───────────────────── */

/**
 * 把已校验的 staging 解压树换入 revision 目录（或其中的 `target` 子目录）。
 *
 *   · `target === ''`：归档根就是 revision 目录 ⇒ 逐顶层子项 rename（每个子项一次
 *     原子 rename）；同名顶层项被本次解压接管（removed 里如实回报，调用方记日志）。
 *   · `target !== ''`：全部内容进 `target` 子目录 ⇒ `rm -rf` 旧目标后一次
 *     `rename(stagingRoot, finalDir)`，是单次原子换入。
 *
 * 失败时尽力把本次已迁移的子项挪回 staging，便于调用方统一清理；**不承诺**恢复被接管的
 * 旧解压树（下一次 ensure 会重新解压，readyDir 不会因此变成半成品）。
 */
export interface ArchiveSwapResult {
  readonly movedPaths: readonly string[];
  /** 被接管（先删后迁）的既有同名顶层项；非目录时调用方应记 warn（可能是清单冲突）。 */
  readonly removedPaths: readonly string[];
}

export async function swapExtractedArchive(options: {
  readonly stagingRoot: string;
  /** 换入目标目录本体（target='' 时是 revision 目录；否则调用方已拼好 revision/target）。 */
  readonly finalDir: string;
  /** 清单里的 target（'' = 归档根就是 revision 目录）。 */
  readonly target: string;
}): Promise<ArchiveSwapResult> {
  const { stagingRoot, finalDir, target } = options;
  if (target === '') {
    await mkdir(finalDir, { recursive: true });
    const children = await readdir(stagingRoot, { withFileTypes: true });
    const moved: string[] = [];
    const removed: string[] = [];
    try {
      for (const child of children) {
        const source = path.join(stagingRoot, child.name);
        const destination = path.join(finalDir, child.name);
        let existing: fs.Stats | null = null;
        try {
          existing = await lstat(destination);
        } catch (err) {
          if (errnoCode(err) !== 'ENOENT') {
            throw fail('disk', `检查换入目标失败：${destination}（${errText(err)}）`);
          }
        }
        if (existing !== null) {
          await rm(destination, { recursive: true, force: true });
          removed.push(child.name);
        }
        await rename(source, destination);
        moved.push(child.name);
      }
    } catch (err) {
      for (const name of moved.reverse()) {
        try {
          await rename(path.join(finalDir, name), path.join(stagingRoot, name));
        } catch {
          /* 回挪失败不改写主结果：staging 已不完整，下一次 ensure 会重建 */
        }
      }
      throw err;
    }
    return { movedPaths: moved, removedPaths: removed };
  }

  // finalDir 已由调用方按 target 拼好：这里只做「删旧 → 一次 rename」，不重复拼路径。
  const destination = finalDir;
  try {
    await mkdir(path.dirname(destination), { recursive: true });
    let existing: fs.Stats | null = null;
    try {
      existing = await lstat(destination);
    } catch (err) {
      if (errnoCode(err) !== 'ENOENT') {
        throw fail('disk', `检查换入目标失败：${destination}（${errText(err)}）`);
      }
    }
    if (existing !== null) await rm(destination, { recursive: true, force: true });
    await rename(stagingRoot, destination);
  } catch (err) {
    if (err instanceof RuntimeArchiveError) throw err;
    throw fail('disk', `归档解压结果换入失败：${errText(err)}`);
  }
  return { movedPaths: [target], removedPaths: [] };
}
