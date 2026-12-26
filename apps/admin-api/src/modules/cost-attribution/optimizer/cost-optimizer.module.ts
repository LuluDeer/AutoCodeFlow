import { Module } from "@nestjs/common";

import { CostOptimizerController } from "./cost-optimizer.controller";
import { CostOptimizerService } from "./cost-optimizer.service";

/**
 * INNOV-7：AI 成本智能优化与省钱顾问模块（零迁移、纯只读聚合、fail-open）。
 *
 * 依赖全局 TypeORM `DataSource`；接入时可直接导入 `CostAttributionModule` 或 `AppModule`。
 */
@Module({
  controllers: [CostOptimizerController],
  providers: [CostOptimizerService],
  exports: [CostOptimizerService],
})
export class CostOptimizerModule {}
