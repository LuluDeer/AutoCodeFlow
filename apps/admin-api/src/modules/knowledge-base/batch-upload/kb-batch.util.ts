import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  detectExtractableFormat,
  extractAttachmentDocument,
  type ExtractedAttachmentFormat,
} from "../../agent/attachments/attachment-extractor.util";
import {
  chunkDocument,
  type ChunkSpan,
} from "../../kb-retrieval/kb-retrieval.util";
import {
  KB_DOC_CONTENT_MAX_LENGTH,
  KB_DOC_FOLDER_MAX_LENGTH,
  KB_DOC_TAG_MAX_LENGTH,
  KB_DOC_TITLE_MAX_LENGTH,
} from "../dto/kb-doc.dto";
import {
  KB_BATCH_FILENAME_MAX_LENGTH,
  KB_BATCH_MAX_DECODED_BYTES,
  KB_BATCH_MAX_TAGS_PER_DOC,
  type KbFolderTreeNodeDto,
} from "./dto/kb-batch.dto";

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;
const DATA_URL_RE =
  /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?(?:;[^;,]*)*;base64,([\s\S]+)$/i;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:$/;

const MAX_FOLDER_DEPTH = 16;
const BINARY_SAMPLE_BYTES = 8192;

const UNSUPPORTED_BINARY_EXTENSIONS = new Set<string>([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".svgz",
  ".mp3",
  ".wav",
  ".ogg",
  ".mp4",
  ".mov",
  ".avi",
  ".mkv",
  ".webm",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".wasm",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".dmg",
  ".iso",
  ".class",
  ".pyc",
  ".o",
  ".a",
]);

export type KbBatchExtractedFormat =
  ExtractedAttachmentFormat | "markdown" | "text";

export interface KbFolderDocInput {
  folderPath?: string | null;
  folder?: string | null;
  category?: string | null;
  /** Optional aggregated count (defaults to 1 per item). */
  count?: number;
}

export interface KbFolderTreeBuildResult {
  nodes: KbFolderTreeNodeDto[];
  rootDocCount: number;
  totalDocs: number;
  folderCount: number;
}

export interface KbBatchFileInput {
  filename: string;
  mimeType?: string;
  contentText?: string;
  contentBase64?: string;
  /** Optional pre-decoded payload (e.g. multipart file upload). */
  buffer?: Buffer;
}

export interface ExtractBatchFileOptions {
  maxDecodedBytes?: number;
  maxContentChars?: number;
}

export interface KbBatchExtractionSuccess {
  ok: true;
  filename: string;
  format: KbBatchExtractedFormat;
  content: string;
  charCount: number;
  chunks: ChunkSpan[];
  chunkCount: number;
  redacted: boolean;
  warnings: string[];
}

export interface KbBatchExtractionFailure {
  ok: false;
  filename: string;
  error: string;
  warnings: string[];
  securityReason?: string;
}

export type KbBatchExtractionResult =
  KbBatchExtractionSuccess | KbBatchExtractionFailure;

interface MutableFolderNode {
  path: string;
  name: string;
  docCount: number;
  totalDocCount: number;
  childrenMap: Map<string, MutableFolderNode>;
}

function compareFolderNames(a: string, b: string): number {
  const cmp = a.localeCompare(b, "en", {
    numeric: true,
    sensitivity: "base",
  });
  if (cmp !== 0) return cmp;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function normalizePositiveCount(raw: number | undefined): number {
  if (raw === undefined) return 1;
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.floor(raw);
}

function extractExtension(filename: string): string {
  const base = sanitizeBatchFilename(filename);
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return "";
  return base.slice(dotIdx).toLowerCase();
}

function dedupeWarnings(warnings: ReadonlyArray<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const w of warnings) {
    const trimmed = w.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Sanitizes and canonicalizes a KB folder path:
 * - Converts backslashes to forward slashes;
 * - Removes control characters and Windows drive prefixes;
 * - Resolves `.` and `..` segments bounded at root (prevents path traversal);
 * - Strips leading/trailing slashes and collapses duplicate separators;
 * - Clamps depth and total length to `kb_docs.folder` column bounds (500 chars).
 */
export function sanitizeKbFolderPath(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(CONTROL_CHARS_RE, "").replace(/\\/g, "/").trim();
  if (!cleaned) return "";

  const segments: string[] = [];
  for (const rawPart of cleaned.split("/")) {
    const part = rawPart.trim();
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segments.length > 0) {
        segments.pop();
      }
      continue;
    }
    if (segments.length === 0 && WINDOWS_DRIVE_RE.test(part)) {
      continue;
    }
    if (segments.length >= MAX_FOLDER_DEPTH) {
      break;
    }
    segments.push(part);
  }

  if (segments.length === 0) return "";

  let joined = segments.join("/");
  if (joined.length > KB_DOC_FOLDER_MAX_LENGTH) {
    joined = joined.slice(0, KB_DOC_FOLDER_MAX_LENGTH).replace(/\/+$/, "");
  }
  return joined;
}

