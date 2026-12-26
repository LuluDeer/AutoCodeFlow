import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { IsBoolean, IsInt, IsOptional, Max, Min } from "class-validator";
import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import { ExecutionStatus } from "../../entities/task-execution.entity";

/**
 * 将查询串中的布尔字面量归一为 boolean（兼容 "true"/"false"/"1"/"0"）。
 * 非法字符串保持原样交由 `@IsBoolean()` 报 400，避免静默吞错。
 */
function parseOptionalBoolean(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return value;
}

/** 通用对比调优参数（两个对比端点共用）。 */
export class CompareDiffOptionsQueryDto {
  @ApiPropertyOptional({
    description: "单侧最多纳入 diff 的日志行数（上限 1500，防止大日志 OOM）",
    default: 1500,
    minimum: 50,
    maximum: 1500,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(50)
  @Max(1500)
  maxLogLines?: number;

  @ApiPropertyOptional({
    description: "统一 diff hunk 与首个分歧锚点的上下文保留行数",
    default: 3,
    minimum: 0,
    maximum: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(20)
  contextLines?: number;

  @ApiPropertyOptional({
    description:
      "是否在行级 diff 前对时间戳（ISO8601 / HH:mm:ss.SSS）、UUID 与内存地址做归一化",
    default: true,
  })
  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  normalizeLogs?: boolean;
}

/** `GET /api/tasks/executions/compare` 查询参数。 */
export class CompareExecutionsQueryDto extends CompareDiffOptionsQueryDto {
  @ApiProperty({
    format: "uuid",
    description: "基线执行记录 ID（通常为历史成功执行）",
  })
  @IsUuidShape()
  baseId: string;

  @ApiProperty({
    format: "uuid",
    description: "目标执行记录 ID（通常为待排障的失败或异常执行）",
  })
  @IsUuidShape()
  targetId: string;
}

/** `GET /api/tasks/:taskId/executions/:executionId/compare-last-success` 查询参数。 */
export class CompareLastSuccessQueryDto extends CompareDiffOptionsQueryDto {}

/** 单次执行的核心摘要信息。 */
export class ExecutionDiffSummaryDto {
  @ApiProperty({ format: "uuid", description: "执行记录 ID" })
  id: string;

  @ApiProperty({ format: "uuid", description: "所属任务 ID" })
  taskId: string;

  @ApiProperty({ description: "任务名称快照" })
  taskName: string;

  @ApiProperty({ enum: ExecutionStatus, description: "执行状态" })
  status: ExecutionStatus;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "进程退出码（未上报或未运行为 null）",
  })
  exitCode: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "执行耗时（毫秒）",
  })
  durationMs: number | null;

  @ApiProperty({
    type: String,
    format: "uuid",
    nullable: true,
    description: "派发执行器行 ID（存量行可能为 null）",
  })
  executorId: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "派发执行器地址",
  })
  executorAddress: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "触发类型（manual / cron / webhook / api / dependency 等）",
  })
  triggerType: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "执行时任务版本快照",
  })
  taskVersion: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "分类后的失败原因标识",
  })
  failureReason: string | null;

  @ApiProperty({
    type: String,
    format: "date-time",
    nullable: true,
    description: "执行开始时间（ISO8601）",
  })
  startedAt: string | null;

  @ApiProperty({
    type: String,
    format: "date-time",
    nullable: true,
    description: "执行结束时间（ISO8601）",
  })
  finishedAt: string | null;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "执行记录创建时间（ISO8601）",
  })
  createdAt: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "错误信息（已做凭据脱敏）",
  })
  errorMessage: string | null;
}

/** 两次执行的关键指标增量与维度变化标记。 */
export class ExecutionDiffDeltasDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    description: "耗时差值（target - base，毫秒；任一侧缺失时为 null）",
  })
  durationDeltaMs: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      "耗时相对变化百分比（(target - base) / base * 100，保留两位小数；base<=0 或缺失时为 null）",
  })
  durationDeltaPct: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      "耗时倍率（target / base，保留两位小数；base<=0 或缺失时为 null）",
  })
  durationRatio: number | null;

  @ApiProperty({ description: "执行状态是否发生变化" })
  statusChanged: boolean;

  @ApiProperty({ description: "进程退出码是否发生变化" })
  exitCodeChanged: boolean;

  @ApiProperty({ description: "执行器身份是否发生变化（发生切换）" })
  executorChanged: boolean;

  @ApiProperty({ description: "任务版本快照是否发生变化" })
  taskVersionChanged: boolean;

  @ApiProperty({ description: "两次执行是否属于同一个任务" })
  sameTask: boolean;
}

export type ParamDiffKind = "added" | "removed" | "changed";

