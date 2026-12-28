import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

/** POST /agent/sessions/:id/compactions/run 的请求体。 */
export class RunCompactionDto {
  @ApiPropertyOptional({
    description: "调用方（LLM）生成的摘要文本；缺省用确定性 fallback 摘要",
  })
  @IsOptional()
  @IsString()
  @MaxLength(50_000)
  summaryText?: string;

  @ApiPropertyOptional({ description: "生成摘要的模型标识（可空）" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  model?: string;

  @ApiPropertyOptional({ description: "只计算计划，不写账本" })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ description: "阈值比例 (0,1]，默认 0.8" })
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(1)
  thresholdRatio?: number;

  @ApiPropertyOptional({ description: "至少保留的尾部消息条数，默认 8" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  retainTail?: number;
}

/** GET /agent/sessions/:id/compactions 的查询参数（分页可选）。 */
export class ListCompactionsQueryDto {
  @ApiPropertyOptional({ description: "最多返回条数（默认全部）" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ description: "跳过条数（默认 0）" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** 压缩账本一行（GET list / POST run 的响应视图）。 */
export class CompactionViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ description: "被摘要替换的区间首 seq" })
  startSeq: number;

  @ApiProperty({ description: "被摘要替换的区间尾 seq" })
  endSeq: number;

  @ApiProperty({ type: [Number], description: "被 shadow 的 seq 列表" })
  shadowedSeqs: number[];

  @ApiProperty()
  summaryText: string;

  @ApiProperty()
  tokenBefore: number;

  @ApiProperty()
  tokenAfter: number;

  @ApiPropertyOptional({ nullable: true })
  model: string | null;

  @ApiProperty({ description: "状态（默认 ok）" })
  status: string;

  @ApiPropertyOptional({ nullable: true })
  createdBy: string | null;

  @ApiProperty()
  createdAt: Date;
}

export class CompactionListResponseDto {
  @ApiProperty({ type: [CompactionViewDto] })
  items: CompactionViewDto[];

  @ApiProperty()
  total: number;
}

export class CompactionPlanDto {
  @ApiProperty()
  needed: boolean;

  @ApiPropertyOptional({ nullable: true })
  startSeq: number | null;

  @ApiPropertyOptional({ nullable: true })
  endSeq: number | null;

  @ApiProperty({ type: [Number] })
  shadowedSeqs: number[];

  @ApiProperty()
  tokenBefore: number;

  @ApiProperty()
  tokenAfter: number;

  @ApiProperty()
  thresholdTokens: number;

  @ApiProperty({ type: [Number] })
  retainedSeqs: number[];

  @ApiPropertyOptional({ nullable: true })
  reason: string | null;
}

export class CompactionRunResponseDto {
  @ApiProperty({ enum: ["compacted", "skipped", "dry_run"] })
  status: string;

  @ApiProperty()
  skipped: boolean;

  @ApiPropertyOptional({ nullable: true })
  reason: string | null;

  @ApiProperty({ type: CompactionPlanDto })
  plan: CompactionPlanDto;

  @ApiPropertyOptional({ type: CompactionViewDto, nullable: true })
  compaction: CompactionViewDto | null;

  @ApiProperty()
  dryRun: boolean;
}
