import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  MaintenanceWindowMode,
  MaintenanceWindowScheduleType,
} from "../entities/maintenance-window.entity";

export class MaintenanceWindowResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ description: "维护窗口名称" })
  name: string;

  @ApiPropertyOptional({ nullable: true, description: "窗口说明" })
  description: string | null;

  @ApiProperty({ enum: MaintenanceWindowMode, description: "策略模式" })
  mode: MaintenanceWindowMode;

  @ApiProperty({
    enum: MaintenanceWindowScheduleType,
    description: "排程形态（one_time | recurring）",
  })
  scheduleType: MaintenanceWindowScheduleType;

  @ApiProperty({ description: "是否启用" })
  enabled: boolean;

  @ApiProperty({ description: "IANA 时区名", example: "Asia/Shanghai" })
  timezone: string;

  @ApiPropertyOptional({
    nullable: true,
    format: "date-time",
    description: "一次性窗口开始时间（ISO 8601）",
  })
  startsAt: string | null;

  @ApiPropertyOptional({
    nullable: true,
    format: "date-time",
    description: "一次性窗口结束时间（ISO 8601）",
  })
  endsAt: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "周期性窗口 5 字段 Cron 表达式",
  })
  cronExpr: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "周期性窗口单次持续分钟数",
  })
  durationMinutes: number | null;

  @ApiPropertyOptional({
    nullable: true,
    format: "uuid",
    description: "归属项目 UUID；null 表示全局作用域",
  })
  projectId: string | null;

  @ApiProperty({
    type: [String],
    description: "匹配的任务标签集合（空数组表示不限标签）",
  })
  taskTags: string[];

  @ApiProperty({ description: "是否允许紧急覆盖放行" })
  allowEmergencyOverride: boolean;

  @ApiPropertyOptional({ nullable: true, description: "创建人用户 ID" })
  createdBy: number | null;

  @ApiPropertyOptional({ nullable: true, description: "最后更新人用户 ID" })
  updatedBy: number | null;

  @ApiProperty({ format: "date-time", description: "创建时间（ISO 8601）" })
  createdAt: string;

  @ApiProperty({ format: "date-time", description: "更新时间（ISO 8601）" })
  updatedAt: string;
}

export class MaintenanceWindowListResponseDto {
  @ApiProperty({ type: [MaintenanceWindowResponseDto] })
  items: MaintenanceWindowResponseDto[];

  @ApiProperty({ description: "符合条件的总条数" })
  total: number;

  @ApiProperty({ description: "当前页码" })
  page: number;

  @ApiProperty({ description: "每页条数" })
  pageSize: number;
}

export class DeleteMaintenanceWindowResponseDto {
  @ApiProperty({ example: true })
  deleted: boolean;

  @ApiProperty({ format: "uuid" })
  id: string;
}

export class ActiveMatchedWindowDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: MaintenanceWindowMode })
  mode: MaintenanceWindowMode;

  @ApiProperty({ enum: MaintenanceWindowScheduleType })
  scheduleType: MaintenanceWindowScheduleType;

  @ApiProperty()
  timezone: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  projectId: string | null;

  @ApiProperty({ type: [String] })
  taskTags: string[];

  @ApiProperty()
  allowEmergencyOverride: boolean;

  @ApiProperty({
    format: "date-time",
    description: "当前命中实例的实际开启时刻（ISO 8601）",
  })
  activeStartsAt: string;

  @ApiProperty({
    format: "date-time",
    description: "当前命中实例的实际结束时刻（ISO 8601）",
  })
  activeEndsAt: string;
}

export class ActiveWindowEvaluationDto {
  @ApiProperty({ format: "date-time", description: "评估时间点（ISO 8601）" })
  evaluatedAt: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  projectId: string | null;

  @ApiProperty({ type: [String], description: "参与评估的标签集合" })
  tags: string[];

  @ApiProperty({ description: "是否正处于至少一个生效的维护窗口内" })
  active: boolean;

  @ApiPropertyOptional({
    nullable: true,
    enum: MaintenanceWindowMode,
    description:
      "最终生效的最严格策略（freeze_block > require_approval > advisory）；未命中时为 null",
  })
  effectiveMode: MaintenanceWindowMode | null;

  @ApiProperty({
    description: "是否应阻断计划运行（effectiveMode === freeze_block）",
  })
  blocked: boolean;

  @ApiProperty({
    description: "是否需要审批覆盖（effectiveMode === require_approval）",
  })
  requiresApproval: boolean;

