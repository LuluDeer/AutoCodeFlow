import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  Allow,
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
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
import {
  AUTOMATION_ACTION_KINDS,
  AUTOMATION_CONDITION_OPS,
  AUTOMATION_EVENT_SOURCES,
  type AutomationActionConfig,
  type AutomationActionKind,
  type AutomationCondition,
  type AutomationConditionOp,
  type AutomationConditionPrimitive,
  type AutomationConditionValue,
  type AutomationEventSource,
} from "../entities/automation-event-rule.entity";
import {
  AUTOMATION_EVALUATION_OUTCOMES,
  type AutomationEvaluationOutcome,
} from "../entities/automation-rule-evaluation.entity";
import {
  AUTOMATION_DEFAULT_COOLDOWN_SECONDS,
  AUTOMATION_DEFAULT_MAX_FIRES_PER_HOUR,
  AUTOMATION_MAX_CONDITIONS,
  AUTOMATION_MAX_CONDITION_FIELD_LENGTH,
  AUTOMATION_MAX_COOLDOWN_SECONDS,
  AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH,
  AUTOMATION_MAX_DESCRIPTION_LENGTH,
  AUTOMATION_MAX_EVENT_KEY_LENGTH,
  AUTOMATION_MAX_FIRES_PER_HOUR,
  AUTOMATION_MAX_NAME_LENGTH,
  AUTOMATION_MAX_PATTERN_LENGTH,
  AUTOMATION_MAX_SIMULATE_HISTORY_ITEMS,
  AUTOMATION_MIN_FIRES_PER_HOUR,
  isValidEventKey,
  isValidEventPattern,
  parseSafeFieldPath,
  validateDedupKeyTemplate,
} from "../automation-rules.util";

function trimString(value: unknown): unknown {
  return typeof value === "string" ? value.trim() : value;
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

@ValidatorConstraint({ name: "validAutomationEventPattern", async: false })
export class ValidAutomationEventPatternConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isValidEventPattern(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a valid glob pattern (1..${AUTOMATION_MAX_PATTERN_LENGTH} chars, e.g. prod.deploy.*) without whitespace or control characters`;
  }
}

@ValidatorConstraint({ name: "validAutomationEventKey", async: false })
export class ValidAutomationEventKeyConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isValidEventKey(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a non-empty event key (1..${AUTOMATION_MAX_EVENT_KEY_LENGTH} chars) without control characters`;
  }
}

