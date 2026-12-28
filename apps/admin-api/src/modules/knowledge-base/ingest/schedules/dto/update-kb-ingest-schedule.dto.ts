import { Type } from "class-transformer";
import {
  IsBoolean,
  IsInt,
  IsISO8601,
  IsOptional,
  Max,
  Min,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import {
  KB_SOURCE_SCHEDULE_INTERVAL_MAX,
  KB_SOURCE_SCHEDULE_INTERVAL_MIN,
} from "../entities/kb-source-schedule.entity";

/**
 * 更新采集定时同步计划请求体（`PATCH /kb-ingest-schedules/:id`）。
 *
 * 字段缺省 = 保留旧值；`enabled` 重新开启且 `nextRunAt` 已过期时，服务层会
 * 把 `nextRunAt` 重算为 `now + intervalMinutes`。显式 `nextRunAt` 优先。
 */
export class UpdateKbIngestScheduleDto {
  @ApiPropertyOptional({
    minimum: KB_SOURCE_SCHEDULE_INTERVAL_MIN,
    maximum: KB_SOURCE_SCHEDULE_INTERVAL_MAX,
    description: "同步间隔（分钟，5~10080）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(KB_SOURCE_SCHEDULE_INTERVAL_MIN)
  @Max(KB_SOURCE_SCHEDULE_INTERVAL_MAX)
  intervalMinutes?: number;

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    format: "date-time",
    description: "显式指定下次运行时间（ISO 8601）；缺省按当前状态推导",
  })
  @IsOptional()
  @IsISO8601()
  nextRunAt?: string;
}