/** 运行参数 / 环境变量覆盖的逐键递归差异项。 */
export class ParamDiffEntryDto {
  @ApiProperty({
    description:
      "参数键路径（点号与数组下标格式，如 env.API_TOKEN 或 items[0]）",
  })
  path: string;

  @ApiProperty({
    enum: ["added", "removed", "changed"],
    description: "差异类型",
  })
  kind: ParamDiffKind;

  @ApiProperty({
    nullable: true,
    description:
      "基线执行中的参数值（新增时为 null，敏感键已脱敏为 [REDACTED]）",
  })
  baseValue: unknown;

  @ApiProperty({
    nullable: true,
    description:
      "目标执行中的参数值（删除时为 null，敏感键已脱敏为 [REDACTED]）",
  })
  targetValue: unknown;

  @ApiProperty({
    description: "该字段值是否命中敏感键名或凭据模式并完成脱敏",
  })
  redacted: boolean;
}

export type DiffLineType = "context" | "add" | "remove";

/** 日志 Diff 单行条目（同时支持 Unified 与 Split Diff 视图渲染）。 */
export class DiffLineDto {
  @ApiProperty({
    enum: ["context", "add", "remove"],
    description: "行差异类型",
  })
  type: DiffLineType;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "在基线日志中的 1-based 行号（仅 add 行时为 null）",
  })
  baseLineNumber: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "在目标日志中的 1-based 行号（仅 remove 行时为 null）",
  })
  targetLineNumber: number | null;

  @ApiProperty({ description: "原始日志文本（保留可读时间/ID，便于直接定位）" })
  content: string;
}

/** 首个分歧点锚点信息与前后上下文窗口。 */
export class FirstDivergenceDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    description: "首个分歧在基线日志中的 1-based 行号",
  })
  baseLineNumber: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "首个分歧在目标日志中的 1-based 行号",
  })
  targetLineNumber: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "首个分歧处的基线原始行（纯新增时为 null）",
  })
  baseLine: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "首个分歧处的目标原始行（纯删除时为 null）",
  })
  targetLine: string | null;

  @ApiProperty({
    type: () => [DiffLineDto],
    description: "首个分歧点之前的上下文行",
  })
  contextBefore: DiffLineDto[];

  @ApiProperty({
    type: () => [DiffLineDto],
    description: "首个连续分歧块内的差异行（截断保护上限 20 行）",
  })
  divergedLines: DiffLineDto[];

  @ApiProperty({
    type: () => [DiffLineDto],
    description: "首个分歧块之后的上下文行",
  })
  contextAfter: DiffLineDto[];
}

/** 合并后的 Unified/Split Diff Hunk。 */
export class LogDiffHunkDto {
  @ApiProperty({
    description: "标准 Unified Diff hunk 头（如 @@ -12,7 +12,9 @@）",
  })
  header: string;

  @ApiProperty({ description: "基线起始行号（1-based；空区间为 0）" })
  baseStart: number;

  @ApiProperty({ description: "本 hunk 覆盖的基线行数" })
  baseCount: number;

  @ApiProperty({ description: "目标起始行号（1-based；空区间为 0）" })
  targetStart: number;

  @ApiProperty({ description: "本 hunk 覆盖的目标行数" })
  targetCount: number;

  @ApiProperty({
    type: () => [DiffLineDto],
    description: "本 hunk 内的上下文与增删行",
  })
  lines: DiffLineDto[];
}

/** 日志行级归一化 Diff 完整结果。 */
export class ExecutionLogDiffDto {
  @ApiProperty({ description: "是否启用了时间戳/UUID/内存地址归一化" })
  normalized: boolean;

  @ApiProperty({ description: "本次对比应用的单侧最大日志行数上限" })
  maxLinesApplied: number;

  @ApiProperty({ description: "基线执行总日志行数" })
  baseTotalLines: number;

  @ApiProperty({ description: "目标执行总日志行数" })
  targetTotalLines: number;

  @ApiProperty({ description: "基线日志是否因超出上限被安全截断" })
  baseTruncated: boolean;

  @ApiProperty({ description: "目标日志是否因超出上限被安全截断" })
  targetTruncated: boolean;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: "基线日志是否已被保留期清理（未知为 null）",
  })
  baseLogsPurged: boolean | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: "目标日志是否已被保留期清理（未知为 null）",
  })
  targetLogsPurged: boolean | null;

  @ApiProperty({ description: "目标相对基线新增的日志行数" })
  addedLines: number;

  @ApiProperty({ description: "目标相对基线消失的日志行数" })
  removedLines: number;

  @ApiProperty({ description: "归一化后保持一致的日志行数" })
  unchangedCount: number;

  @ApiProperty({
    type: () => FirstDivergenceDto,
    nullable: true,
    description: "首个分歧行锚点与上下文窗口（完全一致时为 null）",
  })
  firstDivergence: FirstDivergenceDto | null;

  @ApiProperty({
    type: () => [LogDiffHunkDto],
    description:
      "合并上下文后的 diff hunk 列表，供前端 Unified/Split Diff 直接渲染",
  })
  hunks: LogDiffHunkDto[];
}

