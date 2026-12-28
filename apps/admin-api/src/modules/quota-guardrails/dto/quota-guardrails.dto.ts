import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

import {
  DEFAULT_QUOTA_SOFT_WARN_PCT,
  MAX_QUOTA_SOFT_WARN_PCT,
  MIN_QUOTA_SOFT_WARN_PCT,
  QUOTA_BUDGET_DECISIONS,
  QUOTA_BUDGET_HARD_ACTIONS,
  QUOTA_BUDGET_PERIODS,
  QUOTA_BUDGET_SCOPE_TYPES,
  QUOTA_BUDGET_STATUSES,
  type QuotaBudgetDecision,
  type QuotaBudgetHardAction,
  type QuotaBudgetPeriod,
  type QuotaBudgetScopeType,
  type QuotaBudgetStatus,
  type QuotaGuardrailBudget,
} from "../entities/quota-guardrail-budget.entity";
import type {
  BudgetUtilizationEvaluation,
  QuotaPeriodWindow,
} from "../quota-guardrails.util";

export const MAX_QUOTA_BUDGET_NAME_LENGTH = 160;
export const MAX_QUOTA_SCOPE_ID_LENGTH = 120;
export const MAX_QUOTA_MODEL_NAME_LENGTH = 160;
export const MAX_QUOTA_MICRO_USD = 1_000_000_000_000_000;
export const MAX_QUOTA_TOKENS = 1_000_000_000_000_000;

function transformOptionalBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value;
}

function transformOptionalStringOrNumberToString({
  value,
}: {
  value: unknown;
}): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return value;
}

