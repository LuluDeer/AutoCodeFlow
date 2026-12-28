import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import {
  AGENT_DELIVERY_SCHEDULE_TYPES,
  type AgentDeliveryScheduleType,
} from "../entities/agent-scheduled-delivery.entity";

/** 创建定时投递任务的请求体。目标会话由路由参数给出。 */
export class CreateDeliveryDto {
  @ApiProperty({ description: "到点投递到会话的指令正文（1..4000 字）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  prompt!: string;

  @ApiProperty({
    enum: AGENT_DELIVERY_SCHEDULE_TYPES,
    description: "计划类型：once 一次性 / cron 周期",
  })
  @IsIn(AGENT_DELIVERY_SCHEDULE_TYPES)
  scheduleType!: AgentDeliveryScheduleType;

  @ApiPropertyOptional({
    description: "once 触发时刻（ISO 8601；不得早于当前时间）",
  })
  @IsOptional()
  @IsDateString()
  runAt?: string;

  @ApiPropertyOptional({ description: "cron 表达式（5 段；once 可省略）" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  cronExpression?: string;

  @ApiPropertyOptional({
    description: "IANA 时区（如 Asia/Shanghai；缺省服务器时区）",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  timezone?: string;
}

/** 更新定时投递任务（全部字段可选；提交即整体复核计划与下一次落点）。 */
export class UpdateDeliveryDto {
  @ApiPropertyOptional({ description: "投递指令正文" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  prompt?: string;

  @ApiPropertyOptional({ enum: AGENT_DELIVERY_SCHEDULE_TYPES })
  @IsOptional()
  @IsIn(AGENT_DELIVERY_SCHEDULE_TYPES)
  scheduleType?: AgentDeliveryScheduleType;

  @ApiPropertyOptional({ description: "once 触发时刻（ISO 8601）" })
  @IsOptional()
  @IsDateString()
  runAt?: string;

  @ApiPropertyOptional({ description: "cron 表达式（5 段）" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  cronExpression?: string;

  @ApiPropertyOptional({ description: "IANA 时区" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  timezone?: string;
}

/** 列表查询（属主过滤在 service 层按 viewer 判定）。 */
export class ListDeliveryDto {
  @ApiPropertyOptional({ description: "分页上限（1..100，缺省 20）" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: "偏移量（缺省 0）" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  offset?: number;
}
