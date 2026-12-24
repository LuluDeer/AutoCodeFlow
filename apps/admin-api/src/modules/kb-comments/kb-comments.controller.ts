import {
  Body,
  Controller,
  Delete,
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
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { KbCommentsService } from "./kb-comments.service";
import { CreateKbCommentDto } from "./dto/create-kb-comment.dto";
import { UpdateKbCommentDto } from "./dto/update-kb-comment.dto";
import { ListKbCommentsQueryDto } from "./dto/list-kb-comments-query.dto";
import { KbCommentSummaryQueryDto } from "./dto/summary-kb-comments-query.dto";
import {
  KbCommentListDto,
  KbCommentSummaryDto,
  KbCommentViewDto,
} from "./dto/kb-comment-view.dto";

/**
 * 知识库文档评论与批注（W7-7）——`/kb-comments`。
 *
 * 鉴权口径：
 *  - 类级 `JwtAuthGuard`；读面（列表 / 详情 / 统计）登录即可；
 *  - 写面（新建 / 编辑 / 删除 / 解决 / 重开）声明 authenticated 写守卫，
 *    具体归属校验在 service 收口（编辑 / 删除 / 解决 / 重开仅作者或 ADMIN）；
 *  - 回复仅支持一层；父评论跨文档 / 不存在 / 本身是回复分别返回稳定错误码。
 *
 * 本轮不复制知识库文档 ACL 细节（已登录用户可评论存在的文档）。
 */
@ApiTags("KB Comments")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("kb-comments")
export class KbCommentsController {
  constructor(private readonly comments: KbCommentsService) {}

  @Get()
  @ApiOperation({
    summary: "分页列出知识库文档评论（按创建时间倒序）",
    description:
      "docId 可选（推荐必填，给出时校验文档存在并按文档过滤）；支持 status 与 mine 过滤。列表项附直接回复数 replyCount。",
  })
  @ApiOkResponse({ type: KbCommentListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListKbCommentsQueryDto,
  ): Promise<KbCommentListDto> {
    return this.comments.list(user, query);
  }

  @Get("summary")
  @ApiOperation({
    summary: "文档评论统计（total / open / resolved / participants）",
    description: "docId 必填；文档不存在返回 KB_COMMENT_DOC_NOT_FOUND。",
  })
  @ApiOkResponse({ type: KbCommentSummaryDto })
  summary(
    @Query() query: KbCommentSummaryQueryDto,
  ): Promise<KbCommentSummaryDto> {
    return this.comments.summary(query.docId);
  }

  @Get(":id")
  @ApiOperation({ summary: "读取评论详情" })
  @ApiOkResponse({ type: KbCommentViewDto })
  get(@Param("id", ParseUuidShapePipe) id: string): Promise<KbCommentViewDto> {
    return this.comments.get(id);
  }

  @Post()
  @WriteGuard("kb-comments", { scope: "authenticated" })
  @ApiOperation({
    summary: "新建评论或一层回复",
    description:
      "校验文档存在；parentId 非空时要求父评论存在、同文档且本身为顶层评论；mentionUserIds 去重后最多 20 个。",
  })
  @ApiCreatedResponse({ type: KbCommentViewDto })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateKbCommentDto,
  ): Promise<KbCommentViewDto> {
    return this.comments.create(user, dto);
  }

  @Patch(":id")
  @WriteGuard("kb-comments", { scope: "authenticated" })
  @ApiOperation({
    summary: "编辑评论正文 / 锚点（作者或管理员）",
    description:
      "已解决（resolved）评论不可编辑，返回 409 KB_COMMENT_INVALID_STATE。",
  })
  @ApiOkResponse({ type: KbCommentViewDto })
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateKbCommentDto,
  ): Promise<KbCommentViewDto> {
    return this.comments.update(user, id, dto);
  }

  @Delete(":id")
  @WriteGuard("kb-comments", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({
    summary: "删除评论及其直接回复（作者或管理员，事务）",
  })
  @ApiNoContentResponse({ description: "已删除" })
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.comments.remove(user, id);
  }

  @Post(":id/resolve")
  @WriteGuard("kb-comments", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "解决评论（open → resolved，作者或管理员）",
    description:
      "条件写 status=open；非 open 返回 409 KB_COMMENT_INVALID_STATE。",
  })
  @ApiOkResponse({ type: KbCommentViewDto })
  resolve(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<KbCommentViewDto> {
    return this.comments.resolve(user, id);
  }

  @Post(":id/reopen")
  @WriteGuard("kb-comments", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "重开评论（resolved → open，作者或管理员）",
    description:
      "条件写 status=resolved 并清空 resolvedByUserId / resolvedAt；非 resolved 返回 409。",
  })
  @ApiOkResponse({ type: KbCommentViewDto })
  reopen(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<KbCommentViewDto> {
    return this.comments.reopen(user, id);
  }
}
