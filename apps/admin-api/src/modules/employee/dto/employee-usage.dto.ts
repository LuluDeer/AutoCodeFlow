import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsInt, IsOptional, Max, Min } from "class-validator";
import { Type } from "class-transformer";

/**
 * 切片 E（管理面使用情况，契约 §2.5）：`GET /api/employees/:id/usage` 的查询参数
 * 与响应 DTO。只读、仅 ADMIN；零新表、零迁移。
 */

/** 查询参数：最近会话条数（默认 20、上限 50；服务层再用 `clampPageSize` +
 *  `Math.min(50, …)` 收口，与 HTTP 入口校验双保险）。 */
export class EmployeeUsageQueryDto {
  @ApiPropertyOptional({
    default: 20,
    maximum: 50,
    minimum: 1,
    description: "最近会话条数（默认 20，上限 50）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 20;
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

/** 最近会话列表行：thread 锚点 join `agent_sessions`，username 由 `users` 批量回填。 */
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
      "会话数（user 与 system 主体都算；只统计挂了 session_id 的线程）",
  })
  sessionCount: number;

  @ApiProperty({
    description: "使用人数（principal_kind=user 的去重 user_id 计数）",
  })
  userCount: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "最近活跃时间（max(last_active_at)；无会话则为 NULL）",
  })
  lastActiveAt: Date | null;

  @ApiProperty({
    type: EmployeeUsageDecisionCountsDto,
    description: "决策分布（缺项补 0）",
  })
  decisionCounts: EmployeeUsageDecisionCountsDto;

  @ApiProperty({ description: "本次列表实际返回条数上限（钳制后回显）" })
  limit: number;

  @ApiProperty({
    type: [EmployeeUsageSessionItemDto],
    description: "最近 N 条会话（按最近活跃时间倒序，NULLS LAST）",
  })
  sessions: EmployeeUsageSessionItemDto[];
}
