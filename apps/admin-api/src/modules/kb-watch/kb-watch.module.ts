import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { KbFreshnessPolicy } from "./entities/kb-freshness-policy.entity";
import { KbWatchController } from "./kb-watch.controller";
import { KbWatchService } from "./kb-watch.service";

/**
 * 知识库新鲜度雷达与近似重复分块检测模块（`KbWatchModule`）。
 *
 * 依赖边界：
 *  - 仅注册 `TypeOrmModule.forFeature([KbFreshnessPolicy])`；
 *  - 全局 `AuditService`、`DomainEventBus` 与 `DataSource` 均以 `@Optional()` 注入，零循环依赖。
 */
@Module({
  imports: [TypeOrmModule.forFeature([KbFreshnessPolicy])],
  controllers: [KbWatchController],
  providers: [KbWatchService],
  exports: [KbWatchService],
})
export class KbWatchModule {}
