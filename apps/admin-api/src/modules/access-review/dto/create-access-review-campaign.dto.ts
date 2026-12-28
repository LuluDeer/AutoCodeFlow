import {
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * 复核活动描述上限（text 列不设硬上限，这里只守 HTTP 入口的合理体量）。
 * 与 W15-2 前端创建抽屉（`AccessReviewCreateDrawer` 的 maxLength=4000）保持一致；
 * 改动需前后端同轮调整，否则会出现「前端可提交、后端 400」。
 */
export const ACCESS_REVIEW_DESCRIPTION_MAX = 4000;

/** 新建授权复核活动请求体（`POST /api/access-reviews`，仅管理员；落 draft）。 */
export class CreateAccessReviewCampaignDto {
  @ApiProperty({
    maxLength: 160,
    description: "复核活动名称（如“2026 Q4 数字员工授权复核”）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: ACCESS_REVIEW_DESCRIPTION_MAX,
  })
  @IsOptional()
  @IsString()
  @MaxLength(ACCESS_REVIEW_DESCRIPTION_MAX)
  description?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "复核截止时间（ISO 8601）；null / 缺省 = 不设截止",
  })
  @IsOptional()
  @IsISO8601()
  dueAt?: string | null;
}