  @ApiProperty({
    description:
      "当前策略是否允许紧急覆盖（未命中窗口时为 true；命中时仅当最严格策略层的所有命中窗口均允许覆盖才为 true）",
  })
  allowEmergencyOverride: boolean;

  @ApiPropertyOptional({
    nullable: true,
    format: "date-time",
    description: "当前全部命中窗口预计解除的最晚结束时刻（ISO 8601）",
  })
  nextClearAt: string | null;

  @ApiProperty({
    type: [ActiveMatchedWindowDto],
    description: "当前命中的所有维护窗口实例（按策略严格度降序排列）",
  })
  matchedWindows: ActiveMatchedWindowDto[];
}

export class CalendarWindowOccurrenceDto {
  @ApiProperty({ description: "窗口 ID（草稿预览时为 draft）" })
  windowId: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: MaintenanceWindowMode })
  mode: MaintenanceWindowMode;

  @ApiProperty({ enum: MaintenanceWindowScheduleType })
  scheduleType: MaintenanceWindowScheduleType;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  timezone: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  projectId: string | null;

  @ApiProperty({ type: [String] })
  taskTags: string[];

  @ApiProperty()
  allowEmergencyOverride: boolean;

  @ApiProperty({
    format: "date-time",
    description: "本段窗口实例的起始时刻（ISO 8601，按查询区间裁剪）",
  })
  startsAt: string;

  @ApiProperty({
    format: "date-time",
    description: "本段窗口实例的结束时刻（ISO 8601，按查询区间裁剪）",
  })
  endsAt: string;

  @ApiProperty({
    format: "date-time",
    description: "本段窗口实例的原始完整起始时刻（ISO 8601）",
  })
  occurrenceStartsAt: string;

  @ApiProperty({
    format: "date-time",
    description: "本段窗口实例的原始完整结束时刻（ISO 8601）",
  })
  occurrenceEndsAt: string;

  @ApiProperty({ description: "与本段窗口实例碰撞的定时任务数" })
  collidingTaskCount: number;

  @ApiProperty({ description: "落入本段窗口实例的计划执行总次数" })
  collidingExecutionCount: number;
}

export class CollidingTaskSummaryDto {
  @ApiProperty({ format: "uuid" })
  taskId: string;

  @ApiProperty()
  taskName: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  projectId: string | null;

  @ApiProperty({ description: "任务触发类型（cron | fixed_rate）" })
  triggerType: string;

  @ApiPropertyOptional({ nullable: true })
  cronExpression: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "固定周期秒数（fixed_rate 任务）",
  })
  fixedRate: number | null;

  @ApiPropertyOptional({ nullable: true })
  timezone: string | null;

  @ApiProperty({
    type: [String],
    description: "任务标签（来自 executorTags / 亲和标签）",
  })
  tags: string[];

  @ApiProperty({ description: "该任务在整个查询时间段内的预计总执行次数" })
  totalScheduledRunsInRange: number;

  @ApiProperty({ description: "与维护窗口发生碰撞的去重执行次数" })
  collidingRunsCount: number;

  @ApiProperty({ description: "落入 freeze_block 策略的执行次数" })
  blockedRunsCount: number;

  @ApiProperty({ description: "落入 require_approval 策略的执行次数" })
  approvalRequiredRunsCount: number;

  @ApiProperty({ description: "落入 advisory 策略的执行次数" })
  advisoryRunsCount: number;

  @ApiProperty({
    type: [String],
    description: "与该任务发生碰撞的维护窗口 ID 列表",
  })
  matchedWindowIds: string[];

  @ApiProperty({
    type: [String],
    description: "代表性碰撞触发时刻样本（最多 10 条，ISO 8601）",
  })
  sampleCollisionTimes: string[];
}

export class CalendarDayBucketDto {
  @ApiProperty({ description: "UTC 日期（YYYY-MM-DD）", example: "2026-12-31" })
  date: string;

  @ApiProperty({ description: "当日存在交集的启用维护窗口实例数" })
  activeWindowCount: number;

  @ApiProperty({ description: "当日受影响的定时任务数" })
  collidingTaskCount: number;

  @ApiProperty({ description: "当日落入维护窗口的计划执行次数" })
  collidingExecutionCount: number;

  @ApiProperty({
    enum: MaintenanceWindowMode,
    isArray: true,
    description: "当日生效的策略模式集合（按严格度降序）",
  })
  modes: MaintenanceWindowMode[];
}

export class MaintenanceCalendarSummaryDto {
  @ApiProperty({ description: "时间范围内涉及的维护窗口定义数" })
  totalWindows: number;

