import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Max, Min } from "class-validator";

/** 触发来源枚举（与实体 `TriggerRunSource` 对齐）。 */
export const TRIGGER_RUN_SOURCES = ["cron", "manual", "event"] as const;

/** 运行状态枚举（与实体 `TriggerRunStatus` 对齐）。 */
export const TRIGGER_RUN_STATUSES = [
  "running",
  "succeeded",
  "failed",
  "skipped",
] as const;

/** 触发运行记录一行（`employee_trigger_runs` 的只读投影）。 */
export class TriggerRunItemDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid", description: "所属触发器 ID" })
  triggerId: string;

  @ApiProperty({ format: "uuid", description: "所属员工 ID" })
  employeeId: string;

  @ApiProperty({ enum: TRIGGER_RUN_SOURCES, description: "触发来源" })
  triggerSource: string;

  @ApiProperty({ enum: TRIGGER_RUN_STATUSES, description: "运行状态" })
  status: string;

  @ApiPropertyOptional({ nullable: true, description: "跳过原因" })
  skipReason: string | null;

  @ApiProperty({ description: "开始时刻（ISO 时间串）" })
  startedAt: Date;

  @ApiPropertyOptional({
    nullable: true,
    description: "收口时刻（ISO 时间串）",
  })
  endedAt: Date | null;

  @ApiPropertyOptional({ nullable: true, description: "耗时（毫秒）" })
  durationMs: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "执行关联引用（employee_run 会话 ID）",
  })
  resultRef: string | null;

  @ApiPropertyOptional({ nullable: true, description: "失败摘要（截断脱敏）" })
  errorSummary: string | null;

  @ApiPropertyOptional({ nullable: true, description: "本次产出摘要文本" })
  summaryText: string | null;
}

/** `GET /employees/:employeeId/triggers/:triggerId/runs` 查询参数。 */
export class TriggerRunListQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1, description: "页码，默认 1" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number = 1;

  @ApiPropertyOptional({
    default: 20,
    minimum: 1,
    maximum: 100,
    description: "每页条数（限制在 1..100）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;

  @ApiPropertyOptional({
    enum: TRIGGER_RUN_STATUSES,
    description: "按状态筛选；缺省返回全部",
  })
  @IsOptional()
  @Transform(({ value }) => (value === "" ? undefined : value))
  @IsIn(TRIGGER_RUN_STATUSES)
  status?: string;
}

/** `GET /employees/:employeeId/triggers/:triggerId/runs` 响应信封。 */
export class TriggerRunListResponseDto {
  @ApiProperty({ type: [TriggerRunItemDto], description: "运行记录列表" })
  data: TriggerRunItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty({ description: "回显的页码。" })
  page: number;

  @ApiProperty({ description: "回显的每页条数。" })
  pageSize: number;
}
