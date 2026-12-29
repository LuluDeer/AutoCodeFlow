import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * Wave 63 · 员工的一天（GET /api/employee-desk/:employeeId/day）响应 DTO。
 *
 * 合同：docs/plan/digital-employee-closeloop-v1.md §2。
 * 顶层形状固定为 employee / presence / workItems / approvals / deliveries /
 * capabilityHealth / cost / quickActions / degraded。任一区块读取失败只在
 * degraded 里记区块名并给降级值，不整页 500。
 */

export class EmployeeDayEmployeeDto {
  @ApiProperty({ description: "员工 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "岗位名" })
  name: string;

  @ApiPropertyOptional({ nullable: true, description: "岗位头衔（可空）" })
  title: string | null;

  @ApiProperty({ description: "员工状态：draft | published | archived" })
  status: string;

  @ApiPropertyOptional({ nullable: true, description: "级别：L1 | L2（可空）" })
  grade: string | null;

  @ApiPropertyOptional({ nullable: true, description: "归属项目 id（可空）" })
  projectId: string | null;
}

/** 班次/值守窗口摘要（当前生效或下一次即将开始的窗口）。 */
export class EmployeeDayShiftSummaryDto {
  @ApiProperty({ description: "排班行 id（employee_shift_rosters.id）" })
  id: string;

  @ApiProperty({ description: "排班名称" })
  title: string;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "窗口开始（ISO）",
  })
  startsAt: string;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "窗口结束（ISO）",
  })
  endsAt: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "active = 正在该窗口内；upcoming = 下一窗口",
  })
  status: string | null;
}

export class EmployeeDayPresenceDto {
  @ApiProperty({
    description: "是否在岗/值守：当前有生效班次或有启用的值守章程",
  })
  onDuty: boolean;

  @ApiProperty({
    type: [EmployeeDayShiftSummaryDto],
    description: "生效/即将生效的班次窗口（最多 10 条）",
  })
  shifts: EmployeeDayShiftSummaryDto[];

  @ApiPropertyOptional({
    nullable: true,
    description: "下一次班次开始时刻（ISO，可空）",
  })
  nextShiftAt: string | null;
}

export class EmployeeDayWorkItemSummaryDto {
  @ApiProperty({ description: "工作项 id（uuid）" })
  id: string;

  @ApiProperty({ description: "工作项标题（business_object.name）" })
  title: string;

  @ApiProperty({ description: "工作项状态（work_item.state）" })
  status: string;

  @ApiPropertyOptional({ nullable: true, description: "截止时间（ISO，可空）" })
  dueAt: string | null;

  @ApiPropertyOptional({ nullable: true, description: "优先级（整数，可空）" })
  priority: number | null;
}

export class EmployeeDayWorkItemsDto {
  @ApiProperty({ description: "在办工作项数（state 非终态）" })
  open: number;

  @ApiProperty({ description: "24 小时内到期的在办工作项数" })
  dueSoon: number;

  @ApiProperty({ description: "已逾期的在办工作项数" })
  overdue: number;

  @ApiProperty({
    type: [EmployeeDayWorkItemSummaryDto],
    description: "最近更新的在办工作项（≤5）",
  })
  recent: EmployeeDayWorkItemSummaryDto[];
}

export class EmployeeDayApprovalSummaryDto {
  @ApiProperty({
    description: "待办 id（agent_approval=approvalKey；其余=行 id）",
  })
  id: string;

  @ApiProperty({
    description:
      "来源：agent_approval | employee_grant_request | employee_decision",
  })
  source: string;

  @ApiProperty({ description: "标题（工具名 / 员工名 / 请示问题）" })
  title: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "状态（pending / proposed）",
  })
  status: string | null;

  @ApiPropertyOptional({ nullable: true, description: "创建时间（ISO，可空）" })
  createdAt: string | null;
}

export class EmployeeDayApprovalsDto {
  @ApiProperty({
    description: "与该员工相关的待审批总数（仅 ADMIN 可见；其他角色恒 0）",
  })
  pending: number;

  @ApiProperty({
    type: [EmployeeDayApprovalSummaryDto],
    description: "最近 5 条待审批（仅 ADMIN 可见）",
  })
  recent: EmployeeDayApprovalSummaryDto[];
}

export class EmployeeDayDeliverySummaryDto {
  @ApiProperty({
    description: "交付 id（delivery reply id 或 turn deliverable id）",
  })
  id: string;

  @ApiProperty({ description: "交付标题" })
  title: string;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "交付状态（delivered | returned；turn deliverable 为 delivered）",
  })
  deliveryStatus: string | null;

  @ApiPropertyOptional({ nullable: true, description: "交付摘要/路径（可空）" })
  summary: string | null;

  @ApiPropertyOptional({ nullable: true, description: "创建时间（ISO，可空）" })
  createdAt: string | null;
}

export class EmployeeDayCapabilityHealthDto {
  @ApiProperty({ description: "当前版本能力集大小" })
  total: number;

  @ApiProperty({
    description: "就绪能力数：能力存在（enabled）且被至少一条有效授权覆盖",
  })
  ready: number;

  @ApiProperty({
    type: [String],
    description: "未被任何有效授权覆盖的能力 key",
  })
  missingGrants: string[];

  @ApiProperty({
    type: [String],
    description: "凭据引用失效（缺失/撤销/过期/刷新失败）的环境变量键名",
  })
  missingCredentials: string[];
}

/** 金额单位沿用成本账本口径（RU，与 employee-self-usage 读面一致）；字段名按合同。 */
export class EmployeeDayCostDto {
  @ApiPropertyOptional({
    nullable: true,
    description: "今日成本（RU，可空=不可得）",
  })
  todayUsd: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "本月成本（RU，可空=不可得）",
  })
  monthUsd: number | null;
}

export class EmployeeDayQuickActionsDto {
  @ApiProperty({
    description:
      "当前用户可否立即以该员工身份开会话（已发布 + 有效授权/ADMIN）",
  })
  startSession: boolean;

  @ApiProperty({
    description: "当前用户可否从该员工发起委派（未归档 + 有效授权/ADMIN）",
  })
  proposeDelegation: boolean;
}

export class EmployeeDayDto {
  @ApiProperty({ type: EmployeeDayEmployeeDto })
  employee: EmployeeDayEmployeeDto;

  @ApiProperty({ type: EmployeeDayPresenceDto })
  presence: EmployeeDayPresenceDto;

  @ApiProperty({ type: EmployeeDayWorkItemsDto })
  workItems: EmployeeDayWorkItemsDto;

  @ApiProperty({ type: EmployeeDayApprovalsDto })
  approvals: EmployeeDayApprovalsDto;

  @ApiProperty({
    type: [EmployeeDayDeliverySummaryDto],
    description: "最近交付（≤5）",
  })
  deliveries: EmployeeDayDeliverySummaryDto[];

  @ApiProperty({ type: EmployeeDayCapabilityHealthDto })
  capabilityHealth: EmployeeDayCapabilityHealthDto;

  @ApiProperty({ type: EmployeeDayCostDto })
  cost: EmployeeDayCostDto;

  @ApiProperty({ type: EmployeeDayQuickActionsDto })
  quickActions: EmployeeDayQuickActionsDto;

  @ApiProperty({
    type: [String],
    description: "读取失败被降级的区块名（如「cost」）",
  })
  degraded: string[];
}
