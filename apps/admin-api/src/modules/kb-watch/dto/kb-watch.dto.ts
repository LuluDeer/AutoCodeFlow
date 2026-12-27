import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

import {
  KB_DOC_SENSITIVITIES,
  KB_DOC_VISIBILITIES,
  type KbDocSensitivity,
  type KbDocVisibility,
} from "../../knowledge-base/entities/kb-doc.entity";
import {
  DEFAULT_DUPLICATE_PAIR_LIMIT,
  DEFAULT_DUPLICATE_THRESHOLD,
  DEFAULT_MAX_AGE_DAYS,
  KB_FRESHNESS_STATUSES,
  MAX_DUPLICATE_PAIR_LIMIT,
  MAX_DUPLICATE_THRESHOLD,
  MAX_MAX_AGE_DAYS,
  MIN_DUPLICATE_THRESHOLD,
  MIN_MAX_AGE_DAYS,
  type KbFreshnessStatus,
} from "../kb-freshness.util";

function trimOptionalString(value: unknown): unknown {
  return typeof value === "string" ? value.trim() : value;
}

function normalizeLowerOptionalString(value: unknown): unknown {
  return typeof value === "string" ? value.trim().toLowerCase() : value;
}

function coerceQueryBoolean(value: unknown): unknown {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return value;
}

// ─── Request DTOs ─────────────────────────────────────────────────────────────

export class GetKbWatchRadarQueryDto {
  @ApiPropertyOptional({
    description:
      "按新鲜度状态过滤文档列表（顶部健康度与统计卡片始终反映全量可见知识库）",
    enum: KB_FRESHNESS_STATUSES,
  })
  @IsOptional()
  @Transform(({ value }) => normalizeLowerOptionalString(value))
  @IsIn(KB_FRESHNESS_STATUSES)
  status?: KbFreshnessStatus;

  @ApiPropertyOptional({
    description:
      "按文档标题、目录或来源 URI 关键字过滤（不区分大小写，最多 120 字符）",
    maxLength: 120,
  })
  @IsOptional()
  @Transform(({ value }) => trimOptionalString(value))
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({
    description: "仅查看零分块或空白内容的文档",
    type: Boolean,
  })
  @IsOptional()
  @Transform(({ value }) => coerceQueryBoolean(value))
  @IsBoolean()
  onlyEmpty?: boolean;