/**
 * Transforms flat folder/category paths into a sorted nested tree:
 * `{ path, name, docCount, totalDocCount, children[] }`.
 *
 * - Empty / root-level docs are aggregated into `rootDocCount` (no empty-path node).
 * - Path traversal (`..`) and slash irregularities are sanitized before insertion.
 */
export function buildKbFolderTree(
  docs: ReadonlyArray<KbFolderDocInput>,
): KbFolderTreeBuildResult {
  const roots = new Map<string, MutableFolderNode>();
  let rootDocCount = 0;
  let totalDocs = 0;
  let folderCount = 0;

  for (const doc of docs) {
    const weight = normalizePositiveCount(doc.count);
    if (weight <= 0) continue;

    totalDocs += weight;
    const rawPath = doc.folderPath ?? doc.folder ?? doc.category ?? "";
    const normalized = sanitizeKbFolderPath(rawPath);
    if (!normalized) {
      rootDocCount += weight;
      continue;
    }

    const parts = normalized.split("/");
    let currentMap = roots;
    let currentPath = "";
    let leafNode: MutableFolderNode | null = null;

    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      let node = currentMap.get(part);
      if (!node) {
        node = {
          path: currentPath,
          name: part,
          docCount: 0,
          totalDocCount: 0,
          childrenMap: new Map<string, MutableFolderNode>(),
        };
        currentMap.set(part, node);
        folderCount += 1;
      }
      node.totalDocCount += weight;
      leafNode = node;
      currentMap = node.childrenMap;
    }

    if (leafNode) {
      leafNode.docCount += weight;
    }
  }

  const finalize = (
    map: Map<string, MutableFolderNode>,
  ): KbFolderTreeNodeDto[] => {
    return [...map.values()]
      .sort((a, b) => compareFolderNames(a.name, b.name))
      .map((node) => ({
        path: node.path,
        name: node.name,
        docCount: node.docCount,
        totalDocCount: node.totalDocCount,
        children: finalize(node.childrenMap),
      }));
  };

  return {
    nodes: finalize(roots),
    rootDocCount,
    totalDocs,
    folderCount,
  };
}

/**
 * Strips directory components and control characters from an incoming filename.
 */
export function sanitizeBatchFilename(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  const normalized = raw
    .replace(CONTROL_CHARS_RE, "")
    .replace(/\\/g, "/")
    .trim();
  if (!normalized) return "";
  const parts = normalized.split("/").filter((p) => p.length > 0);
  const base = (parts[parts.length - 1] ?? "").trim();
  if (!base || base === "." || base === "..") return "";
  return base.slice(0, KB_BATCH_FILENAME_MAX_LENGTH);
}

/**
 * Derives a clean, secret-scrubbed document title within `kb_docs.title` bounds (200 chars).
 */
export function deriveDocTitle(
  filename: string,
  explicitTitle?: string | null,
): string {
  const safeExplicit =
    typeof explicitTitle === "string"
      ? sanitizeSecrets(explicitTitle.replace(CONTROL_CHARS_RE, " "))
          .replace(/\s+/g, " ")
          .trim()
      : "";
  if (safeExplicit) {
    return safeExplicit.slice(0, KB_DOC_TITLE_MAX_LENGTH);
  }

  const base = sanitizeBatchFilename(filename);
  const dotIdx = base.lastIndexOf(".");
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const cleanedStem = sanitizeSecrets(stem)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, KB_DOC_TITLE_MAX_LENGTH);
  return cleanedStem || "Untitled Document";
}

/**
 * Normalizes and deduplicates tag arrays within `kb_docs` bounds.
 */
export function normalizeBatchTags(
  ...sources: Array<ReadonlyArray<string> | undefined>
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of sources) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (typeof raw !== "string") continue;
      const cleaned = raw
        .replace(CONTROL_CHARS_RE, "")
        .trim()
        .slice(0, KB_DOC_TAG_MAX_LENGTH);
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      out.push(cleaned);
      if (out.length >= KB_BATCH_MAX_TAGS_PER_DOC) {
        return out;
      }
    }
  }
  return out;
}

/**
 * Decodes raw base64 or `data:<mime>;base64,<payload>` strictly with pre-allocation size bounds.
 */
