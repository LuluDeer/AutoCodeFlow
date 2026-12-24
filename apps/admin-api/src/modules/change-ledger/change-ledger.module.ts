import { Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { TypeOrmModule } from "@nestjs/typeorm";

import { KnowledgeBaseModule } from "../knowledge-base/knowledge-base.module";
import { SystemConfigModule } from "../config/config.module";
import { ChangeLedgerEntry } from "./entities/change-ledger-entry.entity";
import { ChangeLedgerService } from "./change-ledger.service";
import { ChangeLedgerController } from "./change-ledger.controller";
import { ChangeLedgerInterceptor } from "./change-ledger.interceptor";

/**
 * W4-9：资产变更 diff 时间线与白名单安全回滚账本独立模块。
 *
 * 依赖面：
 *  - `ChangeLedgerEntry` 为本模块自有实体；
 *  - 回滚 KB 文章走 `KnowledgeBaseModule` 导出的 `KbDocService`（公开更新方法，
 *    自身生成新版本快照）；回滚系统配置走 `SystemConfigModule` 导出的
 *    `SystemConfigService`（公开 upsert，写历史并广播缓存失效）；
 *  - 审计经全局 `AuditService`（@Global）旁路写入，失败不阻断业务；
 *  - 自动采集拦截器在本模块内以 `APP_INTERCEPTOR` 注册，import 本模块即生效。
 *
 * 由 lead 集成时在 `app.module.ts` 接线 `imports: [ChangeLedgerModule]`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ChangeLedgerEntry]),
    KnowledgeBaseModule,
    SystemConfigModule,
  ],
  controllers: [ChangeLedgerController],
  providers: [
    ChangeLedgerService,
    { provide: APP_INTERCEPTOR, useClass: ChangeLedgerInterceptor },
  ],
  exports: [ChangeLedgerService],
})
export class ChangeLedgerModule {}
