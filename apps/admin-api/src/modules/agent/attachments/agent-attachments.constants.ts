/**
 * W44-6（r78 G1）：会话附件配额、类型分类、MIME 白名单与文件名规范化常量。
 */

export const ATTACHMENT_KINDS = [
  "text",
  "image",
  "document",
  "binary",
] as const;
export type AgentAttachmentKind = (typeof ATTACHMENT_KINDS)[number];

/** 单文件最大字节数：5 MiB（防止撑爆数据库）。 */
export const ATTACHMENT_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** 单会话最多附件数：20 个。 */
export const ATTACHMENT_MAX_FILES_PER_SESSION = 20;
/** 单会话附件累计最大字节数：20 MiB。 */
export const ATTACHMENT_MAX_SESSION_TOTAL_BYTES = 20 * 1024 * 1024;

export const ATTACHMENT_MAX_FILENAME_LENGTH = 255;
export const ATTACHMENT_MAX_MIME_LENGTH = 128;

/** `read_attachment` 工具默认/最小/最大回读字符数（切片分页，防止撑爆上下文窗口）。 */
export const ATTACHMENT_TOOL_DEFAULT_MAX_CHARS = 8_000;
export const ATTACHMENT_TOOL_MIN_MAX_CHARS = 100;
export const ATTACHMENT_TOOL_MAX_MAX_CHARS = 32_000;
export const ATTACHMENT_TOOL_MAX_QUERY_LENGTH = 200;
export const ATTACHMENT_TOOL_MAX_SHEET_NAME_LENGTH = 128;

/** WriteGuard 声明资源名（控制器与服务层落证共用同一常量）。 */
export const ATTACHMENT_WRITE_GUARD_RESOURCE = "agent-session-attachment";

/** 文本类精确 MIME 白名单（除所有 `text/*` 前缀外）。 */
const TEXT_EXACT_MIMES = new Set([
  "application/json",
  "application/ld+json",
  "application/x-ndjson",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/csv",
  "application/sql",
  "application/javascript",
  "application/typescript",
  "application/x-sh",
]);

/** 允许的截图/图片 MIME（不含 image/svg+xml，避免内联脚本风险）。 */
const IMAGE_ALLOWED_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

/** 允许的文档 MIME（PDF / Office 文档）。 */
const DOCUMENT_ALLOWED_MIMES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/rtf",
]);

/** 允许的归档包 MIME（受控 ZIP 安全解析器读取清单与文本摘录）。 */
const ARCHIVE_ALLOWED_MIMES = new Set([
  "application/zip",
  "application/x-zip-compressed",
]);

/** 常见文本扩展名（当客户端传 application/octet-stream 或省略 MIME 时用于推断）。 */
const TEXT_EXTENSION_MIME_MAP: Readonly<Record<string, string>> = {
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".json": "application/json",
  ".jsonl": "application/x-ndjson",
  ".ndjson": "application/x-ndjson",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".xml": "application/xml",
  ".sql": "application/sql",
  ".ini": "text/plain",
  ".conf": "text/plain",
  ".env": "text/plain",
  ".toml": "application/toml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "application/javascript",
  ".ts": "application/typescript",
  ".py": "text/x-python",
  ".sh": "application/x-sh",
};

const IMAGE_EXTENSION_MIME_MAP: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const DOCUMENT_EXTENSION_MIME_MAP: Readonly<Record<string, string>> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".rtf": "application/rtf",
};

const ARCHIVE_EXTENSION_MIME_MAP: Readonly<Record<string, string>> = {
  ".zip": "application/zip",
};

/** 禁止的危险/可执行 MIME。 */
const BLOCKED_MIMES = new Set([
  "image/svg+xml",
  "application/x-msdownload",
  "application/x-executable",
  "application/x-dosexec",
  "application/x-mach-binary",
  "application/x-sharedlib",
]);

