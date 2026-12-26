import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { IsCron5Field } from "../../task/dto/cron-expression.constraint";
import { IsIanaTimezone } from "../../task/dto/timezone.constraint";
import {
  MaintenanceWindowMode,
  MaintenanceWindowScheduleType,
} from "../entities/maintenance-window.entity";

export const MAX_WINDOW_DURATION_MINUTES = 30 * 24 * 60; // 43,200 min (30 days)
export const MAX_WINDOW_TASK_TAGS = 50;
export const MAX_CALENDAR_RANGE_DAYS = 31;

function parseOptionalBoolean(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return value;
}

function parseOptionalTagList(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (Array.isArray(value)) {
    return value
      .flatMap((item) => (typeof item === "string" ? item.split(",") : [item]))
      .map((item) => (typeof item === "string" ? item.trim() : item))
      .filter((item) => item !== "");
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  return value;
}

export class CreateMaintenanceWindowDto {
  @ApiProperty({
    description: "维护窗口名称（如：季度财务关账冻结、周末数据库变更窗口）",
    example: "Q4 Financial Close Freeze",
    maxLength: 200,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "窗口说明与值班联系人备注",
    maxLength: 2000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    enum: MaintenanceWindowMode,
    default: MaintenanceWindowMode.FREEZE_BLOCK,
    description:
      "策略模式：freeze_block（阻断计划运行）| require_approval（标记需审批覆盖）| advisory（仅告警提示）",
  })
  @IsOptional()
  @IsEnum(MaintenanceWindowMode)
  mode?: MaintenanceWindowMode;

  @ApiPropertyOptional({
    enum: MaintenanceWindowScheduleType,
    description:
      "排程形态：one_time（一次性 startsAt/endsAt）| recurring（周期性 cronExpr+durationMinutes）；未传时根据字段自动推断",
  })
  @IsOptional()
  @IsEnum(MaintenanceWindowScheduleType)
  scheduleType?: MaintenanceWindowScheduleType;

  @ApiPropertyOptional({
    default: true,
    description: "是否启用该维护窗口",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    default: "UTC",
    description:
      "IANA 时区名（用于周期性 Cron 壁钟评估与展示，如 Asia/Shanghai）",
    example: "Asia/Shanghai",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @IsIanaTimezone()
  timezone?: string;

  @ApiPropertyOptional({
    nullable: true,
    format: "date-time",
    description: "一次性窗口开始时间（ISO 8601）；scheduleType=one_time 时必填",
    example: "2026-12-31T16:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601()
  startsAt?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    format: "date-time",
    description:
      "一次性窗口结束时间（ISO 8601，须晚于 startsAt）；scheduleType=one_time 时必填",
    example: "2027-01-01T16:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "周期性窗口开启 5 字段 Cron（分 时 日 月 周）；scheduleType=recurring 时必填",
    example: "0 22 * * 5",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @IsCron5Field()
  cronExpr?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 1,
    maximum: MAX_WINDOW_DURATION_MINUTES,
    description:
      "周期性窗口单次持续分钟数（1..43200）；scheduleType=recurring 时必填",
    example: 180,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_WINDOW_DURATION_MINUTES)
  durationMinutes?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    format: "uuid",
    description: "归属项目 UUID；null 或省略表示全局作用域",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    type: [String],
    default: [],
    description:
      "匹配任务标签列表（OR 语义：任务包含任一标签即命中；空数组表示匹配作用域内全部任务）",
    example: ["billing", "prod"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_WINDOW_TASK_TAGS)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  taskTags?: string[];

  @ApiPropertyOptional({
    default: false,
    description: "是否允许运维/审批流执行紧急覆盖放行",
  })
  @IsOptional()
  @IsBoolean()
  allowEmergencyOverride?: boolean;
}

export class UpdateMaintenanceWindowDto {
  @ApiPropertyOptional({ maxLength: 200, description: "维护窗口名称" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 2000,
    description: "窗口说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    enum: MaintenanceWindowMode,
    description: "策略模式",
  })
  @IsOptional()
  @IsEnum(MaintenanceWindowMode)
  mode?: MaintenanceWindowMode;

  @ApiPropertyOptional({
    enum: MaintenanceWindowScheduleType,
    description: "排程形态（one_time | recurring）",
  })
  @IsOptional()
  @IsEnum(MaintenanceWindowScheduleType)
  scheduleType?: MaintenanceWindowScheduleType;

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    maxLength: 64,
    description: "IANA 时区名",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @IsIanaTimezone()
  timezone?: string;

  @ApiPropertyOptional({
    nullable: true,
    format: "date-time",
    description: "一次性窗口开始时间（ISO 8601）",
  })
  @IsOptional()
  @IsISO8601()
  startsAt?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    format: "date-time",
    description: "一次性窗口结束时间（ISO 8601）",
  })
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 100,
    description: "周期性窗口 5 字段 Cron",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @IsCron5Field()
  cronExpr?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 1,
    maximum: MAX_WINDOW_DURATION_MINUTES,
    description: "周期性窗口持续分钟数（1..43200）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_WINDOW_DURATION_MINUTES)
  durationMinutes?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    format: "uuid",
    description: "归属项目 UUID；显式传 null 切换为全局窗口",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description: "匹配任务标签列表（空数组表示不限标签）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_WINDOW_TASK_TAGS)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  taskTags?: string[];

  @ApiPropertyOptional({ description: "是否允许紧急覆盖放行" })
  @IsOptional()
  @IsBoolean()
  allowEmergencyOverride?: boolean;
}

export class ListMaintenanceWindowsQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description:
      "按项目 UUID 过滤（默认同时包含全局窗口，可通过 includeGlobal=false 排除）",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    default: true,
    description: "指定 projectId 时是否同时包含全局维护窗口（默认 true）",
  })
  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  includeGlobal?: boolean;

  @ApiPropertyOptional({
    enum: MaintenanceWindowMode,
    description: "按策略模式过滤",
  })
  @IsOptional()
  @IsEnum(MaintenanceWindowMode)
  mode?: MaintenanceWindowMode;

  @ApiPropertyOptional({
    enum: MaintenanceWindowScheduleType,
    description: "按排程形态过滤",
  })
  @IsOptional()
  @IsEnum(MaintenanceWindowScheduleType)
  scheduleType?: MaintenanceWindowScheduleType;

  @ApiPropertyOptional({ description: "按启用状态过滤（true / false）" })
  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    maxLength: 100,
    description: "按名称或描述关键字模糊搜索",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    default: 1,
    minimum: 1,
    description: "页码（从 1 起）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    default: 50,
    minimum: 1,
    maximum: 200,
    description: "每页条数（1..200）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;
}

