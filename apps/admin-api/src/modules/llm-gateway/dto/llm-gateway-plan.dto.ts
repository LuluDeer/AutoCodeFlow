import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";
import {
  DRY_RUN_STAGES,
  DRY_RUN_STEP_OUTCOMES,
  type DryRunStage,
  type DryRunStepOutcome,
} from "../llm-gateway-plan.service";
import {
  LLM_GATEWAY_ROUTING_STRATEGIES,
  type LlmGatewayRoutingStrategy,
} from "../llm-gateway-strategy.util";

/** POST /ai/llm-gateway/dry-run：零消耗路由与预算模拟请求体。 */
export class DryRunRequestDto {
  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    description:
      "可选：待模拟的 API Key ID（不传则跳过 Key 白名单与预算上限判定）",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  apiKeyId?: number;

  @ApiProperty({
    description:
      "请求的模型名或稳定别名（如 fast / balanced / reasoning 或真实模型名）",
    maxLength: 128,
  })
  @IsString()
  @MaxLength(128)
  model: string;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    description:
      "可选：估算输入 Prompt Token 数（供 context_fit 与预算预估使用）",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  estimatedPromptTokens?: number;

  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    description: "可选：最大输出 Token 数（供 context_fit 与预算预估使用）",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxTokens?: number;

  @ApiPropertyOptional({
    type: Boolean,
    description: "可选：请求是否包含图像 / 视频多模态输入",
  })
  @IsOptional()
  @IsBoolean()
  hasVision?: boolean;

  @ApiPropertyOptional({
    type: Boolean,
    description: "可选：请求是否携带 tools / function calling",
  })
  @IsOptional()
  @IsBoolean()
  hasTools?: boolean;

  @ApiPropertyOptional({
    type: String,
    maxLength: 128,
    description: "可选：粘性路由键（用于 weighted 策略稳定哈希桶模拟）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  stickyKey?: string;
}

/** Dry-Run 候选变体评估记录。 */
export class DryRunCandidateDto {
  @ApiProperty({ description: "候选目标（providerId/model 或裸 model）" })
  target: string;

  @ApiProperty({ description: "是否保留在有效候选集中" })
  kept: boolean;

  @ApiProperty({ description: "保留 / 淘汰 / 选中原因说明" })
  reason: string;
}

/** Dry-Run 单个准入阶段记录。 */
export class DryRunStepDto {
  @ApiProperty({
    enum: [...DRY_RUN_STAGES],
    description: "模拟所处的准入阶段",
  })
  stage: DryRunStage;

  @ApiProperty({
    enum: [...DRY_RUN_STEP_OUTCOMES],
    description: "阶段结论：ok / skipped / denied / warning",
  })
  outcome: DryRunStepOutcome;

  @ApiProperty({ description: "阶段判定详情说明" })
  detail: string;
}

/** POST /ai/llm-gateway/dry-run：零消耗模拟决策轨迹响应体。 */
export class DryRunResponseDto {
  @ApiProperty({ description: "最终是否允许放行" })
  allowed: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "拒绝原因（仅 allowed=false 时存在）",
  })
  denialReason?: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "最终选中的目标模型（providerId/model 或裸 model）",
  })
  selectedModel: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "命中的稳定别名（直接点名模型时为 null）",
  })
  selectedAlias: string | null;

  @ApiProperty({
    enum: [...LLM_GATEWAY_ROUTING_STRATEGIES],
    description: "本次模拟使用的路由策略",
  })
  strategyUsed: LlmGatewayRoutingStrategy;

  @ApiProperty({
    type: Number,
    description: "估算本次请求成本上界（微美元；无单价时为 0）",
  })
  estimatedCostMicroUsd: number;

  @ApiProperty({
    description: "选中目标是否缺少模型单价配置",
  })
  pricingMissing: boolean;

  @ApiProperty({
    type: [DryRunCandidateDto],
    description: "参与评估的候选列表与保留 / 淘汰原因",
  })
  candidatesEvaluated: DryRunCandidateDto[];

  @ApiProperty({
    type: [DryRunStepDto],
    description: "按真实准入链顺序记录的逐步决策轨迹",
  })
  steps: DryRunStepDto[];
}

/** PUT /ai/llm-gateway/routing-strategies：保存各 alias 的智能选路策略。 */
export class SaveRoutingStrategiesDto {
  @ApiProperty({
    description:
      "别名到智能选路策略的映射（值为 weighted / cheapest / fastest / context_fit）",
    type: "object",
    additionalProperties: {
      type: "string",
      enum: [...LLM_GATEWAY_ROUTING_STRATEGIES],
    },
  })
  @IsObject()
  strategies: Record<string, LlmGatewayRoutingStrategy>;
}

/** GET/PUT /ai/llm-gateway/routing-strategies 响应 schema。 */
export const routingStrategiesResponseSchema = {
  type: "object",
  additionalProperties: {
    type: "string",
    enum: [...LLM_GATEWAY_ROUTING_STRATEGIES],
  },
};
