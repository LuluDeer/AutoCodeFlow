import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { AccessReviewService } from "./access-review.service";
import { CreateAccessReviewCampaignDto } from "./dto/create-access-review-campaign.dto";
import { DecideAccessReviewItemDto } from "./dto/decide-access-review-item.dto";
import { ListAccessReviewCampaignsQueryDto } from "./dto/list-access-review-campaigns.dto";
import {
  AccessReviewCampaignDetailDto,
  AccessReviewCampaignListDto,
  AccessReviewCampaignViewDto,
  AccessReviewCompleteResultDto,
  AccessReviewDecisionResultDto,
  AccessReviewStartResultDto,
} from "./dto/access-review-view.dto";

/**
 * W15-1 数字员工授权定期复核 —— `/access-reviews`。
 *
 * 整个控制器 `@Roles(UserRole.ADMIN)`：复核活动横跨全体员工的授权（含他人
 * 身份快照），不向普通用户开放读面；角色门控即写面声明，不叠加 `@WriteGuard`
 * （与 approval-center 同款）。
 */
@ApiTags("Access Reviews")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("access-reviews")
export class AccessReviewController {
  constructor(private readonly accessReviews: AccessReviewService) {}

  @Post()
  @ApiOperation({
    summary: "创建授权复核活动（draft；仅 ADMIN）",
    description:
      "name 必填 ≤160；description ≤2000；dueAt 可选（ISO 8601）。创建后需 POST /:id/start 快照生效授权。",
  })
  @ApiCreatedResponse({ type: AccessReviewCampaignViewDto })
  @ApiForbiddenResponse({ description: "ACCESS_REVIEW_FORBIDDEN" })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateAccessReviewCampaignDto,
  ): Promise<AccessReviewCampaignViewDto> {
    return this.accessReviews.create(user, dto);
  }

  @Get()
  @ApiOperation({
    summary: "分页列出授权复核活动（仅 ADMIN）",
    description: "可选 status 过滤；createdAt 倒序。",
  })
  @ApiOkResponse({ type: AccessReviewCampaignListDto })
  @ApiForbiddenResponse({ description: "ACCESS_REVIEW_FORBIDDEN" })
  list(
    @Query() query: ListAccessReviewCampaignsQueryDto,
  ): Promise<AccessReviewCampaignListDto> {
    return this.accessReviews.list(query);
  }

  @Get(":id")
  @ApiOperation({
    summary: "授权复核活动详情（活动 + 快照项 + 全量计数；仅 ADMIN）",
    description:
      "items 最多 500 项（employeeName / createdAt 升序）；总量以 itemCounts 为准。",
  })
  @ApiOkResponse({ type: AccessReviewCampaignDetailDto })
  @ApiNotFoundResponse({ description: "ACCESS_REVIEW_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "ACCESS_REVIEW_FORBIDDEN" })
  detail(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<AccessReviewCampaignDetailDto> {
    return this.accessReviews.detail(id);
  }

  @Post(":id/start")
  @HttpCode(200)
  @ApiOperation({
    summary: "启动复核：draft→active 并快照全部生效授权（仅 ADMIN）",
    description:
      "同一事务内条件写 draft→active 并按 employee_grant.status='active' 快照；无生效授权返回 409 ACCESS_REVIEW_EMPTY_SCOPE，活动保持 draft。",
  })
  @ApiOkResponse({ type: AccessReviewStartResultDto })
  @ApiNotFoundResponse({ description: "ACCESS_REVIEW_NOT_FOUND" })
  @ApiConflictResponse({
    description:
      "ACCESS_REVIEW_INVALID_STATE（非 draft）或 ACCESS_REVIEW_EMPTY_SCOPE",
  })
  @ApiForbiddenResponse({ description: "ACCESS_REVIEW_FORBIDDEN" })
  start(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<AccessReviewStartResultDto> {
    return this.accessReviews.start(user, id);
  }

  @Post(":id/items/:itemId/decision")
  @HttpCode(200)
  @ApiOperation({
    summary: "单项裁决 keep / revoke（仅 ADMIN）",
    description:
      "条件写复核项 pending→keep|revoke；revoke 在同一事务内把源 employee_grant active→revoked（写 revokedAt），授权已非 active 返回 409 ACCESS_REVIEW_GRANT_NOT_ACTIVE 且复核项保持 pending。",
  })
  @ApiOkResponse({ type: AccessReviewDecisionResultDto })
  @ApiNotFoundResponse({
    description: "ACCESS_REVIEW_NOT_FOUND 或 ACCESS_REVIEW_ITEM_NOT_FOUND",
  })
  @ApiConflictResponse({
    description:
      "ACCESS_REVIEW_INVALID_STATE（活动非 active / 项已裁决）或 ACCESS_REVIEW_GRANT_NOT_ACTIVE",
  })
  @ApiForbiddenResponse({ description: "ACCESS_REVIEW_FORBIDDEN" })
  decide(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("itemId", ParseUuidShapePipe) itemId: string,
    @Body() dto: DecideAccessReviewItemDto,
  ): Promise<AccessReviewDecisionResultDto> {
    return this.accessReviews.decide(user, id, itemId, dto);
  }

  @Post(":id/complete")
  @HttpCode(200)
  @ApiOperation({
    summary: "完成复核：active→completed（仅 ADMIN）",
    description: "允许残留 pending 项，响应 pendingCount 体现未裁决数量。",
  })
  @ApiOkResponse({ type: AccessReviewCompleteResultDto })
  @ApiNotFoundResponse({ description: "ACCESS_REVIEW_NOT_FOUND" })
  @ApiConflictResponse({ description: "ACCESS_REVIEW_INVALID_STATE" })
  @ApiForbiddenResponse({ description: "ACCESS_REVIEW_FORBIDDEN" })
  complete(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<AccessReviewCompleteResultDto> {
    return this.accessReviews.complete(user, id);
  }

  @Post(":id/cancel")
  @HttpCode(200)
  @ApiOperation({
    summary: "取消复核：draft|active→cancelled（仅 ADMIN）",
    description:
      "历史快照项保留；已完成/已取消返回 409 ACCESS_REVIEW_INVALID_STATE。",
  })
  @ApiOkResponse({ type: AccessReviewCampaignViewDto })
  @ApiNotFoundResponse({ description: "ACCESS_REVIEW_NOT_FOUND" })
  @ApiConflictResponse({ description: "ACCESS_REVIEW_INVALID_STATE" })
  @ApiForbiddenResponse({ description: "ACCESS_REVIEW_FORBIDDEN" })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<AccessReviewCampaignViewDto> {
    return this.accessReviews.cancel(user, id);
  }
}
