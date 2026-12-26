import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import type { Request } from "express";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import {
  CrystallizeSessionDto,
  SessionCrystallizeResponseDto,
} from "./dto/session-crystallize.dto";
import { SessionCrystallizeService } from "./session-crystallize.service";

/**
 * W46-5（MA-F1）：任意数字员工 / Agent 会话一键蒸馏 HTTP 面。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `POST /api/agent/sessions/:id/crystallize`
 *
 * 鉴权与安全边界：
 *  - 经 `JwtAuthGuard` 认证，使用 `@WriteGuard("agent-session", { scope: "authenticated" })`
 *    （不与 `@Roles` 共存，符合写面守卫扫描纪律）；
 *  - 服务层强制执行写面归属校验（非属主且非 ADMIN 统一 404，不泄露会话存在性）；
 *  - `dryRun=true` 仅返回完整可编辑预览；`dryRun=false` 按 `target` 落草稿态 SOP 或默认禁用态个人自动化规则。
 */
@ApiTags("Agent Session Crystallize")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/sessions")
export class SessionCrystallizeController {
  constructor(private readonly crystallizeService: SessionCrystallizeService) {}

  @Post(":id/crystallize")
  @WriteGuard("agent-session", { scope: "authenticated" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "将任意数字员工 / Agent 对话一键蒸馏为参数化 SOP 草稿或默认禁用态的个人自动化规则",
    description:
      "支持 dryRun=true 返回完整可编辑预览（sopDraftPreview / automationPreview / paramsSchema / detectedTools）；" +
      "dryRun=false 时落一条 draft 态 SOP（绝不自动发布）或默认禁用的个人自动化规则，并记录 source_session_id 血缘。",
  })
  @ApiParam({ name: "id", description: "源会话编号（UUID）" })
  @ApiOkResponse({
    type: SessionCrystallizeResponseDto,
    description: "蒸馏预览与（dryRun=false 时的）落库资产定位信息",
  })
  @ApiBadRequestResponse({
    description: "参数非法、cron 表达式无效或个人自动化规则数量已达上限",
  })
  @ApiNotFoundResponse({
    description: "源会话不存在或当前用户无权操作该会话",
  })
  crystallize(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CrystallizeSessionDto,
    @CurrentUser() user: AuthUser,
    @Req() req?: Request,
  ): Promise<SessionCrystallizeResponseDto> {
    const ip =
      (typeof req?.ip === "string" && req.ip) ||
      req?.socket?.remoteAddress ||
      null;
    return this.crystallizeService.crystallize(id, dto ?? {}, user, { ip });
  }
}
