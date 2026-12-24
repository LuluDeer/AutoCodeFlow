import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { User } from "../users/entities/user.entity";
import { AssetTransferReport } from "./entities/asset-transfer-report.entity";
import { AssetTransferService } from "./asset-transfer.service";
import { AssetTransferController } from "./asset-transfer.controller";

/**
 * W4-4：转岗 / 离职资产移交独立模块。
 *
 * 依赖面刻意很窄：
 *  · `AssetTransferReport` 为本模块自有实体；`User` 仅以只读实体注册用于接收人
 *    存在性 / 启用态核对，不改用户实体文件；
 *  · 资产过户走本模块注册表（`asset-transfer.registry.ts`）内固定白名单的
 *    参数化 SQL，不 import 其它业务 Service 的写方法；
 *  · 审计经全局 `AuditService`（@Global）旁路写入，失败不阻断业务。
 *
 * 由 lead 集成时在 `app.module.ts` 接线 `imports: [AssetTransferModule]`。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AssetTransferReport, User])],
  controllers: [AssetTransferController],
  providers: [AssetTransferService],
  exports: [AssetTransferService],
})
export class AssetTransferModule {}
