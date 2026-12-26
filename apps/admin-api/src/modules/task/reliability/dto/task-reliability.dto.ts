import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

export const DEFAULT_RELIABILITY_WINDOW_DAYS = 14;
export const MIN_RELIABILITY_WINDOW_DAYS = 1;
export const MAX_RELIABILITY_WINDOW_DAYS = 90;

export const DEFAULT_RELIABILITY_LIMIT = 20;
export const MIN_RELIABILITY_LIMIT = 1;
export const MAX_RELIABILITY_LIMIT = 100;

export const FLAKINESS_GRADES = [
  "healthy",
  "watch",
  "flaky",
  "critical",
] as const;

export type FlakinessGrade = (typeof FLAKINESS_GRADES)[number];

export const EXECUTOR_SKEW_SEVERITIES = ["high", "medium"] as const;

export type ExecutorSkewSeverity = (typeof EXECUTOR_SKEW_SEVERITIES)[number];

export const TUNING_SUGGESTION_TYPES = [
  "executor_pinning",
  "timeout",
  "retry_policy",
  "retry_backoff",
] as const;

export type TuningSuggestionType = (typeof TUNING_SUGGESTION_TYPES)[number];

export const TUNING_SUGGESTION_PRIORITIES = ["high", "medium", "low"] as const;

export type TuningSuggestionPriority =
  (typeof TUNING_SUGGESTION_PRIORITIES)[number];

export const TASK_DIAGNOSIS_CODES = [
  "high_state_flip",
  "high_timeout_rate",
  "executor_skew",
  "retry_strain",
  "persistent_failure",
] as const;

export type TaskDiagnosisCode = (typeof TASK_DIAGNOSIS_CODES)[number];

export const TERMINAL_OUTCOMES = ["success", "failed", "timeout"] as const;

export type TerminalOutcome = (typeof TERMINAL_OUTCOMES)[number];

/**
 * `GET /api/tasks/reliability/flakiness` 查询参数。
 * - `days`：统计回看天数（1..90，默认 14）；
 * - `limit`：返回脆弱任务上限（1..100，默认 20）。
 */
export class TaskFlakinessQueryDto {
  @ApiPropertyOptional({
    type: Number,
    default: DEFAULT_RELIABILITY_WINDOW_DAYS,
    minimum: MIN_RELIABILITY_WINDOW_DAYS,
    maximum: MAX_RELIABILITY_WINDOW_DAYS,
    description: "回看分析时间窗天数（范围 1..90，默认 14）",
    example: 14,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_RELIABILITY_WINDOW_DAYS)
  @Max(MAX_RELIABILITY_WINDOW_DAYS)
  days?: number;

  @ApiPropertyOptional({
    type: Number,
    default: DEFAULT_RELIABILITY_LIMIT,
    minimum: MIN_RELIABILITY_LIMIT,
    maximum: MAX_RELIABILITY_LIMIT,
    description: "返回的任务诊断条数上限（范围 1..100，默认 20）",
    example: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_RELIABILITY_LIMIT)
  @Max(MAX_RELIABILITY_LIMIT)
  limit?: number;
}

/** 单个执行器维度上的任务稳定性分布统计。 */
export class ExecutorReliabilityBreakdownDto {
  @ApiProperty({
    description:
      "执行器稳定聚合键（优先使用 executorId，存量无 ID 行回退至 executorAddress）",
  })
  executorKey: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    type: String,
    description: "执行器行 ID（存量历史执行行可能为 null）",
  })
  executorId: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "执行器上报地址",
  })
  executorAddress: string | null;

  @ApiProperty({
    description: "执行器展示名称（优先 appName，缺失时回退地址或 ID）",
  })
  executorName: string;

  @ApiProperty({ minimum: 0, description: "该执行器上的有效终态执行总次数" })
  totalRuns: number;

  @ApiProperty({ minimum: 0, description: "该执行器上的成功次数" })
  successCount: number;

  @ApiProperty({
    minimum: 0,
    description: "该执行器上的失败次数（含 failed 与 timeout）",
  })
  failedCount: number;

  @ApiProperty({ minimum: 0, description: "该执行器上的超时次数" })
  timeoutCount: number;

  @ApiProperty({
    minimum: 0,
    maximum: 1,
    description: "该执行器上的失败率（0..1）",
  })
  failureRate: number;

  @ApiProperty({
    minimum: 0,
    maximum: 1,
    description: "该执行器上的超时率（0..1）",
  })
  timeoutRate: number;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "该执行器上的平均执行耗时（毫秒）",
  })
  avgDurationMs: number | null;
}

/** 同一任务跨执行器的偏斜诊断结论（执行器 A 失败率 ≥60% 且执行器 B ≤15%）。 */
export class ExecutorSkewDiagnosticDto {
  @ApiProperty({ description: "是否命中执行器偏斜阈值" })
  detected: boolean;

  @ApiProperty({
    enum: EXECUTOR_SKEW_SEVERITIES,
    description: "偏斜严重等级（high / medium）",
  })
  severity: ExecutorSkewSeverity;

