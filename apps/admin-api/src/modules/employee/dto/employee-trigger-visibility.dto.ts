import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

/**
 * R351 切片 A：员工定时运行可见性只读 API 的 DTO。
 *
 * `GET /api/employees/:id/triggers` 与 `GET /api/employees/:id/runs` 共用；
 * 零新表、零迁移、零新错误码。字段与冻结契约 §2.1 逐字一致。
 */

/** 定时计划行（`employee_trigger` 的只读投影）。 */
export class EmployeeTriggerDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ description: "触发器类型（Phase 0 仅 cron）" })
  kind: string;

  @ApiProperty({ description: "cron 表达式" })
  cronExpression: string;

  @ApiProperty({ description: "IANA 时区，例如 Asia/Shanghai" })
  timezone: string;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  nextRunAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  lastRunAt: Date | null;
}

/** 最近运行行（`agent_thread` join `agent_sessions` 的只读投影）。 */
export class EmployeeRunItemDto {
  @ApiProperty({ description: "会话 ID（agent_sessions.id，uuid）" })
  sessionId: string;

  @ApiProperty({ description: "会话线程 ID（agent_thread.id，uuid）" })
  threadId: string;

  @ApiProperty({ description: "会话状态（agent_sessions.status）" })
  status: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "会话标题（agent_sessions.title）",
  })
  title: string | null;

  @ApiProperty({
    description: "'user:<id>' / 'cron:<name>' / 'event:<type>'（触发来源）",
  })
  triggerSource: string;

  @ApiProperty({
    description: "会话创建时间（agent_sessions.createdAt，ISO 时间串）",
  })
  createdAt: Date;

  @ApiPropertyOptional({
    nullable: true,
    description: "线程最近活跃时间（agent_thread.last_active_at，ISO 时间串）",
  })
  lastActiveAt: Date | null;
}

/** `GET /api/employees/:id/runs` 查询参数（默认 page=1、pageSize=20，上限 100）。 */
export class EmployeeRunListQueryDto {
  @ApiPropertyOptional({
    default: 1,
    minimum: 1,
    description: "页码，默认 1",
  })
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
}

/** `GET /api/employees/:id/runs` 响应信封。 */
export class EmployeeRunListResponseDto {
  @ApiProperty({
    type: [EmployeeRunItemDto],
    description: "会话列表",
  })
  data: EmployeeRunItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty({ description: "回显的页码。" })
  page: number;

  @ApiProperty({ description: "回显的每页条数。" })
  pageSize: number;
}
