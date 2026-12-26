import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  Allow,
  IsArray,
  IsBoolean,
  IsInt,
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { LLM_GATEWAY_LOG_STATUSES } from "../entities/llm-gateway-call-log.entity";
import { LLM_GATEWAY_ROUTING_REASONS } from "../llm-gateway-routing-variants";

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

/** W47-2：模型长上下文阶梯定价单档（按总输入 token 下界匹配最高满足档位）。 */
export class ModelPriceTierDto {
  @ApiProperty({
    type: Number,
    description:
      "阶梯触发下界（总输入 token 数，非负整数，例如 128000 / 200000）",
    minimum: 0,
  })
  @IsInt()
  @Min(0)
  minInputTokens: number;

  @ApiProperty({
    type: Number,
    description: "该阶梯输入单价（微美元 / 1k token，非负整数）",
    minimum: 0,
  })
  @IsInt()
  @Min(0)
  inputMicroUsdPer1k: number;

  @ApiProperty({
    type: Number,
    description: "该阶梯输出单价（微美元 / 1k token，非负整数）",
    minimum: 0,
  })
  @IsInt()
  @Min(0)
  outputMicroUsdPer1k: number;

  @ApiPropertyOptional({
    type: Number,
    description:
      "该阶梯 Prompt Cache 读单价（微美元 / 1k token，非负整数）；未配时继承基础缓存读单价或回落本档输入单价",
    minimum: 0,
    nullable: true,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  cacheReadMicroUsdPer1k?: number | null;

  @ApiPropertyOptional({
    type: Number,
    description:
      "该阶梯 Prompt Cache 写单价（微美元 / 1k token，非负整数）；未配时继承基础缓存写单价或回落本档输入单价",
    minimum: 0,
    nullable: true,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  cacheWriteMicroUsdPer1k?: number | null;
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

  @ApiPropertyOptional({
    type: Number,
    description:
      "Prompt Cache 读单价（微美元 / 1k token，非负整数）；NULL 表示未配置（计费回落 inputMicroUsdPer1k）",
    minimum: 0,
    nullable: true,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  cacheReadMicroUsdPer1k?: number | null;

  @ApiPropertyOptional({
    type: Number,
    description:
      "Prompt Cache 写单价（微美元 / 1k token，非负整数）；NULL 表示未配置（计费回落 inputMicroUsdPer1k）",
    minimum: 0,
    nullable: true,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  cacheWriteMicroUsdPer1k?: number | null;

  @ApiPropertyOptional({
    type: [ModelPriceTierDto],
    description:
      "长上下文阶梯定价数组（按 minInputTokens 匹配最高满足档位）；NULL 或空数组表示无阶梯",
    nullable: true,
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ModelPriceTierDto)
  tieredPricing?: ModelPriceTierDto[] | null;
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

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "Prompt Cache 读单价（微美元 / 1k token）；NULL 表示未配置",
  })
  cacheReadMicroUsdPer1k: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "Prompt Cache 写单价（微美元 / 1k token）；NULL 表示未配置",
  })
  cacheWriteMicroUsdPer1k: number | null;

  @ApiPropertyOptional({
    type: [ModelPriceTierDto],
    nullable: true,
    description: "长上下文阶梯定价数组；NULL 表示无阶梯",
  })
  tieredPricing: ModelPriceTierDto[] | null;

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

  @ApiPropertyOptional({
    type: Number,
    description: "采样温度",
    minimum: 0,
    maximum: 2,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2)
  temperature?: number;

  @ApiPropertyOptional({
    type: Number,
    description: "核采样 top_p",
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  top_p?: number;

  @ApiPropertyOptional({
    type: [Object],
    description:
      "OpenAI tools（function calling）定义数组；逐条形态在 mapOpenAiMessages 侧校验",
  })
  @IsOptional()
  @IsArray()
  tools?: unknown[];

  @ApiPropertyOptional({
    description:
      "工具选择策略：auto / none / required / {type:'function',function:{name}}",
  })
  @IsOptional()
  @Allow()
  tool_choice?: unknown;

  @ApiPropertyOptional({
    description:
      "结构化输出约束：{type:'json_object'|'text'}（json_schema 暂不支持）",
  })
  @IsOptional()
  @Allow()
  response_format?: unknown;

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

/** OpenAI 兼容向量请求体（字段对齐 OpenAI `/v1/embeddings`）。 */
export class EmbeddingRequestDto {
  @ApiProperty({ description: "模型名或稳定别名", maxLength: 128 })
  @IsString()
  @MaxLength(128)
  model: string;

  @ApiProperty({
    description: "输入：字符串 / 字符串数组 / token 数组 / token 数组的数组",
  })
  @Allow()
  input: unknown;

  @ApiPropertyOptional({
    enum: ["float", "base64"],
    description: "向量编码格式（上游支持时透传）",
  })
  @IsOptional()
  @IsIn(["float", "base64"])
  encoding_format?: "float" | "base64";

  @ApiPropertyOptional({
    type: Number,
    description: "输出向量维度（上游支持时透传）",
    minimum: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  dimensions?: number;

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

  @ApiPropertyOptional({
    type: Number,
    description: "W47-2 命中 Prompt Cache 的输入 token 数",
  })
  cachedInputTokens?: number;

  @ApiPropertyOptional({
    type: Number,
    description: "W47-2 写入 Prompt Cache 的输入 token 数",
  })
  cacheWriteTokens?: number;

  @ApiPropertyOptional({
    type: Number,
    description: "W47-2 推理/思考 token 数",
  })
  reasoningTokens?: number;

  @ApiPropertyOptional({
    type: Number,
    description: "W47-2 Prompt Cache 节省金额（微美元）",
  })
  cacheSavingsMicroUsd?: number;

  @ApiProperty({})
  latencyMs: number;

  @ApiProperty({ nullable: true })
  errorCode: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "命中的路由变体 model（无则 null）",
  })
  routingVariant: string | null;

  @ApiProperty({
    enum: [...LLM_GATEWAY_ROUTING_REASONS],
    nullable: true,
    description:
      "路由决策原因：weighted / cheapest / fastest / context_fit / explicit / fallback / single",
  })
  routingReason: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "W46-2 最终命中的 Provider 注册表标识",
  })
  providerId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "W46-2 API Key 脱敏指纹（前缀）",
  })
  keyFingerprint?: string | null;

  @ApiPropertyOptional({
    type: Object,
    nullable: true,
    description: "W46-2 路由与准入决策结构化轨迹摘要",
  })
  decisionTrace?: Record<string, unknown> | null;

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

/** 补全消息（assistant 侧；工具调用轮带 `tool_calls`）。 */
export class ChatCompletionMessageDto {
  @ApiProperty({ enum: ["system", "user", "assistant", "tool"] })
  role: string;

  @ApiProperty({})
  content: string;

  @ApiPropertyOptional({
    type: [Object],
    description: "assistant 发起的工具调用（OpenAI tool_calls 形态）",
  })
  tool_calls?: unknown[];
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

/** 单条向量结果。 */
export class EmbeddingDataDto {
  @ApiProperty({ enum: ["embedding"] })
  object: string;

  @ApiProperty({ type: Number })
  index: number;

  @ApiProperty({
    description: "向量（float 数组或 base64 字符串，取决于 encoding_format）",
  })
  embedding: unknown;
}

/** 向量用量归因。 */
export class EmbeddingUsageDto {
  @ApiProperty({ type: Number })
  prompt_tokens: number;

  @ApiProperty({ type: Number })
  total_tokens: number;
}

/** 非流式 OpenAI 兼容向量响应。 */
export class EmbeddingResponseDto {
  @ApiProperty({})
  object: string;

  @ApiProperty({ type: [EmbeddingDataDto] })
  data: EmbeddingDataDto[];

  @ApiProperty({})
  model: string;

  @ApiProperty({ type: EmbeddingUsageDto })
  usage: EmbeddingUsageDto;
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

// ── W17-4：模型路由 A/B 变体 ──────────────────────────────────────────────

/** 单个路由变体入参（PUT routing-variants/:alias 的一条）。 */
export class RoutingVariantDto {
  @ApiProperty({ description: "变体 model（同组唯一，≤128）", maxLength: 128 })
  @IsString()
  @MaxLength(128)
  model: string;

  @ApiProperty({
    description: "权重（0..100 整数；0 权重跳过，同组权重和 ≤100）",
    minimum: 0,
    maximum: 100,
  })
  @IsInt()
  @Min(0)
  @Max(100)
  weight: number;

  @ApiPropertyOptional({ description: "是否启用；缺省 true", default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** PUT /ai/llm-gateway/routing-variants/:alias：整组替换该 alias 的变体。 */
export class SaveRoutingVariantsDto {
  @ApiProperty({
    type: [RoutingVariantDto],
    description: "整组路由变体（整组替换该 alias 现有配置）",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RoutingVariantDto)
  variants: RoutingVariantDto[];
}

/** 单个路由变体视图。 */
export class RoutingVariantViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  alias: string;

  @ApiProperty()
  model: string;

  @ApiProperty({ type: Number })
  weight: number;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: string;
}

/** GET/PUT /ai/llm-gateway/routing-variants/:alias：一个 alias 的整组变体。 */
export class RoutingVariantGroupDto {
  @ApiProperty()
  alias: string;

  @ApiProperty({ type: Number })
  totalWeight: number;

  @ApiProperty({ type: [RoutingVariantViewDto] })
  variants: RoutingVariantViewDto[];
}

/** GET /ai/llm-gateway/routing-stats?alias=：按变体聚合的调用数 / 错误率。 */
export class RoutingStatRowDto {
  @ApiProperty()
  variant: string;

  @ApiProperty({ type: Number })
  calls: number;

  @ApiProperty({ type: Number })
  errors: number;

  @ApiProperty({ type: Number, description: "错误率（0..1 四位小数）" })
  errorRate: number;

  @ApiProperty({ type: Number })
  avgLatencyMs: number;

  @ApiProperty({ type: Number })
  promptTokens: number;

  @ApiProperty({ type: Number })
  completionTokens: number;

  @ApiProperty({ type: Number })
  costMicroUsd: number;

  @ApiProperty({ type: String, format: "date-time", nullable: true })
  lastCalledAt: string | null;
}
