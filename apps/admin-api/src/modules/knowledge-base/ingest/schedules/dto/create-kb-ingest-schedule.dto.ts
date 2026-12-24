import { Type } from "class-transformer";
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  KB_SOURCE_SCHEDULE_INTERVAL_MAX,
  KB_SOURCE_SCHEDULE_INTERVAL_MIN,
} from "../entities/kb-source-schedule.entity";

/** 新建采集定时同步计划请求体（`POST /kb-ingest-schedules`）。 */
export class CreateKbIngestScheduleDto {
  @ApiProperty({
    format: "uuid",
    description:
      "网页来源 id（`kb_sources.id`，需归属当前用户或当前用户为管理员）",
  })
  @IsUUID()
  sourceId: string;

  @ApiProperty({
    minimum: KB_SOURCE_SCHEDULE_INTERVAL_MIN,
    maximum: KB_SOURCE_SCHEDULE_INTERVAL_MAX,
    description: "同步间隔（分钟，5~10080）",
  })
  @Type(() => Number)
  @IsInt()
  @Min(KB_SOURCE_SCHEDULE_INTERVAL_MIN)
  @Max(KB_SOURCE_SCHEDULE_INTERVAL_MAX)
  intervalMinutes: number;

  @ApiPropertyOptional({ default: true, description: "是否启用（缺省 true）" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
