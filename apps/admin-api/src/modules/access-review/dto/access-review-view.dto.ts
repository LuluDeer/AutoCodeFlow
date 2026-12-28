import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { AccessReviewCampaignStatus } from "../entities/access-review-campaign.entity";
import type { AccessReviewItemDecision } from "../entities/access-review-item.entity";
import { ACCESS_REVIEW_CAMPAIGN_STATUSES } from "../entities/access-review-campaign.entity";
import { ACCESS_REVIEW_ITEM_DECISIONS } from "../entities/access-review-item.entity";

/** 活动内复核项计数（按裁决状态分组；总数 = pending + keep + revoke）。 */
export class AccessReviewCountsDto {
  @ApiProperty()
  total: number;

  @ApiProperty()
  pending: number;

  @ApiProperty()
  keep: number;

  @ApiProperty()
  revoke: number;
}

/**
 * 复核活动视图（列表项 / 详情同形；不含快照项）。
 *
 * `itemCounts` 挂在活动上而不是详情信封：列表每行也要展示裁决进度（前端 W15-2
 * 读 `record.itemCounts` / `detail.campaign.itemCounts`），列表按页一次性分组
 * 查询填充，不产生 N+1。
 */
export class AccessReviewCampaignViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiProperty({ enum: [...ACCESS_REVIEW_CAMPAIGN_STATUSES] })
  status: AccessReviewCampaignStatus;

  @ApiPropertyOptional({ nullable: true })
  dueAt: Date | null;

  @ApiProperty({
    description: "活动是否已逾期（仅 active 且 dueAt < now 时为 true）",
  })
  overdue: boolean;

  @ApiProperty()
  createdByUserId: number;

  @ApiPropertyOptional({ nullable: true })
  createdByUsername: string | null;

  @ApiPropertyOptional({ nullable: true })
  startedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  completedAt: Date | null;

  @ApiProperty({
    type: AccessReviewCountsDto,
    description: "活动内复核项计数（全量，不受详情 500 项展示上限影响）",
  })
  itemCounts: AccessReviewCountsDto;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 复核项视图（启动时快照 + 裁决结果）。 */
export class AccessReviewItemViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  campaignId: string;

  @ApiProperty()
  grantId: string;

  @ApiProperty()
  employeeId: string;

  @ApiProperty()
  employeeName: string;

  @ApiPropertyOptional({ nullable: true })
  userId: number | null;

  @ApiPropertyOptional({ nullable: true })
  userName: string | null;

  @ApiProperty({ type: [String] })
  capabilitySubset: string[];

  @ApiProperty({ type: Object })
  scopeJson: Record<string, unknown>;

  @ApiPropertyOptional({ nullable: true })
  expiryAt: Date | null;

  @ApiProperty({ enum: [...ACCESS_REVIEW_ITEM_DECISIONS] })
  decision: AccessReviewItemDecision;

  @ApiPropertyOptional({ nullable: true })
  decidedByUserId: number | null;

  @ApiPropertyOptional({ nullable: true })
  decidedByUsername: string | null;

  @ApiPropertyOptional({ nullable: true })
  decidedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  note: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 分页列表信封。 */
export class AccessReviewCampaignListDto {
  @ApiProperty({ type: [AccessReviewCampaignViewDto] })
  items: AccessReviewCampaignViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 活动详情：活动（含全量 itemCounts）+ 快照项（最多 500 项，按 employeeName / createdAt 升序）。 */
export class AccessReviewCampaignDetailDto {
  @ApiProperty({ type: AccessReviewCampaignViewDto })
  campaign: AccessReviewCampaignViewDto;

  @ApiProperty({
    type: [AccessReviewItemViewDto],
    description: "快照复核项（最多 500 项；更多项以 campaign.itemCounts 为准）",
  })
  items: AccessReviewItemViewDto[];
}

/** 启动结果：活动（active）+ 本次快照后的计数。 */
export class AccessReviewStartResultDto {
  @ApiProperty({ type: AccessReviewCampaignViewDto })
  campaign: AccessReviewCampaignViewDto;

  @ApiProperty({ type: AccessReviewCountsDto })
  counts: AccessReviewCountsDto;
}

/** 裁决结果：更新后的复核项 + 活动计数。 */
export class AccessReviewDecisionResultDto {
  @ApiProperty({ type: AccessReviewItemViewDto })
  item: AccessReviewItemViewDto;

  @ApiProperty({ type: AccessReviewCountsDto })
  counts: AccessReviewCountsDto;
}

/** 完成结果：活动（completed）+ 未裁决项数量（允许带 pending 完成）。 */
export class AccessReviewCompleteResultDto {
  @ApiProperty({ type: AccessReviewCampaignViewDto })
  campaign: AccessReviewCampaignViewDto;

  @ApiProperty({ description: "完成时仍未裁决的复核项数量" })
  pendingCount: number;
}