export function decodeStrictBatchBase64(
  raw: string,
  maxDecodedBytes: number = KB_BATCH_MAX_DECODED_BYTES,
):
  | { ok: true; buffer: Buffer; mimeHint?: string }
  | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Base64 payload is empty." };
  }

  let mimeHint: string | undefined;
  let payload = trimmed;
  const dataUrlMatch = DATA_URL_RE.exec(trimmed);
  if (dataUrlMatch) {
    mimeHint = dataUrlMatch[1]?.trim() || undefined;
    payload = dataUrlMatch[2] ?? "";
  }

  const cleaned = payload.replace(/\s+/g, "");
  if (!cleaned) {
    return { ok: false, error: "Base64 payload is empty." };
  }
  if (cleaned.length % 4 !== 0 || !STRICT_BASE64_RE.test(cleaned)) {
    return { ok: false, error: "Malformed base64 content." };
  }

  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  const estimatedBytes = (cleaned.length * 3) / 4 - padding;
  if (estimatedBytes > maxDecodedBytes) {
    const maxMiB = Math.round((maxDecodedBytes / (1024 * 1024)) * 10) / 10;
    return {
      ok: false,
      error: `Decoded file exceeds maximum size limit of ${maxMiB} MiB.`,
    };
  }

  const buffer = Buffer.from(cleaned, "base64");
  if (buffer.length > maxDecodedBytes) {
    const maxMiB = Math.round((maxDecodedBytes / (1024 * 1024)) * 10) / 10;
    return {
      ok: false,
      error: `Decoded file exceeds maximum size limit of ${maxMiB} MiB.`,
    };
  }
  if (buffer.length === 0) {
    return { ok: false, error: "Decoded file payload is empty." };
  }
  return { ok: true, buffer, mimeHint };
}

/**
 * Heuristic guard preventing raw binary blobs from being stored as plain UTF-8 text.
 */
export function isLikelyBinaryContent(buf: Buffer): boolean {
  const len = Math.min(buf.length, BINARY_SAMPLE_BYTES);
  if (len === 0) return false;

  let suspicious = 0;
  for (let i = 0; i < len; i += 1) {
    const byte = buf[i];
    if (byte === 0) return true;
    const isAllowedControl =
      byte === 9 || byte === 10 || byte === 13 || byte === 12 || byte === 8;
    if (byte < 32 && !isAllowedControl) {
      suspicious += 1;
    }
  }
  return suspicious / len > 0.1;
}

/**
 * Extracts, sanitizes, and chunks a single batch-uploaded file.
 *
 * - Supports UTF-8 text / Markdown / CSV directly (`contentText`) or base64 / raw Buffer
 *   (`.pdf`, `.docx`, `.xlsx`, `.pptx`, `.zip`, `.csv`, `.md`, `.txt`, etc.);
 * - Enforces decoded payload size <= 5 MiB (configurable);
 * - Delegates container/document formats to `attachment-extractor.util.ts` (zip-bomb /
 *   zip-slip / pdf-bomb hardened, zero external deps);
 * - Scrubs credentials via `sanitizeSecrets` and splits chunks via `chunkDocument`.
 */
