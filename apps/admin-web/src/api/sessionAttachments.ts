import { client } from './client';
import { sanitizeExportFilename } from './tasks';

/**
 * 会话持久化附件类型（与后端 AgentAttachmentKind 闭集对齐）。
 */
export const SESSION_ATTACHMENT_KINDS = [
  'text',
  'image',
  'document',
  'binary',
] as const;

export type SessionAttachmentKind = (typeof SESSION_ATTACHMENT_KINDS)[number];

/** 单文件字节上限（5 MiB，与后端 ATTACHMENT_MAX_FILE_BYTES 对齐）。 */
export const SESSION_ATTACHMENT_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** 单会话附件数默认上限（20 个，以服务端列表响应 maxFilesPerSession 为准）。 */
export const SESSION_ATTACHMENT_MAX_FILES = 20;
/** 单会话累计字节默认上限（20 MiB，以服务端列表响应 maxSessionTotalBytes 为准）。 */
export const SESSION_ATTACHMENT_MAX_TOTAL_BYTES = 20 * 1024 * 1024;

/** 文件选择器推荐 accept 列表（覆盖后端文本/图片/文档白名单，排除 SVG 与可执行文件）。 */
export const SESSION_ATTACHMENT_ACCEPT = [
  '.txt',
  '.log',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.jsonl',
  '.ndjson',
  '.yaml',
  '.yml',
  '.xml',
  '.sql',
  '.ini',
  '.conf',
  '.toml',
  '.html',
  '.htm',
  '.css',
  '.js',
  '.ts',
  '.py',
  '.sh',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.rtf',
].join(',');

/** 后端禁止的高风险 MIME（与后端 BLOCKED_MIMES 对齐）。 */
const BLOCKED_ATTACHMENT_MIMES = new Set([
  'image/svg+xml',
  'application/x-msdownload',
  'application/x-executable',
  'application/x-dosexec',
  'application/x-mach-binary',
  'application/x-sharedlib',
]);

/** 常见危险扩展名，用于在浏览器省略或误报 MIME 时提前拦截。 */
const BLOCKED_ATTACHMENT_EXTENSIONS = new Set([
  '.svg',
  '.exe',
  '.dll',
  '.msi',
  '.bat',
  '.cmd',
  '.com',
  '.so',
  '.dylib',
]);

/** 会话附件轻量元信息（列表与上传响应使用，不含大正文/大 base64 载荷）。 */
export interface SessionAttachmentMeta {
  id: string;
  sessionId: string;
  ownerUserId: number;
  filename: string;
  mimeType: string;
  kind: SessionAttachmentKind;
  sizeBytes: number;
  sha256: string;
  redacted: boolean;
  hasText: boolean;
  charCount: number;
  hasPreview: boolean;
  downloadPath: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

/** `GET /api/agent/sessions/:sessionId/attachments` 响应体。 */
export interface SessionAttachmentListResponse {
  items: SessionAttachmentMeta[];
  totalCount: number;
  totalBytes: number;
  maxFilesPerSession: number;
  maxFileBytes: number;
  maxSessionTotalBytes: number;
}

/** `GET /api/agent/sessions/:sessionId/attachments/:attachmentId` 详情与预览响应。 */
export interface SessionAttachmentDetail extends SessionAttachmentMeta {
  textContent: string | null;
  dataUrl: string | null;
}

/**
 * `POST /api/agent/sessions/:sessionId/attachments` JSON 上传请求体。
 * `content` / `base64` / `dataUrl` 三选一互斥提交。
 */
export interface UploadSessionAttachmentJsonPayload {
  filename: string;
  mimeType?: string;
  content?: string;
  base64?: string;
  dataUrl?: string;
  metadata?: Record<string, unknown>;
}

/** `DELETE /api/agent/sessions/:sessionId/attachments/:attachmentId` 响应体。 */
export interface DeleteSessionAttachmentResponse {
  deleted: true;
  id: string;
  sessionId: string;
}

export interface SessionAttachmentUploadOptions {
  signal?: AbortSignal;
  onUploadProgress?: (event: { loaded: number; total?: number }) => void;
}

function attachmentsBasePath(sessionId: string): string {
  return `/agent/sessions/${encodeURIComponent(sessionId)}/attachments`;
}

/** 将字节数格式化为人类可读体积（B / KB / MB）。 */
export function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
}

