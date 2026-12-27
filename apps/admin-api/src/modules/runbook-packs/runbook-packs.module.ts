import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Capability } from "../capability/entities/capability.entity";
import { Sop } from "../sop/entities/sop.entity";
import { CustomRunbookPack } from "./entities/custom-runbook-pack.entity";
import { RunbookPackInstall } from "./entities/runbook-pack-install.entity";
import { RunbookPacksController } from "./runbook-packs.controller";
import { RunbookPacksService } from "./runbook-packs.service";

/**
 * 企业级自动化 Runbook Pack 注册表与安全一键安装模块。
 *
 * 依赖边界：
 *  - 通过 `TypeOrmModule.forFeature` 直接注册本域实体与跨模块实体 `Sop`、`Capability`，
 *    不引入 `SopModule` 或 `CapabilityModule`，彻底杜绝模块间循环依赖；
 *  - 全局 `@Global()` 的 `AuditService` 以 `@Optional()` 注入。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      RunbookPackInstall,
      CustomRunbookPack,
      Sop,
      Capability,
    ]),
  ],
  controllers: [RunbookPacksController],
  providers: [RunbookPacksService],
  exports: [RunbookPacksService],
})
export class RunbookPacksModule {}