  @ApiPropertyOptional({
    description: "近似重复分块 Jaccard 相似度阈值（0.5..0.99，默认 0.82）",
    minimum: MIN_DUPLICATE_THRESHOLD,
    maximum: MAX_DUPLICATE_THRESHOLD,
    default: DEFAULT_DUPLICATE_THRESHOLD,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(MIN_DUPLICATE_THRESHOLD)
  @Max(MAX_DUPLICATE_THRESHOLD)
  duplicateThreshold?: number;

  @ApiPropertyOptional({
    description: "返回的近似重复分块对最大条数（1..200，默认 50）",
    minimum: 1,
    maximum: MAX_DUPLICATE_PAIR_LIMIT,
    default: DEFAULT_DUPLICATE_PAIR_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_DUPLICATE_PAIR_LIMIT)
  duplicateLimit?: number;
}

export class UpsertKbFreshnessPolicyDto {
  @ApiPropertyOptional({
    description: "文档最大新鲜期天数（1..3650，新建默认 90）",
    minimum: MIN_MAX_AGE_DAYS,
    maximum: MAX_MAX_AGE_DAYS,
    default: DEFAULT_MAX_AGE_DAYS,
    example: 90,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_MAX_AGE_DAYS)
  @Max(MAX_MAX_AGE_DAYS)
  maxAgeDays?: number;

  @ApiPropertyOptional({
    description:
      "外部来源 URI（传 null 或空串清空；最多 512 字符；禁止 javascript:/data:）",
    maxLength: 512,
    nullable: true,
    example: "https://wiki.internal.example/runbooks/db-failover",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Transform(({ value }) => trimOptionalString(value))
  @IsString()
  @MaxLength(512)
  sourceUri?: string | null;

  @ApiPropertyOptional({
    description: "文档新鲜度维护负责人用户 ID（整型 users.id，传 null 清空）",
    minimum: 1,
    nullable: true,
    example: 42,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  ownerUserId?: number | null;

  @ApiPropertyOptional({
    description: "可选的内容 SHA-256 摘要（64 位十六进制，传 null 清空）",
    nullable: true,
    example: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  })
  @IsOptional()
  @ValidateIf(
    (_, value) => value !== null && value !== undefined && value !== "",
  )
  @Transform(({ value }) => normalizeLowerOptionalString(value))
  @IsString()
  @Matches(/^[a-f0-9]{64}$/, {
    message: "contentSha256 must be a 64-character lowercase hex string.",
  })
  contentSha256?: string | null;
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

export class KbWatchDocFreshnessItemDto {
  @ApiProperty({ format: "uuid" })
  docId: string;

  @ApiProperty({ example: "数据库主从切换操作手册" })
  title: string;

  @ApiProperty({ example: "运维/数据库" })
  folder: string;

  @ApiProperty({ enum: KB_DOC_VISIBILITIES })
  visibility: KbDocVisibility;

  @ApiProperty({ enum: KB_DOC_SENSITIVITIES })
  sensitivity: KbDocSensitivity;

  @ApiProperty({
    description: "是否属于机密文档（sensitivity === 'confidential'）",
  })
  confidential: boolean;

  @ApiProperty({
    description: "安全预览摘要（非 ADMIN 查看机密文档时强制遮蔽为脱敏占位符）",
  })
  preview: string;

  @ApiProperty({
    description: "预览是否已因机密保护被脱敏遮蔽",
  })
  previewMasked: boolean;

  @ApiProperty({ enum: KB_FRESHNESS_STATUSES })
  status: KbFreshnessStatus;

  @ApiProperty({ description: "自最近更新或人工核验起经过的天数", example: 42 })
  ageDays: number;

  @ApiProperty({
    description: "距离过期阈值剩余天数（<= 0 表示已过期）",
    example: 48,
  })
  daysUntilStale: number;

  @ApiProperty({ description: "生效的最大新鲜期天数", example: 90 })
  maxAgeDays: number;

  @ApiProperty({ description: "文档当前已入库的分块数", example: 12 })
  chunkCount: number;

  @ApiProperty({ description: "是否为空文档或零分块文档" })
  isEmpty: boolean;

  @ApiPropertyOptional({ type: Number, nullable: true })
  docOwnerUserId: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  policyOwnerUserId: number | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  sourceUri: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  contentSha256: string | null;

  @ApiProperty({ format: "date-time" })
  docUpdatedAt: string;

  @ApiPropertyOptional({ format: "date-time", nullable: true })
  lastVerifiedAt: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  lastVerifiedBy: number | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true })
  reindexRequestedAt: string | null;

  @ApiProperty({ description: "是否已显式配置新鲜度策略记录" })
  hasPolicy: boolean;
}

export class KbWatchDuplicatePairDto {
  @ApiProperty({ format: "uuid" })
  chunkAId: string;

  @ApiProperty({ format: "uuid" })
  chunkBId: string;

  @ApiProperty({ format: "uuid" })
  docAId: string;

  @ApiProperty({ format: "uuid" })
  docBId: string;

  @ApiProperty()
  docATitle: string;

  @ApiProperty()
  docBTitle: string;

  @ApiProperty({ example: 1 })
  chunkAOrdinal: number;

  @ApiProperty({ example: 2 })
  chunkBOrdinal: number;

  @ApiProperty({
    description: "0..1 区间 Jaccard 相似度（保留 4 位小数）",
    example: 0.9143,
  })
  similarity: number;

  @ApiProperty({
    description: "安全预览文本（任一方为机密且调用方非 ADMIN 时强制脱敏）",
  })
  preview: string;

  @ApiProperty({
    description: "预览是否因机密保护被脱敏遮蔽",
  })
  previewMasked: boolean;

  @ApiProperty({
    description: "该重复对是否涉及机密文档",
  })
  confidential: boolean;
}

export class KbWatchRadarResponseDto {
  @ApiProperty({ format: "date-time" })
  generatedAt: string;

  @ApiProperty({ description: "知识库健康度评分（0..100）", example: 86 })
  healthScore: number;

  @ApiProperty({ example: 24 })
  totalDocs: number;

  @ApiProperty({ example: 16 })
  freshCount: number;

  @ApiProperty({ example: 4 })
  agingCount: number;

  @ApiProperty({ example: 3 })
  staleCount: number;

  @ApiProperty({ example: 1 })
  criticalStaleCount: number;

  @ApiProperty({ example: 2 })
  emptyDocCount: number;

  @ApiProperty({ example: 3 })
  duplicatePairCount: number;

  @ApiProperty({ example: 180 })
  scannedChunkCount: number;

  @ApiProperty({ example: 0.82 })
  duplicateThreshold: number;

  @ApiProperty({ description: "当前调用方是否具备管理员操作权限" })
  canManage: boolean;

  @ApiProperty({
    description: "底层 kb_docs / kb_doc_chunks 不可用时 fail-open 降级标志",
  })
  degraded: boolean;

  @ApiProperty({ type: [KbWatchDocFreshnessItemDto] })
  docs: KbWatchDocFreshnessItemDto[];

  @ApiProperty({ type: [KbWatchDuplicatePairDto] })
  duplicatePairs: KbWatchDuplicatePairDto[];
}

export class KbFreshnessPolicyViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  docId: string;

  @ApiProperty({ example: 90 })
  maxAgeDays: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  sourceUri: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  contentSha256: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  ownerUserId: number | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true })
  lastVerifiedAt: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  lastVerifiedBy: number | null;

  @ApiPropertyOptional({ format: "date-time", nullable: true })
  reindexRequestedAt: string | null;

  @ApiProperty({ format: "date-time" })
  createdAt: string;

  @ApiProperty({ format: "date-time" })
  updatedAt: string;
}

export class KbWatchReindexResponseDto extends KbFreshnessPolicyViewDto {
  @ApiProperty({ format: "date-time" })
  declare reindexRequestedAt: string;

  @ApiProperty({ example: true })
  queued: true;

  @ApiProperty({ example: "kb_watch.reindex_requested" })
  eventName: "kb_watch.reindex_requested";
}
