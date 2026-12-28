import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ConfigPromotionBundle } from "./entities/config-promotion-bundle.entity";
import { EnvPromotionController } from "./env-promotion.controller";
import { EnvPromotionService } from "./env-promotion.service";

/**
 * 跨环境配置晋升模块（Dev → Staging → Prod）。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块 `config_promotion_bundles` 实体；
 *  - 跨资产快照读取、预检比对、事务级应用与回滚经由 `@InjectDataSource()` 参数化 SQL 执行，不引入跨模块循环依赖；
 *  - 审计留痕消费全局 `AuditService`（`@Optional()` 容错装配）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ConfigPromotionBundle])],
  controllers: [EnvPromotionController],
  providers: [EnvPromotionService],
  exports: [EnvPromotionService],
})
export class EnvPromotionModule {}
