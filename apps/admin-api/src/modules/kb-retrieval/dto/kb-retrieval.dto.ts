import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  MAX_QUERY_CHARS,
  MAX_QUERY_TERMS,
  MAX_SNIPPET_CHARS,
} from "../kb-retrieval.util";

/** 检索 / 问答公共请求体（`POST /api/kb-retrieval/query|answer`）。 */
export class KbRetrievalQueryDto {
  @ApiProperty({
    description: "检索问题（1..500 字符；中文按 2-gram、英文按空格分词）",
    maxLength: MAX_QUERY_CHARS,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_QUERY_CHARS)
  query: string;

  @ApiPropertyOptional({
    type: [String],
    description: "可选：限定检索的文档 ID 列表（最多 20 个，仍受可见性收口）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  docIds?: string[];

  @ApiPropertyOptional({
    description: "返回引用数量上限，1..20，默认 5",
    minimum: 1,
    maximum: 20,
    default: 5,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number;
}

/** 分块锚点（重建结果里回传，供前端定位展开）。 */
export class KbChunkAnchorDto {
  @ApiProperty({
    description: "段落序号（从 1 递增，引用卡片显示 p<ordinal>）",
  })
  ordinal: number;

  @ApiProperty({ description: "原文起始偏移（UTF-16 码元）" })
  startOffset: number;

  @ApiProperty({ description: "原文结束偏移（UTF-16 码元，不含）" })
  endOffset: number;
}

/** 重建分块结果。 */
export class RebuildChunksResultDto {
  @ApiProperty({ description: "文档 ID" })
  docId: string;

  @ApiProperty({ description: "重建后的分块数量" })
  chunkCount: number;

  @ApiProperty({ type: [KbChunkAnchorDto], description: "分块原文区间锚点" })
  chunks: KbChunkAnchorDto[];
}

/** 带编号的引用溯源卡片（编号从 1 递增，与答案内联 [n] 对应）。 */
export class KbRetrievalCitationDto {
  @ApiProperty({ description: "引用编号（从 1 递增，与答案中的 [n] 对应）" })
  citationNo: number;

  @ApiProperty({ description: "来源文档 ID" })
  docId: string;

  @ApiProperty({ description: "来源文档标题" })
  title: string;

  @ApiProperty({ description: "来源分块 ID" })
  chunkId: string;

  @ApiProperty({ description: "段落序号（从 1 递增）" })
  ordinal: number;

  @ApiProperty({ description: "匹配片段（≤240 字符，前后可能带省略号）" })
  snippet: string;

  @ApiProperty({ description: "分块在原文中的起始偏移" })
  startOffset: number;

  @ApiProperty({ description: "分块在原文中的结束偏移（不含）" })
  endOffset: number;

  @ApiProperty({ description: "关键词命中数评分（含标题加权）" })
  score: number;
}

/** 查询结果：仅返回带编号的引用卡片，不生成自然语言。 */
export class KbRetrievalQueryResultDto {
  @ApiProperty({
    type: [KbRetrievalCitationDto],
    description: "按评分倒序排列的带编号引用卡片",
  })
  citations: KbRetrievalCitationDto[];
}

/** 问答结果：无命中时 grounded=false 且 answer 为固定兜底文案，绝不编造。 */
export class KbRetrievalAnswerResultDto {
  @ApiProperty({ description: "仅拼接命中片段并附 [n] 编号的回答" })
  answer: string;

  @ApiProperty({
    type: [KbRetrievalCitationDto],
    description: "与 [n] 对应的引用卡片",
  })
  citations: KbRetrievalCitationDto[];

  @ApiProperty({ description: "是否命中可引用知识内容" })
  grounded: boolean;
}

export const KB_RETRIEVAL_DEFAULT_LIMIT = 5;
export const KB_RETRIEVAL_NO_GROUNDING_ANSWER = "未找到可引用的知识内容";
export const KB_RETRIEVAL_MAX_TERMS = MAX_QUERY_TERMS;
export const KB_RETRIEVAL_SNIPPET_CHARS = MAX_SNIPPET_CHARS;