export type DiffBulletSeverity = "critical" | "warning" | "info";
export type DiffBulletCategory =
  | "status"
  | "exit_code"
  | "executor"
  | "params"
  | "duration"
  | "error_keyword"
  | "version"
  | "logs";

/** 中/英双口径结构化根因线索条目。 */
export class DiffSummaryBulletDto {
  @ApiProperty({
    description:
      "稳定线索码（如 STATUS_REGRESSION / EXECUTOR_CHANGED / DURATION_SPIKE / NEW_ERROR_KEYWORD_OOM）",
  })
  code: string;

  @ApiProperty({
    enum: [
      "status",
      "exit_code",
      "executor",
      "params",
      "duration",
      "error_keyword",
      "version",
      "logs",
    ],
    description: "线索归类",
  })
  category: DiffBulletCategory;

  @ApiProperty({
    enum: ["critical", "warning", "info"],
    description: "严重等级",
  })
  severity: DiffBulletSeverity;

  @ApiProperty({ description: "中文根因线索描述" })
  zh: string;

  @ApiProperty({ description: "English root-cause clue description" })
  en: string;

  @ApiPropertyOptional({
    description: "结构化辅助证据（如命中的错误关键字、行号与脱敏样例行）",
    type: "object",
    additionalProperties: true,
  })
  evidence?: Record<string, unknown>;
}

/** `GET /api/tasks/executions/compare` 结构化对比报告。 */
export class ExecutionDiffResponseDto {
  @ApiProperty({
    type: () => ExecutionDiffSummaryDto,
    description: "基线执行摘要",
  })
  base: ExecutionDiffSummaryDto;

  @ApiProperty({
    type: () => ExecutionDiffSummaryDto,
    description: "目标执行摘要",
  })
  target: ExecutionDiffSummaryDto;

  @ApiProperty({
    type: () => ExecutionDiffDeltasDto,
    description: "关键维度变化与耗时增量",
  })
  deltas: ExecutionDiffDeltasDto;

  @ApiProperty({
    type: () => [ParamDiffEntryDto],
    description: "运行参数 / 环境变量覆盖递归差异（敏感键自动脱敏）",
  })
  paramDiffs: ParamDiffEntryDto[];

  @ApiProperty({
    type: () => ExecutionLogDiffDto,
    description: "归一化行级日志 Diff、首个分歧锚点与合并 Hunk 列表",
  })
  logDiff: ExecutionLogDiffDto;

  @ApiProperty({
    type: () => [DiffSummaryBulletDto],
    description: "自动生成的双语结构化根因线索列表",
  })
  summaryBullets: DiffSummaryBulletDto[];
}

/** `GET /api/tasks/:taskId/executions/:executionId/compare-last-success` 响应。 */
export class CompareLastSuccessResponseDto {
  @ApiProperty({
    description:
      "是否存在可用的历史成功基线；为 false 时仅返回 target 与提示信息",
  })
  hasBaseline: boolean;

  @ApiProperty({
    type: () => ExecutionDiffSummaryDto,
    description: "目标执行摘要",
  })
  target: ExecutionDiffSummaryDto;

  @ApiPropertyOptional({
    description: "无历史成功基线时的中文提示信息",
  })
  message?: string;

  @ApiPropertyOptional({
    description: "English message when no prior successful baseline exists",
  })
  messageEn?: string;

  @ApiPropertyOptional({
    type: () => ExecutionDiffSummaryDto,
    description:
      "自动匹配到的最近一次历史成功基线摘要（hasBaseline=true 时返回）",
  })
  base?: ExecutionDiffSummaryDto;

  @ApiPropertyOptional({
    type: () => ExecutionDiffDeltasDto,
    description: "关键维度变化与耗时增量（hasBaseline=true 时返回）",
  })
  deltas?: ExecutionDiffDeltasDto;

  @ApiPropertyOptional({
    type: () => [ParamDiffEntryDto],
    description: "参数差异列表（hasBaseline=true 时返回）",
  })
  paramDiffs?: ParamDiffEntryDto[];

  @ApiPropertyOptional({
    type: () => ExecutionLogDiffDto,
    description: "日志行级归一化 Diff（hasBaseline=true 时返回）",
  })
  logDiff?: ExecutionLogDiffDto;

  @ApiPropertyOptional({
    type: () => [DiffSummaryBulletDto],
    description: "自动生成的双语根因线索列表（hasBaseline=true 时返回）",
  })
  summaryBullets?: DiffSummaryBulletDto[];
}
