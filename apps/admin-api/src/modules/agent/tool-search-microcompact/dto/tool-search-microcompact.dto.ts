import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  BM25_DEFAULT_LIMIT,
  BM25_MAX_LIMIT,
  BM25_MIN_LIMIT,
} from "../bm25-tool-index.util";
import {
  DEFAULT_KEEP_RECENT_TOOL_RESULTS,
  DEFAULT_MIN_TOKEN_SAVINGS,
  MAX_KEEP_RECENT_TOOL_RESULTS,
  MAX_MICROCOMPACT_PINNED_STEPS,
  MAX_TOKEN_SAVINGS_CEILING,
  MIN_KEEP_RECENT_TOOL_RESULTS,
  MIN_TOKEN_SAVINGS_FLOOR,
} from "../lossless-microcompact.util";

export const BM25_MAX_INLINE_TOOLS = 500;
export const BM25_MAX_QUERY_LENGTH = 500;

/** Inline tool descriptor optionally supplied in `POST /agent/context-tools/search-bm25`. */
export class Bm25CatalogToolInputDto {
  @ApiProperty({
    description: "工具名称（支持 camelCase / snake_case / hyphenated / CJK）",
    example: "get_execution_logs",
    maxLength: 200,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name: string;

  @ApiPropertyOptional({
    description: "所属 MCP 服务器标识（省略时默认 inline）",
    example: "mcp-ops-server",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  serverId?: string;

  @ApiPropertyOptional({
    description: "所属 MCP 服务器人类可读名",
    example: "ops-observability",
    nullable: true,
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  serverName?: string | null;

  @ApiPropertyOptional({
    description: "工具功能描述",
    nullable: true,
    maxLength: 4000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @ApiPropertyOptional({
    description: "工具参数 JSON Schema（将递归索引属性名与描述，深度上限 5）",
    type: Object,
    nullable: true,
  })
  @IsOptional()
  @IsObject()
  inputSchema?: Record<string, unknown> | null;

  @ApiPropertyOptional({
    description: "工具是否声明为只读（readOnlyHint）",
  })
  @IsOptional()
  @IsBoolean()
  readOnlyHint?: boolean;
}

/** `POST /agent/context-tools/search-bm25` 请求体。 */
export class SearchToolsBm25Dto {
  @ApiProperty({
    description:
      "BM25 检索查询词（支持 camelCase、snake_case、连字符与中文双字切分）",
    example: "execution logs branchName",
    maxLength: BM25_MAX_QUERY_LENGTH,
  })
  @IsString()
  @MaxLength(BM25_MAX_QUERY_LENGTH)
  query: string;

  @ApiPropertyOptional({
    description:
      "可选按 MCP 服务器 ID 过滤（不传则检索全部已启用服务器或全部 inline 工具）",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  serverId?: string;

  @ApiPropertyOptional({
    description: "返回结果条数上限（1–30，默认 8）",
    minimum: BM25_MIN_LIMIT,
    maximum: BM25_MAX_LIMIT,
    default: BM25_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(BM25_MIN_LIMIT)
  @Max(BM25_MAX_LIMIT)
  limit?: number;

  @ApiPropertyOptional({
    description:
      "可选自定义待检索工具目录（上限 500 条）；省略时直接检索当前已启用的 MCP 服务器缓存工具",
    type: [Bm25CatalogToolInputDto],
    maxItems: BM25_MAX_INLINE_TOOLS,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BM25_MAX_INLINE_TOOLS)
  @ValidateNested({ each: true })
  @Type(() => Bm25CatalogToolInputDto)
  tools?: Bm25CatalogToolInputDto[];
}

/** 单条 BM25 工具匹配结果。 */
export class Bm25ToolMatchDto {
  @ApiProperty({ description: "工具名称" })
  name: string;

  @ApiProperty({ description: "所属 MCP 服务器标识" })
  serverId: string;

  @ApiProperty({ description: "Okapi BM25 综合相关性得分（含精确名加权）" })
  score: number;

  @ApiProperty({
    type: [String],
    description: "命中的检索词元（unigrams / bigrams）",
  })
  matchedTokens: string[];

  @ApiPropertyOptional({
    description: "工具功能描述",
    nullable: true,
  })
  description: string | null;

  @ApiProperty({
    type: Object,
    description: "工具参数 JSON Schema",
  })
  inputSchema: Record<string, unknown>;
}

/** `POST /agent/context-tools/search-bm25` 响应体。 */
export class SearchToolsBm25ResponseDto {
  @ApiProperty({ description: "归一化后的检索词" })
  query: string;

  @ApiProperty({ description: "参与本次 BM25 建索引的工具总数" })
  totalIndexed: number;

  @ApiProperty({
    type: [Bm25ToolMatchDto],
    description: "按 BM25 得分降序排列的匹配工具列表",
  })
  matches: Bm25ToolMatchDto[];

  @ApiPropertyOptional({
    description:
      "有界 Levenshtein 拼写纠错建议工具名（精确命中或超出编辑距离阈值时为 null）",
    nullable: true,
  })
  nearestSuggestion: string | null;
}

/** `POST /agent/context-tools/sessions/:sessionId/microcompact-preview` 请求体。 */
export class MicrocompactPreviewDto {
  @ApiPropertyOptional({
    description: "尾部保留不清理的最近工具结果条数（0–100，默认 5）",
    minimum: MIN_KEEP_RECENT_TOOL_RESULTS,
    maximum: MAX_KEEP_RECENT_TOOL_RESULTS,
    default: DEFAULT_KEEP_RECENT_TOOL_RESULTS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_KEEP_RECENT_TOOL_RESULTS)
  @Max(MAX_KEEP_RECENT_TOOL_RESULTS)
  keepRecentToolResults?: number;

  @ApiPropertyOptional({
    description:
      "触发 Stage-1 墓碑替换的最小预计 token 节省门槛（0–100000，默认 256）",
    minimum: MIN_TOKEN_SAVINGS_FLOOR,
    maximum: MAX_TOKEN_SAVINGS_CEILING,
    default: DEFAULT_MIN_TOKEN_SAVINGS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_TOKEN_SAVINGS_FLOOR)
  @Max(MAX_TOKEN_SAVINGS_CEILING)
  minTokenSavings?: number;

  @ApiPropertyOptional({
    type: [String],
    description:
      "额外临时置顶保留的步骤 UUID 列表（上限 50，将与会话 contextJson.compactionPinnedStepIds 合并）",
    maxItems: MAX_MICROCOMPACT_PINNED_STEPS,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_MICROCOMPACT_PINNED_STEPS)
  @IsUuidShape({ each: true })
  pinnedStepIds?: string[];
}

/** 单条 Stage-1 无损微压缩墓碑明细。 */
export class MicrocompactTombstoneDto {
  @ApiProperty({ format: "uuid", description: "被替换的工具结果步骤 UUID" })
  stepId: string;

  @ApiProperty({ description: "会话内步骤序号" })
  seq: number;

  @ApiPropertyOptional({
    description: "关联的 LLM tool_call_id",
    nullable: true,
  })
  toolCallId: string | null;

  @ApiProperty({ description: "识别到的只读工具名" })
  toolName: string;

  @ApiProperty({ description: "原工具输出估算 token 数" })
  originalTokens: number;

  @ApiProperty({ description: "墓碑占位文本估算 token 数" })
  tombstoneTokens: number;

  @ApiProperty({ description: "该步净节省 token 数" })
  savedTokens: number;

  @ApiProperty({
    description: "替换后的紧凑墓碑占位文本",
    example:
      "[Old read-only tool output cleared (~420 tokens); re-invoke if needed]",
  })
  tombstone: string;
}

/** `POST /agent/context-tools/sessions/:sessionId/microcompact-preview` 响应体。 */
export class MicrocompactPreviewResponseDto {
  @ApiProperty({ format: "uuid", description: "会话编号" })
  sessionId: string;

  @ApiProperty({ description: "会话步骤总数" })
  totalSteps: number;

  @ApiProperty({ description: "符合清理条件的过期只读工具结果条数" })
  eligibleCount: number;

  @ApiProperty({
    description:
      "达到节省门槛后实际将被墓碑替换的条数（未达 minTokenSavings 时为 0）",
  })
  clearedCount: number;

  @ApiProperty({ description: "因属于错误/异常输出而被严格保留的条数" })
  preservedErrorCount: number;

  @ApiProperty({ description: "因步骤置顶而被严格保留的条数" })
  preservedPinnedCount: number;

  @ApiProperty({ description: "微压缩前会话估算总 token 数" })
  estimatedTokensBefore: number;

  @ApiProperty({ description: "微压缩后会话估算总 token 数" })
  estimatedTokensAfter: number;

  @ApiProperty({ description: "预计净节省 token 数（未达门槛时为 0）" })
  estimatedSavedTokens: number;

  @ApiProperty({
    description: "预计节省量是否达到 minTokenSavings 门槛（默认 256）",
  })
  meetsThreshold: boolean;

  @ApiProperty({
    type: [MicrocompactTombstoneDto],
    description:
      "达到门槛时生成的全部只读工具输出墓碑清单（未达门槛时为空数组）",
  })
  tombstones: MicrocompactTombstoneDto[];
}
