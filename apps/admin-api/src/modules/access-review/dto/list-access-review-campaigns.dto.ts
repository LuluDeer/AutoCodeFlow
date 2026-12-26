import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  ACCESS_REVIEW_CAMPAIGN_STATUSES,
  type AccessReviewCampaignStatus,
} from "../entities/access-review-campaign.entity";

/** `GET /api/access-reviews` 查询参数（分页 + 状态过滤 + 逾期过滤）。 */
export class ListAccessReviewCampaignsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: [...ACCESS_REVIEW_CAMPAIGN_STATUSES] })
  @IsOptional()
  @IsIn([...ACCESS_REVIEW_CAMPAIGN_STATUSES])
  status?: AccessReviewCampaignStatus;

  @ApiPropertyOptional({
    description: "仅返回已逾期的进行中活动（status = active 且 dueAt < now）",
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === true || value === "true" || value === "1") return true;
    if (value === false || value === "false" || value === "0") return false;
    return value;
  })
  @IsBoolean()
  overdueOnly?: boolean;
}
