import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import type { Request } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import {
  McpOAuthCallbackQueryDto,
  McpOAuthExchangeDto,
  McpOAuthExchangeResultDto,
  McpOAuthRefreshResultDto,
  McpOAuthRevokeResultDto,
  McpOAuthStartDto,
  McpOAuthStartResponseDto,
  McpOAuthStatusDto,
} from "./dto/mcp-oauth.dto";
import { McpOAuthService } from "./mcp-oauth.service";

/**
 * 入站 MCP 客户端交互式 OAuth 2.1 + PKCE 授权与刷新治理控制器 —— `/api/mcp-clients`。
 *
 * - 静态回调 `GET /mcp-clients/oauth/callback` 声明在全部 `:id` 路由之前，避免参数路由误匹配；
 *   外部授权服务器浏览器回跳无法携带管理员 Bearer JWT，故通过 `@Public()` +
 *   `@WriteGuard(scope: 'token')` 声明并由服务端单次高熵 `state` 原子消费承担鉴权。
 * - 其余起点 / 兑换 / 刷新 / 撤销 / 状态接口均显式要求 `@Roles(UserRole.ADMIN)`。
 */
@ApiTags("MCP Client OAuth")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("mcp-clients")
export class McpOAuthController {
  constructor(private readonly oauthService: McpOAuthService) {}

  /**
   * 静态路由优先于 `:id` 路由声明：授权服务器浏览器回调入口。
   */
  @Get("oauth/callback")
  @Public()
  @WriteGuard("mcp_client_oauth", {
    scope: "token",
    reason:
      "OAuth 2.1 授权码回调由单次高熵 state 令牌（Redis/TTL Map 原子消费）鉴权，重定向回跳期间无管理员 Bearer JWT",
  })
  @ApiOkResponse({ type: McpOAuthExchangeResultDto })
  @ApiOperation({
    summary: "OAuth 2.1 授权码回调（单次 state 原子消费并完成 PKCE 令牌兑换）",
  })
  callback(
    @Query() query: McpOAuthCallbackQueryDto,
    @Req() req: Request,
  ): Promise<McpOAuthExchangeResultDto> {
    return this.oauthService.handleCallback(query, req?.ip);
  }

  @Get(":id/oauth/status")
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: McpOAuthStatusDto })
  @ApiOperation({
    summary: "查看 MCP 服务器非密 OAuth 2.1 授权姿态（不含任何令牌明文）",
  })
  status(@Param("id", ParseUUIDPipe) id: string): Promise<McpOAuthStatusDto> {
    return this.oauthService.getStatus(id);
  }

  @Post(":id/oauth/start")
  @HttpCode(200)
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: McpOAuthStartResponseDto })
  @ApiOperation({
    summary: "发起 MCP 服务器 OAuth 2.1 + PKCE (S256) 授权流程",
    description:
      "校验 oauthConfigJson 与端点 SSRF/HTTPS 策略，生成单次 state 与 PKCE S256 challenge（10 分钟 TTL），返回跳转授权 URL。",
  })
  start(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: McpOAuthStartDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<McpOAuthStartResponseDto> {
    const host = req?.get?.("host");
    const requestOrigin = host
      ? `${req.protocol || "https"}://${host}`
      : undefined;
    return this.oauthService.startAuthorization(
      id,
      dto ?? {},
      {
        userId: user.id,
        username: user.username,
        ip: req?.ip,
      },
      requestOrigin,
    );
  }

  @Post(":id/oauth/exchange")
  @HttpCode(200)
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: McpOAuthExchangeResultDto })
  @ApiOperation({
    summary: "提交 OAuth 授权码与 state 完成 PKCE 令牌兑换并加密落库",
  })
  exchange(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: McpOAuthExchangeDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<McpOAuthExchangeResultDto> {
    return this.oauthService.exchangeAuthorizationCode(id, dto, {
      userId: user.id,
      username: user.username,
      ip: req?.ip,
    });
  }

  @Post(":id/oauth/refresh")
  @HttpCode(200)
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: McpOAuthRefreshResultDto })
  @ApiOperation({
    summary:
      "经进程内+Redis 互斥租约刷新 MCP OAuth 令牌（校验 serverFingerprint）",
  })
  refresh(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<McpOAuthRefreshResultDto> {
    return this.oauthService.refreshTokens(
      id,
      {
        userId: user.id,
        username: user.username,
        ip: req?.ip,
      },
      { force: true },
    );
  }

  @Post(":id/oauth/revoke")
  @HttpCode(200)
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: McpOAuthRevokeResultDto })
  @ApiOperation({
    summary:
      "撤销 MCP OAuth 授权（尽力调用远端撤销端点，清理本地加密令牌并置 authRequired=true）",
  })
  revoke(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<McpOAuthRevokeResultDto> {
    return this.oauthService.revokeAuthorization(id, {
      userId: user.id,
      username: user.username,
      ip: req?.ip,
    });
  }
}