export class EvaluateActiveWindowQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "待评估任务/编排归属项目 UUID；省略时仅评估全局窗口",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      "待评估任务标签（支持逗号分隔如 tags=billing,prod 或重复参数）",
    example: "billing,prod",
  })
  @IsOptional()
  @Transform(({ value }) => parseOptionalTagList(value))
  @IsArray()
  @ArrayMaxSize(MAX_WINDOW_TASK_TAGS)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    format: "date-time",
    description: "评估时刻（ISO 8601）；默认当前时间",
  })
  @IsOptional()
  @IsISO8601()
  at?: string;
}

export class MaintenanceCalendarQueryDto {
  @ApiPropertyOptional({
    format: "date-time",
    description: "日历起始时刻（ISO 8601）；默认当前时刻",
  })
  @IsOptional()
  @IsISO8601()
  start?: string;

  @ApiPropertyOptional({
    format: "date-time",
    description:
      "日历结束时刻（ISO 8601，与 start 间隔不超过 31 天）；默认 start + 7 天",
  })
  @IsOptional()
  @IsISO8601()
  end?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "可选项目作用域过滤（自动包含适用该项目的全局窗口）",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      "是否在窗口时间轴中包含已停用窗口（默认 false，不参与碰撞统计）",
  })
  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  includeDisabled?: boolean;
}

