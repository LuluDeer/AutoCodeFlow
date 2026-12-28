import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

/** 评分值域单一事实源（DTO 与 service 共用，避免两处各写一遍）。 */
export const REVIEW_RATING_MIN = 1;
export const REVIEW_RATING_MAX = 5;
/** 与迁移的 `comment varchar(500)` 同宽。 */
export const REVIEW_COMMENT_MAX_LENGTH = 500;

/**
 * R38 / P1-1：提交（或覆盖）自己对该能力的评价。
 *
 * 语义是 **upsert**：同一用户对同一能力只有一条评价，重复提交覆盖评分与评论。
 * 这里只做形态校验；`rating` 的整数性、评论空串归一、可见性都落在 service
 * （单测直接调 service，不能只靠 DTO 的 class-validator）。
 */
export class UpsertReviewDto {
  @ApiProperty({
    description: "评分 1..5（整数）",
    minimum: REVIEW_RATING_MIN,
    maximum: REVIEW_RATING_MAX,
    example: 4,
  })
  @IsInt()
  @Min(REVIEW_RATING_MIN)
  @Max(REVIEW_RATING_MAX)
  rating: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: REVIEW_COMMENT_MAX_LENGTH,
    description: "一句话评论（可省略；省略即清空既有评论）",
    example: "开箱即用，浏览器自动化省了半天的脚本。",
  })
  @IsOptional()
  @IsString()
  @MaxLength(REVIEW_COMMENT_MAX_LENGTH)
  comment?: string;
}
