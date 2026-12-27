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
  TOPIC_FILTER_OPS,
  TOPIC_SESSION_STRATEGIES,
  TOPIC_TARGET_KINDS,
  type TopicFilterOp,
  type TopicFilterRule,
  type TopicSessionStrategy,
  type TopicTargetKind,
} from "../entities/agent-topic-subscription.entity";
import {
  isValidTopicName,
  isValidTopicPattern,
  parseSafeTopicPathSegments,
  TOPIC_DEFAULT_COOLDOWN_SEC,
  TOPIC_DEFAULT_MAX_CASCADE_DEPTH,
  TOPIC_MAX_CASCADE_DEPTH,
  TOPIC_MAX_COOLDOWN_SEC,
  TOPIC_MAX_DEDUP_KEY_LENGTH,
  TOPIC_MAX_FILTER_RULES,
  TOPIC_MAX_LENGTH,
  TOPIC_MAX_PROMPT_TEMPLATE_LENGTH,
  TOPIC_MIN_CASCADE_DEPTH,
  type SimulateSubscriptionOutcome,
} from "../topic-matcher.util";

export const PUBLISH_TOPIC_OUTCOMES = [
  "matched",
  "dispatched",
  "suppressed_filter",
  "suppressed_cascade",
  "suppressed_cooldown",
] as const;
export type PublishTopicOutcome = (typeof PUBLISH_TOPIC_OUTCOMES)[number];

export const SIMULATE_SUBSCRIPTION_OUTCOMES = [
  "matched",
  "topic_mismatch",
  "suppressed_disabled",
  "suppressed_filter",
  "suppressed_cascade",
  "suppressed_cooldown",
] as const;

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

@ValidatorConstraint({ name: "validTopicPattern", async: false })
export class ValidTopicPatternConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isValidTopicPattern(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a valid dot-delimited wildcard topic pattern (e.g. ops.incident.*, execution.failed, deployment.**).`;
  }
}

@ValidatorConstraint({ name: "validTopicName", async: false })
export class ValidTopicNameConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isValidTopicName(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a valid concrete dot-delimited topic name without wildcards (e.g. ops.incident.opened).`;
  }
}

