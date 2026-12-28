import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  DEFAULT_SHADOW_CAMPAIGN_SOURCES,
  DEFAULT_SHADOW_MAX_RUNS,
  DEFAULT_SHADOW_SAMPLE_RATE,
  SHADOW_CAMPAIGN_STATUSES,
  SHADOW_CAMPAIGN_UPDATABLE_STATUSES,
  type EmployeeShadowCampaign,
  type ShadowCampaignStatus,
  type ShadowCampaignUpdatableStatus,
} from "../entities/employee-shadow-campaign.entity";
import {
  SHADOW_COMPARISON_VERDICTS,
  SHADOW_REVIEWABLE_VERDICTS,
  type EmployeeShadowComparison,
  type ShadowComparisonVerdict,
  type ShadowDivergenceSummary,
  type ShadowReviewableVerdict,
  type ShadowToolCallRecord,
} from "../entities/employee-shadow-comparison.entity";

function toIso(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return new Date().toISOString();
}

function toNullableIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return null;
}

function toNumeric(value: number | string | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export class ListShadowCampaignsQueryDto {
  @ApiPropertyOptional({
    enum: SHADOW_CAMPAIGN_STATUSES,
    description: "按演练活动状态过滤",
  })
  @IsOptional()
  @IsIn(SHADOW_CAMPAIGN_STATUSES)
  status?: ShadowCampaignStatus;

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;
}

export class CreateShadowCampaignDto {
  @ApiProperty({
    maxLength: 120,
    description: "灰度影子演练活动名称",
    example: "v2-onboarding-shadow",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiProperty({ description: "当前生产对照版本 UUID" })
  @IsUuidShape()
  prodVersionId: string;

  @ApiProperty({
    description: "待演练候选版本 UUID（不得与 prodVersionId 相同）",
  })
  @IsUuidShape()
  candidateVersionId: string;

  @ApiPropertyOptional({
    default: DEFAULT_SHADOW_SAMPLE_RATE,
    minimum: 0,
    maximum: 1,
    description: "影子流量采样率（0~1）",
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  sampleRate?: number;

  @ApiPropertyOptional({
    type: [String],
    default: [...DEFAULT_SHADOW_CAMPAIGN_SOURCES],
    description: "纳入影子对照的触发流量来源列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(16)
  @IsString({ each: true })
  sources?: string[];

  @ApiPropertyOptional({
    default: DEFAULT_SHADOW_MAX_RUNS,
    minimum: 1,
    maximum: 10000,
    description: "最大影子对照样本数上限",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  maxShadowRuns?: number;

  @ApiPropertyOptional({
    default: true,
    description:
      "是否拦截影子候选版本的写操作工具调用（仅记录意图、不产生副作用）",
  })
  @IsOptional()
  @IsBoolean()
  interceptMutatingTools?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "演练活动过期时间（ISO-8601，可空）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsISO8601()
  expiresAt?: string | null;
}

export class UpdateShadowCampaignDto {
  @ApiPropertyOptional({
    enum: SHADOW_CAMPAIGN_UPDATABLE_STATUSES,
    description: "演练活动状态（promoted 仅允许通过 promote-check 门禁设置）",
  })
  @IsOptional()
  @IsIn(SHADOW_CAMPAIGN_UPDATABLE_STATUSES)
  status?: ShadowCampaignUpdatableStatus;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 1,
    description: "更新后的采样率（0~1）",
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  sampleRate?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 10000,
    description: "更新后的最大影子对照样本上限",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  maxShadowRuns?: number;

  @ApiPropertyOptional({
    description: "更新后的写操作工具拦截开关",
  })
  @IsOptional()
  @IsBoolean()
  interceptMutatingTools?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "更新后的过期时间（ISO-8601 或 null 清除过期时间）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsISO8601()
  expiresAt?: string | null;
}

export class ShadowToolCallInputDto implements ShadowToolCallRecord {
  @ApiProperty({ maxLength: 128, description: "工具名" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  toolName: string;

  @ApiPropertyOptional({
    maxLength: 2000,
    description: "调用参数摘要（入库前自动脱敏）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  argsSummary?: string;

  @ApiPropertyOptional({
    default: false,
    description: "是否为写操作/有副作用工具",
  })
  @IsOptional()
  @IsBoolean()
  mutating?: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 3_600_000,
    description: "调用耗时（毫秒）",
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(3_600_000)
  latencyMs?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 1_000_000_000,
    description: "估算成本（微美元）",
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1_000_000_000)
  costMicroUsd?: number;
}

export class RecordShadowComparisonDto {
  @ApiProperty({
    maxLength: 160,
    description: "触发本次对照的源事件引用（如 triggerRunId / webhookEventId）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  sourceEventRef: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "生产版本执行的会话 UUID",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUuidShape()
  prodSessionId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "影子候选版本执行的会话 UUID",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUuidShape()
  shadowSessionId?: string | null;

  @ApiPropertyOptional({
    type: [ShadowToolCallInputDto],
    default: [],
    description: "生产版本实际发出的工具调用列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ShadowToolCallInputDto)
  prodToolCalls?: ShadowToolCallInputDto[];

  @ApiPropertyOptional({
    type: [ShadowToolCallInputDto],
    default: [],
    description: "影子候选版本意图发出的工具调用列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ShadowToolCallInputDto)
  shadowIntendedToolCalls?: ShadowToolCallInputDto[];
}

export class ListShadowComparisonsQueryDto {
  @ApiPropertyOptional({
    enum: SHADOW_COMPARISON_VERDICTS,
    description: "按复核裁决状态过滤返回明细（summary 仍统计活动全量样本）",
  })
  @IsOptional()
  @IsIn(SHADOW_COMPARISON_VERDICTS)
  verdict?: ShadowComparisonVerdict;
}

export class SetComparisonVerdictDto {
  @ApiProperty({
    enum: SHADOW_REVIEWABLE_VERDICTS,
    description: "人工复核裁决（better | equivalent | regressed）",
  })
  @IsIn(SHADOW_REVIEWABLE_VERDICTS)
  verdict: ShadowReviewableVerdict;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description: "复核备注（入库前自动脱敏）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  reviewerNote?: string | null;
}

export class PromoteCheckDto {
  @ApiPropertyOptional({
    default: false,
    description:
      "当门禁校验通过（ready=true）时是否确认将演练活动置为 promoted",
  })
  @IsOptional()
  @IsBoolean()
  confirmPromote?: boolean;
}

// ─── Response DTOs ──────────────────────────────────────────────────────────

export class ShadowCampaignViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  employeeId: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  prodVersionId: string;

  @ApiProperty()
  candidateVersionId: string;

  @ApiProperty({ enum: SHADOW_CAMPAIGN_STATUSES })
  status: ShadowCampaignStatus;

  @ApiProperty()
  sampleRate: number;

  @ApiProperty({ type: [String] })
  sources: string[];

  @ApiProperty()
  maxShadowRuns: number;

  @ApiProperty()
  interceptMutatingTools: boolean;

  @ApiPropertyOptional({ nullable: true })
  expiresAt: string | null;

  @ApiPropertyOptional({ nullable: true })
  createdBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class ShadowCampaignListResponseDto {
  @ApiProperty({ type: [ShadowCampaignViewDto] })
  items: ShadowCampaignViewDto[];

  @ApiProperty()
  total: number;
}

export class ShadowDivergenceSummaryDto implements ShadowDivergenceSummary {
  @ApiProperty({ type: [String] })
  addedTools: string[];

  @ApiProperty({ type: [String] })
  removedTools: string[];

  @ApiProperty()
  argDiffCount: number;

  @ApiProperty()
  mutatingInterceptedCount: number;

  @ApiProperty()
  latencyDeltaMs: number;

  @ApiProperty()
  costDeltaMicroUsd: number;

  @ApiProperty()
  prodToolCount: number;

  @ApiProperty()
  shadowToolCount: number;
}

export class ShadowComparisonViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  campaignId: string;

  @ApiProperty()
  sourceEventRef: string;

  @ApiPropertyOptional({ nullable: true })
  prodSessionId: string | null;

  @ApiPropertyOptional({ nullable: true })
  shadowSessionId: string | null;

  @ApiProperty({ type: [ShadowToolCallInputDto] })
  prodToolCalls: ShadowToolCallRecord[];

  @ApiProperty({ type: [ShadowToolCallInputDto] })
  shadowIntendedToolCalls: ShadowToolCallRecord[];

  @ApiProperty()
  divergenceScore: number;

  @ApiProperty({ type: ShadowDivergenceSummaryDto })
  divergenceSummary: ShadowDivergenceSummary;

  @ApiProperty({ enum: SHADOW_COMPARISON_VERDICTS })
  verdict: ShadowComparisonVerdict;

  @ApiPropertyOptional({ nullable: true })
  reviewerNote: string | null;

  @ApiPropertyOptional({ nullable: true })
  reviewedBy: number | null;

  @ApiProperty()
  createdAt: string;
}

export class ShadowComparisonSummaryDto {
  @ApiProperty()
  total: number;

  @ApiProperty()
  pending: number;

  @ApiProperty()
  better: number;

  @ApiProperty()
  equivalent: number;

  @ApiProperty()
  regressed: number;

  @ApiProperty()
  avgDivergenceScore: number;

  @ApiProperty()
  readyToPromote: boolean;
}

export class ShadowComparisonListResponseDto {
  @ApiProperty({ type: ShadowCampaignViewDto })
  campaign: ShadowCampaignViewDto;

  @ApiProperty({ type: ShadowComparisonSummaryDto })
  summary: ShadowComparisonSummaryDto;

  @ApiProperty({ type: [ShadowComparisonViewDto] })
  items: ShadowComparisonViewDto[];
}

export class PromoteCheckResponseDto {
  @ApiProperty()
  ready: boolean;

  @ApiProperty()
  promoted: boolean;

  @ApiProperty({ type: [String] })
  blockers: string[];

  @ApiProperty({ type: ShadowComparisonSummaryDto })
  summary: ShadowComparisonSummaryDto;

  @ApiProperty({ type: ShadowCampaignViewDto })
  campaign: ShadowCampaignViewDto;
}

export function toShadowCampaignView(
  row: EmployeeShadowCampaign,
): ShadowCampaignViewDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    name: row.name,
    prodVersionId: row.prodVersionId,
    candidateVersionId: row.candidateVersionId,
    status: row.status,
    sampleRate: toNumeric(row.sampleRate),
    sources: Array.isArray(row.sources)
      ? [...row.sources]
      : [...DEFAULT_SHADOW_CAMPAIGN_SOURCES],
    maxShadowRuns: row.maxShadowRuns,
    interceptMutatingTools: Boolean(row.interceptMutatingTools),
    expiresAt: toNullableIso(row.expiresAt),
    createdBy: row.createdBy ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export function toShadowComparisonView(
  row: EmployeeShadowComparison,
): ShadowComparisonViewDto {
  return {
    id: row.id,
    campaignId: row.campaignId,
    sourceEventRef: row.sourceEventRef,
    prodSessionId: row.prodSessionId ?? null,
    shadowSessionId: row.shadowSessionId ?? null,
    prodToolCalls: Array.isArray(row.prodToolCalls) ? row.prodToolCalls : [],
    shadowIntendedToolCalls: Array.isArray(row.shadowIntendedToolCalls)
      ? row.shadowIntendedToolCalls
      : [],
    divergenceScore: toNumeric(row.divergenceScore),
    divergenceSummary: row.divergenceSummary ?? {
      addedTools: [],
      removedTools: [],
      argDiffCount: 0,
      mutatingInterceptedCount: 0,
      latencyDeltaMs: 0,
      costDeltaMicroUsd: 0,
      prodToolCount: 0,
      shadowToolCount: 0,
    },
    verdict: row.verdict,
    reviewerNote: row.reviewerNote ?? null,
    reviewedBy: row.reviewedBy ?? null,
    createdAt: toIso(row.createdAt),
  };
}
