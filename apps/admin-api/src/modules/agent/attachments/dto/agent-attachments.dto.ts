import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsObject, IsOptional, IsString, MaxLength } from "class-validator";

import {
  ATTACHMENT_KINDS,
  ATTACHMENT_MAX_FILENAME_LENGTH,
  ATTACHMENT_MAX_MIME_LENGTH,
  type AgentAttachmentKind,
} from "../agent-attachments.constants";

/**
 * 上传/保存会话附件请求体（JSON 形态，同时兼容 multipart `file` 上传）。
 *
 * 三种 JSON 载荷形式任选其一：
 *  - `content`：纯 UTF-8 文本（报表 CSV/JSON/Markdown/TXT/日志，WorkbenchComposer 首选）；
 *  - `base64`：标准 Base64 编码字节（截图 PNG/JPEG/WebP、文档或二进制）；
 *  - `dataUrl`：浏览器 `FileReader.readAsDataURL()` 产出的 `data:<mime>;base64,...`。
 *
 * `ownerUserId` 与 `sessionId` 一律由服务端从 JWT 与路径参数注入，不接受 body 传值。
 */
export class UploadAttachmentDto {
  @ApiPropertyOptional({
    description:
      "原始文件名（JSON 上传必填；multipart 上传可省略，默认取上传文件名）",
    maxLength: ATTACHMENT_MAX_FILENAME_LENGTH,
    example: "daily-sales-report.csv",
  })
  @IsOptional()
  @IsString()
  @MaxLength(ATTACHMENT_MAX_FILENAME_LENGTH)
  filename?: string;

  @ApiPropertyOptional({
    description: "MIME 类型（省略时按 dataUrl 头或扩展名推断）",
    maxLength: ATTACHMENT_MAX_MIME_LENGTH,
    example: "text/csv",
  })
  @IsOptional()
  @IsString()
  @MaxLength(ATTACHMENT_MAX_MIME_LENGTH)
  mimeType?: string;

  @ApiPropertyOptional({
    description:
      "纯 UTF-8 文本内容（与 base64 / dataUrl 互斥，优先用于文本类报表与日志）",
  })
  @IsOptional()
  @IsString()
  content?: string;

  @ApiPropertyOptional({
    description: "Base64 编码的原始字节内容（适用于截图/文档/二进制文件）",
  })
  @IsOptional()
  @IsString()
  base64?: string;

  @ApiPropertyOptional({
    description: "Data URL（形如 data:image/png;base64,...）",
  })
  @IsOptional()
  @IsString()
  dataUrl?: string;

  @ApiPropertyOptional({
    description: "轻量扩展元信息（如来源、图片尺寸等；序列化后上限 4KB）",
    type: "object",
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

/** 会话附件轻量元信息（列表与上传响应使用，不含大正文/大 base64 载荷）。 */
export class AgentAttachmentMetaDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ description: "上传者用户 ID（users.id）" })
  ownerUserId: number;

  @ApiProperty({ example: "daily-sales-report.csv" })
  filename: string;

  @ApiProperty({ example: "text/csv" })
  mimeType: string;

  @ApiProperty({ enum: ATTACHMENT_KINDS })
  kind: AgentAttachmentKind;

  @ApiProperty({ description: "持久化内容字节数" })
  sizeBytes: number;

  @ApiProperty({ description: "持久化内容 SHA-256 十六进制摘要" })
  sha256: string;

  @ApiProperty({ description: "文本内容是否命中凭据脱敏并已替换" })
  redacted: boolean;

  @ApiProperty({ description: "是否存在可跨轮回读的文本正文" })
  hasText: boolean;

  @ApiProperty({ description: "文本字符长度（非文本附件为 0）" })
  charCount: number;

  @ApiProperty({
    description: "是否支持前端直接预览（文本正文或图片 dataUrl）",
  })
  hasPreview: boolean;

  @ApiProperty({ description: "附件原始字节下载路径" })
  downloadPath: string;

  @ApiProperty({ type: "object", additionalProperties: true })
  metadata: Record<string, unknown>;

  @ApiProperty({ format: "date-time" })
  createdAt: string;
}

/** 列出当前会话附件响应（含配额使用汇总）。 */
export class AgentAttachmentListResponseDto {
  @ApiProperty({ type: [AgentAttachmentMetaDto] })
  items: AgentAttachmentMetaDto[];

  @ApiProperty({ description: "当前会话已有附件数" })
  totalCount: number;

  @ApiProperty({ description: "当前会话附件累计字节数" })
  totalBytes: number;

  @ApiProperty({ description: "单会话附件数上限" })
  maxFilesPerSession: number;

  @ApiProperty({ description: "单文件字节数上限" })
  maxFileBytes: number;

  @ApiProperty({ description: "单会话附件累计字节数上限" })
  maxSessionTotalBytes: number;
}

/** 单附件详情与预览响应（包含脱敏文本或受控图片 dataUrl）。 */
export class AgentAttachmentDetailDto extends AgentAttachmentMetaDto {
  @ApiPropertyOptional({
    nullable: true,
    description: "脱敏后的文本正文（文本类附件有值，非文本为 null）",
  })
  textContent: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "小图/二进制受控 data URL 预览引用（文本类附件为 null）",
  })
  dataUrl: string | null;
}

/** 删除附件响应。 */
export class DeleteAttachmentResponseDto {
  @ApiProperty({ example: true })
  deleted: true;

  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;
}
