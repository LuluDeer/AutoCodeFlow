import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { actorOfRequest } from "./app-authorization.actor";
import { AppAuthorizationsService } from "./app-authorizations.service";
import {
  OAuthAuthorizeDecisionDto,
  OAuthAuthorizeRedirectDto,
  OAuthConsentViewDto,
} from "./dto/oauth-authorize.dto";

/**
 * 授权码流程的**人面**（`GET/POST /api/oauth/authorize`）——JWT-only。
 *
 * ## 为什么这两个端点在 JWT 面
 *
 * "同意"是员工本人的动作：没有会话就没有"我"，也就没有可追责的同意。故它们不安
 * `@Public()`，交给全局 `JwtAuthGuard`；`POST` 是写面，按 A2 纪律声明
 * `@WriteGuard(scope:'authenticated')`（登录即可，没有资源属主概念——同意行的属主就是
 * 当前用户本人，服务端只按 `req.user.id` 落库，不接受客户端传 userId）。
 *
 * ## 为什么校验失败只回 JSON、不 302
 *
 * 回跳地址在通过**逐字节**比对之前是不可信输入；此时 302 等于把错误码送到攻击者
 * 控制的地上（开放重定向 + 一次"这个 client_id 存在吗"的探针）。所以整个流程里
 * 只有一处 302 的可能——就是 `POST` 返回的 `redirectTo`，而它已经被服务端核对过。
 */
@ApiTags("App Authorization")
@ApiBearerAuth("JWT")
@Controller("oauth")
export class OAuthAuthorizeController {
  constructor(private readonly svc: AppAuthorizationsService) {}

  @Get("authorize")
  @ApiOperation({
    summary: "同意页数据：应用名 + 中文可解释范围 + 风险提示（只读，不落行）",
    description:
      "所有校验（client 活性、回调地址逐字节相等、response_type=code、scope 词表、PKCE S256）" +
      "都在此完成；任一失败返回 JSON 错误，**不回跳**。",
  })
  @ApiQuery({ name: "client_id", required: true, type: String })
  @ApiQuery({ name: "redirect_uri", required: true, type: String })
  @ApiQuery({ name: "response_type", required: true, type: String })
  @ApiQuery({ name: "scope", required: true, type: String })
  @ApiQuery({ name: "code_challenge", required: true, type: String })
  @ApiQuery({ name: "code_challenge_method", required: true, type: String })
  @ApiQuery({ name: "state", required: false, type: String })
  @ApiOkResponse({ type: OAuthConsentViewDto })
  @ApiNotFoundResponse({ description: "APP_CLIENT_NOT_FOUND" })
  @ApiConflictResponse({ description: "APP_CLIENT_REVOKED" })
  @ApiBadRequestResponse({
    description:
      "OAUTH_REDIRECT_URI_MISMATCH / OAUTH_UNSUPPORTED_RESPONSE_TYPE / OAUTH_SCOPE_DENIED / OAUTH_PKCE_REQUIRED",
  })
  authorize(
    @Query("client_id") clientId: string,
    @Query("redirect_uri") redirectUri: string,
    @Query("response_type") responseType: string,
    @Query("scope") scope: string | undefined,
    @Query("code_challenge") codeChallenge: string | undefined,
    @Query("code_challenge_method") codeChallengeMethod: string | undefined,
    @Query("state") state: string | undefined,
  ): Promise<OAuthConsentViewDto> {
    return this.svc.describeConsent({
      clientId,
      redirectUri,
      responseType,
      scope,
      state,
      codeChallenge,
      codeChallengeMethod,
    });
  }

  @Post("authorize")
  @HttpCode(200)
  @WriteGuard("app-authorization", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "同意或拒绝：allow 签发一次性授权码并返回回跳地址，deny 只带回 error",
    description:
      "服务端拼 query（客户端不参与拼接）；allow 覆盖同意行并插入一行授权码（库里只存" +
      " sha256，明文仅在 redirectTo 里出现一次，TTL 5 分钟）。拒绝不落任何行。",
  })
  @ApiOkResponse({ type: OAuthAuthorizeRedirectDto })
  @ApiNotFoundResponse({ description: "APP_CLIENT_NOT_FOUND" })
  @ApiConflictResponse({ description: "APP_CLIENT_REVOKED" })
  @ApiForbiddenResponse({
    description: "INVALID_CREDENTIALS（API Key 主体不得代持同意动作）",
  })
  @ApiBadRequestResponse({
    description:
      "OAUTH_REDIRECT_URI_MISMATCH / OAUTH_SCOPE_DENIED / OAUTH_PKCE_REQUIRED",
  })
  async decide(
    @Body() dto: OAuthAuthorizeDecisionDto,
    @CurrentUser() user?: RequestUser,
    @Req() req?: { ip?: string },
  ): Promise<OAuthAuthorizeRedirectDto> {
    const actor = actorOfRequest(user, req?.ip);
    return this.svc.grantConsent(dto, actor);
  }
}
