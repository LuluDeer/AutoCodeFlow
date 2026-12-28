// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2344 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { inflateRawSync, inflateSync } from "node:zlib";

import { extractFileExtension } from "./agent-attachments.constants";
import { redactAttachmentText } from "./agent-attachments.redactor";

/**
 * 零外部依赖、防 Zip-Bomb / Zip-Slip 的多格式企业文档安全提取器。
 *
 * 支持格式：
 *  - `.docx`：读取 `word/document.xml`（及页眉/页脚），还原标题、段落、表格与 XML 实体为 Markdown；
 *  - `.xlsx`：读取 `workbook.xml` / `_rels` / `sharedStrings.xml` / `sheet*.xml`，输出工作表清单与 GFM 表格预览，支持按 `sheetName` 定向提取；
 *  - `.pptx`：按页码数值顺序读取 `ppt/slides/slide*.xml`（及演讲者备注），输出 `## Slide N` Markdown；
 *  - `.zip`：严格校验路径穿越与压缩炸弹后输出文件清单及前序文本/日志/JSON/MD 摘录；
 *  - `.pdf`：安全解压无压缩与 `FlateDecode` 文本流（支持 `BT..ET`、`Tj`/`TJ`、`'`/`"`、UTF-16BE 及基础 ToUnicode CMap），加密或扫描件返回降级元信息；
 *  - `.csv` / `.tsv`：RFC-4180 结构化表头与行列统计解析。
 *
 * 安全不变量：
 *  - 所有提取文本在返回前强制经过 `redactAttachmentText` 凭据脱敏；
 *  - 所有解压操作均在 zlib 层加 `maxOutputLength` 与压缩比硬上限，防止伪造头部引发内存耗尽。
 */

export const ZIP_DEFAULT_MAX_ENTRIES = 200;
export const ZIP_DEFAULT_MAX_TOTAL_UNCOMPRESSED_BYTES = 10 * 1024 * 1024;
export const ZIP_DEFAULT_MAX_SINGLE_ENTRY_BYTES = 5 * 1024 * 1024;
export const ZIP_DEFAULT_MAX_COMPRESSION_RATIO = 100;

export const EXTRACTOR_DEFAULT_MAX_OUTPUT_CHARS = 120_000;
export const XLSX_DEFAULT_PREVIEW_ROWS_ALL_SHEETS = 40;
export const XLSX_DEFAULT_PREVIEW_ROWS_SINGLE_SHEET = 200;
export const XLSX_MAX_COLUMNS = 100;
export const XLSX_MAX_SCAN_ROWS = 5_000;

export const ZIP_BUNDLE_MAX_EXCERPT_FILES = 25;
export const ZIP_BUNDLE_MAX_CHARS_PER_FILE = 10_000;

export const PDF_MAX_STREAMS = 200;
export const PDF_MAX_PAGES = 200;
export const PDF_MAX_CMAP_ENTRIES = 65_536;
export const PDF_MAX_STREAM_DECOMPRESSED_BYTES = 4 * 1024 * 1024;
export const PDF_MAX_TOTAL_DECOMPRESSED_BYTES = 10 * 1024 * 1024;
export const PDF_MAX_COMPRESSION_RATIO = 100;

export type ExtractedAttachmentFormat =
  "docx" | "xlsx" | "pptx" | "zip" | "pdf" | "csv";

export type ExtractionStatus =
  "extracted" | "fallback" | "rejected_security" | "unsupported";

export type ZipSecurityReason =
  | "zip_slip"
  | "zip_max_entries"
  | "zip_bomb_total_size"
  | "zip_bomb_entry_size"
  | "zip_bomb_ratio";

export interface SafeZipLimits {
  maxEntries: number;
  maxTotalUncompressedBytes: number;
  maxSingleEntryBytes: number;
  maxCompressionRatio: number;
}

export interface ZipEntryInfo {
  /** 规范化后的安全相对路径（统一 `/` 分隔）。 */
  path: string;
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  isDirectory: boolean;
}

export interface XlsxSheetSummary {
  name: string;
  rowCount: number;
  columnCount: number;
  headers: string[];
}

export interface AttachmentExtractionMeta {
  format: ExtractedAttachmentFormat;
  status: ExtractionStatus;
  truncated?: boolean;
  warnings?: string[];
  pageCount?: number;
  slideCount?: number;
  sheetCount?: number;
  sheets?: XlsxSheetSummary[];
  selectedSheet?: string;
  entryCount?: number;
  extractedEntryCount?: number;
  totalUncompressedBytes?: number;
  rowCount?: number;
  columnCount?: number;
  headers?: string[];
  delimiter?: string;
  encrypted?: boolean;
  scannedOrImageOnly?: boolean;
  securityReason?: ZipSecurityReason | "pdf_bomb";
}

export interface AttachmentExtractionResult {
  /** 脱敏后的可读文本（不支持的二进制格式或安全拦截时为 null）。 */
  text: string | null;
  /** 提取文本是否命中凭据脱敏。 */
  redacted: boolean;
  /** 命中的脱敏规则名（去重升序）。 */
  redactedRules: string[];
  /** 结构化轻量提取元信息（适合直接写入 jsonb metadata）。 */
  meta: AttachmentExtractionMeta | null;
}

export interface ExtractAttachmentOptions {
  filename: string;
  mimeType: string;
  maxOutputChars?: number;
  sheetName?: string;
  zipLimits?: Partial<SafeZipLimits>;
}

export interface StructuredCsvResult {
  delimiter: string;
  headers: string[];
  rowCount: number;
  columnCount: number;
  previewMarkdown: string;
  meta: AttachmentExtractionMeta;
}

export interface QueryFilterOptions {
  offset?: number;
  maxChars: number;
  contextLines?: number;
}

export interface QueryFilterResult {
  content: string;
  offset: number;
  length: number;
  totalChars: number;
  hasMore: boolean;
  nextOffset: number | null;
  matchCount: number;
  matchedLineCount: number;
}

/** ZIP 安全拦截错误（路径穿越 / 条目数超限 / 解压体积超限 / 压缩比异常）。 */
export class ZipSecurityError extends Error {
  readonly reason: ZipSecurityReason;

  constructor(reason: ZipSecurityReason, message: string) {
    super(message);
    this.name = "ZipSecurityError";
    this.reason = reason;
  }
}

/** ZIP 结构损坏或不支持特性错误（非安全攻击，可安全降级）。 */
export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipFormatError";
  }
}

const DEFAULT_ZIP_LIMITS: SafeZipLimits = {
  maxEntries: ZIP_DEFAULT_MAX_ENTRIES,
  maxTotalUncompressedBytes: ZIP_DEFAULT_MAX_TOTAL_UNCOMPRESSED_BYTES,
  maxSingleEntryBytes: ZIP_DEFAULT_MAX_SINGLE_ENTRY_BYTES,
  maxCompressionRatio: ZIP_DEFAULT_MAX_COMPRESSION_RATIO,
};

const ZIP_TEXT_EXCERPT_EXTENSIONS = new Set([
  ".txt",
  ".log",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".ndjson",
  ".yaml",
  ".yml",
  ".xml",
  ".sql",
  ".ini",
  ".conf",
  ".env",
  ".toml",
  ".html",
  ".htm",
  ".css",
  ".js",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".sh",
  ".java",
  ".go",
  ".rs",
  ".rb",
  ".php",
  ".c",
  ".h",
  ".cpp",
  ".properties",
]);

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_MIME =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const ZIP_MIMES = new Set(["application/zip", "application/x-zip-compressed"]);
const PDF_MIME = "application/pdf";
const CSV_MIMES = new Set([
  "text/csv",
  "application/csv",
  "text/tab-separated-values",
]);

// ── 安全 ZIP 解析器 ─────────────────────────────────────────────────────────

const EOCD_SIG = 0x06054b50;
const CD_HEADER_SIG = 0x02014b50;
const LOCAL_HEADER_SIG = 0x04034b50;

/** 校验并规范化 ZIP 条目路径；命中路径穿越、绝对路径或空字节立即抛 `ZipSecurityError`。 */
export function sanitizeZipEntryPath(rawPath: string): string {
  if (!rawPath || rawPath.includes("\0")) {
    throw new ZipSecurityError(
      "zip_slip",
      "ZIP entry path is empty or contains null bytes",
    );
  }
  if (
    rawPath.startsWith("/") ||
    rawPath.startsWith("\\") ||
    /^[a-zA-Z]:/.test(rawPath)
  ) {
    throw new ZipSecurityError(
      "zip_slip",
      `Rejected absolute ZIP entry path: ${rawPath.slice(0, 120)}`,
    );
  }

  const normalized = rawPath.replace(/\\/g, "/");
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (seg === "..") {
      throw new ZipSecurityError(
        "zip_slip",
        `Rejected path-traversal ZIP entry: ${rawPath.slice(0, 120)}`,
      );
    }
  }

  const cleaned = segments.filter((s) => s.length > 0 && s !== ".").join("/");
  if (!cleaned && !normalized.endsWith("/")) {
    throw new ZipSecurityError(
      "zip_slip",
      `Rejected invalid ZIP entry path: ${rawPath.slice(0, 120)}`,
    );
  }
  return normalized.endsWith("/") ? `${cleaned}/` : cleaned;
}

/** 受安全配额约束的只读 ZIP 归档句柄。 */
export class SafeZipArchive {
  private readonly buffer: Buffer;
  private readonly limits: SafeZipLimits;
  readonly entries: readonly ZipEntryInfo[];
  readonly totalDeclaredUncompressedBytes: number;
  private readonly entryByPath = new Map<string, ZipEntryInfo>();
  private readonly entryByLowerPath = new Map<string, ZipEntryInfo>();
  private totalInflatedBytes = 0;

