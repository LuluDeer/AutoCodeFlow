import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

export const SIDE_QUESTION_MAX_LENGTH = 2000;
export const SIDE_QUESTION_MIN_CONTEXT_STEPS = 4;
export const SIDE_QUESTION_MAX_CONTEXT_STEPS = 40;
export const SIDE_QUESTION_DEFAULT_CONTEXT_STEPS = 20;
export const SIDE_QUESTION_MODEL_REF_MAX_LENGTH = 128;

/**
 * 临时旁路追问（`/btw`）只读咨询请求体。
 *
 * 允许工程师在数字员工执行多步 SOP 或故障排查中途，对会话上下文发起一次性
 * 只读提问：不中断主循环、不写入 `agent_steps`、不改写会话状态、不执行任何工具。
 */
export class SideQuestionDto {
  @ApiProperty({
    description: "针对当前会话上下文提出的只读旁路问题（1..2000 字符）",
    minLength: 1,
    maxLength: SIDE_QUESTION_MAX_LENGTH,
    example: "第 3 步在 nginx 日志里发现了什么异常？",
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: "question 不能为空" })
  @MaxLength(SIDE_QUESTION_MAX_LENGTH, {
    message: `question 长度不能超过 ${SIDE_QUESTION_MAX_LENGTH} 字符`,
  })
  question: string;

  @ApiPropertyOptional({
    description: "最多加载最近多少条会话步骤作为只读上下文（4..40，默认 20）",
    minimum: SIDE_QUESTION_MIN_CONTEXT_STEPS,
    maximum: SIDE_QUESTION_MAX_CONTEXT_STEPS,
    default: SIDE_QUESTION_DEFAULT_CONTEXT_STEPS,
    example: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(SIDE_QUESTION_MIN_CONTEXT_STEPS)
  @Max(SIDE_QUESTION_MAX_CONTEXT_STEPS)
  maxContextSteps?: number;

  @ApiPropertyOptional({
    description:
      "可选的模型路由覆盖引用（providerId、providerId/model 或 providerId/model#variant）",
    maxLength: SIDE_QUESTION_MODEL_REF_MAX_LENGTH,
    example: "openai/gpt-4o-mini",
  })
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  })
  @IsOptional()
  @IsString()
  @MaxLength(SIDE_QUESTION_MODEL_REF_MAX_LENGTH)
  modelRef?: string;
}

/**
 * 临时旁路追问（`/btw`）只读咨询响应体。
 */
export class SideQuestionResponseDto {
  @ApiProperty({
    description: "目标会话 ID（UUID）",
    example: "2c7f3b54-8a1e-4d9a-b7d2-9c83e1f2a4b0",
  })
  sessionId: string;

  @ApiProperty({
    description: "经归一化与脱敏后的原始提问",
    example: "第 3 步在 nginx 日志里发现了什么异常？",
  })
  question: string;

  @ApiProperty({
    description: "基于当前会话只读上下文生成的临时回答（不落库、无工具副作用）",
    example:
      "根据 Step #3 的工具结果，nginx error.log 在 14:02 出现了连续的 upstream timed out (110: Connection timed out)。",
  })
  answer: string;

  @ApiProperty({
    description: "本次纳入只读上下文的 agent_steps 条数",
    example: 12,
  })
  contextStepCount: number;

  @ApiPropertyOptional({
    description: "实际回答所用模型标识（走确定性兜底摘录时为 null）",
    nullable: true,
    type: String,
    example: "openai/gpt-4o-mini",
  })
  modelUsed: string | null;

  @ApiProperty({
    description: "是否因未配置或不可用上游模型而降级为确定性上下文摘录回答",
    example: false,
  })
  fallbackUsed: boolean;

  @ApiProperty({
    description: "本次旁路咨询总耗时（毫秒）",
    example: 412,
  })
  latencyMs: number;

  @ApiProperty({
    description:
      "恒为 true，表明该问答为临时旁路视图，未写入会话历史与审批台账",
    example: true,
  })
  ephemeral: true;

  @ApiProperty({
    description: "回答生成时间（ISO-8601）",
    example: "2026-12-26T20:45:00.000Z",
  })
  answeredAt: string;
}
