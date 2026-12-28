import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsISO8601,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import {
  CronGovernanceJobSource,
  MAX_STAGGER_WINDOW_MS,
  PeakClusterCategory,
} from "../cron-stagger.util";

export class ActiveHoursWindowDto {
  @ApiProperty({
    description: "活跃窗口开始时间（24 小时制 HH:MM，00:00..23:59）",
    example: "09:00",
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/, {
    message: 'start must be in "HH:MM" format (00:00..23:59)',
  })
  start: string;

  @ApiProperty({
    description:
      '活跃窗口结束时间（24 小时制 HH:MM，00:00..24:00；允许 "24:00"；当 start > end 时表示跨午夜窗口，如 22:00 → 06:00）',
    example: "18:00",
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^(?:([01]\d|2[0-3]):([0-5]\d)|24:00)$/, {
    message: 'end must be in "HH:MM" format (00:00..24:00)',
  })
  end: string;

  @ApiProperty({
    description: "IANA 时区标识（支持夏令时转换）",
    example: "Asia/Shanghai",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  timezone: string;
}

export class SimulateCronGovernanceDto {
  @ApiProperty({
    description: "任务或自动化规则唯一标识（用于计算确定性 SHA-256 错峰偏移）",
    example: "job-hourly-billing-sync",
    maxLength: 256,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  jobId: string;

  @ApiProperty({
    description: "标准 5 字段 Cron 表达式（分 时 日 月 周）",
    example: "0 * * * *",
    maxLength: 128,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  cronExpr: string;

  @ApiPropertyOptional({
    description:
      "Cron 计算使用的 IANA 时区（缺省时优先取 activeHours.timezone，否则回退 UTC）",
    example: "Asia/Shanghai",
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({
    description:
      "确定性错峰窗口上限（毫秒，整数 0..3600000，默认 0）；实际偏移 = uint32(sha256(jobId)) % staggerMs",
    minimum: 0,
    maximum: MAX_STAGGER_WINDOW_MS,
    default: 0,
    example: 300000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_STAGGER_WINDOW_MS)
  staggerMs?: number;

  @ApiPropertyOptional({
    type: ActiveHoursWindowDto,
    description: "可选活跃执行时段窗口（支持跨午夜与夏令时）",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ActiveHoursWindowDto)
  activeHours?: ActiveHoursWindowDto;

  @ApiPropertyOptional({
    description: "推演未来触发次数（整数 1..20，默认 6）",
    minimum: 1,
    maximum: 20,
    default: 6,
    example: 6,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  count?: number;

  @ApiPropertyOptional({
    description: "推演起点（ISO-8601 时间戳，默认取服务端当前时刻）",
    example: "2026-06-01T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601()
  from?: string;
}

export class FleetClashesQueryDto {
  @ApiPropertyOptional({
    description: "集群碰撞分析窗口时长（小时，整数 1..168，默认 168）",
    minimum: 1,
    maximum: 168,
    default: 168,
    example: 168,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  windowHours?: number;
}

export class SimulatedFirePointDto {
  @ApiProperty({ minimum: 1, description: "触发序号（从 1 开始）" })
  index: number;

  @ApiProperty({ description: "Cron 原始落点时间（ISO-8601 UTC）" })
  baseFireAt: string;

  @ApiProperty({
    minimum: 0,
    description: "确定性错峰偏移量（毫秒）",
  })
  staggerOffsetMs: number;

  @ApiProperty({
    description: "叠加错峰后的实际执行时刻（ISO-8601 UTC）",
  })
  effectiveFireAt: string;

  @ApiProperty({
    minimum: 0,
    description: "本次触发前被 activeHours 跳过的候选触发次数",
  })
  skippedBefore: number;
}

export class SimulateCronGovernanceResponseDto {
  @ApiProperty({ description: "任务或自动化规则 ID" })
  jobId: string;

  @ApiProperty({ description: "规范化后的 5 字段 Cron 表达式" })
  cronExpr: string;

  @ApiProperty({ description: "实际用于 Cron 推演的 IANA 时区" })
  timezone: string;

  @ApiProperty({ description: "推演锚点时间（ISO-8601 UTC）" })
  from: string;

  @ApiProperty({
    minimum: 0,
    maximum: MAX_STAGGER_WINDOW_MS,
    description: "配置的错峰窗口长度（毫秒）",
  })
  staggerWindowMs: number;

  @ApiProperty({
    minimum: 0,
    description: "计算得出的确定性错峰偏移（毫秒）",
  })
  staggerOffsetMs: number;

  @ApiPropertyOptional({
    type: ActiveHoursWindowDto,
    nullable: true,
    description: "生效的活跃时段窗口（未配置时为 null）",
  })
  activeHours: ActiveHoursWindowDto | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Boolean,
    description: "活跃窗口是否为跨午夜窗口（未配置 activeHours 时为 null）",
  })
  isOvernightWindow: boolean | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Boolean,
    description: "锚点时刻 from 是否落在活跃时段内（未配置时为 null）",
  })
  fromWithinActiveHours: boolean | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "不早于 from 的最近活跃窗口起始时刻（48 小时前瞻）",
  })
  nextActiveWindowStartAt: string | null;

  @ApiProperty({ minimum: 1, maximum: 20, description: "请求的推演条数" })
  requestedCount: number;

  @ApiProperty({
    minimum: 0,
    description: "本次推演累计被 activeHours 跳过的候选触发总数",
  })
  totalSkippedByActiveHours: number;

  @ApiProperty({
    description: "是否因触达扫描/跳过上限而提前截断",
  })
  truncated: boolean;

  @ApiProperty({
    type: [SimulatedFirePointDto],
    description: "未来有效触发时间列表",
  })
  fires: SimulatedFirePointDto[];
}

export class FleetClusterJobDto {
  @ApiProperty({ description: "任务或自动化规则 ID" })
  id: string;

  @ApiProperty({ description: "名称" })
  name: string;

  @ApiProperty({ description: "规范化 5 字段 Cron 表达式" })
  cronExpr: string;

  @ApiProperty({ description: "解析后的 IANA 时区" })
  timezone: string;

  @ApiPropertyOptional({
    enum: ["task", "personal_automation"],
    description: "任务来源表",
  })
  source?: CronGovernanceJobSource;
}

export class PeakMinuteClusterDto {
  @ApiProperty({ minimum: 0, maximum: 59, description: "分钟序号（0..59）" })
  minute: number;

  @ApiProperty({
    enum: ["top_of_hour", "half_hour", "other_minute"],
    description: "峰值簇类别（整点 / 半点 / 其他碰撞分钟）",
  })
  category: PeakClusterCategory;

  @ApiProperty({ minimum: 0, description: "落入该分钟槽的独立任务数" })
  jobCount: number;

  @ApiProperty({
    minimum: 0,
    description: "分析窗口内该分钟槽的单分钟最高并发任务数",
  })
  peakConcurrent: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "峰值发生时刻（ISO-8601 UTC）",
  })
  peakSlotAt: string | null;

  @ApiProperty({
    type: [FleetClusterJobDto],
    description: "参与该分钟峰值簇的任务列表",
  })
  jobs: FleetClusterJobDto[];
}

export class JobStaggerRecommendationDto {
  @ApiProperty({ description: "任务或自动化规则 ID" })
  jobId: string;

  @ApiProperty({ description: "名称" })
  jobName: string;

  @ApiPropertyOptional({
    enum: ["task", "personal_automation"],
    description: "来源表",
  })
  source?: CronGovernanceJobSource;

  @ApiProperty({ description: "规范化 Cron 表达式" })
  cronExpr: string;

  @ApiProperty({ description: "IANA 时区" })
  timezone: string;

  @ApiProperty({
    enum: ["top_of_hour", "half_hour", "other_minute"],
    description: "命中的碰撞簇类型",
  })
  clusterCategory: PeakClusterCategory;

  @ApiProperty({ minimum: 0, maximum: 59, description: "主要碰撞分钟" })
  clashingMinute: number;

  @ApiProperty({
    minimum: 0,
    maximum: MAX_STAGGER_WINDOW_MS,
    description: "建议配置的错峰窗口 staggerMs（可直接传入 /simulate 验证）",
  })
  recommendedStaggerWindowMs: number;

  @ApiProperty({
    minimum: 0,
    description: "该任务在推荐窗口下的确定性运行偏移（毫秒）",
  })
  deterministicStaggerMs: number;

  @ApiProperty({ description: "建议依据说明" })
  reason: string;
}

export class FleetSourcesScannedDto {
  @ApiProperty({ minimum: 0, description: "从 tasks 表扫描到的启用 Cron 数" })
  tasks: number;

  @ApiProperty({
    minimum: 0,
    description: "从 personal_automations 表扫描到的启用计划自动化数",
  })
  personalAutomations: number;

  @ApiProperty({
    type: [String],
    description: "因表缺失或不可用而按空集降级的来源列表",
  })
  degradedSources: string[];
}

export class FleetClashReportResponseDto {
  @ApiProperty({ description: "报告生成时刻（ISO-8601 UTC）" })
  analyzedAt: string;

  @ApiProperty({
    minimum: 1,
    maximum: 168,
    description: "分析窗口时长（小时）",
  })
  analysisWindowHours: number;

  @ApiProperty({ minimum: 0, description: "扫描到的总 Cron 记录数" })
  totalJobsScanned: number;

  @ApiProperty({ minimum: 0, description: "有效 5 字段 Cron 记录数" })
  validCronJobs: number;

  @ApiProperty({ minimum: 0, description: "格式非法被跳过的记录数" })
  invalidCronJobsSkipped: number;

  @ApiProperty({ minimum: 0, description: "命中整点（分钟 :00）的任务数" })
  topOfHourJobCount: number;

  @ApiProperty({ minimum: 0, description: "命中半点（分钟 :30）的任务数" })
  halfHourJobCount: number;

  @ApiProperty({ minimum: 0, description: "错峰前单分钟最高并发任务数" })
  peakConcurrencyBefore: number;

  @ApiProperty({ minimum: 0, description: "应用推荐错峰后的单分钟最高并发数" })
  peakConcurrencyAfter: number;

  @ApiProperty({ minimum: 0, description: "绝对削峰任务数" })
  peakReductionCount: number;

  @ApiProperty({ minimum: 0, maximum: 100, description: "预计削峰百分比（%）" })
  peakReductionPercent: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "错峰前峰值发生时刻（ISO-8601 UTC）",
  })
  peakSlotBeforeAt: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "错峰后峰值发生时刻（ISO-8601 UTC）",
  })
  peakSlotAfterAt: string | null;

  @ApiProperty({
    type: FleetSourcesScannedDto,
    description: "各数据源扫描统计与降级状态",
  })
  sourcesScanned: FleetSourcesScannedDto;

  @ApiProperty({
    type: [PeakMinuteClusterDto],
    description: "检测到的整点/半点/高并发分钟峰值簇列表",
  })
  peakClusters: PeakMinuteClusterDto[];

  @ApiProperty({
    type: [JobStaggerRecommendationDto],
    description: "逐任务确定性错峰窗口与偏移建议",
  })
  recommendations: JobStaggerRecommendationDto[];
}