  constructor(
    buffer: Buffer,
    entries: ZipEntryInfo[],
    totalDeclaredUncompressedBytes: number,
    limits: SafeZipLimits,
  ) {
    this.buffer = buffer;
    this.entries = entries;
    this.totalDeclaredUncompressedBytes = totalDeclaredUncompressedBytes;
    this.limits = limits;
    for (const entry of entries) {
      this.entryByPath.set(entry.path, entry);
      this.entryByLowerPath.set(entry.path.toLowerCase(), entry);
    }
  }

  getEntry(entryPath: string): ZipEntryInfo | undefined {
    const normalized = entryPath.replace(/\\/g, "/").replace(/^\/+/, "");
    return (
      this.entryByPath.get(normalized) ??
      this.entryByLowerPath.get(normalized.toLowerCase())
    );
  }

  /** 按安全预算读取并解压单个条目（仅支持 stored=0 / deflate=8）。 */
  readEntryBuffer(entry: ZipEntryInfo): Buffer {
    if (entry.isDirectory) {
      return Buffer.alloc(0);
    }
    if ((entry.flags & 0x01) !== 0) {
      throw new ZipFormatError(
        `Encrypted ZIP entry cannot be read: ${entry.path}`,
      );
    }

    const lfh = entry.localHeaderOffset;
    if (lfh < 0 || lfh + 30 > this.buffer.length) {
      throw new ZipFormatError(`ZIP local header out of bounds: ${entry.path}`);
    }
    if (this.buffer.readUInt32LE(lfh) !== LOCAL_HEADER_SIG) {
      throw new ZipFormatError(
        `Invalid ZIP local header signature: ${entry.path}`,
      );
    }

    const lfhNameLen = this.buffer.readUInt16LE(lfh + 26);
    const lfhExtraLen = this.buffer.readUInt16LE(lfh + 28);
    const dataStart = lfh + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataStart < lfh + 30 || dataEnd > this.buffer.length) {
      throw new ZipFormatError(`ZIP entry data out of bounds: ${entry.path}`);
    }

    const compressedSlice = this.buffer.subarray(dataStart, dataEnd);
    const remainingBudget =
      this.limits.maxTotalUncompressedBytes - this.totalInflatedBytes;
    if (remainingBudget < 0) {
      throw new ZipSecurityError(
        "zip_bomb_total_size",
        `ZIP total uncompressed bytes exceeded limit (${this.limits.maxTotalUncompressedBytes})`,
      );
    }

    if (entry.method === 0) {
      if (compressedSlice.length > this.limits.maxSingleEntryBytes) {
        throw new ZipSecurityError(
          "zip_bomb_entry_size",
          `ZIP entry "${entry.path}" exceeds single-entry byte cap`,
        );
      }
      if (compressedSlice.length > remainingBudget) {
        throw new ZipSecurityError(
          "zip_bomb_total_size",
          `ZIP total uncompressed bytes exceeded limit (${this.limits.maxTotalUncompressedBytes})`,
        );
      }
      this.totalInflatedBytes += compressedSlice.length;
      return Buffer.from(compressedSlice);
    }

