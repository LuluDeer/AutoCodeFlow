import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidateNested,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { isValidIanaTimeZone } from "../approval-escalation.engine";
import {
  APPROVAL_ESCALATION_ACTIONS,
  APPROVAL_ESCALATION_RISK_LEVELS,
  APPROVAL_ESCALATION_TARGET_TYPES,
  APPROVAL_ESCALATION_TIER_LEVELS,
  APPROVAL_SLA_STATES,
  ESCALATION_RULE_MAX_PRIORITY,
  ESCALATION_RULE_MIN_PRIORITY,
  ESCALATION_TIER_MAX_AFTER_MINUTES,
  ESCALATION_TIER_MIN_AFTER_MINUTES,
  type ApprovalEscalationAction,
  type ApprovalEscalationQuietHours,
  type ApprovalEscalationRiskLevel,
  type ApprovalEscalationTargetType,
  type ApprovalEscalationTier,
  type ApprovalEscalationTierLevel,
  type ApprovalEscalationTimelineEntry,
  type ApprovalSlaState,
  type PendingApprovalSlaItem,
} from "../approval-escalation.types";

function trimString(value: unknown): unknown {
  return typeof value === "string" ? value.trim() : value;
}

function normalizeLowerString(value: unknown): unknown {
  return typeof value === "string" ? value.trim().toLowerCase() : value;
}

function normalizeRiskLevelArray(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item) =>
    typeof item === "string" ? item.trim().toLowerCase() : item,
  );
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

