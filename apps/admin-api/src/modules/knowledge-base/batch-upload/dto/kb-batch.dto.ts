import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";

import {
  KB_DOC_SENSITIVITIES,
  KB_DOC_VISIBILITIES,
  type KbDocSensitivity,
  type KbDocVisibility,
} from "../../entities/kb-doc.entity";
import {
  KB_DOC_FOLDER_MAX_LENGTH,
  KB_DOC_TAG_MAX_LENGTH,
  KB_DOC_TITLE_MAX_LENGTH,
} from "../../dto/kb-doc.dto";

/** Maximum number of files accepted in a single batch upload call. */
export const KB_BATCH_MAX_FILES = 10;

/** Maximum decoded payload size per file (5 MiB). */
export const KB_BATCH_MAX_DECODED_BYTES = 5 * 1024 * 1024;

/** Maximum number of documents re-chunked in a single reindex-stale call. */
export const KB_BATCH_MAX_REINDEX_LIMIT = 50;

/** Default number of documents re-chunked when limit is omitted. */
export const KB_BATCH_DEFAULT_REINDEX_LIMIT = 50;

/** Maximum filename length accepted for batch upload items. */
export const KB_BATCH_FILENAME_MAX_LENGTH = 255;

/** Maximum MIME type header length accepted for batch upload items. */
export const KB_BATCH_MIME_MAX_LENGTH = 128;

/** Maximum number of tags stored per uploaded document. */
export const KB_BATCH_MAX_TAGS_PER_DOC = 20;

export const KB_BATCH_UPLOAD_ITEM_STATUSES = ["created", "failed"] as const;
export type KbBatchUploadItemStatus =
  (typeof KB_BATCH_UPLOAD_ITEM_STATUSES)[number];

export const KB_BATCH_REINDEX_REASONS = ["unchunked", "stale"] as const;
export type KbBatchReindexReason = (typeof KB_BATCH_REINDEX_REASONS)[number];

export const KB_BATCH_REINDEX_ITEM_STATUSES = [
  "would_reindex",
  "reindexed",
  "unchanged",
  "failed",
] as const;
export type KbBatchReindexItemStatus =
  (typeof KB_BATCH_REINDEX_ITEM_STATUSES)[number];

function parseOptionalBoolean(value: unknown): unknown {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return value;
}

function parseOptionalStringArray(value: unknown): unknown {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        return [trimmed];
      }
    }
    return trimmed
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return value;
}

// ── Folder Tree DTOs ────────────────────────────────────────────────────────

export class KbFolderTreeQueryDto {
  @ApiPropertyOptional({
    enum: KB_DOC_VISIBILITIES,
    description: "按可见范围过滤（private / project / authenticated）",
  })
  @IsOptional()
  @IsIn(KB_DOC_VISIBILITIES as readonly string[])
  visibility?: KbDocVisibility;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按项目 ID 过滤",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;
}

export class KbFolderTreeNodeDto {
  @ApiProperty({
    description: "规范化后的目录路径（无首尾斜杠），如 ops/runbooks/redis",
  })
  path: string;

  @ApiProperty({ description: "当前目录层级名称，如 redis" })
  name: string;

  @ApiProperty({ description: "直接落在该目录下的可见文档数" })
  docCount: number;

  @ApiProperty({ description: "该目录及全部子目录下的可见文档总数" })
  totalDocCount: number;

  @ApiProperty({
    type: () => [KbFolderTreeNodeDto],
    description: "按名称排序的子目录节点列表",
  })
  children: KbFolderTreeNodeDto[];
}

export class KbFolderTreeResponseDto {
  @ApiProperty({
    type: () => [KbFolderTreeNodeDto],
    description: "排序后的嵌套目录树",
  })
  nodes: KbFolderTreeNodeDto[];

  @ApiProperty({ description: "未分目录（folder 为空串）的可见文档数" })
  rootDocCount: number;

  @ApiProperty({ description: "参与统计的可见非归档文档总数" })
  totalDocs: number;

  @ApiProperty({ description: "目录树中的唯一目录节点总数" })
  folderCount: number;

  @ApiProperty({ description: "数据库不可用降级标记（fail-open 返回空树）" })
  degraded: boolean;

  @ApiProperty({ description: "响应生成时间（ISO-8601）" })
  generatedAt: string;
}

// ── Index Health DTOs ───────────────────────────────────────────────────────

