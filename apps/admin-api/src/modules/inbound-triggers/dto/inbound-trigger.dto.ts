import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from "class-validator";

import {
  INBOUND_TRIGGER_DELIVERY_STATUSES,
  INBOUND_TRIGGER_MATCH_OPS,
  INBOUND_TRIGGER_MAX_COALESCE_WINDOW_SEC,
  INBOUND_TRIGGER_SESSION_STRATEGIES,
  INBOUND_TRIGGER_SOURCE_TYPES,
  INBOUND_TRIGGER_TARGET_KINDS,
  type InboundTriggerDeliveryStatus,
  type InboundTriggerMatchOp,
  type InboundTriggerSessionStrategy,
  type InboundTriggerSourceType,
  type InboundTriggerTargetKind,
} from "../inbound-trigger.types";

function parseOptionalBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value;
}

// ── 规则条目 DTO ──────────────────────────────────────────────────────────

export class InboundTriggerMatchRuleDto {
  @ApiProperty({
    example: "commonLabels.severity",
    maxLength: 160,
    description: "载荷 JSON 路径（支持点分与数组下标，拒绝原型链保留字）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  path: string;

  @ApiProperty({
    enum: INBOUND_TRIGGER_MATCH_OPS,
    example: "eq",
    description: "匹配运算符：eq | contains | regex | exists",
  })
  @IsIn([...INBOUND_TRIGGER_MATCH_OPS])
  op: InboundTriggerMatchOp;

  @ApiPropertyOptional({
    example: "critical",
    maxLength: 500,
    description: "期望值（exists 可省略；regex 须为合法安全正则）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  value?: string;
}

// ── 请求 DTO ──────────────────────────────────────────────────────────────

export class CreateInboundTriggerDto {
  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "关联项目 UUID（可选）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUUID()
  projectId?: string | null;

  @ApiProperty({
    example: "生产 Alertmanager 严重告警自动排查",
    maxLength: 120,
    description: "入站触发器名称",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiProperty({
    enum: INBOUND_TRIGGER_SOURCE_TYPES,
    example: "alertmanager",
    description:
      "事件源适配器类型：hmac_generic | github | gitlab | alertmanager",
  })
  @IsIn([...INBOUND_TRIGGER_SOURCE_TYPES])
  sourceType: InboundTriggerSourceType;

  @ApiPropertyOptional({
    type: [InboundTriggerMatchRuleDto],
    default: [],
    description:
      "载荷匹配规则列表（AND 逻辑；空数组表示放行全部验签通过的事件）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @ValidateNested({ each: true })
  @Type(() => InboundTriggerMatchRuleDto)
  matchRules?: InboundTriggerMatchRuleDto[];

  @ApiPropertyOptional({
    example: "commonLabels.alertname",
    maxLength: 160,
    nullable: true,
    description:
      "用于风暴合并与活跃会话关联的载荷去重键路径（alertmanager 缺省自动提取 groupKey / commonLabels.alertname）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(160)
  dedupKeyPath?: string | null;

  @ApiPropertyOptional({
    default: 60,
    minimum: 0,
    maximum: INBOUND_TRIGGER_MAX_COALESCE_WINDOW_SEC,
    description: "风暴去噪合并时间窗（秒，0 表示关闭合并，默认 60）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(INBOUND_TRIGGER_MAX_COALESCE_WINDOW_SEC)
  coalesceWindowSec?: number;

  @ApiProperty({
    enum: INBOUND_TRIGGER_TARGET_KINDS,
    example: "employee",
    description: "路由目标类型：employee（数字员工）| task（自动化任务）",
  })
  @IsIn([...INBOUND_TRIGGER_TARGET_KINDS])
  targetKind: InboundTriggerTargetKind;

  @ApiProperty({
    format: "uuid",
    description: "路由目标 UUID（数字员工 ID 或任务 ID）",
  })
  @IsUUID()
  targetId: string;

  @ApiPropertyOptional({
    enum: INBOUND_TRIGGER_SESSION_STRATEGIES,
    default: "isolated",
    description:
      "会话策略：isolated（每次隔离新建）| reuse_active_steer（复用近期活跃会话并执行 Steer 注入）",
  })
  @IsOptional()
  @IsIn([...INBOUND_TRIGGER_SESSION_STRATEGIES])
  sessionStrategy?: InboundTriggerSessionStrategy;

  @ApiProperty({
    example:
      "收到告警 {{payload.commonLabels.alertname}}（状态：{{payload.status}}），请立刻排查根因并给出处置建议。",
    maxLength: 16000,
    description: "触发提示词模板，支持 {{payload.xxx}} 与 {{payload}} 占位符",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(16000)
  promptTemplate: string;

  @ApiPropertyOptional({
    default: true,
    description: "是否启用",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateInboundTriggerDto {
  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "关联项目 UUID（传 null 清空）",
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUUID()
  projectId?: string | null;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ enum: INBOUND_TRIGGER_SOURCE_TYPES })
  @IsOptional()
  @IsIn([...INBOUND_TRIGGER_SOURCE_TYPES])
  sourceType?: InboundTriggerSourceType;

  @ApiPropertyOptional({ type: [InboundTriggerMatchRuleDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @ValidateNested({ each: true })
  @Type(() => InboundTriggerMatchRuleDto)
  matchRules?: InboundTriggerMatchRuleDto[];

  @ApiPropertyOptional({ maxLength: 160, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(160)
  dedupKeyPath?: string | null;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: INBOUND_TRIGGER_MAX_COALESCE_WINDOW_SEC,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(INBOUND_TRIGGER_MAX_COALESCE_WINDOW_SEC)
  coalesceWindowSec?: number;

  @ApiPropertyOptional({ enum: INBOUND_TRIGGER_TARGET_KINDS })
  @IsOptional()
  @IsIn([...INBOUND_TRIGGER_TARGET_KINDS])
  targetKind?: InboundTriggerTargetKind;

  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUUID()
  targetId?: string;

  @ApiPropertyOptional({ enum: INBOUND_TRIGGER_SESSION_STRATEGIES })
  @IsOptional()
  @IsIn([...INBOUND_TRIGGER_SESSION_STRATEGIES])
  sessionStrategy?: InboundTriggerSessionStrategy;

  @ApiPropertyOptional({ maxLength: 16000 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(16000)
  promptTemplate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class ListInboundTriggersQueryDto {
  @ApiPropertyOptional({ format: "uuid", description: "按项目 UUID 过滤" })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({
    enum: INBOUND_TRIGGER_SOURCE_TYPES,
    description: "按事件源适配器类型过滤",
  })
  @IsOptional()
  @IsIn([...INBOUND_TRIGGER_SOURCE_TYPES])
  sourceType?: InboundTriggerSourceType;

  @ApiPropertyOptional({
    enum: INBOUND_TRIGGER_TARGET_KINDS,
    description: "按目标类型过滤",
  })
  @IsOptional()
  @IsIn([...INBOUND_TRIGGER_TARGET_KINDS])
  targetKind?: InboundTriggerTargetKind;

  @ApiPropertyOptional({ description: "按启用状态过滤" })
  @IsOptional()
  @Transform(parseOptionalBoolean)
  @IsBoolean()
  enabled?: boolean;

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

export class ListInboundTriggerDeliveriesQueryDto {
  @ApiPropertyOptional({
    enum: INBOUND_TRIGGER_DELIVERY_STATUSES,
    description: "按投递处置状态过滤",
  })
  @IsOptional()
  @IsIn([...INBOUND_TRIGGER_DELIVERY_STATUSES])
  status?: InboundTriggerDeliveryStatus;

  @ApiPropertyOptional({
    maxLength: 200,
    description: "按去重合并键精确过滤",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  dedupKey?: string;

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

export class TestInboundTriggerDto {
  @ApiProperty({
    type: Object,
    description:
      "模拟入站 JSON 载荷（试跑规则匹配、去重键提取与模板渲染，不落库也不实际触发）",
  })
  @IsObject()
  payload: Record<string, unknown>;
}

// ── 响应 DTO ──────────────────────────────────────────────────────────────

export class InboundTriggerViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: INBOUND_TRIGGER_SOURCE_TYPES })
  sourceType: InboundTriggerSourceType;

  @ApiProperty({
    example: "acfit_********",
    description: "已脱敏的签名密钥占位表示（绝不返回真实密钥）",
  })
  secretMasked: string;

  @ApiProperty({
    example:
      "/api/inbound-triggers/00000000-0000-0000-0000-000000000000/ingest",
    description: "公开入站接收相对路径",
  })
  ingestPath: string;

  @ApiProperty({ type: [InboundTriggerMatchRuleDto] })
  matchRules: InboundTriggerMatchRuleDto[];

  @ApiProperty({ nullable: true })
  dedupKeyPath: string | null;

  @ApiProperty()
  coalesceWindowSec: number;

  @ApiProperty({ enum: INBOUND_TRIGGER_TARGET_KINDS })
  targetKind: InboundTriggerTargetKind;

  @ApiProperty({ format: "uuid" })
  targetId: string;

  @ApiProperty({ enum: INBOUND_TRIGGER_SESSION_STRATEGIES })
  sessionStrategy: InboundTriggerSessionStrategy;

  @ApiProperty()
  promptTemplate: string;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ description: "创建者用户 ID（integer）" })
  createdBy: number;

  @ApiProperty({ format: "date-time" })
  createdAt: string;

  @ApiProperty({ format: "date-time" })
  updatedAt: string;
}

export class InboundTriggerWithSecretDto extends InboundTriggerViewDto {
  @ApiProperty({
    description:
      "一次性明文签名密钥（仅在创建或轮换密钥响应中返回一次，服务端仅密文存储）",
  })
  signingSecret: string;
}

export class InboundTriggerListDto {
  @ApiProperty({ type: [InboundTriggerViewDto] })
  items: InboundTriggerViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

export class InboundTriggerDeliveryViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  triggerId: string;

  @ApiProperty({ nullable: true })
  deliveryId: string | null;

  @ApiProperty({ nullable: true })
  dedupKey: string | null;

  @ApiProperty({ enum: INBOUND_TRIGGER_DELIVERY_STATUSES })
  status: InboundTriggerDeliveryStatus;

  @ApiProperty({ type: Object })
  payloadSummary: Record<string, unknown>;

  @ApiProperty({ format: "uuid", nullable: true })
  sessionId: string | null;

  @ApiProperty({ nullable: true })
  errorMessage: string | null;

  @ApiProperty({ format: "date-time" })
  receivedAt: string;
}

export class InboundTriggerDeliveryListDto {
  @ApiProperty({ type: [InboundTriggerDeliveryViewDto] })
  items: InboundTriggerDeliveryViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

export class InboundTriggerRuleEvalDto {
  @ApiProperty()
  path: string;

  @ApiProperty({ enum: INBOUND_TRIGGER_MATCH_OPS })
  op: InboundTriggerMatchOp;

  @ApiPropertyOptional()
  value?: string;

  @ApiProperty()
  matched: boolean;

  @ApiProperty({ nullable: true })
  actualPreview: string | null;
}

export class InboundTriggerTestResultDto {
  @ApiProperty({ format: "uuid" })
  triggerId: string;

  @ApiProperty()
  matched: boolean;

  @ApiProperty({ type: [InboundTriggerRuleEvalDto] })
  ruleResults: InboundTriggerRuleEvalDto[];

  @ApiProperty({ nullable: true })
  extractedDedupKey: string | null;

  @ApiProperty()
  renderedPrompt: string;

  @ApiProperty({ type: Object })
  payloadSummary: Record<string, unknown>;
}

export class InboundTriggerIngestResponseDto {
  @ApiProperty({ format: "uuid" })
  deliveryRecordId: string;

  @ApiProperty({ format: "uuid" })
  triggerId: string;

  @ApiProperty({ enum: INBOUND_TRIGGER_DELIVERY_STATUSES })
  status: InboundTriggerDeliveryStatus;

  @ApiProperty({ nullable: true })
  deliveryId: string | null;

  @ApiProperty({ nullable: true })
  dedupKey: string | null;

  @ApiProperty({ format: "uuid", nullable: true })
  sessionId: string | null;

  @ApiProperty()
  steered: boolean;

  @ApiProperty()
  deduplicated: boolean;

  @ApiProperty()
  coalesced: boolean;

  @ApiProperty()
  filtered: boolean;
}
