import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { MAX_WAKE_NOTE_LENGTH } from "../agent-followups.util";
import {
  AGENT_SESSION_WAKE_STATUSES,
  type AgentSessionWakeStatus,
} from "../entities/agent-session-wake.entity";

function parseOptionalInt({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return value;
}

/** `GET /api/agent-followups/wakes` 查询参数。 */
export class ListAgentSessionWakesQueryDto {
  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    format: "uuid",
    description: "按目标 Agent 会话 ID 过滤",
  })
  sessionId?: string;

  @IsOptional()
  @IsIn(AGENT_SESSION_WAKE_STATUSES)
  @ApiPropertyOptional({
    enum: AGENT_SESSION_WAKE_STATUSES,
    description:
      "按唤醒状态过滤（scheduled | fired | cancelled | blocked_cap | failed）",
    example: "scheduled",
  })
  status?: AgentSessionWakeStatus;

  @IsOptional()
  @Transform(parseOptionalInt)
  @IsInt()
  @Min(1)
  @Max(200)
  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 200,
    description: "最多返回条数（默认 100，上限 200）",
  })
  limit?: number;

  @IsOptional()
  @Transform(parseOptionalInt)
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({
    type: Number,
    description: "仅 ADMIN 可指定查看其他用户的自唤醒计划",
  })
  ownerUserId?: number;
}

/** `POST /api/agent-followups/wakes` 调度自唤醒请求体。 */
export class ScheduleAgentSessionWakeDto {
  @IsUuidShape()
  @ApiProperty({
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  sessionId: string;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    format: "uuid",
    description: "关联数字员工 ID（可选）",
  })
  employeeId?: string;

  @IsOptional()
  @IsISO8601()
  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    description:
      "计划唤醒绝对时刻（ISO-8601）；与 delaySeconds / delayMinutes 三选一，距当前时间必须在 1 分钟至 30 天内",
    example: "2026-12-26T21:00:00.000Z",
  })
  wakeAt?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(60)
  @Max(30 * 24 * 60 * 60)
  @ApiPropertyOptional({
    type: Number,
    minimum: 60,
    maximum: 2592000,
    description:
      "延迟秒数（60..2592000，即 1 分钟至 30 天）；与 wakeAt / delayMinutes 三选一",
    example: 900,
  })
  delaySeconds?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(30 * 24 * 60)
  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 43200,
    description:
      "延迟分钟数（1..43200，即 1 分钟至 30 天）；与 wakeAt / delaySeconds 三选一",
    example: 15,
  })
  delayMinutes?: number;

  @IsString()
  @MinLength(1)
  @MaxLength(MAX_WAKE_NOTE_LENGTH)
  @ApiProperty({
    type: String,
    maxLength: MAX_WAKE_NOTE_LENGTH,
    description: "唤醒后需要检查的事项与上下文备忘（最长 2000 字符）",
    example: "Check staging rolling deploy health and verify zero 5xx spikes",
  })
  note: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({
    type: Number,
    description: "仅 ADMIN 可代指定用户登记自唤醒计划",
  })
  ownerUserId?: number;
}

/** 单条自唤醒计划视图 DTO。 */
export class AgentSessionWakeViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ type: Number })
  ownerUserId: number;

  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  employeeId: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  wakeAt: string;

  @ApiProperty({ type: String })
  note: string;

  @ApiProperty({ type: Number })
  relayCount: number;

  @ApiProperty({ enum: AGENT_SESSION_WAKE_STATUSES })
  status: AgentSessionWakeStatus;

  @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
  firedAt: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  errorMessage: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: string;
}

/** `GET /api/agent-followups/wakes` 响应体。 */
export class AgentSessionWakeListResponseDto {
  @ApiProperty({ type: [AgentSessionWakeViewDto] })
  items: AgentSessionWakeViewDto[];

  @ApiProperty({ type: Number })
  total: number;

  @ApiProperty({ type: Number })
  maxOpenPerSession: number;

  @ApiProperty({ type: Number })
  maxWakeRelays: number;
}

/** `DELETE /api/agent-followups/wakes/:id` 取消响应体。 */
export class CancelAgentSessionWakeResponseDto {
  @ApiProperty({ type: Boolean })
  cancelled: boolean;

  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ type: AgentSessionWakeViewDto })
  item: AgentSessionWakeViewDto;
}

/** `POST /api/agent-followups/wakes/reset-relay/:sessionId` 接力复位响应体。 */
export class ResetAgentSessionWakeRelayResponseDto {
  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ type: Boolean })
  reset: boolean;

  @ApiProperty({ type: Number })
  affectedRows: number;

  @ApiProperty({ type: Number })
  currentRelayCount: number;
}