export class KbIndexHealthQueryDto {
  @ApiPropertyOptional({
    maxLength: KB_DOC_FOLDER_MAX_LENGTH,
    description: "按目录前缀过滤（精确匹配该目录或其子目录）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(KB_DOC_FOLDER_MAX_LENGTH)
  folderPath?: string;

  @ApiPropertyOptional({
    enum: KB_DOC_VISIBILITIES,
    description: "按可见范围过滤（private / project / authenticated）",
  })
  @IsOptional()
  @IsIn(KB_DOC_VISIBILITIES as readonly string[])
  visibility?: KbDocVisibility;
}

export class KbIndexHealthResponseDto {
  @ApiProperty({ description: "可见非归档文档总数" })
  totalDocs: number;

  @ApiProperty({ description: "已完成有效分块且未过期的文档数" })
  indexedDocs: number;

  @ApiProperty({ description: "尚未生成任何分块行的文档数" })
  unchunkedDocs: number;

  @ApiProperty({
    description: "已有分块但文档更新时间晚于最新分块或偏移越界的过期文档数",
  })
  staleChunkDocs: number;

  @ApiProperty({
    description: "有效索引覆盖率（0..100，保留两位小数；无文档时为 100）",
  })
  coveragePct: number;

  @ApiProperty({ description: "可见文档关联的分块总行数" })
  totalChunks: number;

  @ApiProperty({ description: "篇均分块数（保留两位小数）" })
  avgChunksPerDoc: number;

  @ApiProperty({ description: "数据库不可用降级标记" })
  degraded: boolean;

  @ApiProperty({ description: "响应生成时间（ISO-8601）" })
  generatedAt: string;
}

// ── Batch Upload DTOs ───────────────────────────────────────────────────────

export class KbBatchUploadFileDto {
  @ApiProperty({
    maxLength: KB_BATCH_FILENAME_MAX_LENGTH,
    description: "原始文件名（含扩展名，如 runbook.md / policy.pdf）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(KB_BATCH_FILENAME_MAX_LENGTH)
  filename: string;

  @ApiPropertyOptional({
    maxLength: KB_DOC_TITLE_MAX_LENGTH,
    description: "可选文档标题覆盖（缺省取去扩展名后的文件名）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(KB_DOC_TITLE_MAX_LENGTH)
  title?: string;

  @ApiPropertyOptional({
    maxLength: KB_BATCH_MIME_MAX_LENGTH,
    description: "可选 MIME 类型提示，如 application/pdf 或 text/markdown",
  })
  @IsOptional()
  @IsString()
  @MaxLength(KB_BATCH_MIME_MAX_LENGTH)
  mimeType?: string;

  @ApiPropertyOptional({
    maxLength: KB_DOC_FOLDER_MAX_LENGTH,
    description: "可选目标目录路径（如 ops/runbooks/redis），覆盖批次默认目录",
  })
  @IsOptional()
  @IsString()
  @MaxLength(KB_DOC_FOLDER_MAX_LENGTH)
  folderPath?: string;

  @ApiPropertyOptional({
    enum: KB_DOC_SENSITIVITIES,
    description: "敏感级：public / internal / confidential",
  })
  @IsOptional()
  @IsIn(KB_DOC_SENSITIVITIES as readonly string[])
  sensitivity?: KbDocSensitivity;

  @ApiPropertyOptional({
    enum: KB_DOC_VISIBILITIES,
    description: "可见范围：private / project / authenticated（默认 private）",
  })
  @IsOptional()
  @IsIn(KB_DOC_VISIBILITIES as readonly string[])
  visibility?: KbDocVisibility;

  @ApiPropertyOptional({
    format: "uuid",
    description: "visibility=project 时必填的项目 ID",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "可选标签数组（与批次默认标签合并去重）",
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(KB_DOC_TAG_MAX_LENGTH, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    description: "UTF-8 文本/Markdown/CSV 直传正文（与 contentBase64 二选一）",
  })
  @IsOptional()
  @IsString()
  contentText?: string;

  @ApiPropertyOptional({
    description:
      "Base64 或 data:<mime>;base64,... 载荷（解码后单文件上限 5 MiB；支持 pdf/docx/xlsx/pptx/csv/md/txt）",
  })
  @IsOptional()
  @IsString()
  contentBase64?: string;
}

export class KbBatchUploadRequestDto {
  @ApiPropertyOptional({
    type: () => [KbBatchUploadFileDto],
    description:
      "JSON 批量模式下的待导入文件数组（1..10 个）；multipart 模式下可经 files 字段上传",
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => KbBatchUploadFileDto)
  files?: KbBatchUploadFileDto[];

  @ApiPropertyOptional({
    maxLength: KB_DOC_FOLDER_MAX_LENGTH,
    description: "批次级默认目录路径",
  })
  @IsOptional()
  @IsString()
  @MaxLength(KB_DOC_FOLDER_MAX_LENGTH)
  defaultFolderPath?: string;

  @ApiPropertyOptional({
    enum: KB_DOC_VISIBILITIES,
    description: "批次级默认可见范围（缺省为 private）",
  })
  @IsOptional()
  @IsIn(KB_DOC_VISIBILITIES as readonly string[])
  defaultVisibility?: KbDocVisibility;

  @ApiPropertyOptional({
    enum: KB_DOC_SENSITIVITIES,
    description: "批次级默认敏感级",
  })
  @IsOptional()
  @IsIn(KB_DOC_SENSITIVITIES as readonly string[])
  defaultSensitivity?: KbDocSensitivity;

  @ApiPropertyOptional({
    format: "uuid",
    description: "批次级默认项目 ID（defaultVisibility=project 时使用）",
  })
  @IsOptional()
  @IsUuidShape()
  defaultProjectId?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "批次级默认标签列表",
  })
  @IsOptional()
  @Transform(({ value }) => parseOptionalStringArray(value))
  @IsArray()
  @IsString({ each: true })
  @MaxLength(KB_DOC_TAG_MAX_LENGTH, { each: true })
  defaultTags?: string[];
}

export class KbBatchUploadItemResultDto {
  @ApiProperty({ description: "文件名" })
  filename: string;

  @ApiPropertyOptional({ format: "uuid", description: "新建文档 ID" })
  docId?: string;

  @ApiPropertyOptional({ description: "落库文档标题" })
  title?: string;

  @ApiPropertyOptional({ description: "规范化后的落库目录路径" })
  folderPath?: string;

  @ApiProperty({
    enum: KB_BATCH_UPLOAD_ITEM_STATUSES,
    description: "单文件导入状态：created 或 failed",
  })
  status: KbBatchUploadItemStatus;

  @ApiProperty({ description: "生成的分块数" })
  chunkCount: number;

  @ApiProperty({ description: "落库正文字符数" })
  charCount: number;

  @ApiPropertyOptional({ description: "正文提取与清洗过程是否命中凭据脱敏" })
  redacted?: boolean;

  @ApiProperty({ type: [String], description: "提取、截断或脱敏提示" })
  warnings: string[];

  @ApiPropertyOptional({ description: "失败时的可读错误原因" })
  error?: string;
}

export class KbBatchUploadResponseDto {
  @ApiProperty({ description: "本次请求提交的文件总数" })
  totalFiles: number;

  @ApiProperty({ description: "成功落库的文件数" })
  succeededCount: number;

  @ApiProperty({ description: "单文件失败数（fail-open 不阻断同批其余文件）" })
  failedCount: number;

  @ApiProperty({
    type: () => [KbBatchUploadItemResultDto],
    description: "逐文件导入结果明细",
  })
  items: KbBatchUploadItemResultDto[];
}

// ── Reindex Stale DTOs ──────────────────────────────────────────────────────

export class KbBatchReindexStaleRequestDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: KB_BATCH_MAX_REINDEX_LIMIT,
    default: KB_BATCH_DEFAULT_REINDEX_LIMIT,
    description: "本次最多重分块的未分块/过期文档数（上限 50）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(KB_BATCH_MAX_REINDEX_LIMIT)
  limit?: number;

  @ApiPropertyOptional({
    default: false,
    description: "干跑模式：true 时仅预览候选文档与预期分块数，不写入数据库",
  })
  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    maxLength: KB_DOC_FOLDER_MAX_LENGTH,
    description: "可选目录前缀过滤",
  })
  @IsOptional()
  @IsString()
  @MaxLength(KB_DOC_FOLDER_MAX_LENGTH)
  folderPath?: string;
}

export class KbBatchReindexItemDto {
  @ApiProperty({ format: "uuid", description: "文档 ID" })
  docId: string;

  @ApiProperty({ description: "文档标题" })
  title: string;

  @ApiProperty({ description: "文档所在目录路径" })
  folderPath: string;

  @ApiProperty({
    enum: KB_BATCH_REINDEX_REASONS,
    description: "入选原因：unchunked（无分块）或 stale（分块过期）",
  })
  reason: KbBatchReindexReason;

  @ApiProperty({
    enum: KB_BATCH_REINDEX_ITEM_STATUSES,
    description: "处理结果：would_reindex / reindexed / unchanged / failed",
  })
  status: KbBatchReindexItemStatus;

  @ApiProperty({ description: "当前或预期分块数" })
  chunkCount: number;

  @ApiPropertyOptional({ description: "失败时的可读错误原因" })
  error?: string;
}

export class KbBatchReindexStaleResponseDto {
  @ApiProperty({ description: "是否为干跑模式" })
  dryRun: boolean;

  @ApiProperty({ description: "生效的批处理上限（1..50）" })
  limit: number;

  @ApiProperty({ description: "命中的未分块/过期候选文档数" })
  candidateCount: number;

  @ApiProperty({ description: "实际尝试重分块的文档数（dryRun 时为 0）" })
  processedCount: number;

  @ApiProperty({ description: "实际重写分块的文档数" })
  reindexedCount: number;

  @ApiProperty({ description: "分块正文无变化仅刷新时间戳的文档数" })
  unchangedCount: number;

  @ApiProperty({ description: "单文档重分块失败数" })
  failedCount: number;

  @ApiProperty({ description: "本次写入的分块总行数" })
  totalChunksWritten: number;

  @ApiProperty({
    type: () => [KbBatchReindexItemDto],
    description: "逐文档处理明细",
  })
  items: KbBatchReindexItemDto[];

  @ApiProperty({ description: "数据库不可用降级标记" })
  degraded: boolean;

  @ApiProperty({ description: "响应生成时间（ISO-8601）" })
  generatedAt: string;
}
