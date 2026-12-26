import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  EVIDENCE_PACK_DOWNLOAD_FORMATS,
  EVIDENCE_PACK_SCOPE_TYPES,
  EVIDENCE_PACK_STATUSES,
  type EvidencePackBundle,
  type EvidencePackDownloadFormat,
  type EvidencePackScopeType,
  type EvidencePackStatus,
  type EvidencePackSummaryCounts,
} from "../evidence-pack.types";

/** POST /api/evidence-packs 请求体。 */
export class CreateEvidencePackDto {
  @ApiProperty({
    maxLength: 160,
    example: "Q1 核心研发项目离职交接与合规证据包",
    description: "证据包标题（1..160 字符）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title: string;

  @ApiProperty({
    enum: EVIDENCE_PACK_SCOPE_TYPES,
    example: "employee",
    description:
      "归档范围类型：employee（数字员工）| project（项目）| user（平台用户）",
  })
  @IsIn([...EVIDENCE_PACK_SCOPE_TYPES])
  scopeType: EvidencePackScopeType;

  @ApiProperty({
    maxLength: 128,
    example: "00000000-0000-0000-0000-000000000001",
    description:
      "归档范围标识：employee / project 须为 UUID 形状；user 支持整数用户 ID、UUID 或用户名",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  scopeId: string;

  @ApiProperty({
    example: "2026-01-01T00:00:00.000Z",
    description: "覆盖周期起始时间（ISO 8601）",
  })
  @IsDateString()
  periodStart: string;

  @ApiProperty({
    example: "2026-03-31T23:59:59.999Z",
    description: "覆盖周期截止时间（ISO 8601，须不早于 periodStart）",
  })
  @IsDateString()
  periodEnd: string;

  @ApiPropertyOptional({
    example: "2027-03-31T23:59:59.999Z",
    description:
      "可选保留期截止时刻（ISO 8601）；与 retentionDays 二选一，优先本字段",
  })
  @IsOptional()
  @IsDateString()
  retentionUntil?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 3650,
    example: 365,
    description:
      "可选保留天数（1..3650 天）；未提供 retentionUntil 时按当前时间顺延",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  retentionDays?: number;
}

/** GET /api/evidence-packs 查询参数。 */
export class ListEvidencePacksQueryDto {
  @ApiPropertyOptional({
    enum: EVIDENCE_PACK_SCOPE_TYPES,
    description: "按范围类型过滤",
  })
  @IsOptional()
  @IsIn([...EVIDENCE_PACK_SCOPE_TYPES])
  scopeType?: EvidencePackScopeType;

  @ApiPropertyOptional({
    maxLength: 128,
    description: "按范围标识精确过滤",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  scopeId?: string;

  @ApiPropertyOptional({
    enum: EVIDENCE_PACK_STATUSES,
    description: "按生命周期状态过滤：ready | sealed | expired",
  })
  @IsOptional()
  @IsIn([...EVIDENCE_PACK_STATUSES])
  status?: EvidencePackStatus;

  @ApiPropertyOptional({
    maxLength: 100,
    description: "标题关键词（模糊匹配，后端转义 % 与 _）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  keyword?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

/** GET /api/evidence-packs/:id/download 查询参数。 */
export class DownloadEvidencePackQueryDto {
  @ApiPropertyOptional({
    enum: EVIDENCE_PACK_DOWNLOAD_FORMATS,
    default: "json",
    description:
      "导出格式：json（规范化脱敏包，字节 SHA-256 与指纹严格一致）| markdown（执行摘要）",
  })
  @IsOptional()
  @IsIn([...EVIDENCE_PACK_DOWNLOAD_FORMATS])
  format?: EvidencePackDownloadFormat;
}

/** POST /api/evidence-packs/:id/seal 请求体（均可选）。 */
export class SealEvidencePackDto {
  @ApiPropertyOptional({
    example: "2028-01-01T00:00:00.000Z",
    description: "可选封存保留截止时刻（ISO 8601）；不可缩短已有保留期",
  })
  @IsOptional()
  @IsDateString()
  retentionUntil?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 3650,
    example: 365,
    description:
      "可选封存保留天数（1..3650 天；默认沿用建包保留期，否则 180 天）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  retentionDays?: number;
}

// ── 响应 DTO ──────────────────────────────────────────────────────────────

export class EvidencePackSummaryCountsDto implements EvidencePackSummaryCounts {
  @ApiProperty({ example: 12 })
  sessions: number;

  @ApiProperty({ example: 8 })
  deliverables: number;

  @ApiProperty({ example: 4 })
  approvals: number;

  @ApiProperty({ example: 35 })
  auditEvents: number;
}

export class EvidencePackListItemDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: EVIDENCE_PACK_SCOPE_TYPES })
  scopeType: EvidencePackScopeType;

  @ApiProperty()
  scopeId: string;

  @ApiProperty()
  periodStart: string;

  @ApiProperty()
  periodEnd: string;

  @ApiProperty({ enum: EVIDENCE_PACK_STATUSES })
  status: EvidencePackStatus;

  @ApiProperty({ description: "64 位小写 SHA-256 完整性指纹" })
  sha256: string;

  @ApiProperty({ description: "规范化 JSON 字节数" })
  sizeBytes: number;

  @ApiProperty({ type: EvidencePackSummaryCountsDto })
  summaryCounts: EvidencePackSummaryCountsDto;

  @ApiPropertyOptional({ nullable: true })
  retentionUntil: string | null;

  @ApiPropertyOptional({ nullable: true })
  sealedAt: string | null;

  @ApiPropertyOptional({ nullable: true })
  sealedBy: string | null;

  @ApiProperty()
  createdBy: string;

  @ApiProperty()
  createdAt: string;
}

export class EvidencePackListDto {
  @ApiProperty({ type: [EvidencePackListItemDto] })
  items: EvidencePackListItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

export class EvidencePackDetailDto extends EvidencePackListItemDto {
  @ApiProperty({
    type: Object,
    description: "脱敏后的自包含结构化证据包 JSON",
  })
  bundleJson: EvidencePackBundle;

  @ApiProperty({
    description: "人可读执行摘要（Markdown）",
  })
  markdownSummary: string;
}

export class EvidencePackVerifyDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ description: "校验是否全部通过（SHA-256 与字节数均匹配）" })
  verified: boolean;

  @ApiProperty({ description: "入库记录的 SHA-256 指纹" })
  expectedSha256: string;

  @ApiProperty({ description: "基于当前 bundle_json 重算的 SHA-256 指纹" })
  actualSha256: string;

  @ApiProperty({ description: "SHA-256 是否匹配" })
  sha256Match: boolean;

  @ApiProperty({ description: "规范化字节数是否匹配" })
  sizeMatch: boolean;

  @ApiProperty()
  expectedSizeBytes: number;

  @ApiProperty()
  actualSizeBytes: number;

  @ApiProperty({ enum: EVIDENCE_PACK_STATUSES })
  status: EvidencePackStatus;

  @ApiPropertyOptional({ nullable: true })
  sealedAt: string | null;

  @ApiPropertyOptional({ nullable: true })
  sealedBy: string | null;

  @ApiPropertyOptional({ nullable: true })
  retentionUntil: string | null;

  @ApiProperty({
    description: "当前是否仍处于有效保留期内（封存包在保留期内禁止修改与删除）",
  })
  retentionActive: boolean;

  @ApiProperty({ description: "本次校验时刻（ISO 8601）" })
  checkedAt: string;
}
