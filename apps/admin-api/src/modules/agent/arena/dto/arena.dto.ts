import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

/** 单路模型对比结果状态。 */
export const ARENA_MODEL_RESULT_STATUSES = ["ok", "error"] as const;
export type ArenaModelResultStatus =
  (typeof ARENA_MODEL_RESULT_STATUSES)[number];

/** 多模型并行对比请求体（POST /api/agent/arena/compare）。 */
export class ArenaCompareRequestDto {
  @ApiProperty({
    description: "待多模型并行对比的用户提示词（1..16000 字符）",
    minLength: 1,
    maxLength: 16000,
    example: "请对比 PostgreSQL 分区表与分库分表在 5 亿行日志场景下的架构取舍",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(16000)
  prompt: string;

  @ApiPropertyOptional({
    description:
      "可选系统提示词（0..8000 字符；若传入 sessionId 且未传本字段，将沿用脱敏后的会话系统提示词）",
    minLength: 0,
    maxLength: 8000,
    example: "你是一名资深后端架构师，请用要点列表给出可落地的工程建议。",
  })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  systemPrompt?: string;

  @ApiProperty({
    description:
      "参与并行对比的模型或标准档位别名引用（2..4 个；支持 fast/balanced/reasoning、providerId、provider/model 或 provider/model#variant；服务端去重后仍须为 2..4 个）",
    type: [String],
    minItems: 2,
    maxItems: 4,
    example: ["fast", "balanced"],
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(4)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(160, { each: true })
  modelRefs: string[];

  @ApiPropertyOptional({
    description: "可选采样温度覆盖（0..2）",
    minimum: 0,
    maximum: 2,
    example: 0.7,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2)
  temperature?: number;

  @ApiPropertyOptional({
    description: "可选单路最大输出 Token 上限（1..8192）",
    minimum: 1,
    maximum: 8192,
    example: 1024,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8192)
  maxTokens?: number;

  @ApiPropertyOptional({
    description:
      "可选 Agent 会话编号（UUID）；传入后校验属主并将脱敏后的最近若干轮上下文作为历史背景带入，绝不修改原会话",
    format: "uuid",
    example: "11111111-2222-4333-8444-555555555555",
  })
  @IsOptional()
  @IsUUID()
  sessionId?: string;
}

/** 单路模型执行与度量结果。 */
export class ArenaModelResultDto {
  @ApiProperty({
    description: "调用方请求的模型或别名引用（去重归一化后的标识）",
    example: "fast",
  })
  modelRef: string;

  @ApiPropertyOptional({
    description: "解析/实际命中的 Provider ID",
    example: "openai",
  })
  resolvedProvider?: string;

  @ApiPropertyOptional({
    description: "解析/实际命中的上游模型名称",
    example: "gpt-4o-mini",
  })
  resolvedModel?: string;

  @ApiProperty({
    description: "本路执行状态",
    enum: ARENA_MODEL_RESULT_STATUSES,
    example: "ok",
  })
  status: ArenaModelResultStatus;

  @ApiProperty({
    description:
      "经 RuntimeSecretScrubber 脱敏后的模型回复正文（失败时为空串）",
    example:
      "在 5 亿行日志场景下，建议优先采用按时间范围的 PostgreSQL 原生分区表...",
  })
  content: string;

  @ApiPropertyOptional({
    description: "失败/超时/路由不可用时的脱敏错误说明（成功时不返回）",
    example: "模型调用超时（超过 60000ms）",
  })
  errorMessage?: string;

  @ApiProperty({
    description: "本路端到端总延迟（ms）",
    example: 1420,
  })
  latencyMs: number;

  @ApiPropertyOptional({
    description: "首 Token 延迟 TTFT（ms；流式采集成功时返回）",
    example: 310,
  })
  ttftMs?: number;

  @ApiPropertyOptional({
    description: "本路输入 Token 数（prompt_tokens）",
    example: 420,
  })
  promptTokens?: number;

  @ApiPropertyOptional({
    description: "本路输出 Token 数（completion_tokens）",
    example: 380,
  })
  completionTokens?: number;

  @ApiPropertyOptional({
    description:
      "按只读价目表估算的本路调用费用（微美元整数；查无单价时不返回）",
    example: 291,
  })
  estimatedCostMicroUsd?: number;

  @ApiPropertyOptional({
    description: "上游返回的结束原因（如 stop / length；未上报时不返回）",
    example: "stop",
  })
  finishReason?: string;
}

/** 零副作用隔离断言声明。 */
export class ArenaSideEffectsDto {
  @ApiProperty({
    description: "本次对比是否强制禁用全部外部工具（tools: []，恒为 true）",
    example: true,
  })
  toolsDisabled: boolean;

  @ApiProperty({
    description: "是否对原 Agent 会话产生任何写操作（恒为 false）",
    example: false,
  })
  sessionMutated: boolean;
}

/** 多模型并行对比汇总标杆。 */
export class ArenaCompareSummaryDto {
  @ApiPropertyOptional({
    description: "成功模型中端到端延迟最低的 modelRef（无成功模型时不返回）",
    example: "fast",
  })
  fastestModelRef?: string;

  @ApiPropertyOptional({
    description:
      "成功且有估算成本的模型中费用最低的 modelRef（无可用成本数据时不返回）",
    example: "fast",
  })
  cheapestModelRef?: string;

  @ApiProperty({
    description: "本次并行对比成功的模型路数",
    example: 2,
  })
  succeededCount: number;

  @ApiProperty({
    description: "本次并行对比失败或超时的模型路数",
    example: 0,
  })
  failedCount: number;

  @ApiProperty({
    description: "整次并行对比的墙钟总耗时（ms）",
    example: 2180,
  })
  totalWallMs: number;

  @ApiProperty({
    type: ArenaSideEffectsDto,
    description: "零副作用隔离声明（工具全禁用且不改写任何会话数据）",
  })
  sideEffects: ArenaSideEffectsDto;
}

/** 多模型并行对比响应体。 */
export class ArenaCompareResponseDto {
  @ApiProperty({
    type: [ArenaModelResultDto],
    description: "按去重后 modelRefs 顺序排列的逐路模型输出与度量结果",
  })
  results: ArenaModelResultDto[];

  @ApiProperty({
    type: ArenaCompareSummaryDto,
    description: "速度/成本标杆与零副作用隔离汇总",
  })
  summary: ArenaCompareSummaryDto;

  @ApiPropertyOptional({
    description: "如传入 sessionId 携带上下文，回显该会话编号",
    format: "uuid",
  })
  sessionId?: string;

  @ApiPropertyOptional({
    description: "如传入 sessionId，本次实际带入的脱敏历史上下文消息条数",
    example: 6,
  })
  contextMessageCount?: number;
}