@ValidatorConstraint({ name: "safeAutomationFieldPath", async: false })
export class SafeAutomationFieldPathConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return parseSafeFieldPath(value) !== null;
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a safe dot-delimited field path (max depth 6) without prototype-chain segments`;
  }
}

@ValidatorConstraint({ name: "validDedupKeyTemplate", async: false })
export class ValidDedupKeyTemplateConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return validateDedupKeyTemplate(value) === null;
  }

  defaultMessage(args: ValidationArguments): string {
    return (
      validateDedupKeyTemplate(args.value) ??
      `${args.property} must be a valid dedup key template`
    );
  }
}

// ─── Condition Sub-DTO ───────────────────────────────────────────────────────

export class AutomationConditionDto implements AutomationCondition {
  @ApiProperty({
    description:
      "载荷点分路径（最多 6 层，拒绝 __proto__/constructor/prototype 等危险段）",
    example: "severity",
    maxLength: AUTOMATION_MAX_CONDITION_FIELD_LENGTH,
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(AUTOMATION_MAX_CONDITION_FIELD_LENGTH)
  @Validate(SafeAutomationFieldPathConstraint)
  field: string;

  @ApiProperty({
    enum: AUTOMATION_CONDITION_OPS,
    example: "eq",
  })
  @IsIn(AUTOMATION_CONDITION_OPS)
  op: AutomationConditionOp;

  @ApiProperty({
    description:
      "比较值（标量 string/number/boolean；`in` 操作符支持最多 50 项标量数组或逗号分隔字符串）",
    example: "critical",
  })
  @Allow()
  value: AutomationConditionValue;
}

// ─── Query DTOs ──────────────────────────────────────────────────────────────

export class ListAutomationRulesQueryDto {
  @ApiPropertyOptional({
    description: "按项目 UUID 过滤（非 ADMIN 仅可访问所属项目）",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({ enum: AUTOMATION_EVENT_SOURCES })
  @IsOptional()
  @IsIn(AUTOMATION_EVENT_SOURCES)
  eventSource?: AutomationEventSource;

  @ApiPropertyOptional({ enum: AUTOMATION_ACTION_KINDS })
  @IsOptional()
  @IsIn(AUTOMATION_ACTION_KINDS)
  actionKind?: AutomationActionKind;

  @ApiPropertyOptional({ description: "按启用状态过滤" })
  @IsOptional()
  @Transform(({ value }) => coerceQueryBoolean(value))
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "按规则名称或 eventPattern 模糊搜索",
    maxLength: AUTOMATION_MAX_NAME_LENGTH,
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(AUTOMATION_MAX_NAME_LENGTH)
  search?: string;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class GetAutomationRuleDetailQueryDto {
  @ApiPropertyOptional({
    description: "返回的最近评估记录条数上限（默认 20，最大 100）",
    default: 20,
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  evaluationsLimit?: number;
}

// ─── Create / Update DTOs ────────────────────────────────────────────────────

export class CreateAutomationRuleDto {
  @ApiProperty({
    description: "自动化事件规则名称",
    example: "生产部署失败自动开启作战室",
    maxLength: AUTOMATION_MAX_NAME_LENGTH,
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(AUTOMATION_MAX_NAME_LENGTH)
  name: string;

  @ApiPropertyOptional({
    description: "规则说明（可选）",
    maxLength: AUTOMATION_MAX_DESCRIPTION_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(AUTOMATION_MAX_DESCRIPTION_LENGTH)
  description?: string | null;

  @ApiPropertyOptional({
    description: "归属项目 UUID（省略或 null 表示全局规则）",
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trimString(value)))
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    description: "是否启用（安全默认 false，建议先模拟验证再开启）",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({
    enum: AUTOMATION_EVENT_SOURCES,
    example: "task_failed",
  })
  @IsIn(AUTOMATION_EVENT_SOURCES)
  eventSource: AutomationEventSource;

  @ApiProperty({
    description: "线性 Glob 事件匹配模式（支持 * 与 ?，无正则回溯）",
    example: "prod.deploy.*",
    maxLength: AUTOMATION_MAX_PATTERN_LENGTH,
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(AUTOMATION_MAX_PATTERN_LENGTH)
  @Validate(ValidAutomationEventPatternConstraint)
  eventPattern: string;

  @ApiPropertyOptional({
    description: "结构化条件谓词列表（全量 AND 语义，最多 12 条）",
    type: [AutomationConditionDto],
    default: [],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(AUTOMATION_MAX_CONDITIONS)
  @ValidateNested({ each: true })
  @Type(() => AutomationConditionDto)
  conditions?: AutomationConditionDto[];

  @ApiProperty({
    enum: AUTOMATION_ACTION_KINDS,
    example: "open_war_room",
  })
  @IsIn(AUTOMATION_ACTION_KINDS)
  actionKind: AutomationActionKind;

  @ApiPropertyOptional({
    description: "动作配置 JSON（按 actionKind 执行严格结构校验）",
    default: {},
  })
  @IsOptional()
  @IsObject()
  actionConfig?: AutomationActionConfig;

  @ApiPropertyOptional({
    description:
      "去重键模板（支持 {{eventSource}} / {{eventKey}} / {{payload.xxx}}）",
    example: "{{eventKey}}:{{payload.service}}",
    maxLength: AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH)
  @Validate(ValidDedupKeyTemplateConstraint)
  dedupKeyTemplate?: string | null;

  @ApiPropertyOptional({
    description: "冷却抑制窗口（秒，0..86400，默认 300）",
    default: AUTOMATION_DEFAULT_COOLDOWN_SECONDS,
    minimum: 0,
    maximum: AUTOMATION_MAX_COOLDOWN_SECONDS,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(AUTOMATION_MAX_COOLDOWN_SECONDS)
  cooldownSeconds?: number;

  @ApiPropertyOptional({
    description: "每小时滑动窗口最大触发次数（1..3600，默认 12）",
    default: AUTOMATION_DEFAULT_MAX_FIRES_PER_HOUR,
    minimum: AUTOMATION_MIN_FIRES_PER_HOUR,
    maximum: AUTOMATION_MAX_FIRES_PER_HOUR,
  })
  @IsOptional()
  @IsInt()
  @Min(AUTOMATION_MIN_FIRES_PER_HOUR)
  @Max(AUTOMATION_MAX_FIRES_PER_HOUR)
  maxFiresPerHour?: number;
}

export class UpdateAutomationRuleDto {
  @ApiPropertyOptional({ maxLength: AUTOMATION_MAX_NAME_LENGTH })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(AUTOMATION_MAX_NAME_LENGTH)
  name?: string;

  @ApiPropertyOptional({
    maxLength: AUTOMATION_MAX_DESCRIPTION_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(AUTOMATION_MAX_DESCRIPTION_LENGTH)
  description?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trimString(value)))
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ enum: AUTOMATION_EVENT_SOURCES })
  @IsOptional()
  @IsIn(AUTOMATION_EVENT_SOURCES)
  eventSource?: AutomationEventSource;

  @ApiPropertyOptional({ maxLength: AUTOMATION_MAX_PATTERN_LENGTH })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(AUTOMATION_MAX_PATTERN_LENGTH)
  @Validate(ValidAutomationEventPatternConstraint)
  eventPattern?: string;

  @ApiPropertyOptional({ type: [AutomationConditionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(AUTOMATION_MAX_CONDITIONS)
  @ValidateNested({ each: true })
  @Type(() => AutomationConditionDto)
  conditions?: AutomationConditionDto[];

  @ApiPropertyOptional({ enum: AUTOMATION_ACTION_KINDS })
  @IsOptional()
  @IsIn(AUTOMATION_ACTION_KINDS)
  actionKind?: AutomationActionKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  actionConfig?: AutomationActionConfig;

  @ApiPropertyOptional({
    maxLength: AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH)
  @Validate(ValidDedupKeyTemplateConstraint)
  dedupKeyTemplate?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: AUTOMATION_MAX_COOLDOWN_SECONDS })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(AUTOMATION_MAX_COOLDOWN_SECONDS)
  cooldownSeconds?: number;

  @ApiPropertyOptional({
    minimum: AUTOMATION_MIN_FIRES_PER_HOUR,
    maximum: AUTOMATION_MAX_FIRES_PER_HOUR,
  })
  @IsOptional()
  @IsInt()
  @Min(AUTOMATION_MIN_FIRES_PER_HOUR)
  @Max(AUTOMATION_MAX_FIRES_PER_HOUR)
  maxFiresPerHour?: number;
}

// ─── Simulate DTO ────────────────────────────────────────────────────────────

export class SimulateAutomationRuleDto {
  @ApiPropertyOptional({
    description:
      "仅模拟单条指定规则 UUID；省略则对当前用户可见的全部规则执行试运行",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsUuidShape()
  ruleId?: string;

  @ApiPropertyOptional({
    description: "可选按项目范围过滤规则（非 ADMIN 必须是该项目成员）",
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsUuidShape()
  projectId?: string;

  @ApiProperty({
    enum: AUTOMATION_EVENT_SOURCES,
    example: "task_failed",
  })
  @IsIn(AUTOMATION_EVENT_SOURCES)
  eventSource: AutomationEventSource;

  @ApiProperty({
    description: "样本事件键（用于与规则 eventPattern 执行线性 Glob 匹配）",
    example: "prod.deploy.checkout",
    maxLength: AUTOMATION_MAX_EVENT_KEY_LENGTH,
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(AUTOMATION_MAX_EVENT_KEY_LENGTH)
  @Validate(ValidAutomationEventKeyConstraint)
  eventKey: string;

  @ApiPropertyOptional({
    description: "样本事件 JSON 载荷（默认空对象 {}）",
    default: {},
  })
  @IsOptional()
  @IsObject()
  payload?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "用于模拟冷却窗口与每小时频控的近期触发时间戳列表（ISO-8601 字符串或毫秒时间戳，最多 500 项）",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(AUTOMATION_MAX_SIMULATE_HISTORY_ITEMS)
  recentFireTimestamps?: Array<string | number>;

  @ApiPropertyOptional({
    description:
      "用于模拟去重抑制的近期去重键或 64 位 SHA-256 指纹列表（最多 500 项）",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(AUTOMATION_MAX_SIMULATE_HISTORY_ITEMS)
  @IsString({ each: true })
  recentDedupKeys?: string[];
}

// ─── Response View DTOs ──────────────────────────────────────────────────────

export class AutomationEventRuleViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiPropertyOptional({ nullable: true })
  projectId: string | null;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ enum: AUTOMATION_EVENT_SOURCES })
  eventSource: AutomationEventSource;

  @ApiProperty()
  eventPattern: string;

  @ApiProperty({ type: [AutomationConditionDto] })
  conditions: AutomationCondition[];

  @ApiProperty({ enum: AUTOMATION_ACTION_KINDS })
  actionKind: AutomationActionKind;

  @ApiProperty()
  actionConfig: AutomationActionConfig;

  @ApiPropertyOptional({ nullable: true })
  dedupKeyTemplate: string | null;

  @ApiProperty()
  cooldownSeconds: number;

  @ApiProperty()
  maxFiresPerHour: number;

  @ApiProperty()
  firesLastHour: number;

  @ApiProperty()
  suppressedCount: number;

  @ApiPropertyOptional({ nullable: true })
  lastFiredAt: string | null;

  @ApiPropertyOptional({ nullable: true })
  createdBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class AutomationRuleEvaluationViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  ruleId: string;

  @ApiProperty({ enum: AUTOMATION_EVENT_SOURCES })
  eventSource: AutomationEventSource;

  @ApiProperty()
  eventKey: string;

  @ApiProperty()
  dedupFingerprint: string;

  @ApiProperty({ enum: AUTOMATION_EVALUATION_OUTCOMES })
  outcome: AutomationEvaluationOutcome;

  @ApiPropertyOptional({ nullable: true })
  reason: string | null;

  @ApiProperty()
  createdAt: string;
}

export class AutomationRuleDetailViewDto extends AutomationEventRuleViewDto {
  @ApiProperty({ type: [AutomationRuleEvaluationViewDto] })
  recentEvaluations: AutomationRuleEvaluationViewDto[];
}

export class AutomationRuleListResponseDto {
  @ApiProperty({ type: [AutomationEventRuleViewDto] })
  items: AutomationEventRuleViewDto[];

  @ApiProperty()
  total: number;
}

export class DeleteAutomationRuleResponseDto {
  @ApiProperty({ example: true })
  deleted: true;

  @ApiProperty()
  id: string;
}

export class AutomationConditionTraceDto {
  @ApiProperty()
  field: string;

  @ApiProperty({ enum: AUTOMATION_CONDITION_OPS })
  op: AutomationConditionOp;

  @ApiProperty()
  expected: AutomationConditionValue;

  @ApiPropertyOptional({ nullable: true })
  actual: AutomationConditionPrimitive | null;

  @ApiProperty()
  passed: boolean;
}

export class AutomationSuppressionDetailDto {
  @ApiProperty()
  dedupHit: boolean;

  @ApiProperty()
  cooldownActive: boolean;

  @ApiProperty()
  cooldownSeconds: number;

  @ApiProperty()
  cooldownRemainingSeconds: number;

  @ApiProperty()
  rateCapHit: boolean;

  @ApiProperty()
  firesInLastHour: number;

  @ApiProperty()
  maxFiresPerHour: number;
}

export class SimulateAutomationRuleResultDto {
  @ApiProperty()
  ruleId: string;

  @ApiProperty()
  ruleName: string;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ enum: AUTOMATION_EVENT_SOURCES })
  eventSource: AutomationEventSource;

  @ApiProperty()
  eventPattern: string;

  @ApiProperty({ enum: AUTOMATION_ACTION_KINDS })
  actionKind: AutomationActionKind;

  @ApiProperty()
  sourceMatched: boolean;

  @ApiProperty()
  patternMatched: boolean;

  @ApiProperty()
  conditionsMatched: boolean;

  @ApiProperty({ type: [AutomationConditionTraceDto] })
  conditionTraces: AutomationConditionTraceDto[];

  @ApiProperty({ enum: AUTOMATION_EVALUATION_OUTCOMES })
  outcome: AutomationEvaluationOutcome;

  @ApiProperty()
  wouldFire: boolean;

  @ApiProperty()
  reason: string;

  @ApiProperty()
  dedupKey: string;

  @ApiProperty()
  dedupFingerprint: string;

  @ApiProperty({ type: AutomationSuppressionDetailDto })
  suppression: AutomationSuppressionDetailDto;
}

export class SimulateAutomationRuleResponseDto {
  @ApiProperty({ enum: AUTOMATION_EVENT_SOURCES })
  eventSource: AutomationEventSource;

  @ApiProperty()
  eventKey: string;

  @ApiProperty()
  simulatedAt: string;

  @ApiProperty()
  evaluatedCount: number;

  @ApiProperty()
  matchedCount: number;

  @ApiProperty()
  wouldFireCount: number;

  @ApiProperty()
  firedCount: number;

  @ApiProperty()
  suppressedCount: number;

  @ApiProperty()
  notMatchedCount: number;

  @ApiProperty({ type: [SimulateAutomationRuleResultDto] })
  results: SimulateAutomationRuleResultDto[];
}
