import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import {
  PTC_DEFAULT_INNER_CALLS,
  PTC_DEFAULT_TIMEOUT_MS,
  PTC_ERROR_CODES,
  PTC_INNER_CALL_STATUSES,
  PTC_MAX_INNER_CALLS,
  PTC_MAX_OUTPUT_BYTES,
  PTC_MAX_SCRIPT_BYTES,
  PTC_MAX_TIMEOUT_MS,
  PTC_MIN_INNER_CALLS,
  PTC_MIN_OUTPUT_BYTES,
  PTC_MIN_PER_CALL_TIMEOUT_MS,
  PTC_MIN_TIMEOUT_MS,
  type PtcErrorCode,
  type PtcInnerCallStatus,
} from "../ptc.types";

// ─── Request DTO ──────────────────────────────────────────────────────────────

export class PtcDryRunDto {
  @IsString()
  @MinLength(1)
  @MaxLength(PTC_MAX_SCRIPT_BYTES)
  @ApiProperty({
    type: String,
    minLength: 1,
    maxLength: PTC_MAX_SCRIPT_BYTES,
    description:
      "待沙箱试跑的 JavaScript 异步批量只读编排脚本体（仅暴露 tools.<name>(args) 与 console.log）",
    example:
      'const tasks = await tools.list_tasks({ status: "failed" });\nconst details = await Promise.all(tasks.items.map((t) => tools.get_execution_summary({ taskId: t.id })));\nconsole.log("checked", details.length);\nreturn { failedCount: tasks.total, details };',
  })
  script!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(PTC_MIN_INNER_CALLS)
  @Max(PTC_MAX_INNER_CALLS)
  @ApiPropertyOptional({
    type: Number,
    minimum: PTC_MIN_INNER_CALLS,
    maximum: PTC_MAX_INNER_CALLS,
    default: PTC_DEFAULT_INNER_CALLS,
    description: "单次脚本允许的最大只读子工具调用次数（1..25，默认 15）",
  })
  maxInnerCalls?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(PTC_MIN_TIMEOUT_MS)
  @Max(PTC_MAX_TIMEOUT_MS)
  @ApiPropertyOptional({
    type: Number,
    minimum: PTC_MIN_TIMEOUT_MS,
    maximum: PTC_MAX_TIMEOUT_MS,
    default: PTC_DEFAULT_TIMEOUT_MS,
    description: "脚本整体超时毫秒数（500..15000，默认 5000）",
  })
  timeoutMs?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(PTC_MIN_PER_CALL_TIMEOUT_MS)
  @Max(PTC_MAX_TIMEOUT_MS)
  @ApiPropertyOptional({
    type: Number,
    minimum: PTC_MIN_PER_CALL_TIMEOUT_MS,
    maximum: PTC_MAX_TIMEOUT_MS,
    description: "单次只读子工具调用超时毫秒数（可选，上限不超过 timeoutMs）",
  })
  perCallTimeoutMs?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(PTC_MIN_OUTPUT_BYTES)
  @Max(PTC_MAX_OUTPUT_BYTES)
  @ApiPropertyOptional({
    type: Number,
    minimum: PTC_MIN_OUTPUT_BYTES,
    maximum: PTC_MAX_OUTPUT_BYTES,
    default: PTC_MAX_OUTPUT_BYTES,
    description: "返回值 JSON 序列化字节上限（256..32768，默认 32768）",
  })
  maxOutputBytes?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PTC_MAX_INNER_CALLS)
  @IsString({ each: true })
  @ApiPropertyOptional({
    type: [String],
    maxItems: PTC_MAX_INNER_CALLS,
    description:
      "可选白名单收窄：仅暴露指定的只读目录工具子集（传入非只读/写工具将硬拒绝）",
    example: ["list_tasks", "get_execution_summary"],
  })
  allowedTools?: string[];
}

// ─── Response DTOs ────────────────────────────────────────────────────────────

export class PtcInnerCallTraceDto {
  @ApiProperty({ type: Number, example: 1 })
  seq!: number;

  @ApiProperty({ type: String, example: "list_tasks" })
  tool!: string;

  @ApiProperty({ type: Number, example: 2 })
  durationMs!: number;

  @ApiProperty({ enum: [...PTC_INNER_CALL_STATUSES], example: "ok" })
  status!: PtcInnerCallStatus;

  @ApiProperty({ type: Number, example: 640 })
  summaryBytes!: number;
}

export class PtcDryRunResponseDto {
  @ApiProperty({ type: Boolean, example: true })
  ok!: boolean;

  @ApiProperty({
    type: Boolean,
    example: true,
    description: "恒为 true：干跑沙箱仅调用只读模拟目录，零副作用、零写库",
  })
  dryRunOnly!: true;

  @ApiProperty({
    type: [String],
    example: [
      "list_tasks",
      "get_execution_summary",
      "search_kb",
      "get_fleet_clashes",
    ],
    description: "本次干跑暴露的只读工具白名单",
  })
  availableTools!: string[];

  @ApiProperty({
    description:
      "脚本返回值（已脱敏；超出 maxOutputBytes 时安全截断；失败时为 null）",
    nullable: true,
  })
  value!: unknown;

  @ApiProperty({
    type: [String],
    description: "脱敏后的 console.log 输出尾部（上限 50 行 / 8 KiB）",
  })
  consoleTail!: string[];

  @ApiProperty({
    type: [PtcInnerCallTraceDto],
    description: "每次内部 tools.<name>(args) 调用的执行轨迹与字节统计",
  })
  innerCalls!: PtcInnerCallTraceDto[];

  @ApiProperty({ type: Number, example: 12 })
  totalDurationMs!: number;

  @ApiProperty({
    type: Number,
    example: 910,
    description: "相比串行多轮 LLM 工具调用预估节省的上下文/往返 Token 数",
  })
  estimatedTokensSaved!: number;

  @ApiProperty({
    type: Boolean,
    example: false,
    description: "返回值或 consoleTail 是否因触达字节/行数上限而发生截断",
  })
  truncated!: boolean;

  @ApiPropertyOptional({
    type: String,
    description: "执行失败或被安全拦截时的脱敏错误原因",
  })
  error?: string;

  @ApiPropertyOptional({
    enum: [...PTC_ERROR_CODES],
    description: "机器可读错误码（安全拦截、越权写工具、调用超限、超时等）",
  })
  errorCode?: PtcErrorCode;

  @ApiPropertyOptional({
    type: String,
    description:
      "命中静态逃逸扫描时被拦截的危险词元（如 constructor、process）",
  })
  blockedToken?: string;
}