export class CandidateMaintenanceWindowDto {
  @ApiPropertyOptional({ maxLength: 200, description: "草稿窗口名称" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({
    enum: MaintenanceWindowMode,
    default: MaintenanceWindowMode.FREEZE_BLOCK,
    description: "策略模式",
  })
  @IsOptional()
  @IsEnum(MaintenanceWindowMode)
  mode?: MaintenanceWindowMode;

  @ApiPropertyOptional({
    enum: MaintenanceWindowScheduleType,
    description: "排程形态（one_time | recurring）；未传时自动推断",
  })
  @IsOptional()
  @IsEnum(MaintenanceWindowScheduleType)
  scheduleType?: MaintenanceWindowScheduleType;

  @ApiPropertyOptional({
    default: "UTC",
    description: "IANA 时区名",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @IsIanaTimezone()
  timezone?: string;

  @ApiPropertyOptional({
    nullable: true,
    format: "date-time",
    description: "一次性窗口开始时间",
  })
  @IsOptional()
  @IsISO8601()
  startsAt?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    format: "date-time",
    description: "一次性窗口结束时间",
  })
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "周期性窗口 5 字段 Cron",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @IsCron5Field()
  cronExpr?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 1,
    maximum: MAX_WINDOW_DURATION_MINUTES,
    description: "周期性窗口持续分钟数",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_WINDOW_DURATION_MINUTES)
  durationMinutes?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    format: "uuid",
    description: "归属项目 UUID；null 或省略表示全局",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    type: [String],
    default: [],
    description: "匹配任务标签列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_WINDOW_TASK_TAGS)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  taskTags?: string[];

  @ApiPropertyOptional({
    default: false,
    description: "是否允许紧急覆盖放行",
  })
  @IsOptional()
  @IsBoolean()
  allowEmergencyOverride?: boolean;
}

export class ConflictPreviewRequestDto {
  @ApiPropertyOptional({
    format: "date-time",
    description: "冲突推演起始时间（ISO 8601）；默认当前时间",
  })
  @IsOptional()
  @IsISO8601()
  start?: string;

  @ApiPropertyOptional({
    format: "date-time",
    description: "冲突推演结束时间（ISO 8601，最长 31 天）；默认 start + 7 天",
  })
  @IsOptional()
  @IsISO8601()
  end?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "可选项目 UUID 过滤",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "可选限定推演的既有窗口 UUID 列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUuidShape({ each: true })
  windowIds?: string[];

  @ApiPropertyOptional({
    type: CandidateMaintenanceWindowDto,
    description:
      "可选待创建/待修改的草稿窗口；传入后将把草稿窗口纳入（或单独）推演，不落库",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CandidateMaintenanceWindowDto)
  candidateWindow?: CandidateMaintenanceWindowDto;

  @ApiPropertyOptional({
    default: false,
    description:
      "传入 candidateWindow 时，是否同时叠加当前已启用的既有窗口一并推演（默认 false，仅预览草稿自身影响）",
  })
  @IsOptional()
  @IsBoolean()
  includeExistingWindows?: boolean;
}

export class WindowImpactRequestDto {
  @ApiPropertyOptional({
    default: 30,
    minimum: 1,
    maximum: MAX_CALENDAR_RANGE_DAYS,
    description:
      "明细列表的推演天数（1..31，默认 30）；响应同时恒定返回 next7Days 与 next30Days 两档汇总",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_CALENDAR_RANGE_DAYS)
  days?: number;

  @ApiPropertyOptional({
    format: "date-time",
    description: "推演起点时刻（ISO 8601）；默认当前时间",
  })
  @IsOptional()
  @IsISO8601()
  from?: string;
}
