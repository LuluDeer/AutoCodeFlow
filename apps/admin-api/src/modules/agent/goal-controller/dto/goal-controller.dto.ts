import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  Equals,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  SESSION_GOAL_PHASES,
  type SessionGoalPhase,
} from "../../session-goal/session-goal.util";
import {
  GOAL_CONTROLLER_MAX_NUDGE_LENGTH,
  GOAL_CONTROLLER_MAX_OBJECTIVE_LENGTH,
  GOAL_CONTROLLER_MAX_ROUNDS,
  GOAL_CONTROLLER_MAX_STOP_REASON_LENGTH,
  GOAL_CONTROLLER_MAX_WALL_CLOCK_MINUTES,
  GOAL_CONTROLLER_MIN_ROUNDS,
  GOAL_CONTROLLER_MIN_WALL_CLOCK_MINUTES,
  GOAL_CONTROLLER_VERDICTS,
  GOAL_VERDICT_REASONS,
  type GoalTurnVerdictKind,
  type GoalVerdictReason,
} from "../goal-verdict-evaluator.util";

export class StartGoalControllerDto {
  @ApiProperty({
    description: "显式确认启动自主目标推进（必须严格为 true）",
    example: true,
  })
  @IsBoolean()
  @Equals(true, { message: "启动自主目标执行必须显式传入 confirmed: true" })
  confirmed: boolean;

