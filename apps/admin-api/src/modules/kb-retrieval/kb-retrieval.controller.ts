import {
  Body,
  Controller,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  KbRetrievalAnswerResultDto,
  KbRetrievalQueryDto,
  KbRetrievalQueryResultDto,
  RebuildChunksResultDto,
} from "./dto/kb-retrieval.dto";
import { KbRetrievalService } from "./kb-retrieval.service";

/**
 * W16-8 知识库检索问答引用溯源 —— `/api/kb-retrieval`。
 *
 * 所有端点都要求 JWT 登录；文档可见性在 service 内按 `kb-doc` 口径
 * （owner / ACL / authenticated / project 成员 / ADMIN）在 SQL 内收口，
 * 重建分块额外收紧为 owner 或 ADMIN。
 */
@ApiTags("KB Retrieval")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("kb-retrieval")
export class KbRetrievalController {
  constructor(private readonly kbRetrieval: KbRetrievalService) {}

  @Post("docs/:docId/chunks")
  @WriteGuard("kb-retrieval", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "重建知识文档段落分块（文档 owner 或 ADMIN）",
    description:
      "按空行/段落切分并保留原文精确偏移，单块≤2000 字符；重建后返回分块锚点。",
  })
  @ApiOkResponse({ type: RebuildChunksResultDto })
  @ApiNotFoundResponse({ description: "KB_RETRIEVAL_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "KB_RETRIEVAL_FORBIDDEN" })
  rebuildChunks(
    @CurrentUser() user: AuthUser,
    @Param("docId", ParseUuidShapePipe) docId: string,
  ): Promise<RebuildChunksResultDto> {
    return this.kbRetrieval.rebuildChunks(user, docId);
  }

  @Post("query")
  @WriteGuard("kb-retrieval", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "检索知识库并返回带编号引用卡片",
    description:
      "中文按 2-gram、英文按空格分词；参数化 ILIKE 过滤并按关键词命中数评分，只查调用者可见文档。",
  })
  @ApiOkResponse({ type: KbRetrievalQueryResultDto })
  @ApiBadRequestResponse({ description: "KB_RETRIEVAL_INVALID_QUERY" })
  query(
    @CurrentUser() user: AuthUser,
    @Body() dto: KbRetrievalQueryDto,
  ): Promise<KbRetrievalQueryResultDto> {
    return this.kbRetrieval.query(user, dto);
  }

  @Post("answer")
  @WriteGuard("kb-retrieval", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "生成带引用溯源的知识问答（无命中不编造）",
    description:
      "有命中时仅拼接命中片段并附 [1]、[2] 编号；无命中时 grounded=false 且 citations 为空。",
  })
  @ApiOkResponse({ type: KbRetrievalAnswerResultDto })
  @ApiBadRequestResponse({ description: "KB_RETRIEVAL_INVALID_QUERY" })
  answer(
    @CurrentUser() user: AuthUser,
    @Body() dto: KbRetrievalQueryDto,
  ): Promise<KbRetrievalAnswerResultDto> {
    return this.kbRetrieval.answer(user, dto);
  }
}
