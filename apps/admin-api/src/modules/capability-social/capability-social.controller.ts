import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { PageQueryDto } from "../../common/dto/pagination.dto";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type {
  AuthUser,
  RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CapabilitySocialService,
  socialActorOf,
  socialActorOfRequest,
  viewerOfRequest,
} from "./capability-social.service";
import {
  CapabilityFavoriteStateDto,
  PaginatedMyFavoriteListDto,
} from "./dto/favorite-view.dto";
import {
  CapabilityReviewViewDto,
  PaginatedReviewListDto,
} from "./dto/review-view.dto";
import { ReviewSummaryBatchDto } from "./dto/review-summary-batch.dto";
import { ReviewSummaryQueryDto } from "./dto/review-summary-query.dto";
import { UpsertReviewDto } from "./dto/upsert-review.dto";

/**
 * R38 / P1-1：能力市场的**反馈回路**（评价）与**常用**（收藏）。
 *
 *  POST   /api/capabilities/:key/reviews          提交/覆盖我的一条评价（201）
 *  GET    /api/capabilities/:key/reviews          评价列表 + 全量摘要
 *  DELETE /api/capabilities/:key/reviews/:id      删除评价（本人或 ADMIN，204）
 *  POST   /api/capabilities/:key/favorite         收藏（幂等）
 *  DELETE /api/capabilities/:key/favorite         取消收藏（幂等）
 *
 * 鉴权：读面只靠全局 JwtAuthGuard（与目录列表同姿态）；写面用
 * `@Roles(ADMIN, USER)` 角色门控——本域没有"机器凭据代写评价"的语义，API Key 主体
 * 不该出现在反馈回路里（route-authz-matrix 的 role-gated 形态）。
 *
 * 能力不可见与能力不存在一律 404（CAPABILITY_NOT_FOUND）：评价端点同样不能成为
 * "这个能力存在吗"的探测器。
 */
@ApiTags("Capability Market Social")
@ApiBearerAuth("JWT")
@Controller("capabilities")
export class CapabilitySocialController {
  constructor(private readonly svc: CapabilitySocialService) {}

  @Post(":key/reviews")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "提交评价（同一用户同一能力唯一，重复提交覆盖）" })
  @ApiParam({ name: "key", description: "能力稳定标识（capabilities.key）" })
  @ApiCreatedResponse({
    type: CapabilityReviewViewDto,
    description: "覆盖之后的评价行（含 `userName`，不含 userId）",
  })
  @ApiResponse({ status: 400, description: "rating / comment 形态非法" })
  @ApiResponse({ status: 404, description: "能力不存在或对该调用者不可见" })
  upsertReview(
    @Param("key") key: string,
    @Body() dto: UpsertReviewDto,
    @CurrentUser() user: AuthUser,
  ): Promise<CapabilityReviewViewDto> {
    return this.svc.upsertReview(key, dto, socialActorOf(user));
  }

  @Get(":key/reviews")
  @ApiOperation({ summary: "评价列表（含全量平均分）" })
  @ApiParam({ name: "key", description: "能力稳定标识（capabilities.key）" })
  @ApiOkResponse({
    type: PaginatedReviewListDto,
    description: "当前页评价 + 全量摘要（count / averageRating）+ 总数",
  })
  @ApiResponse({ status: 404, description: "能力不存在或不可见" })
  listReviews(
    @Param("key") key: string,
    @Query() query: PageQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<PaginatedReviewListDto> {
    return this.svc.listReviews(
      key,
      query.page,
      query.pageSize,
      viewerOfRequest(user),
    );
  }

  @Delete(":key/reviews/:id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(204)
  @ApiOperation({ summary: "删除评价（本人或 ADMIN；他人行按不存在处理）" })
  @ApiParam({ name: "key", description: "能力稳定标识（capabilities.key）" })
  @ApiParam({ name: "id", description: "评价行 UUID" })
  @ApiResponse({ status: 204, description: "已删除（重复删除幂等）" })
  @ApiResponse({ status: 404, description: "评价不存在、不是本人或能力不可见" })
  async removeReview(
    @Param("key") key: string,
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    await this.svc.removeReview(key, id, socialActorOf(user));
  }

  @Post(":key/favorite")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(200)
  @ApiOperation({ summary: "收藏能力（幂等：已收藏同形返回 200）" })
  @ApiParam({ name: "key", description: "能力稳定标识（capabilities.key）" })
  @ApiOkResponse({
    type: CapabilityFavoriteStateDto,
    description: "{ favorited: true }",
  })
  @ApiResponse({ status: 404, description: "能力不存在或不可见" })
  favorite(
    @Param("key") key: string,
    @CurrentUser() user: AuthUser,
  ): Promise<CapabilityFavoriteStateDto> {
    return this.svc.favorite(key, socialActorOf(user));
  }

  @Delete(":key/favorite")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(200)
  @ApiOperation({ summary: "取消收藏（幂等：本来没收藏也返回 200）" })
  @ApiParam({ name: "key", description: "能力稳定标识（capabilities.key）" })
  @ApiOkResponse({
    type: CapabilityFavoriteStateDto,
    description: "{ favorited: false }",
  })
  @ApiResponse({ status: 404, description: "能力不存在或不可见" })
  unfavorite(
    @Param("key") key: string,
    @CurrentUser() user: AuthUser,
  ): Promise<CapabilityFavoriteStateDto> {
    return this.svc.unfavorite(key, socialActorOf(user));
  }
}

/**
 * R38 / P1-1：`GET /api/me/favorite-capabilities`——「我的收藏」。
 *
 * 单独一条路由而不是让前端拼 `?favoritedByMe=1`：这是市场页签的默认读面之一，
 * 而"按谁收藏过滤"一旦做成查询参数，参数写错就是别人的收藏（/me 前缀把主体
 * 固定在当前会话上，与 `GET /me/installations` 同款）。
 */
@ApiTags("Capability Market Social")
@ApiBearerAuth("JWT")
@Controller("me")
export class MyCapabilityFavoriteController {
  constructor(private readonly svc: CapabilitySocialService) {}

  @Get("favorite-capabilities")
  @ApiOperation({ summary: "列出我收藏的能力（市场页签的「收藏」列表）" })
  @ApiOkResponse({
    type: PaginatedMyFavoriteListDto,
    description: "我可见的收藏项分页列表 + 可见总数",
  })
  mine(
    @Query() query: PageQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<PaginatedMyFavoriteListDto> {
    // 收藏集合按主体归属，没有主体就没有"我的收藏"可列（与 GET /me/installations
    // 同姿态：缺主体即 401，不是回一个空列表让人误以为"我没收藏过"）。
    if (!user) throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    return this.svc.listMyFavorites(
      socialActorOfRequest(user),
      query.page,
      query.pageSize,
    );
  }

  @Get("skill-hub/review-summary")
  @ApiOperation({
    summary: "批量评价摘要（技能大厅卡片按 key 合并评分均值/人数）",
  })
  @ApiOkResponse({
    type: ReviewSummaryBatchDto,
    description: "可见能力的评价摘要；不可见能力不返回条目",
  })
  reviewSummary(
    @Query() query: ReviewSummaryQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ReviewSummaryBatchDto> {
    const keys = query.keys ? query.keys.split(",") : [];
    return this.svc
      .reviewSummaryByKeys(keys, viewerOfRequest(user))
      .then((items) => ({ items }));
  }
}