    if (entry.method === 8) {
      const entryCap = Math.min(
        this.limits.maxSingleEntryBytes,
        remainingBudget,
      );
      const maxByRatio =
        compressedSlice.length === 0
          ? 0
          : Math.floor(
              compressedSlice.length * this.limits.maxCompressionRatio,
            );
      const effectiveMax = Math.min(entryCap, maxByRatio);

      // Node zlib 中 maxOutputLength=0 不代表 0 字节上限，这里用 1 并在解压后断言 length===0
      const zlibCap = effectiveMax <= 0 ? 1 : effectiveMax;
      let inflated: Buffer;
      try {
        inflated = inflateRawSync(compressedSlice, {
          maxOutputLength: zlibCap,
        });
      } catch (err: unknown) {
        if (isZlibMaxOutputError(err)) {
          if (maxByRatio <= entryCap) {
            throw new ZipSecurityError(
              "zip_bomb_ratio",
              `ZIP entry "${entry.path}" exceeded max compression ratio (${this.limits.maxCompressionRatio}x)`,
            );
          }
          throw new ZipSecurityError(
            "zip_bomb_total_size",
            `ZIP entry "${entry.path}" exceeded uncompressed size cap`,
          );
        }
        throw new ZipFormatError(
          `Failed to inflate ZIP entry "${entry.path}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (effectiveMax <= 0 && inflated.length > 0) {
        throw new ZipSecurityError(
          maxByRatio <= entryCap ? "zip_bomb_ratio" : "zip_bomb_total_size",
          `ZIP entry "${entry.path}" exceeded decompression budget`,
        );
      }
      if (
        compressedSlice.length > 0 &&
        inflated.length / compressedSlice.length >
          this.limits.maxCompressionRatio
      ) {
        throw new ZipSecurityError(
          "zip_bomb_ratio",
          `ZIP entry "${entry.path}" compression ratio exceeded ${this.limits.maxCompressionRatio}x`,
        );
      }
      if (
        this.totalInflatedBytes + inflated.length >
        this.limits.maxTotalUncompressedBytes
      ) {
        throw new ZipSecurityError(
          "zip_bomb_total_size",
          `ZIP total uncompressed bytes exceeded limit (${this.limits.maxTotalUncompressedBytes})`,
        );
      }

      this.totalInflatedBytes += inflated.length;
      return inflated;
    }

    throw new ZipFormatError(
      `Unsupported ZIP compression method ${entry.method} on entry "${entry.path}"`,
    );
  }

  readEntryText(entry: ZipEntryInfo): string {
    return this.readEntryBuffer(entry).toString("utf8");
  }
}

/** 解析 ZIP End-of-Central-Directory 与 Central Directory，并强制执行所有安全上限。 */
export function parseSafeZip(
  buffer: Buffer,
  overrideLimits?: Partial<SafeZipLimits>,
): SafeZipArchive {
  const limits: SafeZipLimits = {
    ...DEFAULT_ZIP_LIMITS,
    ...overrideLimits,
  };

  if (buffer.length < 22) {
    throw new ZipFormatError("Buffer is too small to be a valid ZIP archive");
  }

  const eocdOffset = findZipEocdOffset(buffer);
  if (eocdOffset < 0) {
    throw new ZipFormatError(
      "ZIP End-of-Central-Directory signature not found",
    );
  }

  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    entryCount === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new ZipFormatError("ZIP64 archives are not supported");
  }

  if (entryCount > limits.maxEntries) {
    throw new ZipSecurityError(
      "zip_max_entries",
      `ZIP contains ${entryCount} entries, exceeding max allowed ${limits.maxEntries}`,
    );
  }

  if (cdOffset + cdSize > eocdOffset) {
    throw new ZipFormatError("ZIP Central Directory bounds are invalid");
  }

  const entries: ZipEntryInfo[] = [];
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  let declaredTotalUncompressed = 0;

  while (pos < cdEnd) {
    if (entries.length >= limits.maxEntries) {
      throw new ZipSecurityError(
        "zip_max_entries",
        `ZIP Central Directory exceeds max allowed ${limits.maxEntries} entries`,
      );
    }
    if (pos + 46 > cdEnd) {
      throw new ZipFormatError("Truncated ZIP Central Directory entry header");
    }
    if (buffer.readUInt32LE(pos) !== CD_HEADER_SIG) {
      throw new ZipFormatError("Invalid ZIP Central Directory entry signature");
    }

    const flags = buffer.readUInt16LE(pos + 8);
    const method = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);

    const recordEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdEnd) {
      throw new ZipFormatError(
        "ZIP Central Directory entry extends past CD end",
      );
    }

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new ZipFormatError("ZIP64 entry sizes are not supported");
    }

    const rawName = buffer
      .subarray(pos + 46, pos + 46 + nameLen)
      .toString("utf8");
    const safePath = sanitizeZipEntryPath(rawName);
    const isDirectory = safePath.endsWith("/");

    if (!isDirectory) {
      if (uncompressedSize > limits.maxSingleEntryBytes) {
        throw new ZipSecurityError(
          "zip_bomb_entry_size",
          `ZIP entry "${safePath}" declares ${uncompressedSize} bytes, exceeding cap ${limits.maxSingleEntryBytes}`,
        );
      }

      declaredTotalUncompressed += uncompressedSize;
      if (declaredTotalUncompressed > limits.maxTotalUncompressedBytes) {
        throw new ZipSecurityError(
          "zip_bomb_total_size",
          `ZIP declares ${declaredTotalUncompressed} total uncompressed bytes, exceeding cap ${limits.maxTotalUncompressedBytes}`,
        );
      }

      if (method === 8) {
        if (compressedSize === 0 && uncompressedSize > 0) {
          throw new ZipSecurityError(
            "zip_bomb_ratio",
            `ZIP entry "${safePath}" has zero compressed size with non-zero uncompressed size`,
          );
        }
        if (
          compressedSize > 0 &&
          uncompressedSize / compressedSize > limits.maxCompressionRatio
        ) {
          throw new ZipSecurityError(
            "zip_bomb_ratio",
            `ZIP entry "${safePath}" compression ratio (${Math.round(uncompressedSize / compressedSize)}x) exceeds ${limits.maxCompressionRatio}x`,
          );
        }
      }
    }

    entries.push({
      path: safePath,
      method,
      flags,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDirectory,
    });

    pos = recordEnd;
  }

  return new SafeZipArchive(buffer, entries, declaredTotalUncompressed, limits);
}

function findZipEocdOffset(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - 65_557);
  let fallback = -1;

  for (let pos = buffer.length - 22; pos >= minOffset; pos--) {
    if (buffer.readUInt32LE(pos) !== EOCD_SIG) continue;
    const commentLen = buffer.readUInt16LE(pos + 20);
    if (pos + 22 + commentLen === buffer.length) {
      return pos;
    }
    if (fallback < 0) {
      const cdSize = buffer.readUInt32LE(pos + 12);
      const cdOffset = buffer.readUInt32LE(pos + 16);
      if (
        cdOffset + cdSize <= pos &&
        (cdSize === 0 ||
          (cdOffset + 4 <= buffer.length &&
            buffer.readUInt32LE(cdOffset) === CD_HEADER_SIG))
      ) {
        fallback = pos;
      }
    }
  }
  return fallback;
}

function isZlibMaxOutputError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; message?: string };
  if (e.code === "ERR_BUFFER_TOO_LARGE") return true;
  if (
    typeof e.message === "string" &&
    /maxOutputLength|Cannot create a Buffer larger/i.test(e.message)
  ) {
    return true;
  }
  return false;
}

// ── XML 解析与 Markdown 格式化辅助 ───────────────────────────────────────────

export function decodeXmlEntities(input: string): string {
  if (!input || !input.includes("&")) return input;
  return input
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_full, hex: string) => {
      const cp = parseInt(hex, 16);
      return safeFromCodePoint(cp);
    })
    .replace(/&#(\d{1,7});/g, (_full, dec: string) => {
      const cp = parseInt(dec, 10);
      return safeFromCodePoint(cp);
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function safeFromCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return "";
  if (cp >= 0xd800 && cp <= 0xdfff) return "";
  try {
    return String.fromCodePoint(cp);
  } catch {
    return "";
  }
}

function parseXmlAttributes(tagHeader: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(tagHeader)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

function escapeMarkdownCell(raw: string): string {
  return raw
    .replace(/\r?\n+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function renderMarkdownTable(
  headers: string[],
  rows: string[][],
  maxCols: number = XLSX_MAX_COLUMNS,
): string {
  const colCount = Math.min(
    maxCols,
    Math.max(headers.length, ...rows.map((r) => r.length), 1),
  );
  const safeHeaders: string[] = [];
  for (let i = 0; i < colCount; i++) {
    const h = escapeMarkdownCell(headers[i] ?? "");
    safeHeaders.push(h || `Col ${i + 1}`);
  }
  const lines: string[] = [
    `| ${safeHeaders.join(" | ")} |`,
    `| ${safeHeaders.map(() => "---").join(" | ")} |`,
  ];
  for (const row of rows) {
    const cells: string[] = [];
    for (let i = 0; i < colCount; i++) {
      cells.push(escapeMarkdownCell(row[i] ?? ""));
    }
    lines.push(`| ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

function clampOutputText(
  text: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  return {
    text: `${text.slice(0, maxChars)}\n\n_(Extracted output truncated at ${maxChars} chars.)_`,
    truncated: true,
  };
}

function finalizeRedactedExtraction(
  rawText: string,
  meta: AttachmentExtractionMeta,
  maxOutputChars: number,
): AttachmentExtractionResult {
  const normalized = rawText
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const bounded = clampOutputText(normalized, maxOutputChars);
  const redaction = redactAttachmentText(bounded.text);
  const finalMeta: AttachmentExtractionMeta = {
    ...meta,
    ...(bounded.truncated ? { truncated: true } : {}),
  };
  return {
    text: redaction.text,
    redacted: redaction.redacted,
    redactedRules: redaction.matchedRules,
    meta: finalMeta,
  };
}

// ── DOCX 提取器 ─────────────────────────────────────────────────────────────

function extractDocxParagraph(pXml: string): string {
  const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(pXml);
  const style = (styleMatch?.[1] ?? "").toLowerCase();
  const isListItem = /<w:numPr\b/i.test(pXml);

  // 按顺序提取 <w:t>、<w:tab/>、<w:br/>、<w:cr/>，跳过删除修订 <w:delText>
  const tokenRe =
    /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab(?:\s[^>]*)?\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/gi;
  const parts: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(pXml)) !== null) {
    if (m[1] !== undefined) {
      parts.push(decodeXmlEntities(m[1]));
    } else if (/^<w:tab/i.test(m[0])) {
      parts.push("\t");
    } else {
      parts.push("\n");
    }
  }

  const text = parts
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  if (!text) return "";

  if (style === "title" || style === "heading1" || style === "1") {
    return `# ${text}`;
  }
  if (style === "subtitle" || style === "heading2" || style === "2") {
    return `## ${text}`;
  }
  if (style === "heading3" || style === "3") {
    return `### ${text}`;
  }
  if (/^heading[4-6]$/.test(style)) {
    return `#### ${text}`;
  }
  if (isListItem) {
    return `- ${text}`;
  }
  return text;
}

function extractDocxTable(tblXml: string): string {
  const rows: string[][] = [];
  const trRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRe.exec(tblXml)) !== null) {
    const rowXml = trMatch[1];
    const cells: string[] = [];
    const tcRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/gi;
    let tcMatch: RegExpExecArray | null;
    while ((tcMatch = tcRe.exec(rowXml)) !== null) {
      const cellParagraphs: string[] = [];
      const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi;
      let pMatch: RegExpExecArray | null;
      while ((pMatch = pRe.exec(tcMatch[1])) !== null) {
        const line = extractDocxParagraph(pMatch[0]).replace(/^#{1,4}\s+/, "");
        if (line) cellParagraphs.push(line);
      }
      cells.push(cellParagraphs.join(" "));
    }
    if (cells.length > 0 && cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }

  if (rows.length === 0) return "";
  if (rows.length === 1) {
    return renderMarkdownTable(rows[0], []);
  }
  return renderMarkdownTable(rows[0], rows.slice(1));
}

/** 线性扫描 Word XML，按原文顺序提取顶层段落与表格（避免表格内段落重复输出）。 */
function extractDocxXmlBlocks(xml: string): string[] {
  const blocks: string[] = [];
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*)<\/w:body>/i.exec(xml);
  const scope = bodyMatch ? bodyMatch[1] : xml;

  let cursor = 0;
  while (cursor < scope.length) {
    const nextTbl = findNextTagOpen(scope, "w:tbl", cursor);
    const nextP = findNextTagOpen(scope, "w:p", cursor);

    if (nextTbl < 0 && nextP < 0) break;

    if (nextTbl >= 0 && (nextP < 0 || nextTbl < nextP)) {
      const endTbl = findMatchingTagClose(scope, "w:tbl", nextTbl);
      if (endTbl < 0) break;
      const md = extractDocxTable(scope.slice(nextTbl, endTbl));
      if (md) blocks.push(md);
      cursor = endTbl;
    } else {
      const endP = findMatchingTagClose(scope, "w:p", nextP);
      if (endP < 0) break;
      const md = extractDocxParagraph(scope.slice(nextP, endP));
      if (md) blocks.push(md);
      cursor = endP;
    }
  }
  return blocks;
}

function findNextTagOpen(xml: string, tagName: string, from: number): number {
  const prefix = `<${tagName}`;
  let idx = xml.indexOf(prefix, from);
  while (idx >= 0) {
    const ch = xml[idx + prefix.length];
    if (
      ch === ">" ||
      ch === " " ||
      ch === "\t" ||
      ch === "\r" ||
      ch === "\n" ||
      ch === "/"
    ) {
      return idx;
    }
    idx = xml.indexOf(prefix, idx + prefix.length);
  }
  return -1;
}

function findMatchingTagClose(
  xml: string,
  tagName: string,
  openPos: number,
): number {
  const gt = xml.indexOf(">", openPos);
  if (gt < 0) return -1;
  if (xml[gt - 1] === "/") {
    return gt + 1;
  }

  const closeTag = `</${tagName}>`;
  let depth = 1;
  let pos = gt + 1;

  while (pos < xml.length && depth > 0) {
    const nextOpen = findNextTagOpen(xml, tagName, pos);
    const nextClose = xml.indexOf(closeTag, pos);
    if (nextClose < 0) return -1;

    if (nextOpen >= 0 && nextOpen < nextClose) {
      const openGt = xml.indexOf(">", nextOpen);
      if (openGt < 0) return -1;
      if (xml[openGt - 1] !== "/") {
        depth++;
      }
      pos = openGt + 1;
    } else {
      depth--;
      pos = nextClose + closeTag.length;
    }
  }
  return depth === 0 ? pos : -1;
}

function extractDocxFromArchive(
  archive: SafeZipArchive,
  maxOutputChars: number,
): AttachmentExtractionResult {
  const warnings: string[] = [];
  const docEntry = archive.getEntry("word/document.xml");
  if (!docEntry) {
    return finalizeRedactedExtraction(
      "DOCX archive does not contain word/document.xml.",
      {
        format: "docx",
        status: "fallback",
        warnings: ["Missing word/document.xml"],
      },
      maxOutputChars,
    );
  }

  const sections: string[] = [];

  // 1. 可选页眉
  const headerEntries = archive.entries
    .filter((e) => !e.isDirectory && /^word\/header\d*\.xml$/i.test(e.path))
    .sort((a, b) => naturalCompare(a.path, b.path));
  for (const h of headerEntries.slice(0, 5)) {
    try {
      const hBlocks = extractDocxXmlBlocks(archive.readEntryText(h));
      if (hBlocks.length > 0) {
        sections.push(`> Header: ${hBlocks.join(" | ")}`);
      }
    } catch (err) {
      warnings.push(
        `Skipped ${h.path}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 2. 正文
  const mainXml = archive.readEntryText(docEntry);
  sections.push(...extractDocxXmlBlocks(mainXml));

  // 3. 可选脚注/页脚
  const extraEntries = archive.entries
    .filter(
      (e) =>
        !e.isDirectory && /^word\/(?:footnotes|footer\d*)\.xml$/i.test(e.path),
    )
    .sort((a, b) => naturalCompare(a.path, b.path));
  for (const extra of extraEntries.slice(0, 5)) {
    try {
      const eBlocks = extractDocxXmlBlocks(archive.readEntryText(extra));
      if (eBlocks.length > 0) {
        const label = extra.path.includes("footnote") ? "Footnotes" : "Footer";
        sections.push(`> ${label}: ${eBlocks.join(" | ")}`);
      }
    } catch (err) {
      warnings.push(
        `Skipped ${extra.path}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const combined = sections.join("\n\n");
  if (!combined.trim()) {
    return finalizeRedactedExtraction(
      "DOCX document contains no extractable text.",
      {
        format: "docx",
        status: "fallback",
        ...(warnings.length > 0 ? { warnings } : {}),
      },
      maxOutputChars,
    );
  }

  return finalizeRedactedExtraction(
    combined,
    {
      format: "docx",
      status: "extracted",
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    maxOutputChars,
  );
}

// ── XLSX 提取器 ─────────────────────────────────────────────────────────────

interface ParsedXlsxSheet {
  name: string;
  targetPath: string;
  rowCount: number;
  columnCount: number;
  headers: string[];
  previewRows: string[][];
  totalParsedRows: number;
}

function columnLettersToIndex(letters: string): number {
  let idx = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    idx = idx * 26 + (code - 64);
  }
  return idx - 1;
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siRe = /<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/gi;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRe.exec(xml)) !== null) {
    const tRe = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/gi;
    const pieces: string[] = [];
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRe.exec(siMatch[1])) !== null) {
      pieces.push(decodeXmlEntities(tMatch[1]));
    }
    strings.push(pieces.join(""));
  }
  return strings;
}