  @ApiProperty({
    description: "会话自主目标与验收标准（非空，落库前脱敏）",
    maxLength: GOAL_CONTROLLER_MAX_OBJECTIVE_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(GOAL_CONTROLLER_MAX_OBJECTIVE_LENGTH)
  objective: string;

  @ApiProperty({
    description: "自主推进最大轮次预算（1..20）",
    minimum: GOAL_CONTROLLER_MIN_ROUNDS,
    maximum: GOAL_CONTROLLER_MAX_ROUNDS,
    example: 6,
  })
  @Type(() => Number)
  @IsInt()
  @Min(GOAL_CONTROLLER_MIN_ROUNDS)
  @Max(GOAL_CONTROLLER_MAX_ROUNDS)
  maxGoalRounds: number;

  @ApiProperty({
    description: "墙钟总时长上限（分钟，5..240）",
    minimum: GOAL_CONTROLLER_MIN_WALL_CLOCK_MINUTES,
    maximum: GOAL_CONTROLLER_MAX_WALL_CLOCK_MINUTES,
    example: 30,
  })
  @Type(() => Number)
  @IsInt()
  @Min(GOAL_CONTROLLER_MIN_WALL_CLOCK_MINUTES)
  @Max(GOAL_CONTROLLER_MAX_WALL_CLOCK_MINUTES)
  maxWallClockMinutes: number;

  @ApiPropertyOptional({
    description: "可选关联的数字员工目标 ID（UUID）",
    format: "uuid",
    nullable: true,
  })
  @IsOptional()
  @ValidateIf(
    (_, value) => value !== null && value !== undefined && value !== "",
  )
  @IsUuidShape()
  linkedEmployeeGoalId?: string | null;

  @ApiPropertyOptional({
    description:
      "重装已有目标时是否将已执行轮次归零（默认 false；若原目标处于 complete 阶段则自动归零）",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  resetRounds?: boolean;
}

export class NudgeGoalControllerDto {
  @ApiProperty({
    description:
      "运行中人工微调指令（上限 1500 字，落库前脱敏，不污染原始对话历史）",
    maxLength: GOAL_CONTROLLER_MAX_NUDGE_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(GOAL_CONTROLLER_MAX_NUDGE_LENGTH)
  nudge: string;
}

export class StopGoalControllerDto {
  @ApiPropertyOptional({
    description: "可选停用说明（上限 500 字，落审计前脱敏）",
    maxLength: GOAL_CONTROLLER_MAX_STOP_REASON_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(GOAL_CONTROLLER_MAX_STOP_REASON_LENGTH)
  reason?: string;

  @ApiPropertyOptional({
    description:
      "停用自主推进时是否同时清空待消费的 pendingNudge（默认 false）",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  clearPendingNudge?: boolean;
}

export class EvaluateGoalTurnDto {
  @ApiPropertyOptional({
    description:
      "本轮助手回复正文（缺省时自动从该会话最新一条 assistant 步骤读取）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  assistantReply?: string;

  @ApiPropertyOptional({
    description: "本轮工具调用总数（缺省时自动按最新一轮工具调用表统计）",
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  toolCallCount?: number;

  @ApiPropertyOptional({
    description: "本轮失败/被拒/超时工具调用数（缺省时自动按工具调用表统计）",
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  failedToolCount?: number;

  @ApiPropertyOptional({
    description: "可选覆盖已执行轮次读数（缺省时使用目标行中的 roundsStarted）",
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  roundsStarted?: number;
}

export class GoalTurnVerdictRecordDto {
  @ApiProperty({ enum: GOAL_CONTROLLER_VERDICTS })
  verdict: GoalTurnVerdictKind;

  @ApiProperty({ enum: GOAL_VERDICT_REASONS })
  reason: GoalVerdictReason;

  @ApiProperty()
  summary: string;

  @ApiProperty({ format: "date-time" })
  evaluatedAt: string;

  @ApiProperty()
  roundsStarted: number;

  @ApiProperty()
  maxGoalRounds: number;

  @ApiProperty()
  remainingRounds: number;

  @ApiProperty({ type: Number, nullable: true })
  remainingMinutes: number | null;

  @ApiProperty()
  toolCallCount: number;

  @ApiProperty()
  failedToolCount: number;

  @ApiProperty()
  nudgeConsumed: boolean;

  @ApiProperty()
  shouldEnqueueNextTurn: boolean;

  @ApiProperty({ type: [String] })
  evidenceSignals: string[];
}

export class GoalControllerStatusResponseDto {
  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ description: "该会话是否已存在 agent_session_goals 记录" })
  exists: boolean;

  @ApiProperty({ type: String, format: "uuid", nullable: true })
  goalId: string | null;

  @ApiProperty({ type: String, nullable: true })
  objective: string | null;

  @ApiProperty({ enum: SESSION_GOAL_PHASES, nullable: true })
  phase: SessionGoalPhase | null;

  @ApiProperty({ type: String, nullable: true })
  blockedReason: string | null;

  @ApiProperty({ description: "是否已启用自主多轮推进（auto_continue）" })
  autoContinue: boolean;

  @ApiProperty({
    description:
      "派生状态：存在目标行、已启用自主推进、处于 active 阶段且轮次/墙钟预算均未耗尽",
  })
  isAutonomousRunning: boolean;

  @ApiProperty()
  roundsStarted: number;

  @ApiProperty()
  maxGoalRounds: number;

  @ApiProperty()
  remainingRounds: number;

  @ApiProperty({ type: String, format: "date-time", nullable: true })
  wallClockDeadlineAt: string | null;

  @ApiProperty({ type: Number, nullable: true })
  remainingMinutes: number | null;

  @ApiProperty({ type: Number, nullable: true })
  remainingMs: number | null;

  @ApiProperty()
  wallClockExceeded: boolean;

  @ApiProperty({ type: String, nullable: true })
  pendingNudge: string | null;

  @ApiProperty({ type: String, format: "uuid", nullable: true })
  linkedEmployeeGoalId: string | null;

  @ApiProperty({ type: GoalTurnVerdictRecordDto, nullable: true })
  lastVerdict: GoalTurnVerdictRecordDto | null;

  @ApiProperty({ type: Number, nullable: true })
  revision: number | null;

  @ApiProperty({ type: String, format: "date-time", nullable: true })
  updatedAt: string | null;

  @ApiProperty({
    description: "底层表/迁移列不可用时 fail-open 降级标志",
  })
  degraded: boolean;
}

export class EvaluateGoalTurnResponseDto {
  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ enum: GOAL_CONTROLLER_VERDICTS })
  verdict: GoalTurnVerdictKind;

  @ApiProperty({ enum: GOAL_VERDICT_REASONS })
  reason: GoalVerdictReason;

  @ApiProperty()
  summary: string;

  @ApiProperty()
  shouldEnqueueNextTurn: boolean;

  @ApiPropertyOptional({
    description: "仅当 shouldEnqueueNextTurn=true 时返回的非破坏性续推提示词",
  })
  nextContinuationPrompt?: string;

  @ApiProperty()
  nudgeConsumed: boolean;

  @ApiProperty()
  remainingRounds: number;

  @ApiProperty({ type: Number, nullable: true })
  remainingMinutes: number | null;

  @ApiProperty({ type: [String] })
  evidenceSignals: string[];

  @ApiProperty({ type: GoalTurnVerdictRecordDto })
  lastVerdict: GoalTurnVerdictRecordDto;

  @ApiProperty({ type: GoalControllerStatusResponseDto })
  status: GoalControllerStatusResponseDto;
}
