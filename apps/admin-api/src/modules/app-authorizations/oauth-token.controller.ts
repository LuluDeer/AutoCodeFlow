import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Public } from "../../common/decorators/public.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { AppAuthorizationsService } from "./app-authorizations.service";
import {
  OAuthRevokeRequestDto,
  OAuthTokenRequestDto,
  OAuthTokenResponseDto,
} from "./dto/oauth-token.dto";

/**
 * 授权码兑换与撤销（`POST /api/oauth/token`、`POST /api/oauth/revoke`）——
 * **客户端凭据面**。
 *
 * ## 为什么必须 `@Public()` + 控制器内显式校验，而不是落在 JWT 面
 *
 * 这两个端点的调用方是**第三方服务端进程**（OAuth 客户端的 backend），它：
 *   ① 没有平台账号，拿不到 JWT；挂 `JwtAuthGuard` 只会把它 401 掉；
 *   ② 手上只有 `client_id` + `client_secret`（外加待兑换的 code / PKCE verifier），
 *      凭据校验是 RFC 6749 §2.3 定义的 client authentication，不是"会话"；
 *   ③ 更不能走 API Key 面（`acf_`）：那是员工发给自动化脚本的凭据，语义上代表"某个人
 *      允许这把 key 做这些事"，而这里代表的是"某个应用在某个人同意后做事"——两种主体
 *      混用会让审计分不清"谁在调用"。
 *
 * 所以形态照抄本仓既有的机器面（`A2aTaskController` / gate-machine 面）：
 * `@Public()` 让全局 `JwtAuthGuard` 让路 + `@WriteGuard(scope:'token', reason)` 在
 * route-authz-matrix 里**显式登记为 declared-token**（不是 undecalred open）。
 * 真正的鉴权在 `AppAuthorizationsService` 里：先 `client_id`+`client_secret`
 * （复用 `AppClientsService.verifySecret`，撤销即 401），再走各自的前置校验。
 *
 * ## 状态码
 *
 * · 兑换/轮换成功 = 200（`{ access_token, token_type, expires_in, scope,
 *   refresh_token, refresh_expires_in }`）；
 * · 撤销 = 204（RFC 7009 要求幂等且不透露授权是否存在）；
 * · 凭据错 = 401 `OAUTH_CLIENT_UNAUTHORIZED`；码/校验错 = 400 `OAUTH_INVALID_GRANT`；
 * · 刷新兑换失败 = 400 `OAUTH_REFRESH_INVALID_GRANT`（原因不外露）；
 * · 授权已撤销 = 409 `OAUTH_AUTHORIZATION_REVOKED`。
 */
@ApiTags("App Authorization")
@Controller("oauth")
@Public()
export class OAuthTokenController {
  constructor(private readonly svc: AppAuthorizationsService) {}

  @Post("token")
  @HttpCode(200)
  @WriteGuard("app-authorization-token", {
    scope: "token",
    reason:
      "OAuth 令牌端点的调用方是第三方服务端进程：凭据是 client_id/client_secret（授权码模式另加一次性 code + PKCE verifier，刷新模式另加 refresh_token），不是平台会话；授权在 service 内按客户端凭据 + 码一次性/S256 或刷新令牌轮换逐项校验",
  })
  @ApiOperation({
    summary:
      "令牌端点：授权码换不透明访问令牌（PKCE S256；码一次性），或刷新令牌轮换（一次一换 + 重放族吊销）",
    description:
      "authorization_code：client 凭据 → 码存在且属于该客户端 → 条件消费（consumedAt IS NULL，命中 0 行即 invalid_grant）" +
      " → 未过期 → redirect_uri 逐字节相等 → PKCE S256 → 同意行未撤销。" +
      " refresh_token：client 凭据 → 按哈希定位刷新令牌 → 绑定/未撤销/未过期/家族未超上限/同意行未撤销 → 条件抢占旧行 → 插入后继令牌并轮换访问令牌；旧令牌重放触发整族吊销。",
  })
  @ApiOkResponse({ type: OAuthTokenResponseDto })
  @ApiUnauthorizedResponse({ description: "OAUTH_CLIENT_UNAUTHORIZED" })
  @ApiBadRequestResponse({
    description:
      "OAUTH_INVALID_GRANT / OAUTH_REDIRECT_URI_MISMATCH / OAUTH_REFRESH_INVALID_GRANT",
  })
  token(@Body() dto: OAuthTokenRequestDto): Promise<OAuthTokenResponseDto> {
    const base = {
      clientId: dto.client_id,
      clientSecret: dto.client_secret,
      code: dto.code ?? "",
      codeVerifier: dto.code_verifier ?? "",
      redirectUri: dto.redirect_uri ?? "",
      refreshToken: dto.refresh_token ?? "",
    };
    if (dto.grant_type === "refresh_token") {
      return this.svc.refreshToken({ ...base, grantType: dto.grant_type });
    }
    return this.svc.exchangeCode({ ...base, grantType: dto.grant_type });
  }

  @Post("revoke")
  @HttpCode(204)
  @WriteGuard("app-authorization-token", {
    scope: "token",
    reason:
      "RFC 7009 撤销端点的调用方是第三方服务端进程（client_id/client_secret），无平台会话；撤销后 old token 立即失效，幂等恒 204 以不暴露授权 id 是否存在",
  })
  @ApiOperation({
    summary: "撤销一条授权（终态：清空令牌并写 revokedAt；幂等 204）",
  })
  @ApiNoContentResponse({
    description: "已撤销（或本来就不存在/不属于该客户端）",
  })
  @ApiUnauthorizedResponse({ description: "OAUTH_CLIENT_UNAUTHORIZED" })
  async revoke(@Body() dto: OAuthRevokeRequestDto): Promise<void> {
    await this.svc.revokeAuthorization({
      clientId: dto.client_id,
      clientSecret: dto.client_secret,
      authorizationId: dto.authorization_id,
    });
  }
}