@ValidatorConstraint({ name: "safeTopicPath", async: false })
export class SafeTopicPathConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return (
      typeof value === "string" && parseSafeTopicPathSegments(value) !== null
    );
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be a safe dot/bracket JSON path without prototype-chain segments.`;
  }
}

export class TopicFilterRuleDto implements TopicFilterRule {
  @ApiProperty({
    description: "安全点分/数组下标 JSON 路径（拒绝原型链保留字）",
    example: "severity",
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Validate(SafeTopicPathConstraint)
  path: string;

  @ApiProperty({
    enum: TOPIC_FILTER_OPS,
    description: "匹配操作符",
    example: "eq",
  })
  @IsIn(TOPIC_FILTER_OPS)
  op: TopicFilterOp;

  @ApiPropertyOptional({
    description:
      "期望值（字符串 / 数字 / 布尔 / 字符串数组，exists 操作符可省略）",
    example: "p1",
  })
  @IsOptional()
  @Allow()
  value?: string | number | boolean | string[];
}

export class ListAgentTopicSubscriptionsQueryDto {
  @ApiPropertyOptional({ description: "按项目 UUID 筛选" })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({ description: "按启用状态筛选" })
  @IsOptional()
  @Transform(({ value }) => coerceQueryBoolean(value))
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    enum: TOPIC_TARGET_KINDS,
    description: "按触发目标类型筛选",
  })
  @IsOptional()
  @IsIn(TOPIC_TARGET_KINDS)
  targetKind?: TopicTargetKind;

  @ApiPropertyOptional({
    description: "按 topicPattern 或名称模糊筛选",
    maxLength: TOPIC_MAX_LENGTH,
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(TOPIC_MAX_LENGTH)
  topicPattern?: string;

  @ApiPropertyOptional({
    description: "分页大小（1..200，默认 50）",
    default: 50,
    minimum: 1,
    maximum: 200,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({
    description: "分页偏移（>=0，默认 0）",
    default: 0,
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class CreateAgentTopicSubscriptionDto {
  @ApiProperty({
    description: "订阅名称",
    example: "P1 Incident Auto Triage",
    maxLength: 120,
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional({
    description: "订阅用途说明",
    nullable: true,
    maxLength: 2000,
  })
  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trimString(value)))
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    description: "可选项目作用域 UUID（空表示全局订阅）",
    nullable: true,
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiProperty({
    description: "点分通配主题模式（* 匹配单段，末尾 .* 或 ** 匹配剩余多段）",
    example: "ops.incident.*",
    maxLength: TOPIC_MAX_LENGTH,
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(TOPIC_MAX_LENGTH)
  @Validate(ValidTopicPatternConstraint)
  topicPattern: string;

  @ApiPropertyOptional({
    type: [TopicFilterRuleDto],
    description: "JSON 载荷过滤规则列表（AND 组合，上限 32 条）",
    default: [],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(TOPIC_MAX_FILTER_RULES)
  @ValidateNested({ each: true })
  @Type(() => TopicFilterRuleDto)
  filterRules?: TopicFilterRuleDto[];

  @ApiProperty({
    enum: TOPIC_TARGET_KINDS,
    description: "命中后派发的目标类型",
    example: "employee",
  })
  @IsIn(TOPIC_TARGET_KINDS)
  targetKind: TopicTargetKind;

  @ApiProperty({
    description: "目标实体 UUID（数字员工 / SOP / 任务）",
  })
  @IsUuidShape()
  targetId: string;

  @ApiPropertyOptional({
    enum: TOPIC_SESSION_STRATEGIES,
    description: "会话复用策略（new | reuse_or_steer）",
    default: "new",
  })
  @IsOptional()
  @IsIn(TOPIC_SESSION_STRATEGIES)
  sessionStrategy?: TopicSessionStrategy;

  @ApiPropertyOptional({
    description: "提示词渲染模板（支持 {{topic}} 与 {{payload.field}}）",
    nullable: true,
    maxLength: TOPIC_MAX_PROMPT_TEMPLATE_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOPIC_MAX_PROMPT_TEMPLATE_LENGTH)
  promptTemplate?: string | null;

  @ApiPropertyOptional({
    description:
      "最大级联深度（1..8，默认 3；仅允许 cascadeDepth < maxCascadeDepth）",
    default: TOPIC_DEFAULT_MAX_CASCADE_DEPTH,
    minimum: TOPIC_MIN_CASCADE_DEPTH,
    maximum: TOPIC_MAX_CASCADE_DEPTH,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(TOPIC_MIN_CASCADE_DEPTH)
  @Max(TOPIC_MAX_CASCADE_DEPTH)
  maxCascadeDepth?: number;

  @ApiPropertyOptional({
    description:
      "按 (subscriptionId, dedupKey) 冷却窗口秒数（0..86400，默认 60）",
    default: TOPIC_DEFAULT_COOLDOWN_SEC,
    minimum: 0,
    maximum: TOPIC_MAX_COOLDOWN_SEC,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(TOPIC_MAX_COOLDOWN_SEC)
  cooldownSec?: number;

  @ApiPropertyOptional({
    description: "是否启用该订阅",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateAgentTopicSubscriptionDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 2000 })
  @IsOptional()
  @Transform(({ value }) => (value === null ? null : trimString(value)))
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({ maxLength: TOPIC_MAX_LENGTH })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(TOPIC_MAX_LENGTH)
  @Validate(ValidTopicPatternConstraint)
  topicPattern?: string;

  @ApiPropertyOptional({ type: [TopicFilterRuleDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(TOPIC_MAX_FILTER_RULES)
  @ValidateNested({ each: true })
  @Type(() => TopicFilterRuleDto)
  filterRules?: TopicFilterRuleDto[];

  @ApiPropertyOptional({ enum: TOPIC_TARGET_KINDS })
  @IsOptional()
  @IsIn(TOPIC_TARGET_KINDS)
  targetKind?: TopicTargetKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuidShape()
  targetId?: string;

  @ApiPropertyOptional({ enum: TOPIC_SESSION_STRATEGIES })
  @IsOptional()
  @IsIn(TOPIC_SESSION_STRATEGIES)
  sessionStrategy?: TopicSessionStrategy;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: TOPIC_MAX_PROMPT_TEMPLATE_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(TOPIC_MAX_PROMPT_TEMPLATE_LENGTH)
  promptTemplate?: string | null;

  @ApiPropertyOptional({
    minimum: TOPIC_MIN_CASCADE_DEPTH,
    maximum: TOPIC_MAX_CASCADE_DEPTH,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(TOPIC_MIN_CASCADE_DEPTH)
  @Max(TOPIC_MAX_CASCADE_DEPTH)
  maxCascadeDepth?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: TOPIC_MAX_COOLDOWN_SEC,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(TOPIC_MAX_COOLDOWN_SEC)
  cooldownSec?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class PublishTopicEventDto {
  @ApiProperty({
    description: "发布的具体点分主题名（不得含通配符）",
    example: "ops.incident.opened",
    maxLength: TOPIC_MAX_LENGTH,
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(TOPIC_MAX_LENGTH)
  @Validate(ValidTopicNameConstraint)
  topic: string;

  @ApiProperty({
    description: "事件 JSON 对象载荷",
    example: { severity: "p1", service: "checkout-api" },
  })
  @IsObject()
  payload: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "冷却去重键（省略时退化为 topic 本身）",
    maxLength: TOPIC_MAX_DEDUP_KEY_LENGTH,
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(TOPIC_MAX_DEDUP_KEY_LENGTH)
  dedupKey?: string;

  @ApiPropertyOptional({
    description:
      "当前事件级联深度（默认 0，必须 < subscription.maxCascadeDepth）",
    default: 0,
    minimum: 0,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  cascadeDepth?: number;

  @ApiPropertyOptional({
    description:
      "干跑模式：只评估匹配与预览，不写库、不记冷却、不向事件总线派发",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    description: "可选项目作用域 UUID（限定命中全局订阅及同项目订阅）",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;
}

export class SimulateTopicSubscriptionDto {
  @ApiProperty({
    description: "待模拟的具体点分主题名",
    example: "ops.incident.db.failover",
    maxLength: TOPIC_MAX_LENGTH,
  })
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MinLength(1)
  @MaxLength(TOPIC_MAX_LENGTH)
  @Validate(ValidTopicNameConstraint)
  topic: string;

  @ApiProperty({
    description: "模拟 JSON 载荷",
    example: { severity: "p1", cluster: "pg-main" },
  })
  @IsObject()
  payload: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "模拟级联深度（默认 0）",
    default: 0,
    minimum: 0,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  cascadeDepth?: number;

  @ApiPropertyOptional({
    description: "可选去重键（只读检查当前是否处于冷却期）",
    maxLength: TOPIC_MAX_DEDUP_KEY_LENGTH,
  })
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(TOPIC_MAX_DEDUP_KEY_LENGTH)
  dedupKey?: string;
}

export class AgentTopicSubscriptionViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiPropertyOptional({ nullable: true })
  projectId: string | null;

  @ApiProperty()
  topicPattern: string;

  @ApiProperty({ type: [TopicFilterRuleDto] })
  filterRules: TopicFilterRule[];

  @ApiProperty({ enum: TOPIC_TARGET_KINDS })
  targetKind: TopicTargetKind;

  @ApiProperty()
  targetId: string;

  @ApiProperty({ enum: TOPIC_SESSION_STRATEGIES })
  sessionStrategy: TopicSessionStrategy;

  @ApiPropertyOptional({ nullable: true })
  promptTemplate: string | null;

  @ApiProperty()
  maxCascadeDepth: number;

  @ApiProperty()
  cooldownSec: number;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  lastMatchedAt: string | null;

  @ApiProperty()
  matchCount: number;

  @ApiPropertyOptional({ nullable: true })
  createdBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class AgentTopicSubscriptionListResponseDto {
  @ApiProperty({ type: [AgentTopicSubscriptionViewDto] })
  items: AgentTopicSubscriptionViewDto[];

  @ApiProperty()
  total: number;
}

export class DeleteAgentTopicSubscriptionResponseDto {
  @ApiProperty({ example: true })
  deleted: true;

  @ApiProperty()
  id: string;
}

export class PublishTopicResultItemDto {
  @ApiProperty()
  subscriptionId: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: TOPIC_TARGET_KINDS })
  targetKind: TopicTargetKind;

  @ApiProperty()
  targetId: string;

  @ApiProperty({ enum: TOPIC_SESSION_STRATEGIES })
  sessionStrategy: TopicSessionStrategy;

  @ApiProperty({ enum: PUBLISH_TOPIC_OUTCOMES })
  outcome: PublishTopicOutcome;

  @ApiProperty({
    description: "经过单遍插值、长度截断与全量密钥脱敏后的提示词预览",
  })
  renderedPromptPreview: string;
}

export class PublishTopicEventResponseDto {
  @ApiProperty()
  topic: string;

  @ApiProperty()
  dryRun: boolean;

  @ApiProperty()
  cascadeDepth: number;

  @ApiProperty()
  matchedCount: number;

  @ApiProperty()
  dispatchedCount: number;

  @ApiProperty()
  suppressedCount: number;

  @ApiProperty({ type: [PublishTopicResultItemDto] })
  results: PublishTopicResultItemDto[];
}

export class TopicFilterRuleEvaluationDto {
  @ApiProperty()
  path: string;

  @ApiProperty({ enum: TOPIC_FILTER_OPS })
  op: TopicFilterOp;

  @ApiProperty()
  matched: boolean;

  @ApiPropertyOptional({ nullable: true })
  actualPreview: string | null;
}

export class SimulateTopicSubscriptionResponseDto {
  @ApiProperty()
  subscriptionId: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  topicPattern: string;

  @ApiProperty()
  topic: string;

  @ApiProperty({ enum: TOPIC_TARGET_KINDS })
  targetKind: TopicTargetKind;

  @ApiProperty()
  targetId: string;

  @ApiProperty({ enum: TOPIC_SESSION_STRATEGIES })
  sessionStrategy: TopicSessionStrategy;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  topicMatched: boolean;

  @ApiProperty()
  filterMatched: boolean;

  @ApiProperty({ type: [TopicFilterRuleEvaluationDto] })
  filterResults: TopicFilterRuleEvaluationDto[];

  @ApiProperty()
  cascadeDepth: number;

  @ApiProperty()
  maxCascadeDepth: number;

  @ApiProperty()
  cascadeAllowed: boolean;

  @ApiProperty()
  cooldownSec: number;

  @ApiProperty()
  cooldownActive: boolean;

  @ApiProperty()
  wouldDispatch: boolean;

  @ApiProperty({ enum: SIMULATE_SUBSCRIPTION_OUTCOMES })
  outcome: SimulateSubscriptionOutcome;

  @ApiProperty()
  renderedPromptPreview: string;
}