  @ApiProperty({
    type: () => ExecutorReliabilityBreakdownDto,
    description: "高失败率异常执行器（失败率 ≥60%）",
  })
  suspectExecutor: ExecutorReliabilityBreakdownDto;

  @ApiProperty({
    type: () => ExecutorReliabilityBreakdownDto,
    description: "低失败率健康对照执行器（失败率 ≤15%）",
  })
  healthyExecutor: ExecutorReliabilityBreakdownDto;

  @ApiProperty({
    minimum: 0,
    maximum: 1,
    description: "异常执行器与健康执行器的失败率差值（0..1）",
  })
  failureRateDelta: number;

  @ApiProperty({ description: "中文偏斜诊断摘要" })
  summaryZh: string;

  @ApiProperty({ description: "英文偏斜诊断摘要" })
  summaryEn: string;
}

/** 可直接映射至任务更新接口（PATCH /api/tasks/:id）的配置调优字段片段。 */
export class TaskTuningPatchDto {
  @ApiPropertyOptional({
    minimum: 0,
    maximum: 10,
    description: "建议的最大重试次数（0..10）",
  })
  maxRetry?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 86400,
    description: "建议的重试初始退避间隔（秒，0..86400）",
  })
  retryDelay?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 86400,
    description: "建议的执行超时上限（秒，0..86400）",
  })
  timeout?: number;

  @ApiPropertyOptional({
    description: "建议的超时后动作（kill / kill_retry / notify_only）",
  })
  timeoutAction?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "建议临时固定绑定的健康执行器 ID",
  })
  executorId?: string;
}

/** 单条可落地的任务可靠性调优建议。 */
export class TaskTuningSuggestionDto {
  @ApiProperty({
    enum: TUNING_SUGGESTION_TYPES,
    description:
      "建议类别：executor_pinning（执行器隔离/固定）/ timeout（超时调整）/ retry_policy（重试次数）/ retry_backoff（退避间隔）",
  })
  type: TuningSuggestionType;

  @ApiProperty({
    enum: TUNING_SUGGESTION_PRIORITIES,
    description: "建议优先级（high / medium / low）",
  })
  priority: TuningSuggestionPriority;

  @ApiProperty({ description: "中文建议标题" })
  titleZh: string;

  @ApiProperty({ description: "英文建议标题" })
  titleEn: string;

  @ApiProperty({ description: "中文量化依据与操作说明" })
  rationaleZh: string;

  @ApiProperty({ description: "英文量化依据与操作说明" })
  rationaleEn: string;

  @ApiProperty({
    type: () => TaskTuningPatchDto,
    description: "当前任务对应字段的配置快照",
  })
  currentValues: TaskTuningPatchDto;

  @ApiProperty({
    type: () => TaskTuningPatchDto,
    description: "推荐修改后的目标字段配置值",
  })
  recommendedValues: TaskTuningPatchDto;
}

/** 任务当前可靠性相关配置快照。 */
export class TaskCurrentConfigSnapshotDto {
  @ApiProperty({ description: "当前超时配置（秒，0 表示不限制）" })
  timeout: number;

  @ApiProperty({ description: "当前最大重试次数" })
  maxRetry: number;

  @ApiProperty({ description: "当前重试退避间隔（秒）" })
  retryDelay: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "当前超时后动作策略（null 表示默认 kill）",
  })
  timeoutAction: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "当前固定绑定的执行器 ID（null 表示未固定）",
  })
  pinnedExecutorId: string | null;
}

/** 单个任务的抖动/脆弱度评分、执行器偏斜诊断与调优建议明细。 */
export class TaskReliabilityItemDto {
  @ApiProperty({ format: "uuid", description: "任务 ID" })
  taskId: string;

  @ApiProperty({ description: "任务名称" })
  taskName: string;

  @ApiProperty({ description: "任务当前状态（active / paused）" })
  taskStatus: string;

