import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ScimAdminController } from "./scim-admin.controller";
import { ScimV2Controller } from "./scim-v2.controller";
import { ScimGroup } from "./entities/scim-group.entity";
import { ScimToken } from "./entities/scim-token.entity";
import { ScimTokenGuard } from "./guards/scim-token.guard";
import { ScimService } from "./scim.service";

/**
 * R10 / W16-3 SCIM 2.0 目录同步模块。
 *
 * `forFeature` 只注册本模块两张表；`users` / `refresh_tokens` 通过 `DataSource`
 * 参数化 SQL 访问，避免与 UsersModule 成环。审计走 `@Optional() AuditService`
 * （AuditModule 为 @Global）。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ScimToken, ScimGroup])],
  controllers: [ScimV2Controller, ScimAdminController],
  providers: [ScimService, ScimTokenGuard],
  exports: [ScimService],
})
export class ScimModule {}
