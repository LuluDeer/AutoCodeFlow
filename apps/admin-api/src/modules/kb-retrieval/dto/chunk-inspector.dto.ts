import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

/** 检视查询最大字符数。 */
export const INSPECT_MAX_QUERY_CHARS = 1000;

/** 检视限定文档 ID 数量上限。 */
export const INSPECT_MAX_DOC_IDS = 50;

/** 检视默认与最大返回分块数。 */
export const INSPECT_DEFAULT_TOP_K = 8;
export const INSPECT_MAX_TOP_K = 30;

/** 检视默认分数门槛与融合权重。 */
export const INSPECT_DEFAULT_MIN_SCORE = 0;
export const INSPECT_DEFAULT_VECTOR_WEIGHT = 0.55;
export const INSPECT_DEFAULT_LEXICAL_WEIGHT = 0.45;
export const INSPECT_DEFAULT_INCLUDE_UNREVIEWED_PENALTY = true;

/** 检视实际执行的打分模式。 */
export type ChunkInspectorMode = "hybrid" | "lexical_fallback";

/** 交互式 RAG 分块与重排检视请求体（`POST /api/kb-retrieval/inspect`）。 */
export class InspectKbRetrievalDto {
  @ApiProperty({
    description:
      "检索查询语句（1..1000 字符；支持中文 2-gram 与英文/数字词法分词）",
    minLength: 1,
    maxLength: INSPECT_MAX_QUERY_CHARS,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(INSPECT_MAX_QUERY_CHARS)
  query: string;

  @ApiPropertyOptional({
    description:
      "可选：按项目 ID 范围过滤（仍受调用者项目成员与文档可见性约束）",
    format: "uuid",
  })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      "可选：限定检视的知识文档 UUID 列表（最多 50 个，仍受可见性收口）",
    maxItems: INSPECT_MAX_DOC_IDS,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(INSPECT_MAX_DOC_IDS)
  @IsUUID(undefined, { each: true })
  kbDocIds?: string[];

  @ApiPropertyOptional({
    description: "返回分块上限（1..30，默认 8）",
    minimum: 1,
    maximum: INSPECT_MAX_TOP_K,
    default: INSPECT_DEFAULT_TOP_K,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(INSPECT_MAX_TOP_K)
  topK?: number;

  @ApiPropertyOptional({
    description: "最终综合得分下限（0..1，默认 0）",
    minimum: 0,
    maximum: 1,
    default: INSPECT_DEFAULT_MIN_SCORE,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  minScore?: number;

  @ApiPropertyOptional({
    description: "向量余弦相似度融合权重（0..1，默认 0.55）",
    minimum: 0,
    maximum: 1,
    default: INSPECT_DEFAULT_VECTOR_WEIGHT,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  vectorWeight?: number;

  @ApiPropertyOptional({
    description: "词法 BM25/覆盖率融合权重（0..1，默认 0.45）",
    minimum: 0,
    maximum: 1,
    default: INSPECT_DEFAULT_LEXICAL_WEIGHT,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  lexicalWeight?: number;

  @ApiPropertyOptional({
    description:
      "是否对「未复审且超 30 天未更新」文档应用 0.5 新鲜度降权（默认 true）",
    default: INSPECT_DEFAULT_INCLUDE_UNREVIEWED_PENALTY,
  })
  @IsOptional()
  @IsBoolean()
  includeUnreviewedPenalty?: boolean;
}

/** 分块各维度得分与乘子明细。 */
export class ChunkInspectorScoresDto {
  @ApiProperty({ description: "综合最终得分（0..1）" })
  finalScore: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "向量余弦相似度得分（0..1）；未启用或回退纯词法时为 null",
  })
  vectorScore: number | null;

  @ApiProperty({ description: "词法 BM25 与词项覆盖综合得分（0..1）" })
  lexicalScore: number;

  @ApiProperty({
    description:
      "新鲜度乘子（开启未复审降权且未复审超 30 天时为 0.5，其余为 1.0）",
  })
  freshnessMultiplier: number;

  @ApiProperty({
    description:
      "敏感级乘子（普通/内部或管理员未遮罩为 1.0；非管理员机密遮罩为 0.85）",
  })
  sensitivityMultiplier: number;
}

/** 单条分块检视结果。 */
export class InspectedChunkDto {
  @ApiProperty({ description: "分块 ID" })
  chunkId: string;

  @ApiProperty({ description: "所属知识文档 ID" })
  docId: string;

  @ApiProperty({ description: "所属知识文档标题" })
  docTitle: string;

  @ApiProperty({ description: "分块序号（段落 ordinal，从 1 递增）" })
  chunkIndex: number;

  @ApiProperty({
    description:
      "文档敏感级（public | internal | confidential；NULL 归一为 internal）",
  })
  sensitivity: string;

  @ApiProperty({
    description:
      "是否已触发机密级脱敏遮罩（非管理员查看 confidential 文档时为 true）",
  })
  isMasked: boolean;

  @ApiProperty({
    description: "命中上下文片段（机密遮罩时返回安全摘要，绝不泄露原文）",
  })
  snippet: string;

  @ApiProperty({
    type: [String],
    description: "在该分块或文档标题中命中的归一化检索词",
  })
  matchedTerms: string[];

  @ApiProperty({
    type: ChunkInspectorScoresDto,
    description: "分块得分拆解明细",
  })
  scores: ChunkInspectorScoresDto;

  @ApiProperty({ description: "原分块字符长度（UTF-16 码元）" })
  charCount: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "最近人工复审通过时间（ISO-8601）；从未复审为 null",
  })
  reviewedAt: string | null;
}

/** 交互式 RAG 分块与重排检视响应体。 */
export class InspectKbRetrievalResultDto {
  @ApiProperty({ description: "本次检视的查询语句（已去除首尾空白）" })
  query: string;

  @ApiProperty({
    type: [String],
    description: "归一化分词结果（去重保序）",
  })
  normalizedTerms: string[];

  @ApiProperty({ description: "本次检视服务端耗时（毫秒）" })
  elapsedMs: number;

  @ApiProperty({
    enum: ["hybrid", "lexical_fallback"],
    description: "本次检视执行的打分模式",
  })
  mode: ChunkInspectorMode;

  @ApiProperty({ description: "权限过滤后参与评分的候选分块总数" })
  candidateCount: number;

  @ApiProperty({ description: "经 minScore 与 topK 过滤后实际返回的分块数" })
  returnedCount: number;

  @ApiProperty({
    type: [InspectedChunkDto],
    description: "按最终得分降序排列的分块检视明细",
  })
  chunks: InspectedChunkDto[];
}
