import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from "class-validator";

/** cron 表达式长度上限。 */
export const SCHEDULE_CRON_MAX = 64;

/** POST /run-presets/schedules：为某条预设新建定时计划。 */
export class CreateRunPresetScheduleDto {
  @ApiProperty({ format: "uuid" })
  @IsUUID()
  presetId: string;

  @ApiPropertyOptional({ maxLength: SCHEDULE_CRON_MAX })
  @IsString()
  @MaxLength(SCHEDULE_CRON_MAX)
  cronExpression: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** PATCH /run-presets/schedules/:id：局部更新 cron / 启停。 */
export class UpdateRunPresetScheduleDto {
  @ApiPropertyOptional({ maxLength: SCHEDULE_CRON_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(SCHEDULE_CRON_MAX)
  cronExpression?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** GET /run-presets/schedules：按预设过滤。 */
export class ListRunPresetSchedulesQueryDto {
  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUUID()
  presetId?: string;
}
