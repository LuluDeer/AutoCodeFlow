import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from "@nestjs/swagger";
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";
import { LLM_GATEWAY_LOG_STATUSES } from "../entities/llm-gateway-call-log.entity";

/** Key 预算窗口封闭值（与迁移 CHECK 逐字一致）。 */
export const LLM_BUDGET_PERIODS = ["day", "month", "total"] as const;

export type LlmBudgetPeriod = (typeof LLM_BUDGET_PERIODS)[number];

/**
 * W4-1：网关 DTO。
 *
 * 网关面请求体（`/v1/chat/completions`）做宽松形态校验，逐字段合法性在控制器
 * 内拒绝；管理面 DTO 走常规 class-validator。
 */

/** 别名目标条目（注册表 provider id + 模型名）。 */
export class AliasTargetDto {
  @ApiProperty({ description: "AI 提供方注册表标识", maxLength: 64 })
  @IsString()
  @MaxLength(64)
  providerId: string;

  @ApiProperty({ description: "模型名", maxLength: 128 })
  @IsString()
  @MaxLength(128)
  model: string;
}

/** PUT /ai/llm-gateway/aliases：整体替换别名映射。 */
@ApiExtraModels(AliasTargetDto)
export class SaveAliasesDto {
  @ApiProperty({
    description: "别名映射表（键为稳定别名 fast / balanced / reasoning）",
    type: "object",
    additionalProperties: { $ref: getSchemaPath(AliasTargetDto) },
  })
  @IsObject()
  aliases: Record<string, AliasTargetDto>;
}

/** 单条模型能力元数据（providerId/model → 窗口 / 视觉）。 */
export class CapabilityEntryDto {
  @ApiProperty({ type: Number, nullable: true })
  @IsOptional()
  @IsNumber()
  contextWindow: number | null;

  @ApiProperty({})
  @IsBoolean()
  visionSupported: boolean;
}

/** PUT /ai/llm-gateway/capabilities：整体保存模型能力元数据表。 */
@ApiExtraModels(CapabilityEntryDto)
export class SaveCapabilitiesDto {
  @ApiProperty({
    type: "object",
    additionalProperties: { $ref: getSchemaPath(CapabilityEntryDto) },
  })
  @IsObject()
  capabilities: Record<string, CapabilityEntryDto>;
}

/** PUT /ai/llm-gateway/policies/:apiKeyId：Key 策略载荷。 */
export class SavePolicyDto {
  @ApiPropertyOptional({
    type: [String],
    description: "模型白名单；空 / 缺省 = 不限",
    maxItems: 100,
  })
  @IsOptional()
  @IsArray({ each: true })
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  allowedModels?: string[] | null;