function parseWorkbookRelationships(xml: string): Map<string, string> {
  const map = new Map<string, string>();
  const relRe = /<(?:\w+:)?Relationship\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = relRe.exec(xml)) !== null) {
    const attrs = parseXmlAttributes(m[1]);
    const id = attrs.Id ?? attrs.id;
    const target = attrs.Target ?? attrs.target;
    if (!id || !target) continue;
    const cleaned = normalizeOoxmlRelTarget("xl", target);
    if (cleaned) map.set(id, cleaned);
  }
  return map;
}

function normalizeOoxmlRelTarget(baseDir: string, target: string): string {
  const normalized = target.replace(/\\/g, "/");
  if (normalized.startsWith("/")) {
    return normalized.slice(1);
  }
  const parts = `${baseDir}/${normalized}`.split("/");
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (resolved.length === 0) return "";
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join("/");
}

function parseWorkbookSheets(
  workbookXml: string,
  rels: Map<string, string>,
): Array<{ name: string; targetPath: string }> {
  const sheets: Array<{ name: string; targetPath: string }> = [];
  const sheetRe = /<(?:\w+:)?sheet\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  let index = 0;
  while ((m = sheetRe.exec(workbookXml)) !== null) {
    index++;
    const attrs = parseXmlAttributes(m[1]);
    const name = (attrs.name ?? `Sheet${index}`).trim() || `Sheet${index}`;
    const rId = attrs["r:id"] ?? attrs.id ?? "";
    const targetPath =
      (rId ? rels.get(rId) : undefined) ?? `xl/worksheets/sheet${index}.xml`;
    sheets.push({ name, targetPath });
  }
  return sheets;
}

function parseWorksheetXml(
  xml: string,
  sharedStrings: readonly string[],
  maxPreviewRows: number,
): Omit<ParsedXlsxSheet, "name" | "targetPath"> {
  const nonEmptyRows: string[][] = [];
  let rowCount = 0;
  let columnCount = 0;

  const rowRe = /<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/gi;
  let rowMatch: RegExpExecArray | null;
  let scannedRows = 0;

  while (
    (rowMatch = rowRe.exec(xml)) !== null &&
    scannedRows < XLSX_MAX_SCAN_ROWS
  ) {
    scannedRows++;
    const rowBody = rowMatch[1];
    const rowCells: string[] = [];
    let autoCol = 0;

    const cellRe = /<(?:\w+:)?c\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowBody)) !== null) {
      const attrs = parseXmlAttributes(cellMatch[1]);
      const inner = cellMatch[2] ?? "";

      let colIdx = autoCol;
      if (attrs.r) {
        const refMatch = /^([A-Za-z]+)\d+$/.exec(attrs.r);
        if (refMatch) {
          const parsedCol = columnLettersToIndex(refMatch[1]);
          if (parsedCol >= 0) colIdx = parsedCol;
        }
      }
      autoCol = colIdx + 1;

      if (colIdx >= XLSX_MAX_COLUMNS) continue;

      const value = extractWorksheetCellValue(
        attrs.t ?? "",
        inner,
        sharedStrings,
      );
      while (rowCells.length <= colIdx) {
        rowCells.push("");
      }
      rowCells[colIdx] = value;
    }

    // 去除行尾空白列
    while (rowCells.length > 0 && rowCells[rowCells.length - 1] === "") {
      rowCells.pop();
    }
    if (rowCells.length === 0) continue;

    rowCount++;
    if (rowCells.length > columnCount) {
      columnCount = rowCells.length;
    }
    if (nonEmptyRows.length < maxPreviewRows + 1) {
      nonEmptyRows.push(rowCells);
    }
  }

  const headers = nonEmptyRows.length > 0 ? nonEmptyRows[0] : [];
  const previewRows = nonEmptyRows.length > 1 ? nonEmptyRows.slice(1) : [];

  return {
    rowCount,
    columnCount,
    headers,
    previewRows,
    totalParsedRows: nonEmptyRows.length,
  };
}

function extractWorksheetCellValue(
  cellType: string,
  innerXml: string,
  sharedStrings: readonly string[],
): string {
  if (!innerXml) return "";

  if (cellType === "inlineStr") {
    const tRe = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/gi;
    const pieces: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = tRe.exec(innerXml)) !== null) {
      pieces.push(decodeXmlEntities(m[1]));
    }
    return pieces.join("").trim();
  }

  const vMatch = /<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/i.exec(
    innerXml,
  );
  if (!vMatch) return "";
  const rawVal = decodeXmlEntities(vMatch[1]).trim();

  if (cellType === "s") {
    const idx = Number.parseInt(rawVal, 10);
    if (Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length) {
      return sharedStrings[idx].trim();
    }
    return "";
  }
  if (cellType === "b") {
    return rawVal === "1" ? "TRUE" : "FALSE";
  }
  return rawVal;
}

function extractXlsxFromArchive(
  archive: SafeZipArchive,
  opts: { maxOutputChars: number; sheetName?: string },
): AttachmentExtractionResult {
  const warnings: string[] = [];
  const sharedStringsEntry = archive.getEntry("xl/sharedStrings.xml");
  let sharedStrings: string[] = [];
  if (sharedStringsEntry) {
    try {
      sharedStrings = parseSharedStringsXml(
        archive.readEntryText(sharedStringsEntry),
      );
    } catch (err) {
      warnings.push(
        `Failed to read sharedStrings.xml: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const relsEntry = archive.getEntry("xl/_rels/workbook.xml.rels");
  const rels = relsEntry
    ? parseWorkbookRelationships(archive.readEntryText(relsEntry))
    : new Map<string, string>();

  const workbookEntry = archive.getEntry("xl/workbook.xml");
  let sheetDefs: Array<{ name: string; targetPath: string }> = [];
  if (workbookEntry) {
    sheetDefs = parseWorkbookSheets(archive.readEntryText(workbookEntry), rels);
  }
  if (sheetDefs.length === 0) {
    // 兜底直接枚举 xl/worksheets/sheet*.xml
    sheetDefs = archive.entries
      .filter(
        (e) =>
          !e.isDirectory && /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.path),
      )
      .sort((a, b) => naturalCompare(a.path, b.path))
      .map((e, i) => ({ name: `Sheet${i + 1}`, targetPath: e.path }));
  }

  if (sheetDefs.length === 0) {
    return finalizeRedactedExtraction(
      "XLSX workbook contains no readable worksheets.",
      {
        format: "xlsx",
        status: "fallback",
        sheetCount: 0,
        warnings: ["No worksheets found in workbook"],
      },
      opts.maxOutputChars,
    );
  }

  const requestedSheet = opts.sheetName?.trim() || undefined;
  const previewRowLimit = requestedSheet
    ? XLSX_DEFAULT_PREVIEW_ROWS_SINGLE_SHEET
    : XLSX_DEFAULT_PREVIEW_ROWS_ALL_SHEETS;

  const parsedSheets: ParsedXlsxSheet[] = [];
  for (const def of sheetDefs) {
    const entry = archive.getEntry(def.targetPath);
    if (!entry) {
      warnings.push(`Worksheet file missing: ${def.targetPath}`);
      continue;
    }
    const isTarget =
      !requestedSheet ||
      def.name === requestedSheet ||
      def.name.toLowerCase() === requestedSheet.toLowerCase();
    const parsed = parseWorksheetXml(
      archive.readEntryText(entry),
      sharedStrings,
      isTarget ? previewRowLimit : 0,
    );
    parsedSheets.push({
      name: def.name,
      targetPath: def.targetPath,
      ...parsed,
    });
  }

  // 构建 Sheet Manifest
  const outParts: string[] = [];
  outParts.push(`# Workbook Manifest (${parsedSheets.length} sheets)`);
  const manifestRows = parsedSheets.map((s) => [
    s.name,
    String(s.rowCount),
    String(s.columnCount),
    s.headers.slice(0, 12).join(", ") || "(empty)",
  ]);
  outParts.push(
    renderMarkdownTable(["Sheet", "Rows", "Columns", "Headers"], manifestRows),
  );

  let selectedSheetObj: ParsedXlsxSheet | undefined;
  let sheetsToRender = parsedSheets;

  if (requestedSheet) {
    selectedSheetObj =
      parsedSheets.find((s) => s.name === requestedSheet) ??
      parsedSheets.find(
        (s) => s.name.toLowerCase() === requestedSheet.toLowerCase(),
      );
    if (!selectedSheetObj) {
      const available = parsedSheets.map((s) => `"${s.name}"`).join(", ");
      warnings.push(
        `Requested sheet "${requestedSheet}" not found. Available sheets: ${available}`,
      );
      outParts.push(
        `> Requested sheet "${requestedSheet}" was not found. Available sheets: ${available}`,
      );
      sheetsToRender = [];
    } else {
      sheetsToRender = [selectedSheetObj];
    }
  }

  let anySheetTruncated = false;
  for (const sheet of sheetsToRender) {
    outParts.push(
      `## Sheet: ${sheet.name} (${sheet.rowCount} rows x ${sheet.columnCount} cols)`,
    );
    if (sheet.headers.length === 0) {
      outParts.push("_(Empty worksheet)_");
      continue;
    }
    outParts.push(renderMarkdownTable(sheet.headers, sheet.previewRows));
    const shownRows = 1 + sheet.previewRows.length;
    if (sheet.rowCount > shownRows) {
      anySheetTruncated = true;
      outParts.push(
        `_(Showing first ${shownRows} of ${sheet.rowCount} non-empty rows; pass sheetName or query in read_attachment for targeted inspection.)_`,
      );
    }
  }

  const sheetSummaries: XlsxSheetSummary[] = parsedSheets
    .slice(0, 30)
    .map((s) => ({
      name: s.name,
      rowCount: s.rowCount,
      columnCount: s.columnCount,
      headers: s.headers.slice(0, 30),
    }));

  return finalizeRedactedExtraction(
    outParts.join("\n\n"),
    {
      format: "xlsx",
      status: "extracted",
      sheetCount: parsedSheets.length,
      sheets: sheetSummaries,
      ...(selectedSheetObj ? { selectedSheet: selectedSheetObj.name } : {}),
      ...(anySheetTruncated ? { truncated: true } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    opts.maxOutputChars,
  );
}

/** 直接对 XLSX 二进制 Buffer 执行定向提取（供 `read_attachment` 按 `sheetName` 实时回读）。 */
export function extractXlsxDocument(
  buffer: Buffer,
  opts?: {
    sheetName?: string;
    maxOutputChars?: number;
    zipLimits?: Partial<SafeZipLimits>;
  },
): AttachmentExtractionResult {
  const maxOutputChars =
    opts?.maxOutputChars ?? EXTRACTOR_DEFAULT_MAX_OUTPUT_CHARS;
  try {
    const archive = parseSafeZip(buffer, opts?.zipLimits);
    return extractXlsxFromArchive(archive, {
      maxOutputChars,
      sheetName: opts?.sheetName,
    });
  } catch (err) {
    return handleZipExtractionError("xlsx", err);
  }
}

// ── PPTX 提取器 ─────────────────────────────────────────────────────────────

function extractDrawingParagraphs(xmlFragment: string): string[] {
  const lines: string[] = [];
  const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = pRe.exec(xmlFragment)) !== null) {
    const tokenRe =
      /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:tab(?:\s[^>]*)?\/>|<a:br(?:\s[^>]*)?\/>/gi;
    const pieces: string[] = [];
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tokenRe.exec(pMatch[1])) !== null) {
      if (tMatch[1] !== undefined) {
        pieces.push(decodeXmlEntities(tMatch[1]));
      } else if (/^<a:tab/i.test(tMatch[0])) {
        pieces.push("\t");
      } else {
        pieces.push("\n");
      }
    }
    const line = pieces.join("").trim();
    if (line) lines.push(line);
  }
  return lines;
}

function extractDrawingTable(tblXml: string): string {
  const rows: string[][] = [];
  const trRe = /<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRe.exec(tblXml)) !== null) {
    const cells: string[] = [];
    const tcRe = /<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/gi;
    let tcMatch: RegExpExecArray | null;
    while ((tcMatch = tcRe.exec(trMatch[1])) !== null) {
      cells.push(extractDrawingParagraphs(tcMatch[1]).join(" "));
    }
    if (cells.length > 0 && cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }
  if (rows.length === 0) return "";
  if (rows.length === 1) return renderMarkdownTable(rows[0], []);
  return renderMarkdownTable(rows[0], rows.slice(1));
}

