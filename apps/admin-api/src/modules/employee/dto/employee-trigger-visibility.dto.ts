import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { IsBoolean, IsInt, IsOptional, Max, Min } from "class-validator";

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

  @ApiProperty({ description: "连续失败次数（R40-S2 熔断计数）" })
  consecutiveFailures: number;

  @ApiPropertyOptional({ nullable: true, description: "最近一次失败时刻" })
  lastFailureAt: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "自动暂停原因（人工停用为 null）",
  })
  autoPausedReason: string | null;
}

/**
 * 契约投影的唯一实现（R351/R352 共用）：读面 raw SQL 与写面实体都按同一组
 * 字段名在这里收口，避免「改一处忘另一处」的响应漂移。
 */
export function toEmployeeTriggerDto(row: {
  id: string;
  kind: string;
  cronExpression: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  consecutiveFailures?: number;
  lastFailureAt?: Date | null;
  autoPausedReason?: string | null;
}): EmployeeTriggerDto {
  return {
    id: row.id,
    kind: row.kind,
    cronExpression: row.cronExpression,
    timezone: row.timezone,
    enabled: row.enabled !== false,
    nextRunAt: row.nextRunAt ?? null,
    lastRunAt: row.lastRunAt ?? null,
    consecutiveFailures: row.consecutiveFailures ?? 0,
    lastFailureAt: row.lastFailureAt ?? null,
    autoPausedReason: row.autoPausedReason ?? null,
  };
}

/**
 * `GET /api/employees/:id/triggers` 查询参数（R352 §2.1：面板需要看到并再启用
 * 已停用行）。默认 false = R351 的 `enabled=true` 只读语义，行为逐字节不变。
 */
export class EmployeeTriggerListQueryDto {
  @ApiPropertyOptional({
    default: false,
    description:
      "true 时返回该员工全部触发器（含已停用，按 enabled DESC）；" +
      "缺省/false 时只返回 enabled=true（R351 语义）",
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === "true" || value === "1")
  @IsBoolean()
  includeDisabled?: boolean = false;
}

/**
 * `POST /api/employees/:id/triggers/:triggerId/run-now` 响应（§2.1 A-3）。
 *
 * `skipped` = 员工/版本非 published，未建会话、未入队（不是错误）；此时没有
 * `sessionId` 这个键（不是 null），调用方按 `status` 分支即可。
 */
export class EmployeeTriggerRunNowResponseDto {
  @ApiProperty({
    enum: ["ran", "skipped"],
    description:
      "ran = 已建 employee_run 会话并入队；skipped = 员工/版本非 published，未发起执行",
  })
  status: "ran" | "skipped";

  @ApiPropertyOptional({
    format: "uuid",
    description:
      "status=ran 时新建的 employee_run 会话 ID；skipped 时该键不存在",
  })
  sessionId?: string;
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
