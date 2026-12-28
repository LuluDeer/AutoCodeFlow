import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  DEFAULT_LLM_SHADOW_MAX_DAILY_COST_MICRO_USD,
  DEFAULT_LLM_SHADOW_SAMPLE_RATE_PCT,
  MAX_LLM_SHADOW_SAMPLE_RATE_PCT,
  MIN_LLM_SHADOW_SAMPLE_RATE_PCT,
  type LlmShadowRule,
} from "../entities/llm-shadow-rule.entity";
import {
  LLM_SHADOW_SAMPLE_STATUSES,
  type LlmShadowSample,
  type LlmShadowSampleStatus,
} from "../entities/llm-shadow-sample.entity";
import {
  DEFAULT_REPORT_WINDOW_HOURS,
  MAX_REPORT_WINDOW_HOURS,
  MIN_REPORT_WINDOW_HOURS,
  resolveEffectiveSpentTodayMicroUsd,
} from "../llm-shadow.util";

export const MAX_SHADOW_COST_MICRO_USD = 1_000_000_000_000;
export const MAX_SHADOW_LATENCY_MS = 600_000;
export const MAX_SHADOW_DIFF_INPUT_LENGTH = 8_000;

function transformOptionalBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value;
}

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

function toInt(value: number | string | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.trunc(parsed);
  }
  return 0;
}

