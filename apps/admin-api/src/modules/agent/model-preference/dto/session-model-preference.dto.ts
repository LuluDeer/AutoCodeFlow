import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from "class-validator";
import {
  SESSION_MODEL_ALIAS_KEYS,
  type SessionModelAlias,
} from "../entities/agent-session-model-preference.entity";

/** 模型档位标签。 */
export type ModelTier = SessionModelAlias;

export const MODEL_TIER_KEYS = SESSION_MODEL_ALIAS_KEYS;

/** GET /api/agent/models/available 查询参数。 */
export class AvailableModelsQueryDto {
  @ApiPropertyOptional({
    description:
      "可选数字员工 ID，用于叠加企业针对该员工配置的模型可选范围约束",
    example: "2c7f3b54-8a1e-4d9a-b7d2-9c83e1f2a4b0",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  employeeId?: string;
}

/** 单个模型或别名的能力标签（绝不含密钥或底层连接信息）。 */
export class ModelCapabilitiesDto {
  @ApiProperty({ description: "是否支持视觉 / 图像多模态输入" })
  vision: boolean;

  @ApiProperty({ description: "是否支持工具调用（function calling）" })
  tools: boolean;

  @ApiPropertyOptional({
    description: "上下文窗口上限（token 数；未登记时为 null）",
    nullable: true,
    type: Number,
    example: 128000,
  })
  contextWindow: number | null;

  @ApiProperty({
    description: "推荐档位标签",
    enum: MODEL_TIER_KEYS,
    example: "balanced",
  })
  tier: ModelTier;
}

/** 标准别名档位当前解析到的真实目标摘要。 */
export class ModelAliasTargetDto {
  @ApiProperty({ description: "目标 Provider 编号", example: "openai" })
  provider: string;

  @ApiProperty({
    description: "目标 Provider 展示名",
    example: "OpenAI 兼容端点",
  })
  providerLabel: string;

  @ApiProperty({ description: "目标模型名称", example: "gpt-4o-mini" })
  model: string;
}

/** 标准别名档位选项（fast / balanced / reasoning）。 */
export class ModelAliasOptionDto {
  @ApiProperty({
    description: "标准别名键",
    enum: SESSION_MODEL_ALIAS_KEYS,
    example: "fast",
  })
  alias: SessionModelAlias;

  @ApiProperty({ description: "面向员工的档位展示名称", example: "极速经济" })
  label: string;

  @ApiProperty({
    description: "档位适用场景说明",
    example: "低延迟、低成本，适合日常问答与简单指令",
  })
  description: string;

  @ApiProperty({
    description: "档位分类",
    enum: MODEL_TIER_KEYS,
    example: "fast",
  })
  tier: ModelTier;

  @ApiProperty({
    description: "该别名是否已映射到当前可用且合规的目标模型",
  })
  configured: boolean;

  @ApiProperty({
    description: "目标 Provider 当前是否健康（未处于失败冷却中）",
  })
  healthy: boolean;

  @ApiPropertyOptional({
    description: "当前别名解析落点；未配置或受策略禁用时为 null",
    nullable: true,
    type: ModelAliasTargetDto,
  })
  target: ModelAliasTargetDto | null;

  @ApiProperty({
    description: "该别名档位对应的模型能力标签",
    type: ModelCapabilitiesDto,
  })
  capabilities: ModelCapabilitiesDto;
}

/** 可选的具体 Provider / 模型条目（仅暴露安全展示元数据，永不暴露 API Key）。 */
export class AvailableModelItemDto {
  @ApiProperty({ description: "Provider 编号", example: "qwen" })
  provider: string;

  @ApiProperty({
    description: "Provider 展示名",
    example: "通义千问（DashScope 兼容端点）",
  })
  providerLabel: string;

  @ApiProperty({ description: "模型名称", example: "qwen-vl-max" })
  model: string;

  @ApiProperty({
    description: "选择器展示标签",
    example: "通义千问（DashScope 兼容端点） / qwen-vl-max",
  })
  label: string;

  @ApiProperty({ description: "Provider 当前是否健康可用" })
  healthy: boolean;

  @ApiProperty({ description: "Provider 是否处于失败冷却熔断中" })
  inCooldown: boolean;

  @ApiProperty({ description: "是否为系统当前默认 Agent 路由模型" })
  isDefault: boolean;

  @ApiProperty({
    description: "模型能力标签",
    type: ModelCapabilitiesDto,
  })
  capabilities: ModelCapabilitiesDto;
}

/** 系统默认模型选择摘要。 */
export class DefaultModelSelectionDto {
  @ApiPropertyOptional({
    description: "默认别名档位",
    enum: SESSION_MODEL_ALIAS_KEYS,
    nullable: true,
    example: "balanced",
  })
  alias: SessionModelAlias | null;

  @ApiPropertyOptional({
    description: "默认 Provider 编号",
    nullable: true,
    type: String,
    example: "qwen",
  })
  provider: string | null;

  @ApiPropertyOptional({
    description: "默认模型名称",
    nullable: true,
    type: String,
    example: "qwen-vl-max",
  })
  model: string | null;
}

/** GET /api/agent/models/available 响应体。 */
export class AvailableModelsResponseDto {
  @ApiProperty({
    description: "标准别名档位清单（fast / balanced / reasoning）",
    type: [ModelAliasOptionDto],
  })
  aliases: ModelAliasOptionDto[];

  @ApiProperty({
    description: "当前可用且合规的 Provider / 模型清单",
    type: [AvailableModelItemDto],
  })
  models: AvailableModelItemDto[];

  @ApiProperty({
    description: "未设置会话偏好时的系统默认模型落点",
    type: DefaultModelSelectionDto,
  })
  defaultSelection: DefaultModelSelectionDto;

  @ApiProperty({
    description: "当前清单是否受到企业模型策略或员工范围约束过滤",
  })
  restrictedByPolicy: boolean;
}

/**
 * PUT /api/agent/sessions/:sessionId/model-preference 请求体。
 *
 * 二选一模式：
 *  - 别名档位模式：仅传 `alias`（`fast` | `balanced` | `reasoning`）；
 *  - 显式模型模式：同时传 `provider` 与 `model`（均需命中当前可用清单）。
 */
export class SetSessionModelPreferenceDto {
  @ApiPropertyOptional({
    description: "标准别名档位（与 provider/model 互斥）",
    enum: SESSION_MODEL_ALIAS_KEYS,
    nullable: true,
    example: "reasoning",
  })
  @IsOptional()
  @ValidateIf(
    (_, value) => value !== null && value !== undefined && value !== "",
  )
  @IsString()
  @IsIn(SESSION_MODEL_ALIAS_KEYS)
  alias?: SessionModelAlias | null;

  @ApiPropertyOptional({
    description:
      "显式指定的 Provider 编号（需与 model 同时提供，且与 alias 互斥）",
    nullable: true,
    type: String,
    example: "qwen",
  })
  @IsOptional()
  @ValidateIf(
    (_, value) => value !== null && value !== undefined && value !== "",
  )
  @IsString()
  @MaxLength(64)
  provider?: string | null;

  @ApiPropertyOptional({
    description:
      "显式指定的模型名称（需与 provider 同时提供，且与 alias 互斥）",
    nullable: true,
    type: String,
    example: "qwen-vl-max",
  })
  @IsOptional()
  @ValidateIf(
    (_, value) => value !== null && value !== undefined && value !== "",
  )
  @IsString()
  @MaxLength(128)
  model?: string | null;
}

/** GET / PUT 会话级模型偏好响应体。 */
export class SessionModelPreferenceResponseDto {
  @ApiProperty({
    description: "会话编号",
    example: "c5c75a4e-8c93-4e20-b6f2-92370be61f84",
  })
  sessionId: string;

  @ApiPropertyOptional({
    description: "当前绑定的标准别名档位；未指定或采用显式模型时为 null",
    enum: SESSION_MODEL_ALIAS_KEYS,
    nullable: true,
  })
  alias: SessionModelAlias | null;

  @ApiPropertyOptional({
    description: "当前显式绑定的 Provider 编号；未指定或采用别名模式时为 null",
    nullable: true,
    type: String,
  })
  provider: string | null;

  @ApiPropertyOptional({
    description: "当前显式绑定的模型名称；未指定或采用别名模式时为 null",
    nullable: true,
    type: String,
  })
  model: string | null;

  @ApiProperty({
    description: "是否处于系统默认模式（尚未设置或已清除会话级偏好）",
  })
  isDefault: boolean;

  @ApiPropertyOptional({
    description: "最近更新人标识",
    nullable: true,
    type: String,
    example: "user:alice",
  })
  updatedBy: string | null;

  @ApiPropertyOptional({
    description: "最近更新时间（ISO 8601）",
    nullable: true,
    type: String,
  })
  updatedAt: string | null;

  @ApiPropertyOptional({
    description: "最近一次运行时自动回落的原因留痕（无回落时为 null）",
    nullable: true,
    type: String,
  })
  lastFallbackReason: string | null;
}

/** DELETE /api/agent/sessions/:sessionId/model-preference 响应体。 */
export class ClearSessionModelPreferenceResponseDto {
  @ApiProperty({ description: "会话编号" })
  sessionId: string;

  @ApiProperty({ description: "是否已恢复为默认模型配置" })
  cleared: boolean;

  @ApiProperty({ description: "清除前是否存在已保存的会话级偏好" })
  hadPreference: boolean;
}
