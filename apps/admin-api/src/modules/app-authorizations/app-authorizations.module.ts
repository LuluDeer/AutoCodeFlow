import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AppClient } from "../app-clients/entities/app-client.entity";
import { AppClientsModule } from "../app-clients/app-clients.module";
import { AuditModule } from "../audit/audit.module";
import { AppAuthorization } from "./entities/app-authorization.entity";
import { AppAuthorizationCode } from "./entities/app-authorization-code.entity";
import { AppRefreshToken } from "./entities/app-refresh-token.entity";
import { AppAuthorizationsService } from "./app-authorizations.service";
import { OAuthAuthorizeController } from "./oauth-authorize.controller";
import { OAuthTokenController } from "./oauth-token.controller";
import { MyAuthorizationsController } from "./my-authorizations.controller";

/**
 * 应用授权（P0-2：授权码 + 同意面 + 可解释 scope + 撤销）。
 *
 * ## 三组端点、两种鉴权面
 *
 * · `/api/oauth/authorize`（GET/POST）—— JWT 面，员工本人点同意；
 * · `/api/oauth/token`、`/api/oauth/revoke`—— 客户端凭据面（`@Public()` + service 内
 *   显式校验 `client_id`/`client_secret`），第三方服务端进程调用；
 * · `/api/me/authorizations`—— JWT 面，「我在授权谁」与撤销。
 *
 * ## 为什么直接注册 `AppClient` 实体（只读）
 *
 * 同意面要显示应用名、并拿 `app_clients.id` 做外键；`AppClientsService` 的公开读面
 * 按 uuid 寻址，没有"按 clientId 取行"的方法。这里用 `forFeature([AppClient])` 只做
 * **读**（不改 app-clients 模块一行代码），写入仍然全部落在本模块自己的两张表上。
 * `client_secret` 的比对走 `AppClientsService.verifySecret`（哈希口径只有一份）。
 *
 * ## 接线（`app.module.ts` 归集成方改，两行）
 *
 *   import { AppAuthorizationsModule } from "./modules/app-authorizations/app-authorizations.module";
 *   …imports: [ …, AppAuthorizationsModule ]
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      AppAuthorization,
      AppAuthorizationCode,
      AppRefreshToken,
      AppClient,
    ]),
    AppClientsModule,
    AuditModule,
  ],
  controllers: [
    OAuthAuthorizeController,
    OAuthTokenController,
    MyAuthorizationsController,
  ],
  providers: [AppAuthorizationsService],
  exports: [AppAuthorizationsService],
})
export class AppAuthorizationsModule {}