  @ApiProperty({ description: "时间范围内展开的窗口实例段总数" })
  totalOccurrences: number;

  @ApiProperty({ description: "参与碰撞扫描的启用态定时任务数" })
  totalScheduledTasksScanned: number;

  @ApiProperty({ description: "至少发生一次碰撞的任务数" })
  collidingTaskCount: number;

  @ApiProperty({ description: "去重后的总碰撞执行次数" })
  totalCollidingExecutions: number;

  @ApiProperty({ description: "被 freeze_block 阻断的执行次数" })
  blockedExecutions: number;

  @ApiProperty({ description: "被 require_approval 标记需审批的执行次数" })
  approvalRequiredExecutions: number;

  @ApiProperty({ description: "仅 advisory 告警提示的执行次数" })
  advisoryExecutions: number;

  @ApiProperty({ description: "定时任务扫描是否触发单请求上限截断" })
  truncatedTasks: boolean;
}

export class MaintenanceCalendarResponseDto {
  @ApiProperty({ format: "date-time" })
  rangeStart: string;

  @ApiProperty({ format: "date-time" })
  rangeEnd: string;

  @ApiProperty({ description: "查询跨度天数（向上保留两位小数）" })
  rangeDays: number;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  projectId: string | null;

  @ApiProperty({ type: MaintenanceCalendarSummaryDto })
  summary: MaintenanceCalendarSummaryDto;

  @ApiProperty({ type: [CalendarWindowOccurrenceDto] })
  windows: CalendarWindowOccurrenceDto[];

  @ApiProperty({ type: [CollidingTaskSummaryDto] })
  collidingTasks: CollidingTaskSummaryDto[];

  @ApiProperty({ type: [CalendarDayBucketDto] })
  dailyBuckets: CalendarDayBucketDto[];
}

export class ConflictPreviewResponseDto extends MaintenanceCalendarResponseDto {
  @ApiProperty({
    enum: ["existing", "candidate", "combined"],
    description:
      "推演窗口来源：existing（既有窗口）| candidate（草稿窗口）| combined（草稿+既有）",
  })
  previewSource: "existing" | "candidate" | "combined";
}

export class ImpactHorizonSummaryDto {
  @ApiProperty({ description: "未来预测天数（7 或 30）" })
  days: number;

  @ApiProperty({ format: "date-time" })
  rangeStart: string;

  @ApiProperty({ format: "date-time" })
  rangeEnd: string;

  @ApiProperty({ description: "该周期内本窗口展开的实例次数" })
  windowOccurrences: number;

  @ApiProperty({ description: "受影响的启用态定时任务数" })
  affectedTaskCount: number;

  @ApiProperty({ description: "受影响的计划执行总次数" })
  affectedExecutionCount: number;

  @ApiProperty({ description: "被 freeze_block 阻断的执行次数" })
  blockedExecutionCount: number;

  @ApiProperty({ description: "被 require_approval 标记的执行次数" })
  approvalRequiredExecutionCount: number;

  @ApiProperty({ description: "仅 advisory 提示的执行次数" })
  advisoryExecutionCount: number;
}

export class WindowImpactResponseDto {
  @ApiProperty({ type: MaintenanceWindowResponseDto })
  window: MaintenanceWindowResponseDto;

  @ApiProperty({
    format: "date-time",
    description: "影响预估计算起点（ISO 8601）",
  })
  evaluatedAt: string;

  @ApiProperty({ description: "明细列表覆盖天数（1..31）" })
  horizonDays: number;

  @ApiProperty({ type: ImpactHorizonSummaryDto })
  next7Days: ImpactHorizonSummaryDto;

  @ApiProperty({ type: ImpactHorizonSummaryDto })
  next30Days: ImpactHorizonSummaryDto;

  @ApiProperty({
    type: [CollidingTaskSummaryDto],
    description:
      "在 horizonDays 范围内受本窗口影响的任务明细（按碰撞次数降序）",
  })
  affectedTasks: CollidingTaskSummaryDto[];

  @ApiProperty({
    type: [CalendarWindowOccurrenceDto],
    description: "在 horizonDays 范围内本窗口展开的实例列表",
  })
  upcomingOccurrences: CalendarWindowOccurrenceDto[];

  @ApiProperty({ description: "扫描的启用态定时任务数" })
  totalScheduledTasksScanned: number;

  @ApiProperty({ description: "任务扫描是否触发单请求上限截断" })
  truncatedTasks: boolean;
}
