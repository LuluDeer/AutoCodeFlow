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
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  SANDBOX_MODES,
  SANDBOX_NETWORK_MODES,
  type SandboxMode,
  type SandboxNetworkMode,
} from "../../sandbox-policy/sandbox-policy.types";
import {
  APPROVAL_AUTO_APPROVE_ALLOWED_MAX_RISK_LEVELS,
  APPROVAL_AUTO_POLICY_ACTIONS,
  APPROVAL_AUTO_POLICY_RISK_LEVELS,
  APPROVAL_AUTO_POLICY_SCOPE_TYPES,
  type ApprovalAutoApproveMaxRiskLevel,
  type ApprovalAutoPolicyAction,
  type ApprovalAutoPolicyGuardrails,
  type ApprovalAutoPolicyMatchConditions,
  type ApprovalAutoPolicyRiskLevel,
  type ApprovalAutoPolicyScopeType,
} from "../entities/approval-auto-policy-rule.entity";
import {
  APPROVAL_INTENSITIES,
  ATOMIC_PERMISSION_PRESET_IDS,
  AUTO_POLICY_DEFAULT_PRIORITY,
  AUTO_POLICY_DEFAULT_REPLAY_WINDOW_DAYS,
  AUTO_POLICY_MAX_PATTERN_LENGTH,
  AUTO_POLICY_MAX_PRIORITY,
  AUTO_POLICY_MAX_REPLAY_WINDOW_DAYS,
  AUTO_POLICY_MAX_TOOL_PATTERNS,
  AUTO_POLICY_MIN_PRIORITY,
  AUTO_POLICY_MIN_REPLAY_WINDOW_DAYS,
  type ApprovalIntensity,
  type AtomicPermissionPreset,
  type AtomicPermissionPresetId,
  type HistoricalReplayResult,
  type HistoricalReplaySampleMatch,
} from "../evaluator.util";

function trimString(value: unknown): unknown {
  return typeof value === "string" ? value.trim() : value;
}

function normalizeLowerString(value: unknown): unknown {
  return typeof value === "string" ? value.trim().toLowerCase() : value;
}

function trimStringArray(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item) => (typeof item === "string" ? item.trim() : item));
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

// ─── Nested Request / Response Sub-DTOs ───────────────────────────────────────

export class ApprovalAutoPolicyMatchConditionsDto implements ApprovalAutoPolicyMatchConditions {
  @ApiProperty({
    description:
      "工具名通配符列表（支持 `*` 与 `?`，线性无回溯匹配，1..50 条）",
    type: [String],
    example: ["read_*", "list_*", "git_status"],
  })
  @Transform(({ value }) => trimStringArray(value))
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(AUTO_POLICY_MAX_TOOL_PATTERNS)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(AUTO_POLICY_MAX_PATTERN_LENGTH, { each: true })
  toolPatterns: string[];

  @ApiProperty({
    description:
      "允许命中的最高风险等级；当 action=auto_approve 时硬不变量仅允许 low 或 medium（传入 high/critical 将返回 400）",
    enum: APPROVAL_AUTO_POLICY_RISK_LEVELS,
    example: "low",
  })
  @Transform(({ value }) => normalizeLowerString(value))
  @IsString()
  @IsIn(APPROVAL_AUTO_POLICY_RISK_LEVELS)
  maxRiskLevel: ApprovalAutoPolicyRiskLevel;

  @ApiProperty({
    description: "是否仅匹配只读工具调用（安全缺省建议 true）",
    default: true,
    example: true,
  })
  @IsBoolean()
  readOnlyOnly: boolean;

