import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import type { AgentSessionCheckpointSnapshot } from "../agent-checkpoint-snapshot";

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
    description: "从该检查点的前缀 fork；缺省 = 从当前全量前缀 fork",
  })
  @IsOptional()
  @IsUuidShape()
  checkpointId?: string;

  @ApiPropertyOptional({ maxLength: 200, description: "新会话标题/标签" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  label?: string;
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
}
