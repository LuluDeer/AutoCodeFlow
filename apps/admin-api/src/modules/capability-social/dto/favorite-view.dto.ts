import { ApiProperty } from "@nestjs/swagger";

/** 收藏 / 取消收藏的回执（幂等：重复操作同形返回）。 */
export class CapabilityFavoriteStateDto {
  @ApiProperty({ description: "操作后的收藏状态", example: true })
  favorited: boolean;
}

/**
 * 「我收藏的能力」列表项。
 *
 * 只带市场卡片需要的最小投影（key/label/kind/visibility）+ 收藏时刻：列表页不
 * 重复下发 manifest/scope，详情走 `GET /api/capabilities/:key`。
 */
export class MyFavoriteCapabilityDto {
  @ApiProperty({ description: "能力稳定标识", example: "browser" })
  key: string;

  @ApiProperty({ description: "能力展示名", example: "Browser" })
  label: string;

  @ApiProperty({
    description: "能力类型：skill | mcp | agent | provider | template",
    example: "skill",
  })
  kind: string;

  @ApiProperty({
    description: "可见性：global | project | private",
    example: "global",
  })
  visibility: string;

  @ApiProperty({ type: Date, description: "收藏时间（ISO 8601）" })
  favoritedAt: Date;
}

/** `GET /api/me/favorite-capabilities` 的响应信封。 */
export class PaginatedMyFavoriteListDto {
  @ApiProperty({ type: [MyFavoriteCapabilityDto] })
  items: MyFavoriteCapabilityDto[];

  @ApiProperty({
    description: "可见的收藏总数（收藏后能力变为不可见的项不计入）",
  })
  total: number;
}
