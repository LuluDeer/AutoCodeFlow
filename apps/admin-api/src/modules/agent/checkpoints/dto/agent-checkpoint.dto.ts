import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, MaxLength, Min } from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import type { AgentSessionCheckpointSnapshot } from "../agent-checkpoint-snapshot";
import { AGENT_CHECKPOINT_MAX_FOLLOWUP_PROMPT_LENGTH } from "../agent-session-branches.helper";

export class CreateAgentCheckpointDto {
  @ApiPropertyOptional({
    maxLength: 200,
    description: "可选检查点标签",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  label?: string;
}

export class RewindAgentCheckpointDto {
  @ApiProperty({
    format: "uuid",
    description: "要回退到的检查点 id（必须属于该会话）",
  })
  @IsUuidShape()
  checkpointId: string;

  @ApiPropertyOptional({ maxLength: 200, description: "新会话的可选标签" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  label?: string;
}

export class ForkAgentCheckpointDto {
  @ApiPropertyOptional({
    format: "uuid",
    description:
      "从该检查点的前缀 fork；缺省 = 从当前全量或 upToStepSeq 切片前缀 fork",
  })
  @IsOptional()
  @IsUuidShape()
  checkpointId?: string;

  @ApiPropertyOptional({ maxLength: 200, description: "新会话标题/标签" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  label?: string;

  @ApiPropertyOptional({
    minimum: 0,
    description:
      "未传 checkpointId 时按该 step seq 截断并自动隐式创建检查点（原会话只读零改动）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  upToStepSeq?: number;

  @ApiPropertyOptional({
    maxLength: AGENT_CHECKPOINT_MAX_FOLLOWUP_PROMPT_LENGTH,
    description:
      "新分支可选续跑指令（写入新会话 context.forkFollowUpPrompt，不改动原会话）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(AGENT_CHECKPOINT_MAX_FOLLOWUP_PROMPT_LENGTH)
  followUpPrompt?: string;
}

export class AgentCheckpointDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ description: "创建时源会话的最大 step seq" })
  seq: number;

  @ApiProperty({ nullable: true })
  label: string | null;

  @ApiProperty({ type: "object", additionalProperties: true })
  snapshotJson: AgentSessionCheckpointSnapshot;

  @ApiProperty({ nullable: true })
  createdBy: string | null;

  @ApiProperty()
  createdAt: Date;
}

export class AgentCheckpointBranchResultDto {
  @ApiProperty({ format: "uuid" })
  newSessionId: string;

  @ApiProperty({ format: "uuid" })
  sourceSessionId: string;

  @ApiProperty({ enum: ["rewind", "fork"] })
  kind: "rewind" | "fork";

  @ApiProperty({ format: "uuid", nullable: true })
  checkpointId: string | null;

  @ApiProperty()
  checkpointSeq: number;

  @ApiProperty()
  copiedSteps: number;

  @ApiProperty()
  messageCount: number;

  @ApiProperty()
  truncated: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "新分支携带的可选续跑指令（未提供时缺省）",
  })
  followUpPrompt?: string | null;
}

export class AgentSessionBranchSummaryDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ nullable: true })
  title: string | null;

  @ApiProperty()
  status: string;

  @ApiProperty({ format: "uuid", nullable: true })
  parentSessionId: string | null;

  @ApiProperty({
    nullable: true,
    description: "分叉来源步号（根会话为 null）",
  })
  forkedAtStepSeq: number | null;

  @ApiProperty({ description: "当前分支累计步数" })
  stepCount: number;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({
    nullable: true,
    description: "分支结论/摘要预览（最多 200 字）",
  })
  summaryPreview: string | null;

  @ApiProperty({ enum: ["root", "fork", "rewind"] })
  branchKind: "root" | "fork" | "rewind";

  @ApiProperty({ nullable: true })
  label: string | null;

  @ApiProperty({ nullable: true })
  followUpPrompt: string | null;

  @ApiProperty({ description: "累计工具调用次数" })
  toolCallCount: number;

  @ApiProperty({ description: "是否为当前查询会话" })
  isCurrent: boolean;
}

export class AgentSessionBranchesResponseDto {
  @ApiProperty({ format: "uuid" })
  currentSessionId: string;

  @ApiProperty({ format: "uuid" })
  rootSessionId: string;

  @ApiProperty({ description: "当前会话在 branches 中的 0-based 位置" })
  currentIndex: number;

  @ApiProperty({ description: "可见同源分支总数" })
  total: number;

  @ApiProperty({ type: [AgentSessionBranchSummaryDto] })
  branches: AgentSessionBranchSummaryDto[];
}
