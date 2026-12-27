import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";

import {
  AGENT_REWIND_CHECKPOINT_KINDS,
  type AgentRewindCheckpointKind,
} from "../entities/agent-rewind-checkpoint.entity";

export const AGENT_REWIND_MODES = ["fork_clean", "mark_rewind"] as const;
export type AgentRewindMode = (typeof AGENT_REWIND_MODES)[number];

export const AGENT_REWIND_MAX_LABEL_LENGTH = 160;
export const AGENT_REWIND_MAX_SUMMARY_LENGTH = 2000;
export const AGENT_REWIND_MAX_REASON_LENGTH = 500;
export const AGENT_REWIND_MAX_ARTIFACTS = 100;

export class CreateRewindCheckpointDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    description:
      "检查点锚定的会话 stepSeq（非负整数，缺省取当前最大 stepSeq；0 表示首个步骤前的初始状态）",
    example: 3,
  })
  stepSeq?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(AGENT_REWIND_MAX_LABEL_LENGTH)
  @ApiProperty({
    type: String,
    maxLength: AGENT_REWIND_MAX_LABEL_LENGTH,
    description: "检查点名称标签",
    example: "变更前检查点",
  })
  label!: string;

  @IsOptional()
  @IsIn([...AGENT_REWIND_CHECKPOINT_KINDS])
  @ApiPropertyOptional({
    enum: [...AGENT_REWIND_CHECKPOINT_KINDS],
    default: "manual",
    description: "检查点类型：manual | pre_tool | post_plan | auto",
  })
  kind?: AgentRewindCheckpointKind;

  @IsOptional()
  @IsString()
  @MaxLength(AGENT_REWIND_MAX_SUMMARY_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: AGENT_REWIND_MAX_SUMMARY_LENGTH,
    description: "可选人工摘要；省略时由服务端按截至 stepSeq 的步骤自动提炼",
  })
  summary?: string | null;

  @IsOptional()
  @IsObject()
  @ApiPropertyOptional({
    type: Object,
    nullable: true,
    description: "可选附加结构化元数据（JSON 对象）",
  })
  metadata?: Record<string, unknown> | null;
}

export class RewindPreviewDto {
  @IsInt()
  @Min(0)
  @ApiProperty({
    type: Number,
    minimum: 0,
    description: "目标回溯 stepSeq（须位于当前会话有效步骤范围内）",
    example: 2,
  })
  targetStepSeq!: number;
}

export class ExecuteRewindDto {
  @IsInt()
  @Min(0)
  @ApiProperty({
    type: Number,
    minimum: 0,
    description: "目标回溯 stepSeq（须位于当前会话有效步骤范围内）",
    example: 2,
  })
  targetStepSeq!: number;

  @IsOptional()
  @IsIn([...AGENT_REWIND_MODES])
  @ApiPropertyOptional({
    enum: [...AGENT_REWIND_MODES],
    default: "fork_clean",
    description:
      "回溯模式：fork_clean（默认，非破坏性克隆至目标步的新会话，原会话审计零改动）| mark_rewind（在原会话追加 rewind_marker 步骤并更新上下文游标，不删除任何审计行）",
  })
  mode?: AgentRewindMode;

  @IsOptional()
  @IsString()
  @MaxLength(AGENT_REWIND_MAX_REASON_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: AGENT_REWIND_MAX_REASON_LENGTH,
    description: "可选回溯原因说明（写入上下文与审计日志）",
    example: "工具输出偏离预期，回退到方案确认步重新分支",
  })
  reason?: string | null;
}

export class AgentRewindCheckpointDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  sessionId!: string;

  @ApiProperty()
  stepSeq!: number;

  @ApiProperty()
  label!: string;

  @ApiProperty({ enum: [...AGENT_REWIND_CHECKPOINT_KINDS] })
  kind!: AgentRewindCheckpointKind;

  @ApiPropertyOptional({ type: String, nullable: true })
  summary!: string | null;

  @ApiProperty({ type: [String] })
  affectedArtifacts!: string[];

  @ApiProperty({ type: Object })
  metadata!: Record<string, unknown>;

  @ApiPropertyOptional({ type: Number, nullable: true })
  createdBy!: number | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: Date;
}

export class AgentRewindCheckpointListResponseDto {
  @ApiProperty({ type: [AgentRewindCheckpointDto] })
  items!: AgentRewindCheckpointDto[];

  @ApiProperty()
  total!: number;
}

export class RewindToolCallImpactDto {
  @ApiProperty()
  toolName!: string;

  @ApiProperty()
  status!: string;

  @ApiProperty()
  sideEffectWarning!: boolean;
}

export class RewindImpactPreviewResponseDto {
  @ApiProperty()
  sessionId!: string;

  @ApiProperty()
  currentMaxSeq!: number;

  @ApiProperty()
  targetStepSeq!: number;

  @ApiProperty()
  stepsToUndoCount!: number;

  @ApiProperty({ type: [RewindToolCallImpactDto] })
  toolCallsAfterTarget!: RewindToolCallImpactDto[];

  @ApiProperty({ type: [String] })
  artifactsAfterTarget!: string[];

  @ApiProperty()
  reversible!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  warning!: string | null;
}

export class ExecuteRewindResponseDto {
  @ApiProperty({ enum: [...AGENT_REWIND_MODES] })
  mode!: AgentRewindMode;

  @ApiProperty()
  sourceSessionId!: string;

  @ApiProperty()
  targetStepSeq!: number;

  @ApiProperty()
  previousMaxSeq!: number;

  @ApiProperty()
  stepsToUndoCount!: number;

  @ApiProperty()
  reversible!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  warning!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  newSessionId!: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  copiedSteps!: number | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  markerStepId!: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  markerStepSeq!: number | null;

  @ApiProperty()
  contextCursorStepSeq!: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  reason!: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  executedAt!: string;
}
