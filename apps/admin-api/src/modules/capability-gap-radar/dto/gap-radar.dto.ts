import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  GAP_CATEGORIES,
  GAP_RADAR_DEFAULT_WINDOW_DAYS,
  GAP_RADAR_MAX_WINDOW_DAYS,
  GAP_RADAR_MIN_WINDOW_DAYS,
  GAP_RADAR_PROMOTE_TITLE_MAX_LENGTH,
  GAP_RECOMMENDATION_ACTIONS,
  GAP_SEVERITIES,
  PROMOTE_MEMORY_TARGET_KINDS,
  type CapabilityGapItem,
  type CapabilityGapRadarReport,
  type CapabilityGapRadarSignalHealth,
  type GapCategory,
  type GapRecommendation,
  type GapRecommendationAction,
  type GapSeverity,
  type MemoryPromotionCandidate,
  type PromoteMemoryFrontMatter,
  type PromoteMemoryResult,
  type PromoteMemoryTargetKind,
} from "../gap-radar.types";

/**
 * GET /capability-gap-radar/employees/:employeeId query parameters.
 */
export class GapRadarQueryDto {
  @ApiPropertyOptional({
    description: "回看时间窗口（天数，1..90，默认 14）",
    minimum: GAP_RADAR_MIN_WINDOW_DAYS,
    maximum: GAP_RADAR_MAX_WINDOW_DAYS,
    default: GAP_RADAR_DEFAULT_WINDOW_DAYS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(GAP_RADAR_MIN_WINDOW_DAYS)
  @Max(GAP_RADAR_MAX_WINDOW_DAYS)
  windowDays?: number;
}

/**
 * POST /capability-gap-radar/employees/:employeeId/promote-memory request body.
 */
export class PromoteGapMemoryDto {
  @ApiProperty({
    format: "uuid",
    description: "待升格的员工记忆 UUID（必须归属目标员工）",
  })
  @IsUuidShape()
  memoryId: string;

  @ApiProperty({
    enum: [...PROMOTE_MEMORY_TARGET_KINDS],
    description: "升格目标资产类型（当前支持 sop_draft）",
  })
  @IsIn([...PROMOTE_MEMORY_TARGET_KINDS])
  targetKind: PromoteMemoryTargetKind;

  @ApiPropertyOptional({
    maxLength: GAP_RADAR_PROMOTE_TITLE_MAX_LENGTH,
    description: "自定义草稿 SOP 标题（可选，最长 160 字符）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(GAP_RADAR_PROMOTE_TITLE_MAX_LENGTH)
  title?: string;

  @ApiPropertyOptional({
    default: true,
    description:
      "演练模式开关（默认 true：仅预览不落库；false 时创建草稿 SOP 并记录审计）",
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

export class GapRecommendationDto implements GapRecommendation {
  @ApiProperty({ enum: [...GAP_RECOMMENDATION_ACTIONS] })
  action: GapRecommendationAction;

  @ApiProperty()
  summary: string;

  @ApiProperty({ nullable: true })
  suggestedCapabilityKey: string | null;

  @ApiProperty({ nullable: true })
  suggestedCapabilityKind: string | null;
}

export class CapabilityGapItemDto implements CapabilityGapItem {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: [...GAP_CATEGORIES] })
  category: GapCategory;

  @ApiProperty()
  toolName: string;

  @ApiProperty({ enum: [...GAP_SEVERITIES] })
  severity: GapSeverity;

  @ApiProperty()
  count: number;

  @ApiProperty()
  totalCalls: number;

  @ApiProperty({ nullable: true })
  failRate: number | null;

  @ApiProperty({ nullable: true })
  p95Ms: number | null;

  @ApiProperty()
  deniedCount: number;

  @ApiProperty()
  failedCount: number;

  @ApiProperty()
  approvalDeniedCount: number;

  @ApiProperty()
  approvalExpiredCount: number;

  @ApiProperty({ nullable: true })
  sampleError: string | null;

  @ApiProperty({ type: GapRecommendationDto })
  recommendation: GapRecommendationDto;

  @ApiProperty({ nullable: true })
  lastSeenAt: string | null;
}

export class MemoryPromotionCandidateDto implements MemoryPromotionCandidate {
  @ApiProperty({ format: "uuid" })
  memoryId: string;

  @ApiProperty()
  scope: string;

  @ApiProperty()
  kind: string;

  @ApiProperty({ nullable: true })
  outcome: string | null;

  @ApiProperty()
  importance: number;

  @ApiProperty()
  accessCount: number;

  @ApiProperty()
  vitality: number;

  @ApiProperty()
  confidenceScore: number;

  @ApiProperty()
  excerpt: string;

  @ApiProperty()
  suggestedTitle: string;

  @ApiProperty({ type: [String] })
  tags: string[];

  @ApiProperty()
  updatedAt: string;
}

export class CapabilityGapRadarSignalHealthDto implements CapabilityGapRadarSignalHealth {
  @ApiProperty()
  toolCallsAvailable: boolean;

  @ApiProperty()
  approvalsAvailable: boolean;

  @ApiProperty()
  memoriesAvailable: boolean;

  @ApiProperty()
  capabilitiesAvailable: boolean;
}

export class CapabilityGapRadarReportDto implements CapabilityGapRadarReport {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({ nullable: true })
  employeeName: string | null;

  @ApiProperty()
  windowDays: number;

  @ApiProperty({ minimum: 0, maximum: 100 })
  healthScore: number;

  @ApiProperty()
  gapCount: number;

  @ApiProperty()
  p0Count: number;

  @ApiProperty()
  p1Count: number;

  @ApiProperty()
  p2Count: number;

  @ApiProperty({ type: [CapabilityGapItemDto] })
  gaps: CapabilityGapItemDto[];

  @ApiProperty({ type: [MemoryPromotionCandidateDto] })
  promotionCandidates: MemoryPromotionCandidateDto[];

  @ApiProperty({ type: CapabilityGapRadarSignalHealthDto })
  signals: CapabilityGapRadarSignalHealthDto;

  @ApiProperty()
  generatedAt: string;
}

export class PromoteMemoryFrontMatterDto implements PromoteMemoryFrontMatter {
  @ApiProperty({ format: "uuid" })
  sourceMemoryId: string;

  @ApiProperty({ format: "uuid" })
  promotedFromEmployeeId: string;

  @ApiProperty({ type: [String] })
  capabilities: string[];

  @ApiProperty({ type: [Object] })
  acceptance: unknown[];

  @ApiProperty({
    type: Object,
    example: { maxDurationSec: 600 },
  })
  constraints: {
    maxDurationSec: number;
  };
}

export class PromoteMemoryResultDto implements PromoteMemoryResult {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({ format: "uuid" })
  memoryId: string;

  @ApiProperty({ enum: [...PROMOTE_MEMORY_TARGET_KINDS] })
  targetKind: PromoteMemoryTargetKind;

  @ApiProperty()
  dryRun: boolean;

  @ApiProperty()
  created: boolean;

  @ApiProperty({ nullable: true, format: "uuid" })
  sopId: string | null;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: ["draft"] })
  status: "draft";

  @ApiProperty({ type: PromoteMemoryFrontMatterDto })
  frontMatter: PromoteMemoryFrontMatterDto;

  @ApiProperty()
  markdown: string;

  @ApiProperty()
  audited: boolean;

  @ApiProperty()
  generatedAt: string;
}
