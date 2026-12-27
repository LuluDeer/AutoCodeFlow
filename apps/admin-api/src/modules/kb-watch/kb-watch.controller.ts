import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  GetKbWatchRadarQueryDto,
  KbFreshnessPolicyViewDto,
  KbWatchRadarResponseDto,
  KbWatchReindexResponseDto,
  UpsertKbFreshnessPolicyDto,
} from "./dto/kb-watch.dto";
import { KbWatchService } from "./kb-watch.service";

/**
 * 知识库新鲜度雷达与近似重复分块检测控制器（`/api/kb-watch`）。
 *
 * 鉴权与路由纪律：
 *  - 所有端点声明方法级 `@Roles(...)`，绝不叠加 `@WriteGuard(...)`；
 *  - 静态路由（`GET radar`）严格声明在所有 `:docId` 参数化路由之前；
 *  - 机密文档预览对非 ADMIN 调用方强制脱敏遮蔽，绝不泄露原始片段文本。
 */
@ApiTags("Knowledge Base Watch")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("kb-watch")
export class KbWatchController {
  constructor(private readonly service: KbWatchService) {}

  // ─── Static Routes (strictly BEFORE parameterized :docId routes) ─────────

  @Get("radar")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "获取知识库新鲜度雷达总览与近似重复分块对",
    description:
      "返回知识库健康度评分（0..100）、文档新鲜度分级列表与 Top 近似重复分块对。" +
      "非 ADMIN 仅见有权限的文档，且对 confidential 机密文档预览强制脱敏遮蔽。",
  })
  @ApiOkResponse({ type: KbWatchRadarResponseDto })
  getRadar(
    @CurrentUser() user: AuthUser,
    @Query() query: GetKbWatchRadarQueryDto,
  ): Promise<KbWatchRadarResponseDto> {
    return this.service.getRadar(user, query);
  }

  // ─── Parameterized :docId Routes ─────────────────────────────────────────

  @Put("policies/:docId")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "创建或更新文档新鲜度策略（maxAgeDays / sourceUri / ownerUserId，仅 ADMIN）",
  })
  @ApiParam({ name: "docId", format: "uuid", description: "知识库文档 UUID" })
  @ApiOkResponse({ type: KbFreshnessPolicyViewDto })
  @ApiBadRequestResponse({ description: "参数非法或 UUID 格式不正确" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  upsertPolicy(
    @Param("docId", ParseUuidShapePipe) docId: string,
    @Body() dto: UpsertKbFreshnessPolicyDto,
    @CurrentUser() user: AuthUser,
  ): Promise<KbFreshnessPolicyViewDto> {
    return this.service.upsertPolicy(docId, dto, user);
  }

  @Post("docs/:docId/verify-fresh")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "人工核验文档仍保持新鲜（戳记 lastVerifiedAt 与 lastVerifiedBy，仅 ADMIN）",
  })
  @ApiParam({ name: "docId", format: "uuid", description: "知识库文档 UUID" })
  @ApiOkResponse({ type: KbFreshnessPolicyViewDto })
  @ApiBadRequestResponse({ description: "docId 不是合法 UUID" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  verifyFresh(
    @Param("docId", ParseUuidShapePipe) docId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<KbFreshnessPolicyViewDto> {
    return this.service.verifyFresh(docId, user);
  }

  @Post("docs/:docId/request-reindex")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "标记文档请求重建分块索引并发布事件（仅 ADMIN）",
  })
  @ApiParam({ name: "docId", format: "uuid", description: "知识库文档 UUID" })
  @ApiOkResponse({ type: KbWatchReindexResponseDto })
  @ApiBadRequestResponse({ description: "docId 不是合法 UUID" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  requestReindex(
    @Param("docId", ParseUuidShapePipe) docId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<KbWatchReindexResponseDto> {
    return this.service.requestReindex(docId, user);
  }
}