@ValidatorConstraint({ name: "isIanaTimeZone", async: false })
export class IsIanaTimeZoneConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === "string" && isValidIanaTimeZone(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a valid IANA timezone (e.g. Asia/Shanghai, UTC).`;
  }
}

@ValidatorConstraint({ name: "ascendingEscalationTiers", async: false })
export class AscendingEscalationTiersConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (!Array.isArray(value) || value.length === 0 || value.length > 3) {
      return false;
    }
    let prevTier = 0;
    let prevMinutes = 0;
    for (const item of value) {
      if (!item || typeof item !== "object") return false;
      const tier = (item as { tier?: unknown }).tier;
      const afterMinutes = (item as { afterMinutes?: unknown }).afterMinutes;
      if (
        typeof tier !== "number" ||
        !Number.isInteger(tier) ||
        tier <= prevTier
      ) {
        return false;
      }
      if (
        typeof afterMinutes !== "number" ||
        !Number.isInteger(afterMinutes) ||
        afterMinutes <= prevMinutes
      ) {
        return false;
      }
      prevTier = tier;
      prevMinutes = afterMinutes;
    }
    return true;
  }

  defaultMessage(): string {
    return "tiers must contain 1..3 entries with strictly ascending unique tier (1|2|3) and strictly ascending afterMinutes.";
  }
}

// ─── Nested DTOs ─────────────────────────────────────────────────────────────

export class ApprovalEscalationTierDto implements ApprovalEscalationTier {
  @ApiProperty({
    description: "升级阶梯序号（1 / 2 / 3，按序递增）",
    enum: APPROVAL_ESCALATION_TIER_LEVELS,
    example: 1,
  })
  @IsInt()
  @IsIn(APPROVAL_ESCALATION_TIER_LEVELS)
  tier: ApprovalEscalationTierLevel;

  @ApiProperty({
    description: "待审批持续超过该分钟数后触发本级升级（1..10080）",
    minimum: ESCALATION_TIER_MIN_AFTER_MINUTES,
    maximum: ESCALATION_TIER_MAX_AFTER_MINUTES,
    example: 15,
  })
  @IsInt()
  @Min(ESCALATION_TIER_MIN_AFTER_MINUTES)
  @Max(ESCALATION_TIER_MAX_AFTER_MINUTES)
  afterMinutes: number;

  @ApiProperty({
    description: "升级触达目标类型",
    enum: APPROVAL_ESCALATION_TARGET_TYPES,
    example: "oncall",
  })
  @Transform(({ value }) => normalizeLowerString(value))
  @IsString()
  @IsIn(APPROVAL_ESCALATION_TARGET_TYPES)
  targetType: ApprovalEscalationTargetType;

  @ApiProperty({
    description: "升级目标标识（用户名/角色名/值班组标识/通知渠道 ID）",
    maxLength: 160,
    example: "sre-primary-oncall",
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  targetRef: string;

  @ApiProperty({
    description: "本级升级动作",
    enum: APPROVAL_ESCALATION_ACTIONS,
    example: "notify",
  })
  @Transform(({ value }) => normalizeLowerString(value))
  @IsString()
  @IsIn(APPROVAL_ESCALATION_ACTIONS)
  action: ApprovalEscalationAction;
}

export class ApprovalEscalationQuietHoursDto implements ApprovalEscalationQuietHours {
  @ApiProperty({ description: "是否启用静默时段", example: true })
  @IsBoolean()
  enabled: boolean;

  @ApiProperty({
    description: "IANA 时区名称",
    maxLength: 64,
    example: "Asia/Shanghai",
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Validate(IsIanaTimeZoneConstraint)
  timezone: string;

  @ApiProperty({
    description: "静默开始小时（0..23）",
    minimum: 0,
    maximum: 23,
    example: 22,
  })
  @IsInt()
  @Min(0)
  @Max(23)
  startHour: number;

  @ApiProperty({
    description: "静默结束小时（0..23，小于 startHour 表示跨午夜）",
    minimum: 0,
    maximum: 23,
    example: 8,
  })
  @IsInt()
  @Min(0)
  @Max(23)
  endHour: number;

  @ApiProperty({
    description: "静默时段是否延后非 critical 风险审批提醒",
    example: true,
  })
  @IsBoolean()
  deferNonCritical: boolean;
}

// ─── Request DTOs ────────────────────────────────────────────────────────────

export class ListApprovalEscalationRulesQueryDto {
  @ApiPropertyOptional({
    description: "按启用状态筛选",
    type: Boolean,
  })
  @IsOptional()
  @Transform(({ value }) => coerceQueryBoolean(value))
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "按项目 UUID 筛选（包含全局规则或精确项目规则）",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;
}

export class PendingSlaQueryDto {
  @ApiPropertyOptional({
    description: "可选项目 UUID 上下文，用于匹配项目级升级规则",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;
}

export class CreateApprovalEscalationRuleDto {
  @ApiProperty({
    description: "升级规则名称",
    maxLength: 120,
    example: "高危生产部署三级催办",
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional({
    description: "规则说明",
    maxLength: 2000,
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trimString(value)))
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    description: "是否启用，默认 true",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "优先级（0..10000，数值越小越优先，默认 100）",
    minimum: ESCALATION_RULE_MIN_PRIORITY,
    maximum: ESCALATION_RULE_MAX_PRIORITY,
    default: 100,
  })
  @IsOptional()
  @IsInt()
  @Min(ESCALATION_RULE_MIN_PRIORITY)
  @Max(ESCALATION_RULE_MAX_PRIORITY)
  priority?: number;

  @ApiPropertyOptional({
    description: "绑定项目 UUID；为空表示全局生效",
    nullable: true,
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    description: "匹配的风险等级集合；空数组表示匹配全部风险等级",
    enum: APPROVAL_ESCALATION_RISK_LEVELS,
    isArray: true,
    default: [],
  })
  @IsOptional()
  @Transform(({ value }) => normalizeRiskLevelArray(value))
  @IsArray()
  @ArrayMaxSize(4)
  @IsIn(APPROVAL_ESCALATION_RISK_LEVELS, { each: true })
  riskLevels?: ApprovalEscalationRiskLevel[];

  @ApiPropertyOptional({
    description: "工具名通配符（支持 * 和 ?，大小写不敏感）；为空匹配全部工具",
    maxLength: 160,
    nullable: true,
    example: "deploy_*",
  })
  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trimString(value)))
  @IsString()
  @MaxLength(160)
  toolPattern?: string | null;

  @ApiProperty({
    description: "分级升级阶梯（1..3 级，tier 与 afterMinutes 均须严格升序）",
    type: [ApprovalEscalationTierDto],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => ApprovalEscalationTierDto)
  @Validate(AscendingEscalationTiersConstraint)
  tiers: ApprovalEscalationTierDto[];

  @ApiPropertyOptional({
    description: "可选静默时段策略",
    type: ApprovalEscalationQuietHoursDto,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovalEscalationQuietHoursDto)
  quietHours?: ApprovalEscalationQuietHoursDto | null;
}

export class UpdateApprovalEscalationRuleDto {
  @ApiPropertyOptional({ description: "升级规则名称", maxLength: 120 })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({
    description: "规则说明",
    maxLength: 2000,
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trimString(value)))
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "优先级（0..10000，数值越小越优先）",
    minimum: ESCALATION_RULE_MIN_PRIORITY,
    maximum: ESCALATION_RULE_MAX_PRIORITY,
  })
  @IsOptional()
  @IsInt()
  @Min(ESCALATION_RULE_MIN_PRIORITY)
  @Max(ESCALATION_RULE_MAX_PRIORITY)
  priority?: number;

  @ApiPropertyOptional({
    description: "绑定项目 UUID；传 null 清除绑定改为全局",
    nullable: true,
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    description: "匹配的风险等级集合；传空数组表示匹配全部风险等级",
    enum: APPROVAL_ESCALATION_RISK_LEVELS,
    isArray: true,
  })
  @IsOptional()
  @Transform(({ value }) => normalizeRiskLevelArray(value))
  @IsArray()
  @ArrayMaxSize(4)
  @IsIn(APPROVAL_ESCALATION_RISK_LEVELS, { each: true })
  riskLevels?: ApprovalEscalationRiskLevel[];

  @ApiPropertyOptional({
    description: "工具名通配符（支持 * 和 ?）；传 null 清除过滤",
    maxLength: 160,
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trimString(value)))
  @IsString()
  @MaxLength(160)
  toolPattern?: string | null;

  @ApiPropertyOptional({
    description: "分级升级阶梯（1..3 级，tier 与 afterMinutes 均须严格升序）",
    type: [ApprovalEscalationTierDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => ApprovalEscalationTierDto)
  @Validate(AscendingEscalationTiersConstraint)
  tiers?: ApprovalEscalationTierDto[];

  @ApiPropertyOptional({
    description: "静默时段策略；传 null 清除静默时段",
    type: ApprovalEscalationQuietHoursDto,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovalEscalationQuietHoursDto)
  quietHours?: ApprovalEscalationQuietHoursDto | null;
}

export class SimulateApprovalEscalationDto {
  @ApiProperty({
    description: "模拟审批的风险等级",
    enum: APPROVAL_ESCALATION_RISK_LEVELS,
    example: "high",
  })
  @Transform(({ value }) => normalizeLowerString(value))
  @IsString()
  @IsIn(APPROVAL_ESCALATION_RISK_LEVELS)
  riskLevel: ApprovalEscalationRiskLevel;

  @ApiPropertyOptional({
    description: "模拟的工具名称",
    maxLength: 160,
    example: "deploy_production",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(160)
  toolName?: string;

  @ApiPropertyOptional({
    description: "模拟的项目 UUID",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    description: "模拟发起审批的 ISO8601 时间戳（默认当前时刻）",
    example: "2026-12-26T15:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601()
  simulatedAt?: string;
}

// ─── Response DTOs ───────────────────────────────────────────────────────────

export class ApprovalEscalationRuleDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true, type: String })
  description: string | null;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  priority: number;

  @ApiProperty({ nullable: true, type: String })
  projectId: string | null;

  @ApiProperty({ enum: APPROVAL_ESCALATION_RISK_LEVELS, isArray: true })
  riskLevels: ApprovalEscalationRiskLevel[];

  @ApiProperty({ nullable: true, type: String })
  toolPattern: string | null;

  @ApiProperty({ type: [ApprovalEscalationTierDto] })
  tiers: ApprovalEscalationTier[];

  @ApiProperty({ type: ApprovalEscalationQuietHoursDto, nullable: true })
  quietHours: ApprovalEscalationQuietHours | null;

  @ApiProperty({ nullable: true, type: Number })
  createdBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class ApprovalEscalationRuleListDto {
  @ApiProperty({ type: [ApprovalEscalationRuleDto] })
  items: ApprovalEscalationRuleDto[];

  @ApiProperty()
  total: number;
}

export class DeleteApprovalEscalationRuleResponseDto {
  @ApiProperty({ example: true })
  deleted: true;

  @ApiProperty()
  id: string;
}

export class ApprovalEscalationTimelineEntryDto implements ApprovalEscalationTimelineEntry {
  @ApiProperty({ enum: APPROVAL_ESCALATION_TIER_LEVELS })
  tier: ApprovalEscalationTierLevel;

  @ApiProperty()
  afterMinutes: number;

  @ApiProperty({ enum: APPROVAL_ESCALATION_TARGET_TYPES })
  targetType: ApprovalEscalationTargetType;

  @ApiProperty()
  targetRef: string;

  @ApiProperty({ enum: APPROVAL_ESCALATION_ACTIONS })
  action: ApprovalEscalationAction;

  @ApiProperty()
  quietHoursDeferred: boolean;
}

export class SimulateApprovalEscalationResponseDto {
  @ApiProperty({ nullable: true, type: String })
  matchedRuleId: string | null;

  @ApiProperty({ nullable: true, type: String })
  matchedRuleName: string | null;

  @ApiProperty({ type: [ApprovalEscalationTimelineEntryDto] })
  timeline: ApprovalEscalationTimelineEntryDto[];
}

export class PendingApprovalSlaItemDto implements PendingApprovalSlaItem {
  @ApiProperty()
  approvalId: string;

  @ApiProperty()
  toolName: string;

  @ApiProperty({ enum: APPROVAL_ESCALATION_RISK_LEVELS })
  riskLevel: ApprovalEscalationRiskLevel;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  elapsedMinutes: number;

  @ApiProperty({ nullable: true, type: Number })
  nextTier: number | null;

  @ApiProperty({ nullable: true, type: Number })
  minutesUntilEscalation: number | null;

  @ApiProperty({ enum: APPROVAL_SLA_STATES })
  slaState: ApprovalSlaState;
}

export class PendingApprovalSlaListDto {
  @ApiProperty({ type: [PendingApprovalSlaItemDto] })
  items: PendingApprovalSlaItemDto[];
}