export class ListLlmShadowRulesQueryDto {
  @ApiPropertyOptional({
    maxLength: 120,
    description: "按源模型别名精确过滤（如 fast / balanced）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  sourceAlias?: string;

  @ApiPropertyOptional({
    description: "按启用状态过滤（true / false）",
  })
  @IsOptional()
  @Transform(transformOptionalBoolean)
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number = 1;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 50;
}

export class GetLlmShadowReportsQueryDto {
  @ApiPropertyOptional({
    description: "按单条影子规则 UUID 过滤",
  })
  @IsOptional()
  @IsUuidShape()
  ruleId?: string;

  @ApiPropertyOptional({
    maxLength: 120,
    description: "按源模型别名过滤",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  sourceAlias?: string;

  @ApiPropertyOptional({
    default: DEFAULT_REPORT_WINDOW_HOURS,
    minimum: MIN_REPORT_WINDOW_HOURS,
    maximum: MAX_REPORT_WINDOW_HOURS,
    description: "统计时间窗（小时，1..168，默认 24）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_REPORT_WINDOW_HOURS)
  @Max(MAX_REPORT_WINDOW_HOURS)
  windowHours?: number = DEFAULT_REPORT_WINDOW_HOURS;
}

export class CreateLlmShadowRuleDto {
  @ApiProperty({
    maxLength: 120,
    example: "balanced-to-candidate-v2",
    description: "灰度影子镜像规则名称",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiProperty({
    maxLength: 120,
    example: "balanced",
    description: "网关源别名（被镜像的线上路由别名）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  sourceAlias: string;

  @ApiProperty({
    maxLength: 160,
    example: "claude-sonnet-4-6",
    description: "候选影子目标模型名",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  shadowTargetModel: string;

  @ApiPropertyOptional({
    default: DEFAULT_LLM_SHADOW_SAMPLE_RATE_PCT,
    minimum: MIN_LLM_SHADOW_SAMPLE_RATE_PCT,
    maximum: MAX_LLM_SHADOW_SAMPLE_RATE_PCT,
    description: "采样率百分比（整数 1..100，默认 10）",
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_LLM_SHADOW_SAMPLE_RATE_PCT)
  @Max(MAX_LLM_SHADOW_SAMPLE_RATE_PCT)
  sampleRatePct?: number;

  @ApiPropertyOptional({
    default: DEFAULT_LLM_SHADOW_MAX_DAILY_COST_MICRO_USD,
    minimum: 0,
    maximum: MAX_SHADOW_COST_MICRO_USD,
    description:
      "每日影子预算上限（微美元，1 USD = 1_000_000，默认 5_000_000）",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SHADOW_COST_MICRO_USD)
  maxDailyCostMicroUsd?: number;

  @ApiPropertyOptional({
    default: true,
    description: "创建后是否立即启用镜像",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    example: "2027-01-15T00:00:00.000Z",
    description: "可选规则过期时间（ISO-8601）；到达后自动暂停采样",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsISO8601()
  expiresAt?: string | null;
}

export class UpdateLlmShadowRuleDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  sourceAlias?: string;

  @ApiPropertyOptional({ maxLength: 160 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  shadowTargetModel?: string;

  @ApiPropertyOptional({
    minimum: MIN_LLM_SHADOW_SAMPLE_RATE_PCT,
    maximum: MAX_LLM_SHADOW_SAMPLE_RATE_PCT,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_LLM_SHADOW_SAMPLE_RATE_PCT)
  @Max(MAX_LLM_SHADOW_SAMPLE_RATE_PCT)
  sampleRatePct?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_SHADOW_COST_MICRO_USD })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SHADOW_COST_MICRO_USD)
  maxDailyCostMicroUsd?: number;

  @ApiPropertyOptional({ description: "启用或暂停该影子规则" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "更新过期时间（传 null 清空过期限制）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsISO8601()
  expiresAt?: string | null;
}

export class RecordLlmShadowSampleDto {
  @ApiProperty({
    maxLength: 160,
    example: "gpt-4.1",
    description: "主路径实际命中的模型名",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  primaryModel: string;

  @ApiPropertyOptional({
    maxLength: 160,
    example: "claude-sonnet-4-6",
    description:
      "影子路径实际运行的模型名（省略时回落规则的 shadowTargetModel）",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  shadowModel?: string;

  @ApiProperty({ minimum: 0, maximum: MAX_SHADOW_LATENCY_MS })
  @IsInt()
  @Min(0)
  @Max(MAX_SHADOW_LATENCY_MS)
  primaryLatencyMs: number;

  @ApiProperty({ minimum: 0, maximum: MAX_SHADOW_LATENCY_MS })
  @IsInt()
  @Min(0)
  @Max(MAX_SHADOW_LATENCY_MS)
  shadowLatencyMs: number;

  @ApiPropertyOptional({
    default: 0,
    minimum: 0,
    maximum: MAX_SHADOW_COST_MICRO_USD,
    description: "主模型本次请求成本（微美元）",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SHADOW_COST_MICRO_USD)
  primaryCostMicroUsd?: number;

  @ApiPropertyOptional({
    default: 0,
    minimum: 0,
    maximum: MAX_SHADOW_COST_MICRO_USD,
    description: "影子模型本次请求成本（微美元，将计入规则当日累计消耗）",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SHADOW_COST_MICRO_USD)
  shadowCostMicroUsd?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  finishReasonMatch?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  schemaValid?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_SHADOW_DIFF_INPUT_LENGTH,
    description: "响应差异摘要（服务端强制执行凭据脱敏并截断后落库）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(MAX_SHADOW_DIFF_INPUT_LENGTH)
  maskedDiffPreview?: string | null;

  @ApiPropertyOptional({
    enum: LLM_SHADOW_SAMPLE_STATUSES,
    default: "ok",
  })
  @IsOptional()
  @IsIn([...LLM_SHADOW_SAMPLE_STATUSES])
  status?: LlmShadowSampleStatus;
}

export class LlmShadowRuleViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  sourceAlias: string;

  @ApiProperty()
  shadowTargetModel: string;

  @ApiProperty()
  sampleRatePct: number;

  @ApiProperty()
  maxDailyCostMicroUsd: number;

  @ApiProperty()
  spentTodayMicroUsd: number;

  @ApiPropertyOptional({ nullable: true })
  spentDayKey: string | null;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  expiresAt: string | null;

  @ApiPropertyOptional({ nullable: true })
  createdBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class LlmShadowRuleListResponseDto {
  @ApiProperty({ type: [LlmShadowRuleViewDto] })
  items: LlmShadowRuleViewDto[];

  @ApiProperty()
  total: number;
}

export class DeleteLlmShadowRuleResponseDto {
  @ApiProperty({ example: true })
  deleted: true;

  @ApiProperty()
  id: string;
}

export class LlmShadowSampleViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  ruleId: string;

  @ApiProperty()
  primaryModel: string;

  @ApiProperty()
  shadowModel: string;

  @ApiProperty()
  primaryLatencyMs: number;

  @ApiProperty()
  shadowLatencyMs: number;

  @ApiProperty()
  primaryCostMicroUsd: number;

  @ApiProperty()
  shadowCostMicroUsd: number;

  @ApiProperty()
  finishReasonMatch: boolean;

  @ApiProperty()
  schemaValid: boolean;

  @ApiPropertyOptional({ nullable: true })
  maskedDiffPreview: string | null;

  @ApiProperty({ enum: LLM_SHADOW_SAMPLE_STATUSES })
  status: LlmShadowSampleStatus;

  @ApiProperty()
  createdAt: string;
}

export class RecordLlmShadowSampleResponseDto {
  @ApiProperty({ type: LlmShadowSampleViewDto })
  sample: LlmShadowSampleViewDto;

  @ApiProperty({ type: LlmShadowRuleViewDto })
  rule: LlmShadowRuleViewDto;

  @ApiProperty({
    description: "写入本次样本后是否因触发每日预算上限而自动暂停规则",
  })
  autoPaused: boolean;

  @ApiPropertyOptional({
    nullable: true,
    enum: ["daily_budget_exhausted"],
  })
  autoPauseReason: "daily_budget_exhausted" | null;
}

export class LlmShadowRuleReportSummaryDto {
  @ApiProperty()
  ruleId: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  sourceAlias: string;

  @ApiProperty()
  shadowTargetModel: string;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  sampleRatePct: number;

  @ApiProperty()
  maxDailyCostMicroUsd: number;

  @ApiProperty()
  spentTodayMicroUsd: number;

  @ApiPropertyOptional({ nullable: true })
  expiresAt: string | null;

  @ApiProperty()
  sampleCount: number;

  @ApiProperty()
  primaryP50Ms: number;

  @ApiProperty()
  primaryP95Ms: number;

  @ApiProperty()
  shadowP50Ms: number;

  @ApiProperty()
  shadowP95Ms: number;

  @ApiProperty({
    description: "预估成本节省百分比（正值代表影子模型更便宜，负值代表更贵）",
  })
  estimatedSavingsPct: number;

  @ApiProperty()
  primaryTotalCostMicroUsd: number;

  @ApiProperty()
  shadowTotalCostMicroUsd: number;

  @ApiProperty()
  schemaPassRatePct: number;

  @ApiProperty()
  finishParityPct: number;

  @ApiProperty()
  errorRatePct: number;

  @ApiProperty({ type: [LlmShadowSampleViewDto] })
  recentSamples: LlmShadowSampleViewDto[];
}

export class LlmShadowReportResponseDto {
  @ApiProperty()
  windowHours: number;

  @ApiProperty()
  generatedAt: string;

  @ApiProperty({ type: [LlmShadowRuleReportSummaryDto] })
  rulesSummary: LlmShadowRuleReportSummaryDto[];
}

export function toLlmShadowRuleView(
  rule: LlmShadowRule,
  now: Date = new Date(),
): LlmShadowRuleViewDto {
  const effectiveSpent = resolveEffectiveSpentTodayMicroUsd(rule, now);
  return {
    id: rule.id,
    name: rule.name,
    sourceAlias: rule.sourceAlias,
    shadowTargetModel: rule.shadowTargetModel,
    sampleRatePct: toInt(rule.sampleRatePct),
    maxDailyCostMicroUsd: toInt(rule.maxDailyCostMicroUsd),
    spentTodayMicroUsd: effectiveSpent,
    spentDayKey: rule.spentDayKey ?? null,
    enabled: Boolean(rule.enabled),
    expiresAt: toNullableIso(rule.expiresAt),
    createdBy: rule.createdBy ?? null,
    createdAt: toIso(rule.createdAt),
    updatedAt: toIso(rule.updatedAt),
  };
}

export function toLlmShadowSampleView(
  sample: LlmShadowSample,
): LlmShadowSampleViewDto {
  return {
    id: sample.id,
    ruleId: sample.ruleId,
    primaryModel: sample.primaryModel,
    shadowModel: sample.shadowModel,
    primaryLatencyMs: toInt(sample.primaryLatencyMs),
    shadowLatencyMs: toInt(sample.shadowLatencyMs),
    primaryCostMicroUsd: toInt(sample.primaryCostMicroUsd),
    shadowCostMicroUsd: toInt(sample.shadowCostMicroUsd),
    finishReasonMatch: Boolean(sample.finishReasonMatch),
    schemaValid: Boolean(sample.schemaValid),
    maskedDiffPreview: sample.maskedDiffPreview ?? null,
    status: sample.status,
    createdAt: toIso(sample.createdAt),
  };
}
