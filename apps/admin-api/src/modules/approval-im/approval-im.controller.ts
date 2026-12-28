import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";

import { Roles } from "../../common/decorators/roles.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { UserRole } from "../users/entities/user.entity";
import {
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
} from "../../common/utils/webhook-hmac.util";
import { ApprovalImCardService } from "./approval-im.service";
import { ApprovalImCallbackDto, SendCardDto } from "./dto/approval-im.dto";

/**
 * W3-5 IM 审批交互卡片 —— `/api/approval-im`。
 *
 * ## 鉴权口径
 * - 卡片管理面（推送 / 列表）：JWT + ADMIN；
 * - 回调端点 `POST /callback`：`@Public()` 无 JWT（机器对机器，IM 机器人不持用户凭证），
 *   凭 HMAC-SHA256 签名校验（`X-Hub-Signature-256` + `X-AutoCodeFlow-Timestamp`，
 *   ±5min 窗）。密钥未配置时服务层 fail-closed 返回 503，绝不开放无鉴权审批后门。
 */
@ApiTags("Approval IM")
@Controller("approval-im")
export class ApprovalImController {
  constructor(private readonly cardService: ApprovalImCardService) {}

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Roles(UserRole.ADMIN)
  @Get("cards")
  @ApiOperation({ summary: "列出 IM 审批卡片投递记录" })
  listCards() {
    return this.cardService.listCards();
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Roles(UserRole.ADMIN)
  @Post("cards")
  @ApiOperation({ summary: "为指定审批单推送 IM 交互卡片" })
  sendCard(@Body() dto: SendCardDto) {
    return this.cardService.sendCard(dto);
  }

  @Public()
  @WriteGuard("approval-im", {
    scope: "public",
    reason: "IM 机器人卡片回调，凭 HMAC 签名密钥校验",
  })
  @Post("callback")
  @HttpCode(200)
  @ApiOperation({
    summary: "IM 卡片按钮回调（HMAC 验签 + 防重放 + 身份绑定校验）",
    description:
      "对 `${timestamp}.${rawBody}` 计算 HMAC-SHA256，携带 " +
      "X-Hub-Signature-256 与 X-AutoCodeFlow-Timestamp 头；密钥 = APPROVAL_IM_CALLBACK_SECRET，未配置时 503。",
  })
  callback(
    @Body() dto: ApprovalImCallbackDto,
    @Headers(WEBHOOK_SIGNATURE_HEADER) signature?: string,
    @Headers(WEBHOOK_TIMESTAMP_HEADER) timestamp?: string,
    @Req() req?: Request & { rawBody?: Buffer },
  ) {
    return this.cardService.handleCallback(
      dto,
      req?.rawBody,
      signature,
      timestamp,
    );
  }
}