function toIso(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return new Date().toISOString();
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

export class ListQuotaBudgetsQueryDto {
  @ApiPropertyOptional({
    enum: QUOTA_BUDGET_SCOPE_TYPES,
    description: "按作用域类型过滤（org | project | employee | user）",
  })
  @IsOptional()
  @IsIn(QUOTA_BUDGET_SCOPE_TYPES)
  scopeType?: QuotaBudgetScopeType;

  @ApiPropertyOptional({
    maxLength: MAX_QUOTA_SCOPE_ID_LENGTH,
    description: "按作用域目标标识精确过滤",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_QUOTA_SCOPE_ID_LENGTH)
  scopeId?: string;

  @ApiPropertyOptional({
    enum: QUOTA_BUDGET_PERIODS,
    description: "按统计周期过滤（daily | monthly）",
  })
  @IsOptional()
  @IsIn(QUOTA_BUDGET_PERIODS)
  period?: QuotaBudgetPeriod;

  @ApiPropertyOptional({
    description: "按启用状态过滤（true | false）",
  })
  @IsOptional()
  @Transform(transformOptionalBoolean)
  @IsBoolean()
  enabled?: boolean;
}

export class CreateQuotaBudgetDto {
  @ApiProperty({
    maxLength: MAX_QUOTA_BUDGET_NAME_LENGTH,
    example: "全组织月度预算上限",
    description: "预算护栏名称（1..160 字符）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_QUOTA_BUDGET_NAME_LENGTH)
  name: string;

  @ApiProperty({
    enum: QUOTA_BUDGET_SCOPE_TYPES,
    example: "project",
    description: "作用域类型：org | project | employee | user",
  })
  @IsIn(QUOTA_BUDGET_SCOPE_TYPES)
  scopeType: QuotaBudgetScopeType;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_QUOTA_SCOPE_ID_LENGTH,
    example: "00000000-0000-0000-0000-000000000001",
    description:
      "作用域目标标识（scopeType=org 时必须为 null 或省略；其余维度必填）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Transform(transformOptionalStringOrNumberToString)
  @IsString()
  @MaxLength(MAX_QUOTA_SCOPE_ID_LENGTH)
  scopeId?: string | null;

  @ApiProperty({
    enum: QUOTA_BUDGET_PERIODS,
    example: "monthly",
    description: "预算周期：daily | monthly",
  })
  @IsIn(QUOTA_BUDGET_PERIODS)
  period: QuotaBudgetPeriod;

  @ApiProperty({
    minimum: 1,
    maximum: MAX_QUOTA_MICRO_USD,
    example: 50_000_000,
    description: "金额预算上限（整数微美元，1 USD = 1_000_000）",
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_QUOTA_MICRO_USD)
  limitMicroUsd: number;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 1,
    maximum: MAX_QUOTA_TOKENS,
    example: 5_000_000,
    description: "可选 Token 上限（整数 Token 数，null 表示不限制 Token）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_QUOTA_TOKENS)
  limitTokens?: number | null;

  @ApiPropertyOptional({
    default: DEFAULT_QUOTA_SOFT_WARN_PCT,
    minimum: MIN_QUOTA_SOFT_WARN_PCT,
    maximum: MAX_QUOTA_SOFT_WARN_PCT,
    example: 80,
    description: "软告警百分比阈值（整数 1..99，默认 80）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_QUOTA_SOFT_WARN_PCT)
  @Max(MAX_QUOTA_SOFT_WARN_PCT)
  softWarnPct?: number;

  @ApiProperty({
    enum: QUOTA_BUDGET_HARD_ACTIONS,
    example: "downgrade_model",
    description:
      "超限硬动作：warn_only | downgrade_model | require_approval | block",
  })
  @IsIn(QUOTA_BUDGET_HARD_ACTIONS)
  hardAction: QuotaBudgetHardAction;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_QUOTA_MODEL_NAME_LENGTH,
    example: "gpt-4o-mini",
    description: "当 hardAction 为 downgrade_model 时必填的降级目标模型标识",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(MAX_QUOTA_MODEL_NAME_LENGTH)
  downgradeTargetModel?: string | null;

  @ApiPropertyOptional({
    default: true,
    description: "是否启用该预算规则（默认 true）",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateQuotaBudgetDto {
  @ApiPropertyOptional({ maxLength: MAX_QUOTA_BUDGET_NAME_LENGTH })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_QUOTA_BUDGET_NAME_LENGTH)
  name?: string;

  @ApiPropertyOptional({ enum: QUOTA_BUDGET_SCOPE_TYPES })
  @IsOptional()
  @IsIn(QUOTA_BUDGET_SCOPE_TYPES)
  scopeType?: QuotaBudgetScopeType;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_QUOTA_SCOPE_ID_LENGTH,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Transform(transformOptionalStringOrNumberToString)
  @IsString()
  @MaxLength(MAX_QUOTA_SCOPE_ID_LENGTH)
  scopeId?: string | null;

  @ApiPropertyOptional({ enum: QUOTA_BUDGET_PERIODS })
  @IsOptional()
  @IsIn(QUOTA_BUDGET_PERIODS)
  period?: QuotaBudgetPeriod;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: MAX_QUOTA_MICRO_USD,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_QUOTA_MICRO_USD)
  limitMicroUsd?: number;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 1,
    maximum: MAX_QUOTA_TOKENS,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_QUOTA_TOKENS)
  limitTokens?: number | null;

  @ApiPropertyOptional({
    minimum: MIN_QUOTA_SOFT_WARN_PCT,
    maximum: MAX_QUOTA_SOFT_WARN_PCT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_QUOTA_SOFT_WARN_PCT)
  @Max(MAX_QUOTA_SOFT_WARN_PCT)
  softWarnPct?: number;

  @ApiPropertyOptional({ enum: QUOTA_BUDGET_HARD_ACTIONS })
  @IsOptional()
  @IsIn(QUOTA_BUDGET_HARD_ACTIONS)
  hardAction?: QuotaBudgetHardAction;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_QUOTA_MODEL_NAME_LENGTH,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(MAX_QUOTA_MODEL_NAME_LENGTH)
  downgradeTargetModel?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class EvaluateQuotaGuardrailDto {
  @ApiPropertyOptional({
    maxLength: MAX_QUOTA_SCOPE_ID_LENGTH,
    description: "项目 ID（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_QUOTA_SCOPE_ID_LENGTH)
  projectId?: string;

  @ApiPropertyOptional({
    maxLength: MAX_QUOTA_SCOPE_ID_LENGTH,
    description: "数字员工 ID（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_QUOTA_SCOPE_ID_LENGTH)
  employeeId?: string;

  @ApiPropertyOptional({
    maxLength: MAX_QUOTA_SCOPE_ID_LENGTH,
    description: "调用人用户 ID（可选；非管理员缺省自动使用本人 ID）",
  })
  @IsOptional()
  @Transform(transformOptionalStringOrNumberToString)
  @IsString()
  @MaxLength(MAX_QUOTA_SCOPE_ID_LENGTH)
  userId?: string;

  @ApiPropertyOptional({
    default: 0,
    minimum: 0,
    maximum: MAX_QUOTA_MICRO_USD,
    description: "本次请求预估金额消耗（整数微美元，默认 0）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_QUOTA_MICRO_USD)
  estimatedRequestMicroUsd?: number;

  @ApiPropertyOptional({
    default: 0,
    minimum: 0,
    maximum: MAX_QUOTA_TOKENS,
    description: "本次请求预估 Token 消耗（整数，默认 0）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_QUOTA_TOKENS)
  estimatedRequestTokens?: number;
}

export class QuotaBudgetEnrichedViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: QUOTA_BUDGET_SCOPE_TYPES })
  scopeType: QuotaBudgetScopeType;

  @ApiPropertyOptional({ nullable: true, type: String })
  scopeId: string | null;

  @ApiProperty({ enum: QUOTA_BUDGET_PERIODS })
  period: QuotaBudgetPeriod;

  @ApiProperty({ description: "预算上限（整数微美元）" })
  limitMicroUsd: number;

  @ApiPropertyOptional({ nullable: true, type: Number })
  limitTokens: number | null;

  @ApiProperty({ description: "软告警阈值百分比（1..99）" })
  softWarnPct: number;

  @ApiProperty({ enum: QUOTA_BUDGET_HARD_ACTIONS })
  hardAction: QuotaBudgetHardAction;

  @ApiPropertyOptional({ nullable: true, type: String })
  downgradeTargetModel: string | null;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true, type: Number })
  createdBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;

  @ApiProperty({ description: "当前周期实时已消耗金额（整数微美元）" })
  spentMicroUsd: number;

  @ApiProperty({ description: "当前周期实时已消耗 Token 数（整数）" })
  spentTokens: number;

  @ApiProperty({ description: "金额使用率百分比（0..N）" })
  utilizationPct: number;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "Token 使用率百分比（0..N；未配置 limitTokens 时为 null）",
  })
  tokenUtilizationPct: number | null;

  @ApiProperty({ description: "周期末预计总消耗金额（整数微美元）" })
  projectedEndOfPeriodMicroUsd: number;

  @ApiProperty({ description: "周期末预计总消耗 Token（整数）" })
  projectedEndOfPeriodTokens: number;

  @ApiProperty({ description: "按当前燃烧率周期末是否预计超限" })
  projectedBreach: boolean;

  @ApiProperty({ enum: QUOTA_BUDGET_STATUSES })
  status: QuotaBudgetStatus;

  @ApiProperty({ enum: QUOTA_BUDGET_DECISIONS })
  recommendedAction: QuotaBudgetDecision;

  @ApiProperty({ description: "当前统计周期起点（ISO-8601）" })
  periodStart: string;

  @ApiProperty({ description: "当前统计周期终点（ISO-8601）" })
  periodEnd: string;

  @ApiProperty({ description: "当前周期已流逝比例（0..1）" })
  elapsedFractionOfPeriod: number;

  @ApiProperty({ description: "当前周期内缺少模型单价的未定价调用次数" })
  unpricedCalls: number;
}

export class QuotaBudgetListResponseDto {
  @ApiProperty({ type: [QuotaBudgetEnrichedViewDto] })
  items: QuotaBudgetEnrichedViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  evaluatedAt: string;

  @ApiProperty({
    description: "台账查询异常降级标记（true 表示按 0 消耗 fail-open 展示）",
  })
  ledgerDegraded: boolean;
}

export class DeleteQuotaBudgetResponseDto {
  @ApiProperty({ example: true })
  deleted: boolean;

  @ApiProperty()
  id: string;
}

export class MatchedQuotaBudgetEvaluationDto {
  @ApiProperty()
  budgetId: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: QUOTA_BUDGET_SCOPE_TYPES })
  scopeType: QuotaBudgetScopeType;

  @ApiPropertyOptional({ nullable: true, type: String })
  scopeId: string | null;

  @ApiProperty({ enum: QUOTA_BUDGET_PERIODS })
  period: QuotaBudgetPeriod;

  @ApiProperty()
  limitMicroUsd: number;

  @ApiPropertyOptional({ nullable: true, type: Number })
  limitTokens: number | null;

  @ApiProperty()
  softWarnPct: number;

  @ApiProperty({ enum: QUOTA_BUDGET_HARD_ACTIONS })
  hardAction: QuotaBudgetHardAction;

  @ApiPropertyOptional({ nullable: true, type: String })
  downgradeTargetModel: string | null;

  @ApiProperty()
  spentMicroUsd: number;

  @ApiProperty()
  spentTokens: number;

  @ApiProperty()
  effectiveMicroUsd: number;

  @ApiProperty()
  effectiveTokens: number;

  @ApiProperty()
  utilizationPct: number;

  @ApiPropertyOptional({ nullable: true, type: Number })
  tokenUtilizationPct: number | null;

  @ApiProperty()
  projectedEndOfPeriodMicroUsd: number;

  @ApiProperty()
  projectedEndOfPeriodTokens: number;

  @ApiProperty()
  projectedBreach: boolean;

  @ApiProperty({ enum: QUOTA_BUDGET_STATUSES })
  status: QuotaBudgetStatus;

  @ApiProperty({ enum: QUOTA_BUDGET_DECISIONS })
  recommendedAction: QuotaBudgetDecision;
}

export class EvaluateQuotaGuardrailResponseDto {
  @ApiProperty({ enum: QUOTA_BUDGET_DECISIONS })
  decision: QuotaBudgetDecision;

  @ApiPropertyOptional({ nullable: true, type: String })
  downgradeTargetModel: string | null;

  @ApiProperty()
  evaluatedAt: string;

  @ApiProperty()
  ledgerDegraded: boolean;

  @ApiProperty({ type: [MatchedQuotaBudgetEvaluationDto] })
  matchedBudgets: MatchedQuotaBudgetEvaluationDto[];
}

export function toQuotaBudgetEnrichedView(
  entity: QuotaGuardrailBudget,
  spend: {
    spentMicroUsd: number;
    spentTokens: number;
    unpricedCalls: number;
  },
  evaluation: BudgetUtilizationEvaluation,
  window: QuotaPeriodWindow,
): QuotaBudgetEnrichedViewDto {
  return {
    id: entity.id,
    name: entity.name,
    scopeType: entity.scopeType,
    scopeId: entity.scopeId ?? null,
    period: entity.period,
    limitMicroUsd: toInt(entity.limitMicroUsd),
    limitTokens:
      entity.limitTokens === null || entity.limitTokens === undefined
        ? null
        : toInt(entity.limitTokens),
    softWarnPct: toInt(entity.softWarnPct),
    hardAction: entity.hardAction,
    downgradeTargetModel: entity.downgradeTargetModel ?? null,
    enabled: Boolean(entity.enabled),
    createdBy: entity.createdBy ?? null,
    createdAt: toIso(entity.createdAt),
    updatedAt: toIso(entity.updatedAt),
    spentMicroUsd: spend.spentMicroUsd,
    spentTokens: spend.spentTokens,
    utilizationPct: evaluation.utilizationPct,
    tokenUtilizationPct: evaluation.tokenUtilizationPct,
    projectedEndOfPeriodMicroUsd: evaluation.projectedEndOfPeriodMicroUsd,
    projectedEndOfPeriodTokens: evaluation.projectedEndOfPeriodTokens,
    projectedBreach: evaluation.projectedBreach,
    status: evaluation.status,
    recommendedAction: evaluation.recommendedAction,
    periodStart: window.periodStart.toISOString(),
    periodEnd: window.periodEnd.toISOString(),
    elapsedFractionOfPeriod: window.elapsedFractionOfPeriod,
    unpricedCalls: spend.unpricedCalls,
  };
}
