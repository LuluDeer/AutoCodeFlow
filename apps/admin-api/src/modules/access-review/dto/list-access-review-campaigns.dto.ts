import { IsIn, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  ACCESS_REVIEW_CAMPAIGN_STATUSES,
  type AccessReviewCampaignStatus,
} from "../entities/access-review-campaign.entity";

/** `GET /api/access-reviews` 查询参数（分页 + 状态过滤）。 */
export class ListAccessReviewCampaignsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: [...ACCESS_REVIEW_CAMPAIGN_STATUSES] })
  @IsOptional()
  @IsIn([...ACCESS_REVIEW_CAMPAIGN_STATUSES])
  status?: AccessReviewCampaignStatus;
}