function extractPptxFromArchive(
  archive: SafeZipArchive,
  maxOutputChars: number,
): AttachmentExtractionResult {
  const warnings: string[] = [];
  const slideEntries = archive.entries
    .filter(
      (e) => !e.isDirectory && /^ppt\/slides\/slide(\d+)\.xml$/i.test(e.path),
    )
    .map((entry) => {
      const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(entry.path);
      return { entry, num: m ? Number.parseInt(m[1], 10) : 0 };
    })
    .sort((a, b) => a.num - b.num);

  if (slideEntries.length === 0) {
    return finalizeRedactedExtraction(
      "PPTX presentation contains no slide XML files.",
      {
        format: "pptx",
        status: "fallback",
        slideCount: 0,
        warnings: ["No ppt/slides/slide*.xml entries found"],
      },
      maxOutputChars,
    );
  }

  const sections: string[] = [];

  for (const { entry, num } of slideEntries) {
    let xml: string;
    try {
      xml = archive.readEntryText(entry);
    } catch (err) {
      warnings.push(
        `Skipped ${entry.path}: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }

    let slideTitle = "";
    const bodyBlocks: string[] = [];

    // 1. 提取图形文本框 <p:sp>
    const spRe = /<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/gi;
    let spMatch: RegExpExecArray | null;
    while ((spMatch = spRe.exec(xml)) !== null) {
      const spXml = spMatch[1];
      if (/<p:ph\b[^>]*type="sldNum"/i.test(spXml)) continue;
      const lines = extractDrawingParagraphs(spXml);
      if (lines.length === 0) continue;

      const isTitle =
        !slideTitle && /<p:ph\b[^>]*type="(?:title|ctrTitle)"/i.test(spXml);
      if (isTitle) {
        slideTitle = lines.join(" ").trim();
      } else {
        bodyBlocks.push(lines.join("\n"));
      }
    }

    // 2. 提取幻灯片表格 <a:tbl>
    const tblRe = /<a:tbl\b[^>]*>([\s\S]*?)<\/a:tbl>/gi;
    let tblMatch: RegExpExecArray | null;
    while ((tblMatch = tblRe.exec(xml)) !== null) {
      const tableMd = extractDrawingTable(tblMatch[0]);
      if (tableMd) bodyBlocks.push(tableMd);
    }

    // 3. 若未从 <p:sp> 命中（如组图形内文本），兜底扫描全部段落
    if (!slideTitle && bodyBlocks.length === 0) {
      const fallbackLines = extractDrawingParagraphs(xml);
      if (fallbackLines.length > 0) {
        bodyBlocks.push(fallbackLines.join("\n"));
      }
    }

    // 4. 可选演讲者备注
    const notesEntry = archive.getEntry(`ppt/notesSlides/notesSlide${num}.xml`);
    if (notesEntry) {
      try {
        const notesXml = archive.readEntryText(notesEntry);
        const noteSpRe = /<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/gi;
        const noteLines: string[] = [];
        let nMatch: RegExpExecArray | null;
        while ((nMatch = noteSpRe.exec(notesXml)) !== null) {
          if (/<p:ph\b[^>]*type="sldNum"/i.test(nMatch[1])) continue;
          noteLines.push(...extractDrawingParagraphs(nMatch[1]));
        }
        if (noteLines.length > 0) {
          bodyBlocks.push(`> Speaker Notes: ${noteLines.join(" ")}`);
        }
      } catch {
        // 备注非关键，忽略单项错误
      }
    }

    const heading = slideTitle
      ? `## Slide ${num}: ${slideTitle}`
      : `## Slide ${num}`;
    sections.push(
      bodyBlocks.length > 0
        ? `${heading}\n\n${bodyBlocks.join("\n\n")}`
        : `${heading}\n\n_(No text on this slide)_`,
    );
  }

  return finalizeRedactedExtraction(
    sections.join("\n\n"),
    {
      format: "pptx",
      status: "extracted",
      slideCount: slideEntries.length,
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    maxOutputChars,
  );
}

// ── ZIP 归档包提取器 ────────────────────────────────────────────────────────

function isLikelyBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  if (sampleLen === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = buf[i];
    if (b === 0) return true;
    if (b < 9 || (b > 13 && b < 32)) {
      suspicious++;
    }
  }
  return suspicious / sampleLen > 0.1;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function extractZipBundleFromArchive(
  archive: SafeZipArchive,
  maxOutputChars: number,
): AttachmentExtractionResult {
  const warnings: string[] = [];
  const fileEntries = archive.entries.filter(
    (e) =>
      !e.isDirectory &&
      !e.path.startsWith("__MACOSX/") &&
      !e.path.endsWith("/.DS_Store") &&
      e.path !== ".DS_Store",
  );

  const excerptedPaths = new Set<string>();
  const excerptBlocks: string[] = [];
  let remainingExcerptChars = Math.max(2_000, maxOutputChars - 16_000);
  let truncated = false;

  for (const entry of fileEntries) {
    if (excerptBlocks.length >= ZIP_BUNDLE_MAX_EXCERPT_FILES) {
      truncated = true;
      break;
    }
    if (remainingExcerptChars <= 200) {
      truncated = true;
      break;
    }

    const ext = extractFileExtension(entry.path);
    if (!ZIP_TEXT_EXCERPT_EXTENSIONS.has(ext)) continue;

    let buf: Buffer;
    try {
      buf = archive.readEntryBuffer(entry);
    } catch (err) {
      if (err instanceof ZipSecurityError) {
        throw err;
      }
      warnings.push(
        `Skipped "${entry.path}": ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }

    if (isLikelyBinaryBuffer(buf)) continue;

    const rawText = buf.toString("utf8").replace(/\r\n/g, "\n").trim();
    if (!rawText) continue;

    const perFileBudget = Math.min(
      ZIP_BUNDLE_MAX_CHARS_PER_FILE,
      remainingExcerptChars,
    );
    const slice =
      rawText.length > perFileBudget
        ? `${rawText.slice(0, perFileBudget)}\n_(excerpt truncated at ${perFileBudget}/${rawText.length} chars)_`
        : rawText;
    if (rawText.length > perFileBudget) truncated = true;

    excerptedPaths.add(entry.path);
    excerptBlocks.push(
      `### File: ${entry.path} (${formatByteSize(entry.uncompressedSize)})\n\n${slice}`,
    );
    remainingExcerptChars -= slice.length + 64;
  }

  const outParts: string[] = [];
  outParts.push(
    `# ZIP Archive Manifest (${fileEntries.length} files, ${formatByteSize(archive.totalDeclaredUncompressedBytes)} uncompressed)`,
  );

  if (fileEntries.length === 0) {
    outParts.push("_(Archive is empty)_");
  } else {
    const manifestRows = fileEntries.map((e) => [
      e.path,
      formatByteSize(e.uncompressedSize),
      extractFileExtension(e.path) || "-",
      excerptedPaths.has(e.path) ? "yes" : "no",
    ]);
    outParts.push(
      renderMarkdownTable(["Path", "Size", "Ext", "Excerpted"], manifestRows),
    );
  }

  if (excerptBlocks.length > 0) {
    outParts.push("## Text Excerpts");
    outParts.push(...excerptBlocks);
  }

  return finalizeRedactedExtraction(
    outParts.join("\n\n"),
    {
      format: "zip",
      status: "extracted",
      entryCount: fileEntries.length,
      extractedEntryCount: excerptBlocks.length,
      totalUncompressedBytes: archive.totalDeclaredUncompressedBytes,
      ...(truncated ? { truncated: true } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    maxOutputChars,
  );
}

// ── PDF 最佳努力安全文本提取器 ──────────────────────────────────────────────

interface PdfDecodedStream {
  dict: string;
  data: Buffer;
}

function estimatePdfPageCount(rawLatin1: string): number {
  const pageMatches = rawLatin1.match(/\/Type\s*\/Page\b(?!s)/g);
  if (pageMatches && pageMatches.length > 0) {
    return Math.min(pageMatches.length, PDF_MAX_PAGES);
  }
  const countMatches = [...rawLatin1.matchAll(/\/Count\s+(\d{1,5})\b/g)];
  let maxCount = 0;
  for (const m of countMatches) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n) && n > maxCount) maxCount = n;
  }
  if (maxCount > 0) return Math.min(maxCount, PDF_MAX_PAGES);
  return 1;
}

export function parsePdfToUnicodeCMap(
  cmapText: string,
  targetMap: Map<string, string>,
): void {
  if (targetMap.size >= PDF_MAX_CMAP_ENTRIES) {
    return;
  }

  // beginbfchar ... endbfchar: <srcHex> <dstHex>
  const bfCharRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfCharRe.exec(cmapText)) !== null) {
    if (targetMap.size >= PDF_MAX_CMAP_ENTRIES) {
      return;
    }
    const pairRe = /<([0-9a-fA-F]{2,8})>\s*<([0-9a-fA-F]{2,16})>/g;
    let p: RegExpExecArray | null;
    while ((p = pairRe.exec(m[1])) !== null) {
      if (targetMap.size >= PDF_MAX_CMAP_ENTRIES) {
        return;
      }
      targetMap.set(p[1].toUpperCase(), decodeHexUtf16Be(p[2]));
    }
  }

  // beginbfrange ... endbfrange: <start> <end> <dstStart>
  const bfRangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((m = bfRangeRe.exec(cmapText)) !== null) {
    if (targetMap.size >= PDF_MAX_CMAP_ENTRIES) {
      return;
    }
    const rangeRe =
      /<([0-9a-fA-F]{2,8})>\s*<([0-9a-fA-F]{2,8})>\s*<([0-9a-fA-F]{2,16})>/g;
    let r: RegExpExecArray | null;
    while ((r = rangeRe.exec(m[1])) !== null) {
      if (targetMap.size >= PDF_MAX_CMAP_ENTRIES) {
        return;
      }
      const start = parseInt(r[1], 16);
      const end = parseInt(r[2], 16);
      if (end < start) {
        continue;
      }
      const dstStart = parseInt(r[3], 16);
      const srcWidth = r[1].length;
      const span = Math.min(end - start, 512);
      for (let i = 0; i <= span; i++) {
        if (targetMap.size >= PDF_MAX_CMAP_ENTRIES) {
          return;
        }
        const srcHex = (start + i)
          .toString(16)
          .toUpperCase()
          .padStart(srcWidth, "0");
        targetMap.set(srcHex, safeFromCodePoint(dstStart + i));
      }
    }
  }
}

function decodeHexUtf16Be(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (!clean) return "";
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = Buffer.from(padded, "hex");
  if (bytes.length >= 2 && bytes.length % 2 === 0) {
    let out = "";
    for (let i = 0; i < bytes.length; i += 2) {
      const code = (bytes[i] << 8) | bytes[i + 1];
      if (code >= 0x20 || code === 0x09 || code === 0x0a) {
        out += String.fromCharCode(code);
      }
    }
    return out;
  }
  return bytes.toString("latin1");
}

function decodePdfHexString(
  hexRaw: string,
  cmap: ReadonlyMap<string, string>,
): string {
  const clean = hexRaw.replace(/\s+/g, "").toUpperCase();
  if (!clean) return "";

  if (clean.startsWith("FEFF") && clean.length >= 8) {
    return decodeHexUtf16Be(clean.slice(4));
  }

  if (cmap.size > 0) {
    // 尝试 4 位（2 字节 CID）或 2 位（1 字节）查表
    for (const width of [4, 2]) {
      if (clean.length % width !== 0) continue;
      let hits = 0;
      const chunks: string[] = [];
      for (let i = 0; i < clean.length; i += width) {
        const key = clean.slice(i, i + width);
        const mapped = cmap.get(key);
        if (mapped !== undefined) {
          hits++;
          chunks.push(mapped);
        } else {
          const code = parseInt(key, 16);
          chunks.push(
            code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : "",
          );
        }
      }
      if (hits > 0) return chunks.join("");
    }
  }

  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const buf = Buffer.from(padded, "hex");
  return buf.toString("latin1");
}

function decodePdfLiteralString(raw: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\") {
      bytes.push(raw.charCodeAt(i) & 0xff);
      continue;
    }
    i++;
    if (i >= raw.length) break;
    const esc = raw[i];
    if (esc === "n") bytes.push(0x0a);
    else if (esc === "r") bytes.push(0x0d);
    else if (esc === "t") bytes.push(0x09);
    else if (esc === "b") bytes.push(0x08);
    else if (esc === "f") bytes.push(0x0c);
    else if (esc === "\r") {
      if (raw[i + 1] === "\n") i++;
    } else if (esc === "\n") {
      // 行续接，忽略
    } else if (esc >= "0" && esc <= "7") {
      let oct = esc;
      if (i + 1 < raw.length && raw[i + 1] >= "0" && raw[i + 1] <= "7") {
        oct += raw[++i];
        if (i + 1 < raw.length && raw[i + 1] >= "0" && raw[i + 1] <= "7") {
          oct += raw[++i];
        }
      }
      bytes.push(parseInt(oct, 8) & 0xff);
    } else {
      bytes.push(esc.charCodeAt(0) & 0xff);
    }
  }

  const buf = Buffer.from(bytes);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return decodeHexUtf16Be(buf.subarray(2).toString("hex"));
  }
  const utf8 = buf.toString("utf8");
  if (!utf8.includes("\uFFFD")) return utf8;
  return buf.toString("latin1");
}

