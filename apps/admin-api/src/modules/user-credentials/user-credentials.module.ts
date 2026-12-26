import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { SecretsCryptoModule } from "../../common/secrets/secrets-crypto.module";
import { AuditModule } from "../audit/audit.module";
import { SystemConfigModule } from "../config/config.module";
import { Employee } from "../employee/entities/employee.entity";
import { CredentialGrantLedgerService } from "./credential-grant-ledger.service";
import { CredentialLifecycleWatchService } from "./credential-lifecycle-watch.service";
import { CredentialRefreshService } from "./credential-refresh.service";
import { CredentialGrant } from "./entities/credential-grant.entity";
import { UserCredential } from "./entities/user-credential.entity";
import {
  UserCredentialsController,
  UserCredentialsLedgerController,
} from "./user-credentials.controller";
import { UserCredentialsService } from "./user-credentials.service";

/**
 * P0-3 用户级凭据库（`/api/me/credentials`）。
 *
 * ## 为什么导出 Service
 *
 * `resolveForSubject` 是**唯一的解密入口**，P0-4（凭据代理 / 派发注入）要从自己的模块
 * 调用它。本切片**不接线**（没有消费方），但模块必须先把服务导出，否则接线时才发现
 * 「拿不到实例」，通常的补救就是到处 new 一个 service（绕过 DI、绕过加密服务单例）。
 *
 * ## 依赖方向
 *
 * `SecretsCryptoModule`（加密/掩码，`common/` 下无环）+ `AuditModule`（撤销的可追责留痕）。
 * 不依赖 users 模块：`userId` 是`users.id` 的外键，行随用户 CASCADE，读面不需要用户行。
 *
 * ## 接线（由 lead 收口）
 *
 * 需在 `app.module.ts` 的 imports 里加 `UserCredentialsModule`；并把 `me/credentials`
 * 登记进 `jwt-auth.guard.ts` 的 `JWT_ONLY_API_KEY_PATHS`（纵深防御：控制器已逐请求
 * 显式拒 API Key，但守卫层直接 401 更不容许漂移）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([UserCredential, CredentialGrant, Employee]),
    SecretsCryptoModule,
    AuditModule,
    SystemConfigModule,
  ],
  controllers: [UserCredentialsController, UserCredentialsLedgerController],
  providers: [
    UserCredentialsService,
    CredentialRefreshService,
    CredentialGrantLedgerService,
    CredentialLifecycleWatchService,
  ],
  exports: [
    UserCredentialsService,
    CredentialGrantLedgerService,
    CredentialLifecycleWatchService,
  ],
})
export class UserCredentialsModule {}
