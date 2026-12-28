import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  GOAL_PRIORITIES,
  GOAL_STATUSES,
  type GoalPriority,
  type GoalStatus,
} from "../entities/employee-goal.entity";
import {
  MILESTONE_STATUSES,
  type MilestoneStatus,
} from "../entities/employee-goal-milestone.entity";

/** 标题长度上限。 */
export const GOAL_TITLE_MAX = 200;
/** 目标说明 / 验收标准长度上限。 */
export const GOAL_OBJECTIVE_MAX = 4000;
/** 小结 / 备注长度上限。 */
export const GOAL_NOTE_MAX = 2000;

/** 状态流转动作（CAS 期望状态由服务端状态机判定）。 */
export type GoalTransitionAction =
  "pause" | "resume" | "markWaitingUser" | "complete" | "cancel";

export const GOAL_TRANSITION_ACTIONS: readonly GoalTransitionAction[] = [
  "pause",
  "resume",
  "markWaitingUser",
  "complete",
  "cancel",
];

// ── 请求 DTO ──────────────────────────────────────────────────────────────

/** POST /employee-goals：新建目标。 */
export class CreateGoalDto {
  @ApiProperty({ format: "uuid", description: "目标所属员工 ID" })
  @IsUUID()
  employeeId: string;

  @ApiProperty({
    maxLength: GOAL_TITLE_MAX,
    description: "目标标题（服务端 trim 后非空）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(GOAL_TITLE_MAX)
  title: string;

  @ApiProperty({
    maxLength: GOAL_OBJECTIVE_MAX,
    description: "目标说明 / 验收标准",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(GOAL_OBJECTIVE_MAX)
  objective: string;

  @ApiPropertyOptional({
    enum: GOAL_PRIORITIES,
    default: "normal",
    description: "优先级；非法枚举 400",
  })
  @IsOptional()
  @IsIn(GOAL_PRIORITIES as readonly string[])
  priority?: GoalPriority;

  @ApiPropertyOptional({
    format: "date-time",
    description: "截止时间（ISO 8601）",
  })
  @IsOptional()
  @IsISO8601()
  dueAt?: string;

  @ApiPropertyOptional({
    maxLength: GOAL_NOTE_MAX,
    description: "最近进展小结（可空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(GOAL_NOTE_MAX)
  latestSummary?: string;
}

/** PATCH /employee-goals/:id：更新目标基本信息（不含状态流转）。 */
export class UpdateGoalDto {
  @ApiPropertyOptional({ maxLength: GOAL_TITLE_MAX, description: "目标标题" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(GOAL_TITLE_MAX)
  title?: string;

  @ApiPropertyOptional({
    maxLength: GOAL_OBJECTIVE_MAX,
    description: "目标说明 / 验收标准",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(GOAL_OBJECTIVE_MAX)
  objective?: string;

  @ApiPropertyOptional({ enum: GOAL_PRIORITIES, description: "优先级" })
  @IsOptional()
  @IsIn(GOAL_PRIORITIES as readonly string[])
  priority?: GoalPriority;

  @ApiPropertyOptional({
    format: "date-time",
    description:
      "截止时间（ISO 8601；传 null 清空由专门端点处理，本端点不接受 null）",
  })
  @IsOptional()
  @IsISO8601()
  dueAt?: string;

  @ApiPropertyOptional({
    maxLength: GOAL_NOTE_MAX,
    description: "最近进展小结",
  })
  @IsOptional()
  @IsString()
  @MaxLength(GOAL_NOTE_MAX)
  latestSummary?: string;

  @ApiPropertyOptional({
    minimum: 1,
    description: "期望版本号（乐观锁 CAS；不传则不校验版本）",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

/** POST /employee-goals/:id/transition：状态流转（CAS）。 */
export class TransitionGoalDto {
  @ApiProperty({
    enum: GOAL_TRANSITION_ACTIONS,
    description:
      "流转动作：pause / resume / markWaitingUser / complete / cancel",
  })
  @IsIn(GOAL_TRANSITION_ACTIONS as readonly string[])
  action: GoalTransitionAction;

  @ApiPropertyOptional({
    minimum: 1,
    description: "期望版本号（乐观锁 CAS；不传则不校验版本）",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

/** GET /employee-goals：列表查询（SQL 分页 + 状态 / 员工过滤）。 */
export class ListGoalsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: "uuid", description: "按员工 ID 过滤" })
  @IsOptional()
  @IsUUID()
  employeeId?: string;

  @ApiPropertyOptional({ enum: GOAL_STATUSES, description: "按目标状态过滤" })
  @IsOptional()
  @IsIn(GOAL_STATUSES as readonly string[])
  status?: GoalStatus;
}

/** POST /employee-goals/:id/milestones：新增里程碑。 */
export class AddMilestoneDto {
  @ApiProperty({ maxLength: GOAL_TITLE_MAX, description: "里程碑标题" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(GOAL_TITLE_MAX)
  title: string;

  @ApiPropertyOptional({
    format: "date-time",
    description: "截止时间（ISO 8601）",
  })
  @IsOptional()
  @IsISO8601()
  dueAt?: string;

  @ApiPropertyOptional({ maxLength: GOAL_NOTE_MAX, description: "备注" })
  @IsOptional()
  @IsString()
  @MaxLength(GOAL_NOTE_MAX)
  note?: string;

  @ApiPropertyOptional({
    minimum: 0,
    description: "排序序号（缺省追加到末尾）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  position?: number;
}

/** PATCH /employee-goals/milestones/:milestoneId：更新里程碑。 */
export class UpdateMilestoneDto {
  @ApiPropertyOptional({ maxLength: GOAL_TITLE_MAX, description: "里程碑标题" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(GOAL_TITLE_MAX)
  title?: string;

  @ApiPropertyOptional({ enum: MILESTONE_STATUSES, description: "里程碑状态" })
  @IsOptional()
  @IsIn(MILESTONE_STATUSES as readonly string[])
  status?: MilestoneStatus;

  @ApiPropertyOptional({ maxLength: GOAL_NOTE_MAX, description: "备注" })
  @IsOptional()
  @IsString()
  @MaxLength(GOAL_NOTE_MAX)
  note?: string;

  @ApiPropertyOptional({
    format: "date-time",
    description: "截止时间（ISO 8601）",
  })
  @IsOptional()
  @IsISO8601()
  dueAt?: string;

  @ApiPropertyOptional({ minimum: 0, description: "排序序号" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  position?: number;
}

/** POST /employee-goals/milestones/:milestoneId/toggle：勾选 / 取消勾选。 */
export class ToggleMilestoneDto {
  @ApiProperty({ description: "true = 勾选完成；false = 回到待办" })
  @IsBoolean()
  done: boolean;
}

// ── 响应 DTO ──────────────────────────────────────────────────────────────

/** 里程碑视图。 */
export class MilestoneViewDto {
  @ApiProperty({ format: "uuid", description: "里程碑 ID" })
  id: string;

  @ApiProperty({ format: "uuid", description: "所属目标 ID" })
  goalId: string;

  @ApiProperty({ description: "里程碑标题" })
  title: string;

  @ApiProperty({ enum: MILESTONE_STATUSES, description: "里程碑状态" })
  status: MilestoneStatus;

  @ApiProperty({ description: "排序序号" })
  position: number;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "截止时间",
  })
  dueAt: Date | null;

  @ApiPropertyOptional({ type: String, nullable: true, description: "备注" })
  note: string | null;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "完成时间",
  })
  completedAt: Date | null;
}

/** 目标视图（列表行，不含里程碑明细）。 */
export class GoalViewDto {
  @ApiProperty({ format: "uuid", description: "目标 ID" })
  id: string;

  @ApiProperty({ format: "uuid", description: "所属员工 ID" })
  employeeId: string;

  @ApiProperty({ description: "目标标题" })
  title: string;

  @ApiProperty({ description: "目标说明 / 验收标准" })
  objective: string;

  @ApiProperty({ enum: GOAL_STATUSES, description: "目标状态" })
  status: GoalStatus;

  @ApiProperty({ enum: GOAL_PRIORITIES, description: "优先级" })
  priority: GoalPriority;

  @ApiProperty({ minimum: 0, maximum: 100, description: "完成进度（0..100）" })
  progress: number;

  @ApiProperty({ minimum: 0, description: "乐观锁版本号（并发编辑校验用）" })
  version: number;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "截止时间",
  })
  dueAt: Date | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "最近进展小结",
  })
  latestSummary: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "创建者用户名",
  })
  creatorName: string | null;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "收口时间",
  })
  completedAt: Date | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** 目标详情（含里程碑 + 收口建议提示）。 */
export class GoalDetailDto extends GoalViewDto {
  @ApiProperty({
    type: [MilestoneViewDto],
    description: "里程碑列表（按 position 升序）",
  })
  milestones: MilestoneViewDto[];

  @ApiProperty({
    description:
      "建议显式收口：里程碑已全部 done/skipped 且目标仍在非终态时为 true",
  })
  suggestComplete: boolean;
}

/** 目标分页信封。 */
export class GoalPageDto {
  @ApiProperty({ type: [GoalViewDto] })
  data: GoalViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 当前用户可访问的员工（选择器用）。 */
export class GoalAccessibleEmployeeDto {
  @ApiProperty({ format: "uuid", description: "员工 ID" })
  id: string;

  @ApiProperty({ description: "员工名称" })
  name: string;
}

/** 可访问员工列表。 */
export class GoalAccessibleEmployeeListDto {
  @ApiProperty({ type: [GoalAccessibleEmployeeDto] })
  data: GoalAccessibleEmployeeDto[];
}
