import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { KbDocReviewService } from "./kb-doc-review.service";
import {
  EnsureKbDocReviewsDto,
  ListKbDocReviewsQueryDto,
  ReviewKbDocReviewQueryDto,
  SnoozeKbDocReviewDto,
  UpdateKbDocReviewDto,
} from "./dto/kb-doc-review.dto";
import {
  KbDocReviewEnsureResultDto,
  KbDocReviewListDto,
  KbDocReviewStatsDto,
  KbDocReviewViewDto,
} from "./dto/kb-doc-review-response.dto";

/**
 * 知识库文档复审面（W6-8）——`/kb-doc-reviews`。
 *
 * ## 鉴权口径
 * - 类级 `JwtAuthGuard`；读面不过滤调用方传入的用户标识，一律按 JWT 当前用户
 *   在服务层收口（非 ADMIN 只看自己负责的记录）。
 * - `ensure` / `stats` 为管理面（`@Roles(ADMIN)`）。
 * - `PATCH /:id`、`review`、`snooze` 声明 `ownership`：服务层对「负责人或
 *   ADMIN」做真实断言并落证据，未落证时拦截器直接 500（缺省拒绝）。
 *
 * 越权口径：记录不存在与无权操作同形 404；记录存在但非负责人 → 403。
 */
@ApiTags("KB Doc Review")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("kb-doc-reviews")
export class KbDocReviewController {
  constructor(private readonly reviews: KbDocReviewService) {}

  @Get()
  @ApiOperation({
    summary: "分页查询复审记录（状态 / 本人 / 逾期过滤）",
    description: "非管理员只看自己负责的记录；ADMIN 默认看全量。",
  })
  @ApiOkResponse({ type: KbDocReviewListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListKbDocReviewsQueryDto,
  ): Promise<KbDocReviewListDto> {
    return this.reviews.list(user, query);
  }

  @Get("stats")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "复审统计：待复审 / 逾期 / 已复审计数（管理员）" })
  @ApiOkResponse({ type: KbDocReviewStatsDto })
  stats(): Promise<KbDocReviewStatsDto> {
    return this.reviews.stats();
  }

  @Post("ensure")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "为缺失复审记录的文档批量补建（管理员）",
    description:
      "默认 dueAt=now+90d，负责人取文档创建者；已有记录与唯一索引冲突均计入 skipped，可重复调用。",
  })
  @ApiOkResponse({ type: KbDocReviewEnsureResultDto })
  @ApiNotFoundResponse({
    description: "DOC_REVIEW_DOC_MISSING（文档不存在或已归档）",
  })
  ensure(
    @CurrentUser() user: AuthUser,
    @Body() dto: EnsureKbDocReviewsDto,
  ): Promise<KbDocReviewEnsureResultDto> {
    return this.reviews.ensure(user, dto);
  }

  @Patch(":id")
  @WriteGuard("kb-doc-review", { scope: "ownership" })
  @ApiOperation({
    summary: "调整复审到期时间 / 负责人 / 备注（负责人或管理员）",
  })
  @ApiOkResponse({ type: KbDocReviewViewDto })
  @ApiNotFoundResponse({ description: "DOC_REVIEW_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "DOC_REVIEW_FORBIDDEN" })
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateKbDocReviewDto,
  ): Promise<KbDocReviewViewDto> {
    return this.reviews.update(user, id, dto);
  }

  @Post(":id/review")
  @WriteGuard("kb-doc-review", { scope: "ownership" })
  @HttpCode(200)
  @ApiOperation({
    summary: "标记已复审（负责人或管理员）",
    description:
      "advance=true（默认）把 dueAt 推进 now+90d 并回到 pending；advance=false 保留 reviewed 终态与 dueAt。",
  })
  @ApiOkResponse({ type: KbDocReviewViewDto })
  @ApiNotFoundResponse({ description: "DOC_REVIEW_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "DOC_REVIEW_FORBIDDEN" })
  review(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: ReviewKbDocReviewQueryDto,
  ): Promise<KbDocReviewViewDto> {
    return this.reviews.review(user, id, query.advance !== false);
  }

  @Post(":id/snooze")
  @WriteGuard("kb-doc-review", { scope: "ownership" })
  @HttpCode(200)
  @ApiOperation({
    summary: "延后复审 1~90 天（负责人或管理员）",
    description:
      "status=snoozed 且 dueAt += days；已复审（reviewed）记录不可延后。",
  })
  @ApiOkResponse({ type: KbDocReviewViewDto })
  @ApiNotFoundResponse({ description: "DOC_REVIEW_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "DOC_REVIEW_FORBIDDEN" })
  snooze(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SnoozeKbDocReviewDto,
  ): Promise<KbDocReviewViewDto> {
    return this.reviews.snooze(user, id, dto.days);
  }
}