/** 线性解析 PDF `BT ... ET` 内容流中的 `Tj`/`TJ`/`'`/`"` 文本算子。 */
function extractTextFromPdfContentStream(
  content: string,
  cmap: ReadonlyMap<string, string>,
): string {
  const outputLines: string[] = [];
  let pos = 0;

  while (pos < content.length) {
    const btIdx = findPdfToken(content, "BT", pos);
    if (btIdx < 0) break;
    const etIdx = findPdfToken(content, "ET", btIdx + 2);
    if (etIdx < 0) break;

    const block = content.slice(btIdx + 2, etIdx);
    const blockText = parsePdfTextBlock(block, cmap);
    if (blockText) outputLines.push(blockText);
    pos = etIdx + 2;
  }

  return outputLines.join("\n");
}

function findPdfToken(text: string, token: string, from: number): number {
  let idx = text.indexOf(token, from);
  while (idx >= 0) {
    const before = idx === 0 ? " " : text[idx - 1];
    const after =
      idx + token.length >= text.length ? " " : text[idx + token.length];
    if (isPdfDelimiterOrSpace(before) && isPdfDelimiterOrSpace(after)) {
      return idx;
    }
    idx = text.indexOf(token, idx + token.length);
  }
  return -1;
}

function isPdfDelimiterOrSpace(ch: string): boolean {
  return (
    ch === " " ||
    ch === "\t" ||
    ch === "\r" ||
    ch === "\n" ||
    ch === "\f" ||
    ch === "(" ||
    ch === ")" ||
    ch === "<" ||
    ch === ">" ||
    ch === "[" ||
    ch === "]" ||
    ch === "/" ||
    ch === "%"
  );
}

