import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import {
  AGENT_TEAM_TASK_STATUSES,
  type AgentTeamTaskStatus,
} from "../entities/agent-team-task.entity";

/** POST /agent/team-tasks 的请求体。 */
export class CreateTeamTaskDto {
  @ApiProperty({ description: "任务板归属的根会话 id（uuid）" })
  @IsUUID()
  rootSessionId: string;

  @ApiProperty({ description: "任务标题（1..200 字）", maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  subject: string;

  @ApiPropertyOptional({ description: "任务说明（可为空，≤16384 字）" })
  @IsOptional()
  @IsString()
  @MaxLength(16384)
  description?: string | null;

  @ApiPropertyOptional({
    description: "前置任务 id（uuid）数组；所有依赖 completed 后才可认领",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(256)
  @IsUUID(undefined, { each: true })
  blockedBy?: string[];

  @ApiPropertyOptional({
    description: "建议性写作用域（路径前缀）数组；仅用于重叠告警，不阻断",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(1024, { each: true })
  writeScopes?: string[];
}

/** claim / complete / release / reopen 共用请求体。 */
export class TeamTaskActionDto {
  @ApiProperty({ description: "执行该操作的 session id（uuid）" })
  @IsUUID()
  sessionId: string;

  @ApiProperty({
    description: "调用方读到的任务 revision（CAS 期望值，从 1 起）",
    minimum: 1,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  expectedRevision: number;
}

/** GET /agent/team-tasks?rootSessionId=&status=&ownerSessionId= 的查询参数。 */
export class ListTeamTasksQueryDto {
  @ApiProperty({ description: "任务板归属的根会话 id（uuid）" })
  @IsUUID()
  rootSessionId: string;

  @ApiPropertyOptional({ enum: AGENT_TEAM_TASK_STATUSES })
  @IsOptional()
  @IsIn(AGENT_TEAM_TASK_STATUSES)
  status?: AgentTeamTaskStatus;

  @ApiPropertyOptional({ description: "按 ownerSessionId 过滤（uuid）" })
  @IsOptional()
  @IsUUID()
  ownerSessionId?: string;

  @ApiPropertyOptional({ description: "是否包含 deleted 墓碑（默认 false）" })
  @IsOptional()
  @Transform(({ value }) => value === true || value === "true" || value === "1")
  @IsBoolean()
  includeDeleted?: boolean;
}
