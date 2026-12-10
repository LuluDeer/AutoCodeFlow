import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsInt, IsOptional, IsString, Max, Min } from "class-validator";
import { Type } from "class-transformer";
import { IsCalendarDate } from "../../../common/decorators/is-calendar-date.constraint";

/**
 * 切片 E（管理面使用情况，契约 §2.5）+ 切片 C（§2.3：时间窗 + CSV 导出）：
 * `GET /api/employees/:id/usage` 与 `GET /api/employees/:id/usage/export`
 * 的查询参数与响应 DTO。只读、仅 ADMIN；零新表、零迁移。
 */

/** 使用情况列表条数上限（契约 §2.5-5：默认 20、上限 50）。 */
const USAGE_LIST_DEFAULT_LIMIT = 20;
const USAGE_LIST_MAX_LIMIT = 50;
/** CSV 导出行上限（契约 §2.3-C2：默认与上限 10000）。 */
const USAGE_EXPORT_DEFAULT_LIMIT = 10_000;
const USAGE_EXPORT_MAX_LIMIT = 10_000;

/**
 * 查询参数：时间窗 `from` / `to`（ISO 8601 或 `YYYY-MM-DD`，左闭右闭；
 * `to` 为字面日期时落在当天 23:59:59.999）。缺省 `to`=现在、`from`=`to-30d`；
 * 不可解析 / `from>to` / 跨度 >366 天由服务层 fail-closed 抛 400 `VALIDATION_FAILED`。
 */
export class EmployeeUsageTimeWindowDto {
  @ApiPropertyOptional({
    description:
      "窗口起点（ISO 8601 时刻或 YYYY-MM-DD，含）；缺省 = to 往前 30 天",
  })
  @IsOptional()
  @IsString()
  @IsCalendarDate()
  from?: string;

  @ApiPropertyOptional({
    description:
      "窗口终点（ISO 8601 时刻或 YYYY-MM-DD，含；字面日期落到当天 23:59:59.999）；缺省 = 现在",
  })
  @IsOptional()
  @IsString()
  @IsCalendarDate()
  to?: string;
}

/** 查询参数：最近会话条数（默认 20、上限 50；服务层再用 `clampPageSize` +
 *  `Math.min(50, …)` 收口，与 HTTP 入口校验双保险）。 */
export class EmployeeUsageQueryDto extends EmployeeUsageTimeWindowDto {
  @ApiPropertyOptional({
    default: USAGE_LIST_DEFAULT_LIMIT,
    maximum: USAGE_LIST_MAX_LIMIT,
    minimum: 1,
    description: "最近会话条数（默认 20，上限 50）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(USAGE_LIST_MAX_LIMIT)
  limit?: number = USAGE_LIST_DEFAULT_LIMIT;
}

/** 导出查询参数：时间窗同上；`limit` 默认与上限 10000（达上限有痕截断）。 */
export class EmployeeUsageExportQueryDto extends EmployeeUsageTimeWindowDto {
  @ApiPropertyOptional({
    default: USAGE_EXPORT_DEFAULT_LIMIT,
    maximum: USAGE_EXPORT_MAX_LIMIT,
    minimum: 1,
    description: "导出行数上限（默认 10000，上限 10000）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(USAGE_EXPORT_MAX_LIMIT)
  limit?: number = USAGE_EXPORT_DEFAULT_LIMIT;
}

/** 决策分布（allow / ask / deny 三段；缺项补 0，不允许出现未定义的 key）。 */
export class EmployeeUsageDecisionCountsDto {
  @ApiProperty({ description: "允许（allow）决策条数" })
  allow: number;

  @ApiProperty({ description: "待审批（ask）决策条数" })
  ask: number;

  @ApiProperty({ description: "拒绝（deny）决策条数" })
  deny: number;
}

/** 最近会话行：thread 锚点 join `agent_sessions`，username 由 `users` 批量回填。 */
export class EmployeeUsageSessionItemDto {
  @ApiProperty({ description: "会话 ID（agent_sessions.id，uuid）" })
  sessionId: string;

  @ApiProperty({ description: "会话线程 ID（agent_thread.id，uuid）" })
  threadId: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "发起用户 ID（users.id，integer）；system 主体为 NULL",
  })
  userId: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "用户名（users.username）；缺行回落 NULL，不隐藏",
  })
  username: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "会话标题（agent_sessions.title）",
  })
  title: string | null;

  @ApiProperty({ description: "会话状态（agent_sessions.status）" })
  status: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "会话创建时间（agent_sessions.createdAt，ISO 时间串）",
  })
  createdAt: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "线程最近活跃时间（agent_thread.last_active_at，ISO 时间串）",
  })
  lastActiveAt: Date | null;
}

/** `GET /api/employees/:id/usage` 响应信封。 */
export class EmployeeUsageResponseDto {
  @ApiProperty({ description: "员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({
    description:
      "本次生效窗口起点（ISO 时间串；服务端按缺省/夹取规则归一化后回显）",
  })
  from: string;

  @ApiProperty({
    description:
      "本次生效窗口终点（ISO 时间串；字面日期已落到当天 23:59:59.999）",
  })
  to: string;

  @ApiProperty({
    description:
      "会话数（user 与 system 主体都算；只统计挂了 session_id 的线程；受时间窗过滤）",
  })
  sessionCount: number;

  @ApiProperty({
    description:
      "使用人数（principal_kind=user 的去重 user_id 计数；受时间窗过滤）",
  })
  userCount: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "最近活跃时间（max(last_active_at)；无会话则为 NULL）",
  })
  lastActiveAt: Date | null;

  @ApiProperty({
    type: EmployeeUsageDecisionCountsDto,
    description: "决策分布（缺项补 0；受时间窗过滤）",
  })
  decisionCounts: EmployeeUsageDecisionCountsDto;

  @ApiProperty({ description: "本次列表实际返回条数上限（钳制后回显）" })
  limit: number;

  @ApiProperty({
    type: [EmployeeUsageSessionItemDto],
    description:
      "最近 N 条会话（按最近活跃时间倒序，NULLS LAST；受时间窗过滤）",
  })
  sessions: EmployeeUsageSessionItemDto[];
}
