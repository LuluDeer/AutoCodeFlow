import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { SEARCH_TYPES, type SearchType } from "../search.constants";

/** 单条搜索结果。 */
export class SearchItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ description: "展示标题（缺失时由服务层回填可读兜底）" })
  title: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "副标题（描述 / 目录 / 状态等，可为空）",
  })
  subtitle: string | null;

  @ApiProperty({ description: "前端目标页路径（只用已存在的路由）" })
  href: string;

  @ApiProperty()
  updatedAt: Date;
}

/** 一个资源类型的分组结果。 */
export class SearchGroupDto {
  @ApiProperty({ enum: [...SEARCH_TYPES] })
  type: SearchType;

  @ApiProperty({ description: "服务端中文兜底标签；前端按 type 走自己的 i18n" })
  label: string;

  @ApiProperty({ type: [SearchItemDto] })
  items: SearchItemDto[];
}

/** `GET /search` 响应信封。 */
export class SearchResultDto {
  @ApiProperty({ description: "归一化后的关键词（用于回显）" })
  query: string;

  @ApiProperty({
    type: [SearchGroupDto],
    description: "按白名单顺序返回的非空分组；无命中的分组不出现",
  })
  groups: SearchGroupDto[];

  @ApiProperty({
    description: "是否有分组命中超过 limit（每组至多返回 limit 条）",
  })
  truncated: boolean;
}

/** 轻量建议条目（无副标题 / 时间，供下拉直接渲染）。 */
export class SearchSuggestItemDto {
  @ApiProperty({ enum: [...SEARCH_TYPES] })
  type: SearchType;

  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  href: string;
}

/** `GET /search/suggest` 响应信封。 */
export class SearchSuggestResultDto {
  @ApiProperty()
  query: string;

  @ApiProperty({ type: [SearchSuggestItemDto] })
  items: SearchSuggestItemDto[];

  @ApiProperty({ description: "是否有类型命中超过 limit" })
  truncated: boolean;
}