  @ApiPropertyOptional({
    description: "可选：仅当指定维护窗口处于活跃状态时才允许命中（UUID）",
    format: "uuid",
    example: "11111111-1111-4111-8111-111111111111",
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === null || value === "" ? undefined : trimString(value),
  )
  @IsUuidShape()
  requireActiveMaintenanceWindowId?: string;
}

export class ApprovalAutoPolicyGuardrailsDto implements ApprovalAutoPolicyGuardrails {
  @ApiPropertyOptional({
    description: "单小时最多自动放行次数（1..1000，默认 30）",
    minimum: 1,
    maximum: 1000,
    default: 30,
    example: 30,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  maxPerHour: number;

  @ApiPropertyOptional({
    description: "单会话最多自动放行次数（1..200，默认 10）",
    minimum: 1,
    maximum: 200,
    default: 10,
    example: 10,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  maxPerSession: number;

  @ApiPropertyOptional({
    description: "连续失败达到此次数时自动熔断规则（1..50，默认 3）",
    minimum: 1,
    maximum: 50,
    default: 3,
    example: 3,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  tripOnConsecutiveErrors: number;
}

// ─── Query & Mutation Request DTOs ────────────────────────────────────────────

export class ListApprovalAutoPolicyRulesQueryDto {
  @ApiPropertyOptional({
    description: "按启用状态过滤",
    type: Boolean,
  })
  @IsOptional()
  @Transform(({ value }) => coerceQueryBoolean(value))
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "按作用域类型过滤（global | project | employee）",
    enum: APPROVAL_AUTO_POLICY_SCOPE_TYPES,
  })
  @IsOptional()
  @Transform(({ value }) => normalizeLowerString(value))
  @IsString()
  @IsIn(APPROVAL_AUTO_POLICY_SCOPE_TYPES)
  scopeType?: ApprovalAutoPolicyScopeType;

  @ApiPropertyOptional({
    description: "按作用域目标 UUID 过滤",
    format: "uuid",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsUuidShape()
  scopeId?: string;

  @ApiPropertyOptional({
    description: "按策略动作过滤",
    enum: APPROVAL_AUTO_POLICY_ACTIONS,
  })
  @IsOptional()
  @Transform(({ value }) => normalizeLowerString(value))
  @IsString()
  @IsIn(APPROVAL_AUTO_POLICY_ACTIONS)
  action?: ApprovalAutoPolicyAction;

  @ApiPropertyOptional({
    description: "按熔断器触发状态过滤",
    type: Boolean,
  })
  @IsOptional()
  @Transform(({ value }) => coerceQueryBoolean(value))
  @IsBoolean()
  breakerTripped?: boolean;
}

export class CreateApprovalAutoPolicyRuleDto {
  @ApiProperty({
    description: "策略规则名称（1..120 字符）",
    maxLength: 120,
    example: "Read-only inspection auto-approve",
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional({
    description: "规则说明（最多 2000 字符）",
    nullable: true,
    maxLength: 2000,
  })
  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trimString(value)))
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    description: "是否立即启用（安全缺省 false，推荐先回放模拟再启用）",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "优先级（0..10000，数值越小优先级越高，默认 100）",
    minimum: AUTO_POLICY_MIN_PRIORITY,
    maximum: AUTO_POLICY_MAX_PRIORITY,
    default: AUTO_POLICY_DEFAULT_PRIORITY,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(AUTO_POLICY_MIN_PRIORITY)
  @Max(AUTO_POLICY_MAX_PRIORITY)
  priority?: number;

  @ApiPropertyOptional({
    description: "规则作用域类型（默认 global）",
    enum: APPROVAL_AUTO_POLICY_SCOPE_TYPES,
    default: "global",
  })
  @IsOptional()
  @Transform(({ value }) => normalizeLowerString(value))
  @IsString()
  @IsIn(APPROVAL_AUTO_POLICY_SCOPE_TYPES)
  scopeType?: ApprovalAutoPolicyScopeType;

  @ApiPropertyOptional({
    description:
      "作用域对象 UUID（scopeType=global 时必须为 null/省略；project/employee 时必填）",
    nullable: true,
    format: "uuid",
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === null || value === "" ? null : trimString(value),
  )
  @IsUuidShape()
  scopeId?: string | null;

  @ApiProperty({
    description: "规则匹配条件",
    type: ApprovalAutoPolicyMatchConditionsDto,
  })
  @IsObject()
  @ValidateNested()
  @Type(() => ApprovalAutoPolicyMatchConditionsDto)
  matchConditions: ApprovalAutoPolicyMatchConditionsDto;

  @ApiPropertyOptional({
    description: "命中后执行动作（默认 auto_approve）",
    enum: APPROVAL_AUTO_POLICY_ACTIONS,
    default: "auto_approve",
  })
  @IsOptional()
  @Transform(({ value }) => normalizeLowerString(value))
  @IsString()
  @IsIn(APPROVAL_AUTO_POLICY_ACTIONS)
  action?: ApprovalAutoPolicyAction;

  @ApiPropertyOptional({
    description:
      "速率与连续错误熔断护栏（缺省为 30/h、10/session、3 连续错熔断）",
    type: ApprovalAutoPolicyGuardrailsDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ApprovalAutoPolicyGuardrailsDto)
  guardrails?: Partial<ApprovalAutoPolicyGuardrailsDto>;

  @ApiPropertyOptional({
    description: "规则自动过期时间（ISO8601，null 表示永不过期）",
    nullable: true,
    example: "2027-01-15T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string | null;
}

export class UpdateApprovalAutoPolicyRuleDto {
  @ApiPropertyOptional({
    description: "策略规则名称（1..120 字符）",
    maxLength: 120,
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({
    description: "规则说明（最多 2000 字符，传 null 清空）",
    nullable: true,
    maxLength: 2000,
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
    description: "优先级（0..10000，数值越小优先级越高）",
    minimum: AUTO_POLICY_MIN_PRIORITY,
    maximum: AUTO_POLICY_MAX_PRIORITY,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(AUTO_POLICY_MIN_PRIORITY)
  @Max(AUTO_POLICY_MAX_PRIORITY)
  priority?: number;

  @ApiPropertyOptional({
    description: "规则作用域类型",
    enum: APPROVAL_AUTO_POLICY_SCOPE_TYPES,
  })
  @IsOptional()
  @Transform(({ value }) => normalizeLowerString(value))
  @IsString()
  @IsIn(APPROVAL_AUTO_POLICY_SCOPE_TYPES)
  scopeType?: ApprovalAutoPolicyScopeType;

  @ApiPropertyOptional({
    description: "作用域对象 UUID（scopeType=global 时须为 null）",
    nullable: true,
    format: "uuid",
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === null || value === "" ? null : trimString(value),
  )
  @IsUuidShape()
  scopeId?: string | null;

  @ApiPropertyOptional({
    description:
      "规则匹配条件（全量替换；若与 action=auto_approve 冲突将被 400 拒绝）",
    type: ApprovalAutoPolicyMatchConditionsDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ApprovalAutoPolicyMatchConditionsDto)
  matchConditions?: ApprovalAutoPolicyMatchConditionsDto;

  @ApiPropertyOptional({
    description: "命中后执行动作",
    enum: APPROVAL_AUTO_POLICY_ACTIONS,
  })
  @IsOptional()
  @Transform(({ value }) => normalizeLowerString(value))
  @IsString()
  @IsIn(APPROVAL_AUTO_POLICY_ACTIONS)
  action?: ApprovalAutoPolicyAction;

  @ApiPropertyOptional({
    description: "速率与熔断护栏配置",
    type: ApprovalAutoPolicyGuardrailsDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ApprovalAutoPolicyGuardrailsDto)
  guardrails?: Partial<ApprovalAutoPolicyGuardrailsDto>;

  @ApiPropertyOptional({
    description: "规则自动过期时间（ISO8601，传 null 清除过期时间）",
    nullable: true,
  })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string | null;
}

export class SimulateApprovalAutoPolicyDto {
  @ApiPropertyOptional({
    description: "历史审批回放窗口天数（1..30，默认 14）",
    minimum: AUTO_POLICY_MIN_REPLAY_WINDOW_DAYS,
    maximum: AUTO_POLICY_MAX_REPLAY_WINDOW_DAYS,
    default: AUTO_POLICY_DEFAULT_REPLAY_WINDOW_DAYS,
    example: 14,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(AUTO_POLICY_MIN_REPLAY_WINDOW_DAYS)
  @Max(AUTO_POLICY_MAX_REPLAY_WINDOW_DAYS)
  windowDays?: number;
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

export class AtomicPermissionPresetDto implements AtomicPermissionPreset {
  @ApiProperty({ enum: ATOMIC_PERMISSION_PRESET_IDS })
  id: AtomicPermissionPresetId;

  @ApiProperty({ example: "Read-Only Observer" })
  label: string;

  @ApiProperty({ example: "只读巡检模式" })
  labelZh: string;

  @ApiProperty()
  description: string;

  @ApiProperty({ enum: SANDBOX_MODES })
  sandboxMode: SandboxMode;

  @ApiProperty({ enum: SANDBOX_NETWORK_MODES })
  sandboxNetworkMode: SandboxNetworkMode;

  @ApiProperty({ enum: APPROVAL_INTENSITIES })
  approvalIntensity: ApprovalIntensity;

  @ApiProperty()
  signatureGrantEligible: boolean;

  @ApiProperty({ enum: APPROVAL_AUTO_POLICY_ACTIONS })
  defaultAction: ApprovalAutoPolicyAction;

  @ApiProperty({
    enum: APPROVAL_AUTO_APPROVE_ALLOWED_MAX_RISK_LEVELS,
    nullable: true,
  })
  maxAutoApproveRiskLevel: ApprovalAutoApproveMaxRiskLevel | null;

  @ApiProperty()
  readOnlyOnly: boolean;

  @ApiProperty()
  requireCosignOnHighRisk: boolean;

  @ApiProperty({ enum: [false] })
  allowDestructiveOverride: false;

  @ApiProperty({ type: [String] })
  recommendedToolPatterns: string[];

  @ApiProperty({ type: ApprovalAutoPolicyGuardrailsDto })
  recommendedGuardrails: ApprovalAutoPolicyGuardrails;
}

export class AtomicPermissionPresetListDto {
  @ApiProperty({ type: [AtomicPermissionPresetDto] })
  items: AtomicPermissionPresetDto[];
}

export class ApprovalAutoPolicyRuleViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true })
  description: string | null;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  priority: number;

  @ApiProperty({ enum: APPROVAL_AUTO_POLICY_SCOPE_TYPES })
  scopeType: ApprovalAutoPolicyScopeType;

  @ApiProperty({ nullable: true, format: "uuid" })
  scopeId: string | null;

  @ApiProperty({ type: ApprovalAutoPolicyMatchConditionsDto })
  matchConditions: ApprovalAutoPolicyMatchConditions;

  @ApiProperty({ enum: APPROVAL_AUTO_POLICY_ACTIONS })
  action: ApprovalAutoPolicyAction;

  @ApiProperty({ type: ApprovalAutoPolicyGuardrailsDto })
  guardrails: ApprovalAutoPolicyGuardrails;

  @ApiProperty()
  breakerTripped: boolean;

  @ApiProperty({ nullable: true })
  breakerTrippedReason: string | null;

  @ApiProperty({ nullable: true })
  expiresAt: string | null;

  @ApiProperty({ nullable: true, description: "创建人用户 ID（integer）" })
  createdBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class ApprovalAutoPolicyRuleListDto {
  @ApiProperty({ type: [ApprovalAutoPolicyRuleViewDto] })
  items: ApprovalAutoPolicyRuleViewDto[];

  @ApiProperty()
  total: number;
}

export class DeleteApprovalAutoPolicyRuleResponseDto {
  @ApiProperty({ example: true })
  deleted: boolean;

  @ApiProperty({ format: "uuid" })
  id: string;
}

export class HistoricalReplaySampleMatchDto implements HistoricalReplaySampleMatch {
  @ApiProperty({ format: "uuid" })
  approvalId: string;

  @ApiProperty()
  approvalKey: string;

  @ApiProperty()
  toolName: string;

  @ApiProperty({ enum: APPROVAL_AUTO_POLICY_RISK_LEVELS })
  inferredRiskLevel: ApprovalAutoPolicyRiskLevel;

  @ApiProperty()
  readOnly: boolean;

  @ApiProperty()
  historicalStatus: string;

  @ApiProperty({ enum: APPROVAL_AUTO_POLICY_ACTIONS })
  actionWouldTake: ApprovalAutoPolicyAction;

  @ApiProperty()
  createdAt: string;

  @ApiProperty({ nullable: true })
  reasonExcerpt: string | null;
}

export class SimulateApprovalAutoPolicyResponseDto implements HistoricalReplayResult {
  @ApiProperty({ format: "uuid" })
  ruleId: string;

  @ApiProperty({ example: 14 })
  windowDays: number;

  @ApiProperty({ example: 120 })
  totalHistorical: number;

  @ApiProperty({ example: 35 })
  matchedCount: number;

  @ApiProperty({ example: 35 })
  wouldAutoApproveCount: number;

  @ApiProperty({ example: 4 })
  highRiskBlockedCount: number;

  @ApiProperty({ type: [HistoricalReplaySampleMatchDto] })
  sampleMatches: HistoricalReplaySampleMatchDto[];
}
