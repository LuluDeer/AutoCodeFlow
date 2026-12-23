import { ApiProperty } from "@nestjs/swagger";

/**
 * 技能大厅卡片用的批量评价摘要条目（单能力）。
 *
 * 与 `CapabilityReviewSummaryDto` 的差别：多带 `key`，便于前端按能力键合并回卡片。
 */
export class CapabilityReviewSummaryItemDto {
  @ApiProperty({ description: "能力稳定标识", example: "browser" })
  key: string;

  @ApiProperty({ description: "评价总数", example: 3 })
  count: number;

  @ApiProperty({ description: "平均分（两位小数；0 条时为 0）", example: 4.33 })
  averageRating: number;
}

/** `GET /me/skill-hub/review-summary` 的响应信封。 */
export class ReviewSummaryBatchDto {
  @ApiProperty({ type: [CapabilityReviewSummaryItemDto] })
  items: CapabilityReviewSummaryItemDto[];
}