/** 判断文件是否属于后端明确拒绝的危险类型（SVG / 可执行二进制）。 */
export function isBlockedAttachmentFile(file: {
  name: string;
  type?: string;
}): boolean {
  const mime = (file.type ?? '').split(';')[0].trim().toLowerCase();
  if (mime && BLOCKED_ATTACHMENT_MIMES.has(mime)) return true;
  const trimmed = file.name.trim().toLowerCase();
  const dot = trimmed.lastIndexOf('.');
  if (dot > 0 && dot < trimmed.length - 1) {
    const ext = trimmed.slice(dot);
    if (BLOCKED_ATTACHMENT_EXTENSIONS.has(ext)) return true;
  }
  return false;
}

/** 列出当前会话所有已持久化附件的元信息与配额使用情况。 */
export function listSessionAttachments(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionAttachmentListResponse> {
  return client.get<SessionAttachmentListResponse>(
    attachmentsBasePath(sessionId),
    { signal },
  );
}

/** 通过 multipart/form-data（字段 `file`）上传单个文件到指定会话。 */
export function uploadSessionAttachmentFile(
  sessionId: string,
  file: File,
  options?: SessionAttachmentUploadOptions,
): Promise<SessionAttachmentMeta> {
  const formData = new FormData();
  formData.append('file', file);
  return client.post<SessionAttachmentMeta>(
    attachmentsBasePath(sessionId),
    formData,
    {
      headers: { 'Content-Type': 'multipart/form-data' },
      signal: options?.signal,
      onUploadProgress: options?.onUploadProgress,
      timeout: 60_000,
    },
  );
}

/** 通过 JSON 载荷（`content` / `base64` / `dataUrl`）上传附件到指定会话。 */
export function uploadSessionAttachmentJson(
  sessionId: string,
  payload: UploadSessionAttachmentJsonPayload,
  options?: Pick<SessionAttachmentUploadOptions, 'signal'>,
): Promise<SessionAttachmentMeta> {
  return client.post<SessionAttachmentMeta>(
    attachmentsBasePath(sessionId),
    payload,
    {
      signal: options?.signal,
      timeout: 60_000,
    },
  );
}

/** 获取单个附件详情与预览内容（脱敏后的 `textContent` 或受控图片 `dataUrl`）。 */
export function getSessionAttachmentDetail(
  sessionId: string,
  attachmentId: string,
  signal?: AbortSignal,
): Promise<SessionAttachmentDetail> {
  return client.get<SessionAttachmentDetail>(
    `${attachmentsBasePath(sessionId)}/${encodeURIComponent(attachmentId)}`,
    { signal },
  );
}

/** 拉取附件原始字节 Blob（携带 JWT 鉴权头）。 */
export function fetchSessionAttachmentBlob(
  sessionId: string,
  attachmentId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  return client.get<Blob>(
    `${attachmentsBasePath(sessionId)}/${encodeURIComponent(attachmentId)}/download`,
    {
      responseType: 'blob',
      signal,
      timeout: 60_000,
    },
  );
}

/**
 * 下载单个会话附件并触发浏览器保存。
 * 后端下载端点受 JwtAuthGuard 保护（需 Authorization 头），通过 axios blob + objectURL 下载。
 */
export async function downloadSessionAttachment(
  sessionId: string,
  attachmentId: string,
  filename?: string,
): Promise<void> {
  const blob = await fetchSessionAttachmentBlob(sessionId, attachmentId);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download =
    sanitizeExportFilename(filename) || `attachment-${attachmentId}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** 删除指定会话附件。 */
export function deleteSessionAttachment(
  sessionId: string,
  attachmentId: string,
): Promise<DeleteSessionAttachmentResponse> {
  return client.delete<DeleteSessionAttachmentResponse>(
    `${attachmentsBasePath(sessionId)}/${encodeURIComponent(attachmentId)}`,
  );
}

export const sessionAttachmentsApi = {
  list: listSessionAttachments,
  uploadFile: uploadSessionAttachmentFile,
  uploadJson: uploadSessionAttachmentJson,
  getDetail: getSessionAttachmentDetail,
  fetchBlob: fetchSessionAttachmentBlob,
  download: downloadSessionAttachment,
  remove: deleteSessionAttachment,
};