  @ApiProperty({
    description: "任务触发类型（cron / fixed_rate / api / manual）",
  })
  triggerType: string;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description:
      "综合抖动/脆弱度评分（0..100，综合状态翻转率、失败不稳定性、超时率与执行器偏斜）",
  })
  flakinessScore: number;

  @ApiProperty({
    enum: FLAKINESS_GRADES,
    description:
      "稳定性分级：healthy（0..19）/ watch（20..39）/ flaky（40..69）/ critical（70..100）",
  })
  grade: FlakinessGrade;

  @ApiProperty({
    minimum: 0,
    description:
      "窗口内参与评估的非合成终态执行总次数（success + failed + timeout）",
  })
  totalRuns: number;

  @ApiProperty({ minimum: 0, description: "成功执行次数" })
  successCount: number;

  @ApiProperty({
    minimum: 0,
    description: "失败执行次数（含 failed 与 timeout）",
  })
  failedCount: number;

  @ApiProperty({
    minimum: 0,
    description:
      "超时执行次数（含 status=timeout 与 status=failed 且 failureReason=timeout）",
  })
  timeoutCount: number;

  @ApiProperty({ minimum: 0, maximum: 1, description: "失败率（0..1）" })
  failureRate: number;

  @ApiProperty({ minimum: 0, maximum: 1, description: "超时率（0..1）" })
  timeoutRate: number;

  @ApiProperty({
    minimum: 0,
    description: "按时间顺序相邻执行在 success 与 failed 之间发生翻转的次数",
  })
  flipCount: number;

  @ApiProperty({
    minimum: 0,
    description: "相邻终态执行转换对数（totalRuns - 1）",
  })
  transitionCount: number;

  @ApiProperty({
    minimum: 0,
    maximum: 1,
    description: "状态翻转率（flipCount / transitionCount，0..1）",
  })
  flipRate: number;

  @ApiProperty({
    minimum: 0,
    description: "窗口内触发过重试（retryCount > 0）的执行次数",
  })
  retryUsedRuns: number;

  @ApiProperty({
    minimum: 0,
    maximum: 1,
    description: "重试触发占比（retryUsedRuns / totalRuns，0..1）",
  })
  retryUsageRate: number;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "平均执行耗时（毫秒）",
  })
  avgDurationMs: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "P95 执行耗时（毫秒）",
  })
  p95DurationMs: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "最大执行耗时（毫秒）",
  })
  maxDurationMs: number | null;

  @ApiProperty({
    enum: TERMINAL_OUTCOMES,
    description: "窗口内最近一次终态执行结果",
  })
  lastOutcome: TerminalOutcome;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "窗口内最近一次终态执行的创建时间（ISO-8601）",
  })
  lastExecutionAt: string | null;

  @ApiProperty({
    enum: TASK_DIAGNOSIS_CODES,
    isArray: true,
    description: "命中的稳定性根因标签集合",
  })
  diagnosisCodes: TaskDiagnosisCode[];

  @ApiProperty({
    type: () => TaskCurrentConfigSnapshotDto,
    description: "任务当前超时与重试配置快照",
  })
  currentConfig: TaskCurrentConfigSnapshotDto;

  @ApiPropertyOptional({
    nullable: true,
    type: () => ExecutorSkewDiagnosticDto,
    description: "执行器偏斜诊断详情（未命中偏斜时为 null）",
  })
  executorSkew: ExecutorSkewDiagnosticDto | null;

  @ApiProperty({
    type: () => [ExecutorReliabilityBreakdownDto],
    description:
      "按执行器聚合的稳定性分布（按失败率降序，单任务最多返回前 10 台）",
  })
  executorBreakdown: ExecutorReliabilityBreakdownDto[];

  @ApiProperty({
    type: () => [TaskTuningSuggestionDto],
    description: "自动生成的可落地重试、退避、超时与执行器固定调优建议",
  })
  suggestions: TaskTuningSuggestionDto[];
}

/** 定时任务可靠性与抖动评估全局摘要。 */
export class TaskReliabilitySummaryDto {
  @ApiProperty({ minimum: 0, description: "权限范围内参与评估的任务总数" })
  analyzedTaskCount: number;

  @ApiProperty({ minimum: 0, description: "本次按 limit 返回的任务明细条数" })
  returnedTaskCount: number;

  @ApiProperty({ minimum: 0, description: "参与统计的非合成终态执行总次数" })
  totalExecutionsAnalyzed: number;

  @ApiProperty({
    minimum: 0,
    description: "高抖动/脆弱任务数量（flakinessScore ≥ 40）",
  })
  flakyTaskCount: number;

  @ApiProperty({
    minimum: 0,
    description: "严重脆弱任务数量（flakinessScore ≥ 70）",
  })
  criticalTaskCount: number;

  @ApiProperty({
    minimum: 0,
    description: "检测到执行器偏斜的任务数量",
  })
  executorSkewTaskCount: number;

  @ApiProperty({
    minimum: 0,
    description:
      "存在高超时率风险（timeoutRate ≥ 15% 且超时 ≥ 2 次）的任务数量",
  })
  highTimeoutTaskCount: number;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description: "参与评估任务的平均抖动/脆弱度评分（0..100）",
  })
  avgFlakinessScore: number;

  @ApiProperty({
    description: "是否触及单次查询扫描上限而截断（用于超大集群防无界扫描提示）",
  })
  truncated: boolean;
}

/** `GET /api/tasks/reliability/flakiness` 完整响应。 */
export class TaskFlakinessReportDto {
  @ApiProperty({ description: "报告生成时间戳（ISO-8601）" })
  generatedAt: string;

  @ApiProperty({
    minimum: MIN_RELIABILITY_WINDOW_DAYS,
    maximum: MAX_RELIABILITY_WINDOW_DAYS,
    description: "统计回看窗口天数",
  })
  windowDays: number;

  @ApiProperty({
    minimum: MIN_RELIABILITY_LIMIT,
    maximum: MAX_RELIABILITY_LIMIT,
    description: "本次查询应用的返回条数上限",
  })
  limit: number;

  @ApiProperty({
    type: () => TaskReliabilitySummaryDto,
    description: "全窗口稳定性与诊断汇总指标",
  })
  summary: TaskReliabilitySummaryDto;

  @ApiProperty({
    type: () => [TaskReliabilityItemDto],
    description: "按抖动/脆弱度评分降序排列的任务诊断列表",
  })
  items: TaskReliabilityItemDto[];
}