function parsePdfTextBlock(
  block: string,
  cmap: ReadonlyMap<string, string>,
): string {
  const parts: string[] = [];
  const operandStack: Array<
    | { kind: "string"; value: string }
    | { kind: "array"; items: Array<string | number> }
    | { kind: "number"; value: number }
  > = [];

  let i = 0;
  const len = block.length;

  const readLiteral = (): string => {
    // block[i] === "("
    i++;
    let depth = 1;
    const start = i;
    while (i < len && depth > 0) {
      const ch = block[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      if (depth > 0) i++;
    }
    const raw = block.slice(start, i);
    if (i < len && block[i] === ")") i++;
    return decodePdfLiteralString(raw);
  };

  const readHex = (): string => {
    // block[i] === "<"
    i++;
    const start = i;
    while (i < len && block[i] !== ">") i++;
    const raw = block.slice(start, i);
    if (i < len && block[i] === ">") i++;
    return decodePdfHexString(raw, cmap);
  };

  while (i < len) {
    const ch = block[i];
    if (
      ch === " " ||
      ch === "\t" ||
      ch === "\r" ||
      ch === "\n" ||
      ch === "\f"
    ) {
      i++;
      continue;
    }
    if (ch === "%") {
      while (i < len && block[i] !== "\n" && block[i] !== "\r") i++;
      continue;
    }
    if (ch === "(") {
      operandStack.push({ kind: "string", value: readLiteral() });
      continue;
    }
    if (ch === "<") {
      if (block[i + 1] === "<") {
        i += 2;
        continue;
      }
      operandStack.push({ kind: "string", value: readHex() });
      continue;
    }
    if (ch === "[") {
      i++;
      const items: Array<string | number> = [];
      while (i < len && block[i] !== "]") {
        const c = block[i];
        if (c === " " || c === "\t" || c === "\r" || c === "\n") {
          i++;
        } else if (c === "(") {
          items.push(readLiteral());
        } else if (c === "<" && block[i + 1] !== "<") {
          items.push(readHex());
        } else {
          const numStart = i;
          while (
            i < len &&
            block[i] !== "]" &&
            block[i] !== "(" &&
            block[i] !== "<" &&
            block[i] !== " " &&
            block[i] !== "\t" &&
            block[i] !== "\r" &&
            block[i] !== "\n"
          ) {
            i++;
          }
          const n = Number(block.slice(numStart, i));
          if (Number.isFinite(n)) items.push(n);
        }
      }
      if (i < len && block[i] === "]") i++;
      operandStack.push({ kind: "array", items });
      continue;
    }
    if (ch === "'" || ch === '"') {
      i++;
      const top = operandStack.pop();
      if (top && top.kind === "string") {
        parts.push("\n", top.value);
      }
      operandStack.length = 0;
      continue;
    }
    if (ch === "/") {
      i++;
      while (i < len && !isPdfDelimiterOrSpace(block[i])) i++;
      continue;
    }

    // 读取数字或算子关键字
    const tokStart = i;
    while (i < len && !isPdfDelimiterOrSpace(block[i])) i++;
    if (i === tokStart) {
      i++;
      continue;
    }
    const tok = block.slice(tokStart, i);
    const numVal = Number(tok);
    if (
      tok !== "" &&
      !Number.isNaN(numVal) &&
      /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(tok)
    ) {
      operandStack.push({ kind: "number", value: numVal });
      continue;
    }

    if (tok === "Tj") {
      const top = operandStack.pop();
      if (top && top.kind === "string") {
        parts.push(top.value);
      }
      operandStack.length = 0;
    } else if (tok === "TJ") {
      const top = operandStack.pop();
      if (top && top.kind === "array") {
        for (const item of top.items) {
          if (typeof item === "string") {
            parts.push(item);
          } else if (item < -120) {
            parts.push(" ");
          }
        }
      }
      operandStack.length = 0;
    } else if (tok === "T*") {
      parts.push("\n");
      operandStack.length = 0;
    } else if (tok === "Td" || tok === "TD") {
      const dy = operandStack[operandStack.length - 1];
      if (dy && dy.kind === "number" && Math.abs(dy.value) > 0.1) {
        parts.push("\n");
      }
      operandStack.length = 0;
    } else {
      operandStack.length = 0;
    }
  }

  return parts
    .join("")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

function isReadableExtractedText(text: string): boolean {
  const compact = text.replace(/\s+/g, "");
  if (compact.length === 0) return false;
  let printable = 0;
  for (let i = 0; i < compact.length; i++) {
    const code = compact.charCodeAt(i);
    if (
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef) ||
      (code >= 0x00a0 && code <= 0x024f)
    ) {
      printable++;
    }
  }
  return printable / compact.length >= 0.6;
}

export function extractPdfDocument(
  buffer: Buffer,
  opts?: { maxOutputChars?: number },
): AttachmentExtractionResult {
  const maxOutputChars =
    opts?.maxOutputChars ?? EXTRACTOR_DEFAULT_MAX_OUTPUT_CHARS;
  const rawLatin1 = buffer.toString("latin1");
  const pageCount = estimatePdfPageCount(rawLatin1);

  if (!rawLatin1.slice(0, 1024).includes("%PDF-")) {
    return finalizeRedactedExtraction(
      `PDF (${buffer.length} bytes) — invalid PDF header; cannot extract text.`,
      {
        format: "pdf",
        status: "fallback",
        warnings: ["Missing %PDF- header"],
      },
      maxOutputChars,
    );
  }

  if (/\/Encrypt\b/.test(rawLatin1)) {
    return finalizeRedactedExtraction(
      `PDF (${pageCount} pages, ${buffer.length} bytes) — encrypted PDF; text extraction unavailable.`,
      {
        format: "pdf",
        status: "fallback",
        pageCount,
        encrypted: true,
      },
      maxOutputChars,
    );
  }

  const warnings: string[] = [];
  const decodedStreams: PdfDecodedStream[] = [];
  let totalDecompressed = 0;
  let streamCount = 0;
  let securityTriggered = false;

  let cursor = 0;
  while (cursor < rawLatin1.length && streamCount < PDF_MAX_STREAMS) {
    const streamIdx = rawLatin1.indexOf("stream", cursor);
    if (streamIdx < 0) break;

    const afterChar = rawLatin1[streamIdx + 6] ?? "";
    const precedingTrimmed = rawLatin1
      .slice(Math.max(0, streamIdx - 64), streamIdx)
      .trimEnd();
    if (
      !precedingTrimmed.endsWith(">>") ||
      (afterChar !== "\r" && afterChar !== "\n")
    ) {
      cursor = streamIdx + 6;
      continue;
    }

    let dataStart = streamIdx + 6;
    if (rawLatin1[dataStart] === "\r" && rawLatin1[dataStart + 1] === "\n") {
      dataStart += 2;
    } else if (rawLatin1[dataStart] === "\n" || rawLatin1[dataStart] === "\r") {
      dataStart += 1;
    }

    const endStreamIdx = rawLatin1.indexOf("endstream", dataStart);
    if (endStreamIdx < 0) break;

    let dataEnd = endStreamIdx;
    if (dataEnd > dataStart && rawLatin1[dataEnd - 1] === "\n") dataEnd--;
    if (dataEnd > dataStart && rawLatin1[dataEnd - 1] === "\r") dataEnd--;

    // 回溯提取前置字典 << ... >>
    const lookbackStart = Math.max(0, streamIdx - 2048);
    const headerSlice = rawLatin1.slice(lookbackStart, streamIdx);
    const dictStart = headerSlice.lastIndexOf("<<");
    const dict = dictStart >= 0 ? headerSlice.slice(dictStart) : "";

    cursor = endStreamIdx + 9;
    streamCount++;

    // 跳过图片与二进制字体流
    if (
      /\/Subtype\s*\/(?:Image|Type1C|OpenType|CIDFontType0C)\b/i.test(dict) ||
      /\/Length1\b/.test(dict)
    ) {
      continue;
    }

    const rawBytes = buffer.subarray(dataStart, dataEnd);
    if (rawBytes.length === 0) continue;

    const hasFlate = /\/FlateDecode\b/.test(dict);
    const hasOtherFilter =
      /\/Filter\b/.test(dict) &&
      !hasFlate &&
      /\/(?:DCTDecode|JPXDecode|CCITTFaxDecode|JBIG2Decode|LZWDecode|RunLengthDecode)\b/.test(
        dict,
      );
    if (hasOtherFilter) continue;

    const remainingBudget =
      PDF_MAX_TOTAL_DECOMPRESSED_BYTES - totalDecompressed;
    if (remainingBudget <= 0) {
      warnings.push("PDF total decompressed stream budget reached");
      break;
    }

    let decoded: Buffer;
    if (hasFlate) {
      const capBySize = Math.min(
        PDF_MAX_STREAM_DECOMPRESSED_BYTES,
        remainingBudget,
      );
      const capByRatio = Math.floor(
        rawBytes.length * PDF_MAX_COMPRESSION_RATIO,
      );
      const effectiveCap = Math.max(1, Math.min(capBySize, capByRatio));
      try {
        decoded = inflateSync(rawBytes, { maxOutputLength: effectiveCap });
      } catch (err) {
        if (isZlibMaxOutputError(err)) {
          securityTriggered = true;
          warnings.push(
            "Blocked PDF stream exceeding decompression ratio/size cap",
          );
          continue;
        }
        // 部分 PDF 缺失 zlib 头部，兜底尝试 raw deflate
        try {
          decoded = inflateRawSync(rawBytes, { maxOutputLength: effectiveCap });
        } catch (rawErr) {
          if (isZlibMaxOutputError(rawErr)) {
            securityTriggered = true;
            warnings.push(
              "Blocked PDF stream exceeding decompression ratio/size cap",
            );
          }
          continue;
        }
      }
      if (
        rawBytes.length > 0 &&
        decoded.length / rawBytes.length > PDF_MAX_COMPRESSION_RATIO
      ) {
        securityTriggered = true;
        warnings.push("Blocked PDF stream exceeding compression ratio cap");
        continue;
      }
    } else {
      if (rawBytes.length > remainingBudget) {
        warnings.push("PDF raw stream exceeded total budget");
        continue;
      }
      decoded = rawBytes;
    }

    totalDecompressed += decoded.length;
    decodedStreams.push({ dict, data: decoded });
  }

  // Pass 1: 收集 ToUnicode CMap
  const cmap = new Map<string, string>();
  for (const s of decodedStreams) {
    const str = s.data.toString("latin1");
    if (str.includes("beginbfchar") || str.includes("beginbfrange")) {
      parsePdfToUnicodeCMap(str, cmap);
    }
  }

  // Pass 2: 提取 BT..ET 文本块
  const extractedParts: string[] = [];
  for (const s of decodedStreams) {
    const str = s.data.toString("latin1");
    if (!str.includes("BT")) continue;
    const text = extractTextFromPdfContentStream(str, cmap);
    if (text && isReadableExtractedText(text)) {
      extractedParts.push(text);
    }
  }

  const combined = extractedParts.join("\n\n").trim();
  if (!combined) {
    const fallbackNote = securityTriggered
      ? `PDF (${pageCount} pages, ${buffer.length} bytes) — stream decompression blocked by safety cap; no safe text extracted.`
      : `PDF (${pageCount} pages, ${buffer.length} bytes) — binary/scanned PDF; no extractable text streams found.`;
    return finalizeRedactedExtraction(
      fallbackNote,
      {
        format: "pdf",
        status: securityTriggered ? "rejected_security" : "fallback",
        pageCount,
        scannedOrImageOnly: !securityTriggered,
        ...(securityTriggered ? { securityReason: "pdf_bomb" } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      },
      maxOutputChars,
    );
  }

  return finalizeRedactedExtraction(
    combined,
    {
      format: "pdf",
      status: "extracted",
      pageCount,
      ...(warnings.length > 0 ? { warnings } : {}),
    },
    maxOutputChars,
  );
}

// ── 结构化 CSV/TSV 解析器 ───────────────────────────────────────────────────

function detectCsvDelimiter(
  text: string,
  filename: string,
  mimeType: string,
): string {
  const ext = extractFileExtension(filename);
  if (ext === ".tsv" || mimeType === "text/tab-separated-values") return "\t";
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const candidates = [",", "\t", ";"];
  let best = ",";
  let bestCount = 0;
  for (const delim of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < firstLine.length; i++) {
      const c = firstLine[i];
      if (c === '"') inQuotes = !inQuotes;
      else if (!inQuotes && c === delim) count++;
    }
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

/** RFC-4180 状态机解析 CSV/TSV，返回表头结构、行列计数与 GFM 预览表。 */
export function extractStructuredCsv(
  rawText: string,
  opts?: { filename?: string; mimeType?: string; maxPreviewRows?: number },
): StructuredCsvResult {
  const filename = opts?.filename ?? "data.csv";
  const mimeType = opts?.mimeType ?? "text/csv";
  const maxPreviewRows = opts?.maxPreviewRows ?? 30;
  const delimiter = detectCsvDelimiter(rawText, filename, mimeType);

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let totalRows = 0;
  let maxCols = 0;

  const commitRow = (): void => {
    row.push(field.trim());
    field = "";
    const isBlank = row.length === 1 && row[0] === "";
    if (!isBlank) {
      totalRows++;
      if (row.length > maxCols) maxCols = row.length;
      if (rows.length < maxPreviewRows + 1) {
        rows.push(row);
      }
    }
    row = [];
  };

  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (rawText[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r") {
      if (rawText[i + 1] === "\n") i++;
      commitRow();
    } else if (ch === "\n") {
      commitRow();
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    commitRow();
  }

  const headers = rows.length > 0 ? rows[0] : [];
  const dataRowCount = Math.max(0, totalRows - (headers.length > 0 ? 1 : 0));
  const previewRows = rows.length > 1 ? rows.slice(1) : [];
  const previewMarkdown =
    headers.length > 0 ? renderMarkdownTable(headers, previewRows) : "";

  const meta: AttachmentExtractionMeta = {
    format: "csv",
    status: "extracted",
    delimiter: delimiter === "\t" ? "\\t" : delimiter,
    rowCount: dataRowCount,
    columnCount: maxCols,
    headers: headers.slice(0, 30),
  };

  return {
    delimiter,
    headers,
    rowCount: dataRowCount,
    columnCount: maxCols,
    previewMarkdown,
    meta,
  };
}

// ── 统一格式识别与分发入口 ──────────────────────────────────────────────────

export function detectExtractableFormat(
  filename: string,
  mimeType: string,
  buffer?: Buffer,
): ExtractedAttachmentFormat | null {
  const ext = extractFileExtension(filename);
  const mime = mimeType.toLowerCase();

  if (mime === DOCX_MIME || ext === ".docx") return "docx";
  if (mime === XLSX_MIME || ext === ".xlsx") return "xlsx";
  if (mime === PPTX_MIME || ext === ".pptx") return "pptx";
  if (ZIP_MIMES.has(mime) || ext === ".zip") return "zip";
  if (mime === PDF_MIME || ext === ".pdf") return "pdf";
  if (CSV_MIMES.has(mime) || ext === ".csv" || ext === ".tsv") return "csv";

  // 兜底按文件头魔数识别（仅当扩展名未明确归类）
  if (buffer && buffer.length >= 5) {
    if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  }
  return null;
}

function handleZipExtractionError(
  format: "docx" | "xlsx" | "pptx" | "zip",
  err: unknown,
): AttachmentExtractionResult {
  if (err instanceof ZipSecurityError) {
    return {
      text: null,
      redacted: false,
      redactedRules: [],
      meta: {
        format,
        status: "rejected_security",
        securityReason: err.reason,
        warnings: [err.message],
      },
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  const redaction = redactAttachmentText(
    `${format.toUpperCase()} document could not be extracted (${msg}).`,
  );
  return {
    text: redaction.text,
    redacted: redaction.redacted,
    redactedRules: redaction.matchedRules,
    meta: {
      format,
      status: "fallback",
      warnings: [msg],
    },
  };
}

/**
 * 多格式文档安全提取统一入口。
 *
 * - 支持 DOCX / XLSX / PPTX / ZIP / PDF / CSV；
 * - 所有成功或降级提取的文本均经过 `redactAttachmentText` 强制凭据脱敏；
 * - 命中 Zip-Slip / Zip-Bomb 安全守卫时返回 `text: null` 与 `status: "rejected_security"`，绝不抛未捕获异常打崩上传。
 */
export function extractAttachmentDocument(
  buffer: Buffer,
  opts: ExtractAttachmentOptions,
): AttachmentExtractionResult {
  const format = detectExtractableFormat(opts.filename, opts.mimeType, buffer);
  if (!format) {
    return { text: null, redacted: false, redactedRules: [], meta: null };
  }

  const maxOutputChars =
    opts.maxOutputChars ?? EXTRACTOR_DEFAULT_MAX_OUTPUT_CHARS;

  if (format === "pdf") {
    return extractPdfDocument(buffer, { maxOutputChars });
  }

  if (format === "csv") {
    const decoded = buffer.toString("utf8");
    const parsed = extractStructuredCsv(decoded, {
      filename: opts.filename,
      mimeType: opts.mimeType,
    });
    return finalizeRedactedExtraction(
      parsed.previewMarkdown || decoded,
      parsed.meta,
      maxOutputChars,
    );
  }

  try {
    const archive = parseSafeZip(buffer, opts.zipLimits);
    if (format === "docx") {
      return extractDocxFromArchive(archive, maxOutputChars);
    }
    if (format === "xlsx") {
      return extractXlsxFromArchive(archive, {
        maxOutputChars,
        sheetName: opts.sheetName,
      });
    }
    if (format === "pptx") {
      return extractPptxFromArchive(archive, maxOutputChars);
    }
    return extractZipBundleFromArchive(archive, maxOutputChars);
  } catch (err) {
    return handleZipExtractionError(format, err);
  }
}

// ── 关键词聚焦摘录过滤器（供 `read_attachment` 的 `query` 参数使用）───────────

/**
 * 在长文本/大文档中按关键词提取带上下文行与章节标题的紧凑摘录，并支持 offset/maxChars 分页。
 */
export function filterAttachmentTextByQuery(
  text: string,
  query: string,
  opts: QueryFilterOptions,
): QueryFilterResult {
  const normalizedQuery = query.trim().toLowerCase();
  const terms = [
    ...new Set(
      normalizedQuery
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0),
    ),
  ];

  const contextLines = opts.contextLines ?? 2;
  const maxChars = Math.max(1, opts.maxChars);
  const requestedOffset = Math.max(0, Math.floor(opts.offset ?? 0));

  if (!text || terms.length === 0) {
    return {
      content: "",
      offset: 0,
      length: 0,
      totalChars: 0,
      hasMore: false,
      nextOffset: null,
      matchCount: 0,
      matchedLineCount: 0,
    };
  }

  const lines = text.split(/\r?\n/);
  const headingAtLine: string[] = new Array<string>(lines.length);
  let currentHeading = "";
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^#{1,3}\s+\S/.test(trimmed)) {
      currentHeading = trimmed;
    }
    headingAtLine[i] = currentHeading;
  }

  const allTermMatches: number[] = [];
  const anyTermMatches: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lower = lines[i].toLowerCase();
    if (terms.length > 1 && terms.every((t) => lower.includes(t))) {
      allTermMatches.push(i);
    } else if (
      lower.includes(normalizedQuery) ||
      terms.some((t) => lower.includes(t))
    ) {
      if (terms.length === 1 || lower.includes(normalizedQuery)) {
        allTermMatches.push(i);
      } else {
        anyTermMatches.push(i);
      }
    }
  }

  const matchedIndices =
    allTermMatches.length > 0 ? allTermMatches : anyTermMatches;

  if (matchedIndices.length === 0) {
    return {
      content: "",
      offset: 0,
      length: 0,
      totalChars: 0,
      hasMore: false,
      nextOffset: null,
      matchCount: 0,
      matchedLineCount: 0,
    };
  }

  // 合并重叠上下文窗口
  const ranges: Array<{ start: number; end: number; hits: number }> = [];
  for (const idx of matchedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(lines.length - 1, idx + contextLines);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
      prev.hits++;
    } else {
      ranges.push({ start, end, hits: 1 });
    }
  }

  const blocks: string[] = [];
  for (const range of ranges) {
    const heading = headingAtLine[range.start];
    const headerLabel = heading
      ? `[${heading} | Lines ${range.start + 1}-${range.end + 1}]`
      : `[Lines ${range.start + 1}-${range.end + 1}]`;
    const snippet = lines.slice(range.start, range.end + 1).join("\n");
    blocks.push(`${headerLabel}\n${snippet}`);
  }

  const fullFiltered = blocks.join("\n---\n");
  const totalChars = fullFiltered.length;
  const safeOffset = Math.min(requestedOffset, totalChars);
  const content = fullFiltered.slice(safeOffset, safeOffset + maxChars);
  const endOffset = safeOffset + content.length;
  const hasMore = endOffset < totalChars;

  return {
    content,
    offset: safeOffset,
    length: content.length,
    totalChars,
    hasMore,
    nextOffset: hasMore ? endOffset : null,
    matchCount: ranges.length,
    matchedLineCount: matchedIndices.length,
  };
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
}
