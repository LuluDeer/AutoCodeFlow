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
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { KbCommentAnnotationsService } from "./kb-comment-annotations.service";
import {
  KbCommentAnnotationListDto,
  KbCommentAnnotationSummaryDto,
  KbCommentAnnotationSummaryQueryDto,
  KbCommentAnnotationValidateDto,
  ListKbCommentAnnotationsQueryDto,
  ValidateKbCommentAnnotationDto,
} from "./dto/kb-comment-annotation.dto";

/**
 * 知识库文档批注锚点复核（W9-7 / R46）——`/kb-comment-annotations`。
 *
 * 鉴权口径：类级 `JwtAuthGuard`；全部读端点登录即可，写端点声明
 * `@WriteGuard("kb-comment-annotations", { scope: "authenticated" })`。
 * `summary` 路由须在 `:commentId` 之前声明。
 */
@ApiTags("KB Comment Annotations")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("kb-comment-annotations")
export class KbCommentAnnotationsController {
  constructor(private readonly annotations: KbCommentAnnotationsService) {}

  @Get()
  @ApiOperation({
    summary: "按文档列出批注（未解决优先，再按创建时间倒序）",
    description:
      "docId 必填；每条附 anchorValid / anchorHash / needsAttention（无锚点视为有效；open 且锚点失效或超过 7 天需要关注）。",
  })
  @ApiOkResponse({ type: KbCommentAnnotationListDto })
  list(
    @Query() query: ListKbCommentAnnotationsQueryDto,
  ): Promise<KbCommentAnnotationListDto> {
    return this.annotations.list(query);
  }

  @Get("summary")
  @ApiOperation({
    summary:
      "文档批注健康度统计（total / open / resolved / staleAnchors / needsAttention）",
    description:
      "docId 必填；文档不存在返回 KB_COMMENT_ANNOTATION_DOC_NOT_FOUND。",
  })
  @ApiOkResponse({ type: KbCommentAnnotationSummaryDto })
  summary(
    @Query() query: KbCommentAnnotationSummaryQueryDto,
  ): Promise<KbCommentAnnotationSummaryDto> {
    return this.annotations.summary(query.docId);
  }

  @Post(":commentId/validate")
  @HttpCode(200)
  @WriteGuard("kb-comment-annotations", { scope: "authenticated" })
  @ApiOperation({
    summary: "依据当前文档正文复核某条评论的锚点有效性",
    description:
      "给出 docContent 时按锚点文本是否命中条件写 valid / invalidatedAt；未给则按既有记录返回当前 valid。",
  })
  @ApiOkResponse({ type: KbCommentAnnotationValidateDto })
  validate(
    @CurrentUser() user: AuthUser,
    @Param("commentId", ParseUuidShapePipe) commentId: string,
    @Body() dto: ValidateKbCommentAnnotationDto,
  ): Promise<KbCommentAnnotationValidateDto> {
    return this.annotations.validate(user, commentId, dto);
  }
}