/** 提取小写扩展名（含前导点），无扩展名返回空串。 */
export function extractFileExtension(filename: string): string {
  const trimmed = filename.trim();
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0 || dot === trimmed.length - 1) return "";
  return trimmed.slice(dot).toLowerCase();
}

/**
 * 规范化文件名：剥离目录前缀（防止路径穿越）、去除控制字符并裁剪长度。
 * 返回空串表示文件名无效。
 */
export function normalizeAttachmentFilename(raw: unknown): string {
  if (typeof raw !== "string") return "";
  // 去掉路径分隔符前段，防止 `../../etc/passwd` 形态
  const base = raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg.length > 0)
    .pop();
  if (!base) return "";
  // 去除不可见控制字符与 DEL
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "";
  return cleaned.slice(0, ATTACHMENT_MAX_FILENAME_LENGTH);
}

/** 规范化 MIME 字符串：去掉 `; charset=...` 参数并小写化。 */
export function normalizeMimeType(
  rawMime: unknown,
  filename: string,
  preferTextFallback = false,
): string {
  const cleaned =
    typeof rawMime === "string"
      ? rawMime
          .split(";")[0]
          .trim()
          .toLowerCase()
          .slice(0, ATTACHMENT_MAX_MIME_LENGTH)
      : "";

  const ext = extractFileExtension(filename);
  const inferred =
    TEXT_EXTENSION_MIME_MAP[ext] ??
    IMAGE_EXTENSION_MIME_MAP[ext] ??
    DOCUMENT_EXTENSION_MIME_MAP[ext] ??
    ARCHIVE_EXTENSION_MIME_MAP[ext] ??
    "";

  if (!cleaned || cleaned === "application/octet-stream") {
    if (inferred) return inferred;
    return preferTextFallback ? "text/plain" : "application/octet-stream";
  }

  return cleaned;
}

/** 校验 MIME 是否允许入库（阻断可执行/SVG 等高风险类型）。 */
export function isAllowedAttachmentMime(mimeType: string): boolean {
  if (!mimeType || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(mimeType)) {
    return false;
  }
  if (BLOCKED_MIMES.has(mimeType)) return false;
  if (mimeType.startsWith("text/")) return true;
  if (TEXT_EXACT_MIMES.has(mimeType)) return true;
  if (IMAGE_ALLOWED_MIMES.has(mimeType)) return true;
  if (DOCUMENT_ALLOWED_MIMES.has(mimeType)) return true;
  if (ARCHIVE_ALLOWED_MIMES.has(mimeType)) return true;
  if (mimeType === "application/octet-stream") return true;
  return false;
}

/** 判断 MIME + 文件名对应的附件分类。 */
export function classifyAttachmentKind(
  mimeType: string,
  filename: string,
): AgentAttachmentKind {
  if (mimeType.startsWith("text/") || TEXT_EXACT_MIMES.has(mimeType)) {
    return "text";
  }
  if (IMAGE_ALLOWED_MIMES.has(mimeType)) {
    return "image";
  }
  if (DOCUMENT_ALLOWED_MIMES.has(mimeType)) {
    return "document";
  }
  const ext = extractFileExtension(filename);
  if (ext in TEXT_EXTENSION_MIME_MAP) return "text";
  if (ext in IMAGE_EXTENSION_MIME_MAP) return "image";
  if (ext in DOCUMENT_EXTENSION_MIME_MAP) return "document";
  return "binary";
}

/** 构造安全的 Content-Disposition 头值（ASCII 兜底 + RFC 5987 UTF-8 编码）。 */
export function buildAttachmentContentDisposition(filename: string): string {
  const safeAscii = filename
    .replace(/["\\\r\n]/g, "_")
    .replace(/[^\x20-\x7e]/g, "_");
  const encodedUtf8 = encodeURIComponent(filename).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${safeAscii || "attachment"}"; filename*=UTF-8''${encodedUtf8}`;
}
