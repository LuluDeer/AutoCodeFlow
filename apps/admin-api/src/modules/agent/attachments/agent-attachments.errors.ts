import { AppError } from "../../../common/errors/app-error";
import type { ErrorCodeDef } from "../../../common/errors/error-code-def";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

/**
 * W44-6（r78 G1）：会话附件错误码定义。
 *
 * 采用与 `deliverables.errors.ts` 一致的自注册兜底模式：切片不直接修改全局
 * `error-codes.ts`，调用 `attachmentsError` 时按需合并进 `ERROR_CATALOG`，
 * 确保 `AppError` 经 `HttpExceptionFilter` 产出正确的 HTTP 状态码、稳定
 * `errorCode` 与中文兜底文案。
 */
export const AGENT_ATTACHMENTS_CODES = {
  AGENT_ATTACHMENT_NOT_FOUND: {
    status: 404,
    zh: "会话附件不存在：{{attachmentId}}",
    en: "Session attachment not found: {{attachmentId}}",
  },
  AGENT_ATTACHMENT_EMPTY: {
    status: 400,
    zh: "附件内容不能为空（请提供 content、base64、dataUrl 或上传文件）",
    en: "Attachment payload cannot be empty (provide content, base64, dataUrl, or a file)",
  },
  AGENT_ATTACHMENT_INVALID_FILENAME: {
    status: 400,
    zh: "附件文件名无效",
    en: "Invalid attachment filename",
  },
  AGENT_ATTACHMENT_INVALID_PAYLOAD: {
    status: 400,
    zh: "附件载荷格式无效：{{detail}}",
    en: "Invalid attachment payload: {{detail}}",
  },
  AGENT_ATTACHMENT_UNSUPPORTED_MIME: {
    status: 415,
    zh: "不支持的附件媒体类型：{{mimeType}}",
    en: "Unsupported attachment MIME type: {{mimeType}}",
  },
  AGENT_ATTACHMENT_FILE_TOO_LARGE: {
    status: 413,
    zh: "单个附件大小超过上限（最大 {{maxMb}} MB）",
    en: "Single attachment exceeds the maximum size limit ({{maxMb}} MB)",
  },
  AGENT_ATTACHMENT_SESSION_COUNT_LIMIT: {
    status: 400,
    zh: "单个会话最多只能保存 {{maxCount}} 个附件",
    en: "A session can store at most {{maxCount}} attachments",
  },
  AGENT_ATTACHMENT_SESSION_SIZE_LIMIT: {
    status: 413,
    zh: "会话附件总大小超过上限（最大 {{maxMb}} MB）",
    en: "Total attachment size for this session exceeds the limit ({{maxMb}} MB)",
  },
  AGENT_ATTACHMENT_OWNER_REQUIRED: {
    status: 401,
    zh: "无法识别附件上传用户身份",
    en: "Authenticated user identity is required to upload an attachment",
  },
} as const satisfies Record<string, ErrorCodeDef>;

export type AgentAttachmentsErrorCode = keyof typeof AGENT_ATTACHMENTS_CODES;

export function attachmentsError(
  code: AgentAttachmentsErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, AGENT_ATTACHMENTS_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
