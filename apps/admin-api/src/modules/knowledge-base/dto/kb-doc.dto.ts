import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from "class-validator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  KB_DOC_SENSITIVITIES,
  KB_DOC_VISIBILITIES,
  type KbDocSensitivity,
  type KbDocVisibility,
} from "../entities/kb-doc.entity";

/** 标题长度上限。 */
export const KB_DOC_TITLE_MAX_LENGTH = 200;
/** 正文长度上限（markdown 文本）。 */
export const KB_DOC_CONTENT_MAX_LENGTH = 20_000;
/** 目录路径长度上限。 */
export const KB_DOC_FOLDER_MAX_LENGTH = 500;
/** 单条标签长度上限。 */
export const KB_DOC_TAG_MAX_LENGTH = 64;

/**
 * 创建知识文档（POST /kb-docs）。
 *
 * `ownerUserId` / `updatedByUserId` 只来自 JWT 用户，DTO 不接受该字段（全局
 * forbidNonWhitelisted 会把传入值 400）。
 */
export class CreateKbDocDto {
  @ApiProperty({ maxLength: KB_DOC_TITLE_MAX_LENGTH, description: "文档标题" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(KB_DOC_TITLE_MAX_LENGTH)
  title: string;

  @ApiProperty({
    maxLength: KB_DOC_CONTENT_MAX_LENGTH,
    description: "正文（markdown 纯文本）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(KB_DOC_CONTENT_MAX_LENGTH)
  content: string;

  @ApiPropertyOptional({
    maxLength: KB_DOC_FOLDER_MAX_LENGTH,
    description: "目录路径，如 人事/考勤；空串表示未分目录",
  })
  @IsOptional()
  @IsString()
  @MaxLength(KB_DOC_FOLDER_MAX_LENGTH)
  folder?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "标签数组（字符串）",
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(KB_DOC_TAG_MAX_LENGTH, { each: true })
  tags?: string[];

  @ApiProperty({
    enum: KB_DOC_VISIBILITIES,
    description: "可见范围：private / project / authenticated",
  })
  @IsIn(KB_DOC_VISIBILITIES as readonly string[])
  visibility: KbDocVisibility;

  @ApiPropertyOptional({
    format: "uuid",
    description: "visibility=project 时必填",
  })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({
    type: [Number],
    description: "private 文档额外授权用户 id 列表（users.id 整数）",
  })
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  aclUserIds?: number[];

  @ApiPropertyOptional({
    enum: KB_DOC_SENSITIVITIES,
    description:
      "敏感级：public / internal / confidential；不传为 NULL（读面按 internal，confidential 禁止外部分享）",
  })
  @IsOptional()
  @IsIn(KB_DOC_SENSITIVITIES as readonly string[])
  sensitivity?: KbDocSensitivity;
}

/**
 * 编辑知识文档（PATCH /kb-docs/:id）。
 *
 * `version` 必填做乐观锁：服务端按 `id + version` 条件更新，0 行即 409
 * `KB_DOC_VERSION_CONFLICT`。所有字段均可选；未传的字段保持原值。
 */
export class UpdateKbDocDto {
  @ApiProperty({ description: "当前文档版本号（乐观锁）" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version: number;

  @ApiPropertyOptional({
    maxLength: KB_DOC_TITLE_MAX_LENGTH,
    description: "文档标题",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(KB_DOC_TITLE_MAX_LENGTH)
  title?: string;

  @ApiPropertyOptional({
    maxLength: KB_DOC_CONTENT_MAX_LENGTH,
    description: "正文（markdown 纯文本）",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(KB_DOC_CONTENT_MAX_LENGTH)
  content?: string;

  @ApiPropertyOptional({
    maxLength: KB_DOC_FOLDER_MAX_LENGTH,
    description: "目录路径",
  })
  @IsOptional()
  @IsString()
  @MaxLength(KB_DOC_FOLDER_MAX_LENGTH)
  folder?: string;

  @ApiPropertyOptional({ type: [String], description: "标签数组（字符串）" })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(KB_DOC_TAG_MAX_LENGTH, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    enum: KB_DOC_VISIBILITIES,
    description: "可见范围：private / project / authenticated",
  })
  @IsOptional()
  @IsIn(KB_DOC_VISIBILITIES as readonly string[])
  visibility?: KbDocVisibility;

  @ApiPropertyOptional({
    format: "uuid",
    description: "visibility=project 时必填",
  })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({ type: [Number], description: "额外授权用户 id 列表" })
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  aclUserIds?: number[];

  @ApiPropertyOptional({
    enum: KB_DOC_SENSITIVITIES,
    description: "敏感级：public / internal / confidential（不传保持原值）",
  })
  @IsOptional()
  @IsIn(KB_DOC_SENSITIVITIES as readonly string[])
  sensitivity?: KbDocSensitivity;
}

/** GET /kb-docs 列表查询：关键词 / 目录 / 标签 / 可见范围 + 分页。 */
export class ListKbDocsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    maxLength: 200,
    description: "关键词（同时匹配 title / content，ILIKE 转义）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  keyword?: string;

  @ApiPropertyOptional({
    maxLength: KB_DOC_FOLDER_MAX_LENGTH,
    description: "按目录路径精确筛选",
  })
  @IsOptional()
  @IsString()
  @MaxLength(KB_DOC_FOLDER_MAX_LENGTH)
  folder?: string;

  @ApiPropertyOptional({
    maxLength: KB_DOC_TAG_MAX_LENGTH,
    description: "按标签筛选",
  })
  @IsOptional()
  @IsString()
  @MaxLength(KB_DOC_TAG_MAX_LENGTH)
  tag?: string;

  @ApiPropertyOptional({
    enum: KB_DOC_VISIBILITIES,
    description: "按可见范围筛选（可选）",
  })
  @IsOptional()
  @IsIn(KB_DOC_VISIBILITIES as readonly string[])
  visibility?: KbDocVisibility;
}

/** 导出格式封闭枚举（md / json）。 */
export const KB_DOC_EXPORT_FORMATS = ["md", "json"] as const;

/** 导出格式类型。 */
export type KbDocExportFormat = (typeof KB_DOC_EXPORT_FORMATS)[number];

/** GET /kb-docs/export 查询：projectId 可选 + 导出格式。 */
export class ExportKbDocsQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "按所属项目过滤；省略 = 当前调用者可见的全部文档",
  })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiProperty({
    enum: KB_DOC_EXPORT_FORMATS,
    description: "导出格式：md（Markdown 文本）/ json（结构化 JSON）",
  })
  @IsIn(KB_DOC_EXPORT_FORMATS as readonly string[])
  format: KbDocExportFormat;
}

/** 知识文档响应行（只暴露允许给调用方的字段）。 */
export class KbDocResponseDto {
  @ApiProperty({ description: "文档 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "标题" })
  title: string;

  @ApiProperty({ description: "正文（markdown 纯文本）" })
  content: string;

  @ApiProperty({ description: "目录路径" })
  folder: string;

  @ApiProperty({ type: [String], description: "标签数组" })
  tags: string[];

  @ApiProperty({ enum: KB_DOC_VISIBILITIES, description: "可见范围" })
  visibility: KbDocVisibility;

  @ApiPropertyOptional({
    enum: KB_DOC_SENSITIVITIES,
    nullable: true,
    description: "敏感级；NULL 表示未标注，客户端按 internal 展示",
  })
  sensitivity: KbDocSensitivity | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "所属项目 id（project 可见时非空）",
  })
  projectId: string | null;

  @ApiProperty({ type: [Number], description: "额外授权用户 id 列表" })
  aclUserIds: number[];

  @ApiProperty({ description: "创建者用户 id" })
  ownerUserId: number;

  @ApiProperty({ description: "乐观锁版本号" })
  version: number;

  @ApiPropertyOptional({ description: "最近修改者用户 id" })
  updatedByUserId: number | null;

  @ApiProperty({ description: "创建时间" })
  createdAt: Date;

  @ApiProperty({ description: "更新时间" })
  updatedAt: Date;

  @ApiPropertyOptional({ description: "归档时间（NULL 表示未归档）" })
  archivedAt: Date | null;
}

/** 分页信封：`{ data, total, page, pageSize }`。 */
export class KbDocPageDto {
  @ApiProperty({ type: [KbDocResponseDto] })
  data: KbDocResponseDto[];

  @ApiProperty({ description: "命中总数" })
  total: number;

  @ApiProperty({ description: "当前页码" })
  page: number;

  @ApiProperty({ description: "每页条数" })
  pageSize: number;
}

/** 历史版本快照响应行。 */
export class KbDocVersionResponseDto {
  @ApiProperty({ description: "快照 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "文档 ID（uuid）" })
  docId: string;

  @ApiProperty({ description: "版本号" })
  version: number;

  @ApiProperty({ description: "标题" })
  title: string;

  @ApiProperty({ description: "正文（markdown 纯文本）" })
  content: string;

  @ApiProperty({ description: "目录路径" })
  folder: string;

  @ApiProperty({ type: [String], description: "标签数组" })
  tags: string[];

  @ApiProperty({ description: "快照保存者用户 id" })
  savedByUserId: number;

  @ApiProperty({ description: "快照时间" })
  createdAt: Date;
}
