import type { Request } from "express";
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
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";

import { KbShareService } from "./kb-share.service";
import {
  CreateKbShareDto,
  KbShareCreateResponseDto,
  KbShareListDto,
  KbShareViewDto,
  ListKbSharesQueryDto,
  UpdateKbShareTtlDto,
} from "./dto/kb-share.dto";

/**
 * 知识库外部分享链接管理面（`/api/kb-shares`，文档属主或 ADMIN）。
 * 明文 token 仅在创建响应中一次性返回，之后不可回读。
 */
@ApiTags("KB Shares")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("kb-shares")
export class KbSharesController {
  constructor(private readonly shares: KbShareService) {}

  @Post()
  @WriteGuard("kb-share", { scope: "ownership" })
  @ApiOperation({
    summary: "创建知识库分享链接（文档属主或管理员）",
    description:
      "复制文档标题与正文为不可变快照；token 为 32 字节随机 hex，库内只存 sha256，明文 token 与完整 URL 仅此一次返回。",
  })
  @ApiCreatedResponse({ type: KbShareCreateResponseDto })
  @ApiForbiddenResponse({ description: "KB_SHARE_FORBIDDEN" })
  @ApiNotFoundResponse({ description: "KB_SHARE_NOT_FOUND" })
  @ApiResponse({ status: 400, description: "KB_SHARE_INVALID_TTL" })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateKbShareDto,
    @Req() req: Request,
  ): Promise<KbShareCreateResponseDto> {
    const host = req.get("host");
    const origin = host ? `${req.protocol}://${host}` : undefined;
    return this.shares.create(user, dto.docId, dto.ttlDays, origin);
  }

  @Get()
  @ApiOperation({
    summary: "分页列出分享链接（仅本人或管理员）",
    description: "createdAt 倒序；非管理员恒按创建者收口到本人。",
  })
  @ApiOkResponse({ type: KbShareListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListKbSharesQueryDto,
  ): Promise<KbShareListDto> {
    return this.shares.list(user, query);
  }

  @Patch(":id/ttl")
  @WriteGuard("kb-share", { scope: "ownership" })
  @ApiOperation({
    summary: "调整分享有效期（文档属主或管理员）",
    description:
      "仅未过期且未撤销可调整；expiresAt = min(now + ttlDays, createdAt + 90d)，总寿命不超过 90 天。",
  })
  @ApiOkResponse({ type: KbShareViewDto })
  @ApiForbiddenResponse({ description: "KB_SHARE_FORBIDDEN" })
  @ApiNotFoundResponse({ description: "KB_SHARE_NOT_FOUND" })
  @ApiResponse({ status: 400, description: "KB_SHARE_INVALID_TTL" })
  @ApiResponse({ status: 410, description: "KB_SHARE_UNAVAILABLE" })
  updateTtl(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateKbShareTtlDto,
  ): Promise<KbShareViewDto> {
    return this.shares.updateTtl(user, id, dto.ttlDays);
  }

  @Post(":id/revoke")
  @HttpCode(200)
  @WriteGuard("kb-share", { scope: "ownership" })
  @ApiOperation({
    summary: "撤销分享链接（文档属主或管理员）",
    description:
      "仅未过期可撤销；撤销后公开读返回 HTTP 410，未过期时可通过 restore 恢复。",
  })
  @ApiOkResponse({ type: KbShareViewDto })
  @ApiForbiddenResponse({ description: "KB_SHARE_FORBIDDEN" })
  @ApiNotFoundResponse({ description: "KB_SHARE_NOT_FOUND" })
  @ApiResponse({ status: 410, description: "KB_SHARE_UNAVAILABLE" })
  revoke(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<KbShareViewDto> {
    return this.shares.revoke(user, id);
  }

  @Post(":id/restore")
  @HttpCode(200)
  @WriteGuard("kb-share", { scope: "ownership" })
  @ApiOperation({
    summary: "恢复已撤销的分享链接（文档属主或管理员）",
    description: "仅未过期可恢复；已过期或已撤销链接均返回 HTTP 410。",
  })
  @ApiOkResponse({ type: KbShareViewDto })
  @ApiForbiddenResponse({ description: "KB_SHARE_FORBIDDEN" })
  @ApiNotFoundResponse({ description: "KB_SHARE_NOT_FOUND" })
  @ApiResponse({ status: 410, description: "KB_SHARE_UNAVAILABLE" })
  restore(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<KbShareViewDto> {
    return this.shares.restore(user, id);
  }

  @Delete(":id")
  @WriteGuard("kb-share", { scope: "ownership" })
  @ApiOperation({
    summary: "删除分享链接记录（文档属主或管理员）",
    description: "物理删除链接记录；审计留痕保留。",
  })
  @ApiOkResponse({ description: "删除成功" })
  @ApiForbiddenResponse({ description: "KB_SHARE_FORBIDDEN" })
  @ApiNotFoundResponse({ description: "KB_SHARE_NOT_FOUND" })
  async remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    await this.shares.remove(user, id);
  }
}