  @ApiPropertyOptional({
    type: Number,
    description: "每分钟调用限额；NULL = 不限速",
    minimum: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  requestsPerMinute?: number | null;

  @ApiPropertyOptional({
    type: Number,
    description: "在途并发调用上限；NULL = 不限并发",
    minimum: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxConcurrentRequests?: number | null;

  @ApiPropertyOptional({
    type: Boolean,
    description: "是否启用；缺省 true",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    enum: [...LLM_BUDGET_PERIODS],
    description: "花费预算窗口：day / month / total；NULL = 不设上限",
    nullable: true,
  })
  @IsOptional()
  @IsIn([...LLM_BUDGET_PERIODS])
  spendCapPeriod?: LlmBudgetPeriod | null;

  @ApiPropertyOptional({
    type: Number,
    description: "窗口预算上限（微美元，整数）；NULL = 不设上限",
    minimum: 0,
    nullable: true,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  spendCapMicroUsd?: number | null;
}

/** POST /ai/llm-gateway/prices：模型单价维护载荷（微美元 / 1k token）。 */
export class UpsertModelPriceDto {
  @ApiProperty({ description: "AI 提供方注册表标识", maxLength: 64 })
  @IsString()
  @MaxLength(64)
  provider: string;

  @ApiProperty({ description: "模型名", maxLength: 128 })
  @IsString()
  @MaxLength(128)
  model: string;

  @ApiProperty({
    type: Number,
    description: "输入单价（微美元 / 1k token，非负整数）",
    minimum: 0,
  })
  @IsInt()
  @Min(0)
  inputMicroUsdPer1k: number;

  @ApiProperty({
    type: Number,
    description: "输出单价（微美元 / 1k token，非负整数）",
    minimum: 0,
  })
  @IsInt()
  @Min(0)
  outputMicroUsdPer1k: number;
}

/** 模型单价视图。 */
export class ModelPriceViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({})
  provider: string;

  @ApiProperty({})
  model: string;

  @ApiProperty({ type: Number })
  inputMicroUsdPer1k: number;

  @ApiProperty({ type: Number })
  outputMicroUsdPer1k: number;

  @ApiProperty({ type: String, format: "date-time" })
  effectiveFrom: string;
}

/** 按 Key 汇总的窗口花费视图。 */
export class SpendSummaryRowDto {
  @ApiProperty({})
  apiKeyId: number;

  @ApiProperty({})
  name: string;

  @ApiProperty({})
  keyPrefix: string;

  @ApiProperty({ enum: [...LLM_BUDGET_PERIODS], nullable: true })
  period: LlmBudgetPeriod | null;

  @ApiProperty({ type: Number, nullable: true })
  capMicroUsd: number | null;

  @ApiProperty({ type: Number })
  spendMicroUsd: number;

  @ApiProperty({ type: Number })
  callCount: number;
}

/** OpenAI 兼容聊天请求体（字段对齐 OpenAI `/v1/chat/completions`）。 */
export class ChatCompletionRequestDto {
  @ApiProperty({ description: "模型名或稳定别名", maxLength: 128 })
  @IsString()
  @MaxLength(128)
  model: string;

  @ApiProperty({ description: "消息数组（role + 字符串 / 片段数组 content）" })
  @IsArray()
  messages: unknown[];

  @ApiPropertyOptional({ type: Boolean, description: "是否流式返回（SSE）" })
  @IsOptional()
  @IsBoolean()
  stream?: boolean;

  @ApiPropertyOptional({ type: Number, description: "采样温度", minimum: 0 })
  @IsOptional()
  @IsNumber()
  temperature?: number;

  @ApiPropertyOptional({
    type: Number,
    description: "最大输出 token 数",
    minimum: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  max_tokens?: number;

  @ApiPropertyOptional({
    description: "终端用户标识（用作会话粘性键之一）",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  user?: string;
}

// ── 管理面响应 DTO ────────────────────────────────────────────────────────

/** Key 策略视图（管理面，不含明文 / 哈希）。 */
export class PolicyViewDto {
  @ApiProperty({})
  apiKeyId: number;

  @ApiProperty({})
  name: string;

  @ApiProperty({})
  keyPrefix: string;

  @ApiProperty({})
  scope: string;

  @ApiProperty({ type: [String], nullable: true })
  allowedModels: string[] | null;

  @ApiProperty({ type: Number, nullable: true })
  requestsPerMinute: number | null;

  @ApiProperty({ type: Number, nullable: true })
  maxConcurrentRequests: number | null;

  @ApiProperty({})
  enabled: boolean;

  @ApiProperty({ type: String, format: "date-time", nullable: true })
  expiresAt: string | null;

  @ApiProperty({ enum: [...LLM_BUDGET_PERIODS], nullable: true })
  spendCapPeriod: LlmBudgetPeriod | null;

  @ApiProperty({ type: Number, nullable: true })
  spendCapMicroUsd: number | null;
}

/** 台账条目视图。 */
export class LogViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({})
  apiKeyId: number;

  @ApiProperty({})
  modelRequested: string;

  @ApiProperty({ nullable: true })
  modelResolved: string | null;

  @ApiProperty({ enum: [...LLM_GATEWAY_LOG_STATUSES] })
  status: string;

  @ApiProperty({})
  promptTokens: number;

  @ApiProperty({})
  completionTokens: number;

  @ApiProperty({})
  latencyMs: number;

  @ApiProperty({ nullable: true })
  errorCode: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;
}

/** 台账分页信封（与 `recentLogs` 返回 `{ rows, total }` 对齐）。 */
export class LogPageDto {
  @ApiProperty({ type: [LogViewDto] })
  rows: LogViewDto[];

  @ApiProperty({})
  total: number;
}

// ── OpenAI 兼容面响应 DTO ────────────────────────────────────────────────

/** 补全消息（assistant 侧）。 */
export class ChatCompletionMessageDto {
  @ApiProperty({ enum: ["system", "user", "assistant", "tool"] })
  role: string;

  @ApiProperty({})
  content: string;
}

/** 单条补全候选。 */
export class ChatCompletionChoiceDto {
  @ApiProperty({})
  index: number;

  @ApiProperty({ type: ChatCompletionMessageDto })
  message: ChatCompletionMessageDto;

  @ApiProperty({})
  finish_reason: string;
}

/** Token 用量归因。 */
export class ChatCompletionUsageDto {
  @ApiProperty({})
  prompt_tokens: number;

  @ApiProperty({})
  completion_tokens: number;

  @ApiProperty({})
  total_tokens: number;
}

/** 非流式 OpenAI 兼容补全响应。 */
export class ChatCompletionResponseDto {
  @ApiProperty({})
  id: string;

  @ApiProperty({})
  object: string;

  @ApiProperty({})
  created: number;

  @ApiProperty({})
  model: string;

  @ApiProperty({ type: [ChatCompletionChoiceDto] })
  choices: ChatCompletionChoiceDto[];

  @ApiProperty({ type: ChatCompletionUsageDto })
  usage: ChatCompletionUsageDto;
}

/** 目录中的单个模型 / 别名条目。 */
export class ModelEntryDto {
  @ApiProperty({})
  id: string;

  @ApiProperty({})
  object: string;

  @ApiProperty({})
  created: number;

  @ApiProperty({})
  owned_by: string;
}

/** `/v1/models` 目录响应。 */
export class ModelsListResponseDto {
  @ApiProperty({})
  object: string;

  @ApiProperty({ type: [ModelEntryDto] })
  data: ModelEntryDto[];
}

/** 别名映射响应 schema（bare `Record<string, AliasTargetDto>`）。 */
export const aliasMapResponseSchema = {
  type: "object",
  additionalProperties: { $ref: getSchemaPath(AliasTargetDto) },
} as const;

/** 能力元数据响应 schema（bare `Record<string, CapabilityEntryDto>`）。 */
export const capabilitiesResponseSchema = {
  type: "object",
  additionalProperties: { $ref: getSchemaPath(CapabilityEntryDto) },
} as const;
