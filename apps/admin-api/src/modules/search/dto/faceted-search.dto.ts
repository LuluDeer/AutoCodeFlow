import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  FACETED_DEFAULT_LIMIT,
  FACETED_KINDS,
  FACETED_MAX_LIMIT,
  type FacetedKind,
} from "../search-facets.util";
import {
  FACETED_DEGRADATION_REASONS,
  FACETED_DEGRADATION_REPAIRS,
  FACETED_DEGRADATION_SEVERITIES,
  type FacetedDegradationReason,
  type FacetedDegradationRepair,
  type FacetedDegradationSeverity,
} from "../search-degradation.util";

/**
 * `GET /search/faceted` 查询参数 DTO。
 *
 * `q` 允许携带内联分面（如 `kind:session status:failed after:2026-01-01 超时`）
 * 或纯自由文本；也可在传入 `kinds` 时省略 `q` 按类型筛选最近条目。
 */
export class FacetedSearchQueryDto {
  @ApiPropertyOptional({
    description:
      "搜索查询串，支持内联分面：kind: / after: / before: / status: / tag: / emp: / in: 与自由文本关键词",
    example: "kind:kb tag:prod 报销",
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  q?: string;

  @ApiPropertyOptional({
    description:
      "显式资源类型白名单（逗号分隔：session,kb,sop,task,employee,artifact）；与 q 内 kind: 同时提供时取交集",
    example: "session,kb,sop",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  kinds?: string;

  @ApiPropertyOptional({
    description: "返回结果上限（1..50，默认 20）",
    default: FACETED_DEFAULT_LIMIT,
    minimum: 1,
    maximum: FACETED_MAX_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(FACETED_MAX_LIMIT)
  limit?: number;
}

/** 已解析的结构化分面回显。 */
export class ParsedSearchFacetsDto {
  @ApiProperty({
    enum: [...FACETED_KINDS],
    isArray: true,
    description: "生效的资源类型列表",
  })
  kinds: FacetedKind[];

  @ApiPropertyOptional({
    description: "起始日期分面（YYYY-MM-DD）",
    example: "2026-01-01",
  })
  after?: string;

  @ApiPropertyOptional({
    description: "截止日期分面（YYYY-MM-DD）",
    example: "2026-12-31",
  })
  before?: string;

  @ApiPropertyOptional({
    description: "主状态分面（规范化小写）",
    example: "published",
  })
  status?: string;

  @ApiProperty({
    type: [String],
    description: "标签分面列表（多值取交集）",
  })
  tags: string[];

  @ApiPropertyOptional({
    description: "数字员工筛选词",
    example: "财务小美",
  })
  emp?: string;

  @ApiPropertyOptional({
    description: "项目或知识库目录范围（来自 in: 分面）",
    example: "Default",
  })
  inScope?: string;

  @ApiProperty({
    description: "剥离内联分面后的自由文本关键词",
  })
  keywords: string;
}

/** 统一分面搜索单条命中结果。 */
export class FacetedSearchItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: [...FACETED_KINDS] })
  kind: FacetedKind;

  @ApiProperty({ description: "展示标题" })
  title: string;

  @ApiProperty({ description: "命中的上下文摘要（可能为空串）" })
  snippet: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "实体状态（如 active / published / failed 等）",
  })
  status?: string | null;

  @ApiProperty({ description: "ISO-8601 更新时间（产物为创建时间）" })
  updatedAt: string;

  @ApiProperty({ description: "前端可直达路由路径" })
  route: string;

  @ApiPropertyOptional({
    type: [String],
    description: "关联标签列表",
  })
  tags?: string[];

  @ApiPropertyOptional({
    description: "跨源相关性得分（越高越靠前）",
  })
  score?: number;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "来源附加元数据（目录、项目名、文件大小等）",
  })
  metadata?: Record<string, unknown>;
}

/** 单个检索源的降级事实（原因 / 严重度 / 可执行修复动作）。 */
export class FacetedSearchDegradationDto {
  @ApiProperty({ description: "降级的资源类型", example: "kb" })
  kind: string;

  @ApiProperty({
    enum: FACETED_DEGRADATION_REASONS,
    description:
      "稳定原因短码（timeout=查询超时；source_query_failed=源查询失败）",
  })
  reason: FacetedDegradationReason;

  @ApiProperty({
    enum: FACETED_DEGRADATION_SEVERITIES,
    description: "严重度（warning=瞬时、可重试；degraded=结果不完整）",
  })
  severity: FacetedDegradationSeverity;

  @ApiProperty({
    enum: FACETED_DEGRADATION_REPAIRS,
    description: "可执行的恢复动作（retry=重跑同一搜索）",
  })
  repair: FacetedDegradationRepair;
}

/** `GET /search/faceted` 响应信封。 */
export class FacetedSearchResponseDto {
  @ApiProperty({ description: "原始搜索串（trim 后回显）" })
  query: string;

  @ApiProperty({ type: ParsedSearchFacetsDto })
  parsedFacets: ParsedSearchFacetsDto;

  @ApiProperty({ type: [FacetedSearchItemDto] })
  items: FacetedSearchItemDto[];

  @ApiProperty({
    description: "各源候选命中总数（大于 items.length 时表示已按 limit 截断）",
  })
  total: number;

  @ApiProperty({
    type: "object",
    additionalProperties: { type: "number" },
    description: "按资源类型统计的命中条数",
  })
  countsByKind: Partial<Record<FacetedKind, number>>;

  @ApiProperty({
    type: [String],
    description: "查询失败被安全降级的资源类型列表（其它类型照常返回）",
  })
  degradedKinds: string[];

  @ApiPropertyOptional({
    type: [FacetedSearchDegradationDto],
    description:
      "结构化降级事实（kind/reason/severity/repair）；全源正常时为 []。与 degradedKinds 并存，旧客户端可继续只读 degradedKinds",
  })
  degradations?: FacetedSearchDegradationDto[];
}

/** 单个分面语法提示项。 */
export class SearchFacetTokenDto {
  @ApiProperty({ example: "kind:" })
  token: string;

  @ApiProperty({ example: "资源类型" })
  label: string;

  @ApiProperty({ example: "kind:session" })
  example: string;

  @ApiProperty({
    example:
      "限定资源类型：session / kb / sop / task / employee / artifact（可重复或逗号分隔）",
  })
  description: string;
}

/** `GET /search/facets` 响应信封。 */
export class SearchFacetsCatalogResponseDto {
  @ApiProperty({ type: [SearchFacetTokenDto] })
  facets: SearchFacetTokenDto[];
}
