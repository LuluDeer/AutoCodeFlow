import { Module } from "@nestjs/common";
import { CredentialImpactController } from "./credential-impact.controller";
import { CredentialImpactService } from "./credential-impact.service";

/**
 * 凭据轮换/撤销影响面预检模块（零迁移、纯只读聚合）。
 *
 * 直接复用全局 TypeORM `DataSource`（显式 `@InjectDataSource()`），不 import 其他业务模块，
 * 避免模块循环依赖。集成时只需在 `AppModule`（或 `UserCredentialsModule`）的 `imports`
 * 中注册 `CredentialImpactModule`。
 */
@Module({
  controllers: [CredentialImpactController],
  providers: [CredentialImpactService],
  exports: [CredentialImpactService],
})
export class CredentialImpactModule {}