export function extractBatchFileContent(
  file: KbBatchFileInput,
  opts: ExtractBatchFileOptions = {},
): KbBatchExtractionResult {
  const maxDecodedBytes = opts.maxDecodedBytes ?? KB_BATCH_MAX_DECODED_BYTES;
  const maxContentChars = opts.maxContentChars ?? KB_DOC_CONTENT_MAX_LENGTH;
  const safeFilename = sanitizeBatchFilename(file.filename);
  const displayFilename = safeFilename || String(file.filename ?? "").trim();

  if (!safeFilename) {
    return {
      ok: false,
      filename: displayFilename || "unknown",
      error: "Invalid or empty filename.",
      warnings: [],
    };
  }

  let buffer: Buffer;
  let effectiveMime = (file.mimeType ?? "").trim().toLowerCase();
  let cameFromText = false;

  if (file.buffer && Buffer.isBuffer(file.buffer)) {
    if (file.buffer.length === 0) {
      return {
        ok: false,
        filename: safeFilename,
        error: "Uploaded file is empty.",
        warnings: [],
      };
    }
    if (file.buffer.length > maxDecodedBytes) {
      const maxMiB = Math.round((maxDecodedBytes / (1024 * 1024)) * 10) / 10;
      return {
        ok: false,
        filename: safeFilename,
        error: `Uploaded file exceeds maximum size limit of ${maxMiB} MiB.`,
        warnings: [],
      };
    }
    buffer = file.buffer;
  } else if (
    typeof file.contentBase64 === "string" &&
    file.contentBase64.trim().length > 0
  ) {
    const decoded = decodeStrictBatchBase64(
      file.contentBase64,
      maxDecodedBytes,
    );
    if ("error" in decoded) {
      return {
        ok: false,
        filename: safeFilename,
        error: decoded.error,
        warnings: [],
      };
    }
    buffer = decoded.buffer;
    if (!effectiveMime && decoded.mimeHint) {
      effectiveMime = decoded.mimeHint.toLowerCase();
    }
  } else if (typeof file.contentText === "string") {
    const byteLength = Buffer.byteLength(file.contentText, "utf8");
    if (byteLength === 0) {
      return {
        ok: false,
        filename: safeFilename,
        error: "Text content is empty.",
        warnings: [],
      };
    }
    if (byteLength > maxDecodedBytes) {
      const maxMiB = Math.round((maxDecodedBytes / (1024 * 1024)) * 10) / 10;
      return {
        ok: false,
        filename: safeFilename,
        error: `Text content exceeds maximum size limit of ${maxMiB} MiB.`,
        warnings: [],
      };
    }
    buffer = Buffer.from(file.contentText, "utf8");
    cameFromText = true;
  } else {
    return {
      ok: false,
      filename: safeFilename,
      error: "File content is missing (provide contentText or contentBase64).",
      warnings: [],
    };
  }

  const ext = extractExtension(safeFilename);
  const warnings: string[] = [];
  let rawText: string;
  let format: KbBatchExtractedFormat;
  let alreadyRedacted = false;
  let extractorTruncated = false;

  const detectedFormat = detectExtractableFormat(
    safeFilename,
    effectiveMime,
    buffer,
  );

  if (detectedFormat) {
    const extracted = extractAttachmentDocument(buffer, {
      filename: safeFilename,
      mimeType: effectiveMime,
      maxOutputChars: maxContentChars + 1024,
    });
    if (extracted.meta?.warnings?.length) {
      warnings.push(...extracted.meta.warnings);
    }

    const status = extracted.meta?.status;
    if (status === "rejected_security") {
      const reason = extracted.meta?.securityReason ?? "security_policy";
      return {
        ok: false,
        filename: safeFilename,
        error: `Security guard rejected file (${reason}).`,
        warnings: dedupeWarnings(warnings),
        securityReason: reason,
      };
    }

    if (status !== "extracted" || !extracted.text || !extracted.text.trim()) {
      const detail =
        extracted.meta?.warnings?.[0] ||
        (extracted.meta?.encrypted
          ? "Encrypted PDF cannot be ingested."
          : extracted.meta?.scannedOrImageOnly
            ? "Scanned or image-only PDF contains no extractable text."
            : `Unable to extract readable text from ${detectedFormat.toUpperCase()} file.`);
      return {
        ok: false,
        filename: safeFilename,
        error: sanitizeSecrets(detail, { maxLength: 300 }),
        warnings: dedupeWarnings(warnings),
      };
    }

    rawText = extracted.text;
    format = detectedFormat;
    alreadyRedacted = extracted.redacted;
    extractorTruncated = Boolean(extracted.meta?.truncated);
  } else {
    if (!cameFromText) {
      if (UNSUPPORTED_BINARY_EXTENSIONS.has(ext)) {
        return {
          ok: false,
          filename: safeFilename,
          error: `Unsupported binary file format (${ext}).`,
          warnings: [],
        };
      }
      if (isLikelyBinaryContent(buffer)) {
        return {
          ok: false,
          filename: safeFilename,
          error: "Binary file format is not supported for text ingestion.",
          warnings: [],
        };
      }
    }

    rawText = buffer.toString("utf8");
    if (rawText.charCodeAt(0) === 0xfeff) {
      rawText = rawText.slice(1);
    }
    rawText = rawText.replace(/\r\n/g, "\n");
    format =
      ext === ".md" || ext === ".markdown" || effectiveMime === "text/markdown"
        ? "markdown"
        : "text";
  }

  const scrubbed = sanitizeSecrets(rawText);
  const redacted = alreadyRedacted || scrubbed !== rawText;
  if (redacted) {
    warnings.push(
      "Sensitive credentials or tokens were redacted during ingestion.",
    );
  }

  let finalContent = scrubbed.trim();
  if (!finalContent) {
    return {
      ok: false,
      filename: safeFilename,
      error: "Extracted document content is empty.",
      warnings: dedupeWarnings(warnings),
    };
  }

  if (finalContent.length > maxContentChars) {
    finalContent =
      finalContent.slice(0, Math.max(1, maxContentChars - 1)) + "…";
    warnings.push(
      `Content truncated to ${maxContentChars} characters to fit knowledge base limits.`,
    );
  } else if (extractorTruncated) {
    warnings.push(
      `Content truncated to ${maxContentChars} characters during extraction.`,
    );
  }

  const chunks = chunkDocument(finalContent);
  if (chunks.length === 0) {
    return {
      ok: false,
      filename: safeFilename,
      error: "Document produced no indexable text chunks.",
      warnings: dedupeWarnings(warnings),
    };
  }

  return {
    ok: true,
    filename: safeFilename,
    format,
    content: finalContent,
    charCount: finalContent.length,
    chunks,
    chunkCount: chunks.length,
    redacted,
    warnings: dedupeWarnings(warnings),
  };
}
