import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * R38 / P1-1：一条评价的读模型。
 *
 * **不回 `userId`**：读面只对外暴露"谁说的"的人类可读名（`userName`），不把用户
 * 主键下发给任意登录者——市场列表是全员可见面，内部 id 没有消费方，下发只是把
 * 用户标识变成可枚举的关联键。
 */
export class CapabilityReviewViewDto {
  @ApiProperty({ description: "评价标识" })
  id: string;

  @ApiProperty({ description: "评分 1..5", minimum: 1, maximum: 5, example: 4 })
  rating: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "一句话评论；没有就为 null",
  })
  comment: string | null;

  @ApiProperty({
    description: "评价人显示名（users.username；账号已删则回落「匿名」）",
    example: "alice",
  })
  userName: string;

  @ApiProperty({ type: Date, description: "首次评价时间（ISO 8601）" })
  createdAt: Date;

  @ApiProperty({ type: Date, description: "最近一次覆盖时间（ISO 8601）" })
  updatedAt: Date;
}

/**
 * 一个能力的**全量**评价摘要（不受分页影响）。
 *
 * `averageRating` 保留两位小数，0 条时给 0（而不是 null）：前端渲染星星时不必
 * 再区分"没有分"与"0 分"，"有没有人评"由 `count` 表达。
 */
export class CapabilityReviewSummaryDto {
  @ApiProperty({ description: "该能力的评价总数", example: 3 })
  count: number;

  @ApiProperty({ description: "平均分（两位小数；0 条时为 0）", example: 4.33 })
  averageRating: number;
}

/** `GET /api/capabilities/:key/reviews` 的响应信封。 */
export class PaginatedReviewListDto {
  @ApiProperty({ type: [CapabilityReviewViewDto] })
  items: CapabilityReviewViewDto[];

  @ApiProperty({ type: CapabilityReviewSummaryDto })
  summary: CapabilityReviewSummaryDto;

  @ApiProperty({
    description: "评价总数（与 summary.count 同值，便于直接分页）",
  })
  total: number;
}
