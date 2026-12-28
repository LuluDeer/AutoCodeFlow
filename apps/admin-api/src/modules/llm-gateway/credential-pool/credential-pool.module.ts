import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { SecretsCryptoModule } from "../../../common/secrets/secrets-crypto.module";
import { CredentialPoolController } from "./credential-pool.controller";
import { CredentialPoolService } from "./credential-pool.service";
import { LlmProviderPoolKey } from "./entities/llm-provider-pool-key.entity";

/**
 * LLM Provider 凭据池与订阅配额路由子模块（受 R3 + R13 启发）。
 *
 * 依赖单向无环：
 *  - `TypeOrmModule.forFeature([LlmProviderPoolKey])` 注册持久化表仓储；
 *  - `SecretsCryptoModule` 提供统一 AES-256-GCM 加解密能力；
 *  - `ConfigModule` / `AuditModule` 为全局模块，按 `@Optional()` 注入；
 *  - 可直接在 `AppModule`（或 `LlmGatewayModule`）导入并导出 `CredentialPoolService`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([LlmProviderPoolKey]),
    SecretsCryptoModule,
  ],
  controllers: [CredentialPoolController],
  providers: [CredentialPoolService],
  exports: [CredentialPoolService],
})
export class CredentialPoolModule {}
