import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";

/** 单步在上下文压缩计划中的处置类别。 */
export type CompactionDisposition =
  "keep_pinned" | "keep_recent" | "summarize" | "drop_redundant";

export const COMPACTION_DISPOSITIONS: readonly CompactionDisposition[] = [
  "keep_pinned",
  "keep_recent",
  "summarize",
  "drop_redundant",
] as const;

export const MAX_COMPACTION_PINNED_STEPS = 50;
export const DEFAULT_KEEP_RECENT_STEPS = 8;
export const MIN_KEEP_RECENT_STEPS = 2;
export const MAX_KEEP_RECENT_STEPS = 40;
export const MIN_TARGET_RATIO = 0.1;
export const MAX_TARGET_RATIO = 0.9;

/** GET /agent/sessions/:sessionId/compaction/preview 查询参数。 */
export class CompactionPreviewQueryDto {
  @ApiPropertyOptional({
    description:
      "压缩后目标上下文 token 占比（0.1–0.9）；缺省时按 keepRecentSteps 与置顶规则全量预览",
    minimum: MIN_TARGET_RATIO,
    maximum: MAX_TARGET_RATIO,
    example: 0.5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(MIN_TARGET_RATIO)
  @Max(MAX_TARGET_RATIO)
  targetRatio?: number;

  @ApiPropertyOptional({
    description: "尾部至少保留的最近步骤数（2–40，默认 8；按工具调用组对齐）",
    minimum: MIN_KEEP_RECENT_STEPS,
    maximum: MAX_KEEP_RECENT_STEPS,
    default: DEFAULT_KEEP_RECENT_STEPS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_KEEP_RECENT_STEPS)
  @Max(MAX_KEEP_RECENT_STEPS)
  keepRecentSteps?: number;
}

/** 单条步骤的压缩干跑预览明细。 */
export class CompactionPreviewStepDto {
  @ApiProperty({ format: "uuid", description: "步骤唯一编号" })
  stepId: string;

  @ApiProperty({ description: "会话内递增步骤序号（从 1 开始）" })
  seq: number;

  @ApiProperty({
    description: "步骤消息角色（system / user / assistant / tool）",
  })
  role: string;

  @ApiProperty({
    description:
      "步骤语义类型（system / user_message / assistant_message / tool_call / tool_result / compaction_summary）",
  })
  kind: string;

  @ApiProperty({
    description: "已脱敏的单行摘要预览文本",
  })
  preview: string;

  @ApiProperty({ description: "该步估算 token 数（中英文混排启发式口径）" })
  estimatedTokens: number;

  @ApiProperty({ description: "是否被用户显式置顶保留" })
  pinned: boolean;

  @ApiProperty({
    enum: COMPACTION_DISPOSITIONS,
    description:
      "压缩处置：keep_pinned（置顶/系统锚定）| keep_recent（近期窗口保留）| summarize（纳入结构化摘要）| drop_redundant（冗余/空步丢弃）",
  })
  disposition: CompactionDisposition;
}

/** GET /agent/sessions/:sessionId/compaction/preview 响应体。 */
export class CompactionPreviewResponseDto {
  @ApiProperty({ format: "uuid", description: "会话编号" })
  sessionId: string;

  @ApiProperty({ description: "会话当前步骤总数" })
  totalSteps: number;

  @ApiProperty({ description: "压缩前总估算 token" })
  estimatedTokensBefore: number;

  @ApiProperty({ description: "压缩后总估算 token（含摘要检查点开销）" })
  estimatedTokensAfter: number;

  @ApiProperty({ description: "预计节省的 token 数（非负）" })
  estimatedSavedTokens: number;

  @ApiProperty({
    description: "预计节省比例百分比（0–100，保留一位小数）",
    example: 42.5,
  })
  estimatedSavingsPct: number;

  @ApiProperty({
    type: [String],
    description: "当前会话内有效置顶的步骤 UUID 列表（上限 50）",
  })
  pinnedStepIds: string[];

  @ApiProperty({
    type: [CompactionPreviewStepDto],
    description: "按 seq 升序排列的逐步骤压缩处置明细",
  })
  steps: CompactionPreviewStepDto[];
}

/** PUT /agent/sessions/:sessionId/compaction/pins 请求体。 */
export class UpdateCompactionPinsDto {
  @ApiProperty({
    type: [String],
    description:
      "需要置顶保留的步骤 UUID 列表（上限 50 个，必须属于当前会话；空数组表示清空置顶）",
    maxItems: MAX_COMPACTION_PINNED_STEPS,
  })
  @IsArray()
  @ArrayMaxSize(MAX_COMPACTION_PINNED_STEPS)
  @IsUuidShape({ each: true })
  pinnedStepIds: string[];
}

/** PUT /agent/sessions/:sessionId/compaction/pins 响应体。 */
export class UpdateCompactionPinsResponseDto {
  @ApiProperty({ format: "uuid", description: "会话编号" })
  sessionId: string;

  @ApiProperty({
    type: [String],
    description: "已去重并持久化的置顶步骤 UUID 列表",
  })
  pinnedStepIds: string[];
}

/** POST /agent/sessions/:sessionId/compaction/apply 请求体。 */
export class ApplyCompactionDto {
  @ApiPropertyOptional({
    description: "尾部至少保留的最近步骤数（2–40，默认 8）",
    minimum: MIN_KEEP_RECENT_STEPS,
    maximum: MAX_KEEP_RECENT_STEPS,
    default: DEFAULT_KEEP_RECENT_STEPS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_KEEP_RECENT_STEPS)
  @Max(MAX_KEEP_RECENT_STEPS)
  keepRecentSteps?: number;

  @ApiPropertyOptional({
    description:
      "是否仅干跑预览而不落库（默认 true；显式传入 false 才写入压缩检查点与元数据）",
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

/** POST /agent/sessions/:sessionId/compaction/apply 响应体。 */
export class ApplyCompactionResponseDto {
  @ApiProperty({ format: "uuid", description: "会话编号" })
  sessionId: string;

  @ApiProperty({ description: "本次请求是否为干跑模式" })
  dryRun: boolean;

  @ApiProperty({ description: "被纳入结构化压缩摘要的步骤条数" })
  summarizedStepCount: number;

  @ApiProperty({
    description: "保留步骤条数（keep_pinned + keep_recent 合计）",
  })
  keptStepCount: number;

  @ApiProperty({ description: "预计节省的 token 数" })
  estimatedSavedTokens: number;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description:
      "dryRun=false 且存在摘要步骤时新生成的压缩检查点步骤 UUID；否则为 null",
  })
  summaryStepId: string | null;
}
