import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  SESSION_GOAL_MAX_ROUNDS,
  SESSION_GOAL_OBJECTIVE_MAX_LENGTH,
} from "../session-goal.util";

/** POST /agent/session-goal/:sessionId 的请求体。 */
export class CreateSessionGoalDto {
  @ApiProperty({ description: "目标说明 / 验收标准" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(SESSION_GOAL_OBJECTIVE_MAX_LENGTH)
  objective: string;

  @ApiPropertyOptional({
    description: "轮次上限（1..1000，默认 10）",
    minimum: 1,
    maximum: SESSION_GOAL_MAX_ROUNDS,
    default: 10,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SESSION_GOAL_MAX_ROUNDS)
  maxGoalRounds?: number;
}

/** PATCH /agent/session-goal/:sessionId 的请求体（至少一项）。 */
export class UpdateSessionGoalDto {
  @ApiPropertyOptional({ description: "目标说明 / 验收标准" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(SESSION_GOAL_OBJECTIVE_MAX_LENGTH)
  objective?: string;

  @ApiPropertyOptional({
    description: "轮次上限（1..1000）",
    minimum: 1,
    maximum: SESSION_GOAL_MAX_ROUNDS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SESSION_GOAL_MAX_ROUNDS)
  maxGoalRounds?: number;

  @ApiPropertyOptional({
    description: "期望 revision（CAS 期望值，从 1 起）",
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision?: number;
}

/** PUT /agent/session-goal/:sessionId 的请求体：有则替换、无则首建。 */
export class ReplaceSessionGoalDto extends CreateSessionGoalDto {
  @ApiPropertyOptional({
    description: "已有目标时的期望 revision（CAS 期望值，从 1 起）",
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision?: number;
}

/** pause / resume / complete / clear 共用请求体。 */
export class SessionGoalActionDto {
  @ApiPropertyOptional({
    description: "期望 revision（CAS 期望值，从 1 起）",
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedRevision?: number;
}

/** POST /agent/session-goal/:sessionId/block 的请求体。 */
export class BlockSessionGoalDto extends SessionGoalActionDto {
  @ApiProperty({ description: "阻塞原因（必填，非空）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  blockedReason: string;
}
