import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";
import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";

export type ScheduleHotspotSeverity = "high" | "medium";

/**
 * 定时任务热力图与错峰建议查询参数。
 * - `hours`：推演未来窗口小时数（1..48，默认 24）；
 * - `executorId`：可选执行器 UUID，限定仅分析绑定至该执行器的启用 Cron 任务。
 */
export class ScheduleHeatmapQueryDto {
  @ApiPropertyOptional({
    description: "预测推演窗口时长（小时，范围 1..48，默认 24）",
    default: 24,
    minimum: 1,
    maximum: 48,
    example: 24,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(48)
  hours?: number;

  @ApiPropertyOptional({
    format: "uuid",
    description: "可选执行器 ID（仅分析固定绑定到该执行器的定时任务）",
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === "string" && value.trim() === "" ? undefined : value,
  )
  @IsUuidShape()
  executorId?: string;
}

/** 单个小时桶内的代表性任务样本。 */
export class HeatmapTaskSampleDto {
  @ApiProperty({ format: "uuid", description: "任务 ID" })
  taskId: string;

  @ApiProperty({ description: "任务名称" })
  taskName: string;

  @ApiProperty({ example: "0 0 * * *", description: "任务当前 Cron 表达式" })
  cron: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    type: String,
    description: "固定绑定的执行器 ID（未绑定则为 null）",
  })
  executorId?: string | null;
}

/** 24 小时聚合热力图单小时桶（00:00..23:00）。 */
export class HeatmapHourlyBucketDto {
  @ApiProperty({ minimum: 0, maximum: 23, description: "小时序号（0..23）" })
  hour: number;

  @ApiProperty({ example: "00:00", description: "小时展示标签（HH:00）" })
  label: string;

  @ApiProperty({
    minimum: 0,
    description: "该小时在推演窗口内的累计计划触发次数",
  })
  runCount: number;

  @ApiProperty({
    minimum: 0,
    description: "该小时内任意单分钟的最高并发任务数",
  })
  peakMinuteCount: number;

  @ApiProperty({
    type: [HeatmapTaskSampleDto],
    description: "该小时内触发的代表性任务样本（已去重截顶）",
  })
  taskSample: HeatmapTaskSampleDto[];
}

/** 24 小时 × 4 刻钟（96 槽位）精细热力图单刻钟槽位。 */
export class HeatmapQuarterBucketDto {
  @ApiProperty({
    minimum: 0,
    maximum: 95,
    description: "刻钟槽位索引（0..95）",
  })
  slotIndex: number;

  @ApiProperty({ minimum: 0, maximum: 23, description: "所属小时（0..23）" })
  hour: number;

  @ApiProperty({
    minimum: 0,
    maximum: 3,
    description: "小时内第几刻钟（0=:00, 1=:15, 2=:30, 3=:45）",
  })
  quarter: number;

  @ApiProperty({ example: "00:15", description: "刻钟起始标签（HH:mm）" })
  label: string;

  @ApiProperty({
    minimum: 0,
    description: "该 15 分钟槽位在推演窗口内的累计计划触发次数",
  })
  runCount: number;

  @ApiProperty({
    minimum: 0,
    description: "该 15 分钟槽位内任意单分钟的最高并发任务数",
  })
  peakMinuteCount: number;
}

/** 热点中受影响任务及其可执行错峰建议。 */
export class HotspotAffectedTaskDto {
  @ApiProperty({ format: "uuid", description: "任务 ID" })
  taskId: string;

  @ApiProperty({ description: "任务名称" })
  taskName: string;

  @ApiProperty({ example: "0 0 * * *", description: "当前 5 字段 Cron 表达式" })
  currentCron: string;

  @ApiProperty({
    example: "3 0 * * *",
    description: "建议错峰后的可执行 5 字段 Cron 表达式（严格保持原调度频率）",
  })
  suggestedCron: string;

  @ApiProperty({ description: "中文错峰原因与收益说明" })
  reasonZh: string;

  @ApiProperty({ description: "英文错峰原因与收益说明" })
  reasonEn: string;
}

/** 单一峰值碰撞热点（同互斥组 / 同执行器 / 全局峰值踩踏）。 */
export class ScheduleHotspotDto {
  @ApiProperty({
    enum: ["high", "medium"],
    description:
      "热点严重等级（high=高风险容量/互斥碰撞，medium=中风险峰值拥挤）",
  })
  severity: ScheduleHotspotSeverity;

  @ApiProperty({ example: "00:00", description: "碰撞发生的分钟标签（HH:mm）" })
  minuteLabel: string;

  @ApiProperty({
    minimum: 2,
    description: "该碰撞维度在该分钟同时触发的任务数量",
  })
  concurrentCount: number;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    type: String,
    description: "涉及的固定执行器 ID（非执行器维度热点时为 null）",
  })
  executorId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "涉及的执行器展示名称（便于前端直接展示）",
  })
  executorName?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    type: String,
    description: "涉及的应用互斥组 ID（非互斥组维度热点时为 null）",
  })
  mutexGroupId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "涉及的互斥组名称（便于前端直接展示）",
  })
  mutexGroupName?: string | null;

  @ApiProperty({
    type: [HotspotAffectedTaskDto],
    description: "该热点涉及的错峰建议任务清单",
  })
  affectedTasks: HotspotAffectedTaskDto[];
}

/** `GET /api/tasks/schedule-advisor/heatmap` 响应契约。 */
export class ScheduleHeatmapResponseDto {
  @ApiProperty({
    format: "date-time",
    description: "热力图与建议报告生成时间（ISO 8601）",
  })
  generatedAt: string;

  @ApiProperty({
    minimum: 1,
    maximum: 48,
    default: 24,
    description: "实际推演的时间窗口长度（小时）",
  })
  windowHours: number;

  @ApiProperty({
    minimum: 0,
    description: "纳入扫描的启用态 Cron 任务总数（含不可解析任务）",
  })
  totalScheduledTasks: number;

  @ApiProperty({
    minimum: 0,
    description: "推演窗口内所有可解析任务的预计总触发次数",
  })
  totalProjectedRuns: number;

  @ApiProperty({
    minimum: 0,
    description: "推演窗口内单分钟最高并发任务数",
  })
  peakConcurrency: number;

  @ApiProperty({
    example: "00:00",
    description:
      "全局单分钟最高并发出现的时刻标签（HH:mm）；无计划触发时为空串",
  })
  peakSlotLabel: string;

  @ApiProperty({
    type: [HeatmapHourlyBucketDto],
    description: "24 小时聚合热力图桶（00:00..23:00，恒 24 项）",
  })
  hourlyBuckets: HeatmapHourlyBucketDto[];

  @ApiProperty({
    type: [HeatmapQuarterBucketDto],
    description: "24 小时 × 4 刻钟精细热力图桶（00:00..23:45，恒 96 项）",
  })
  quarterBuckets: HeatmapQuarterBucketDto[];

  @ApiProperty({
    type: [ScheduleHotspotDto],
    description: "按风险等级与并发度降序排列的碰撞热点及错峰建议",
  })
  hotspots: ScheduleHotspotDto[];

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description: "采纳全部错峰建议后的预计全局峰值削峰百分比（0..100）",
  })
  estimatedPeakReductionPct: number;

  @ApiProperty({
    minimum: 0,
    description: "Cron 表达式无法解析而被跳过的启用任务数量",
  })
  unparseableTasksCount: number;
}
