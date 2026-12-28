import { Module } from "@nestjs/common";
import { ExecutorCapacityController } from "./executor-capacity.controller";
import { ExecutorCapacityService } from "./executor-capacity.service";

/**
 * INNOV-17：执行器集群容量水位与 SPOF 风险诊断独立模块（零迁移、纯只读聚合）。
 *
 * 直接注入全局 TypeORM `DataSource`（`@InjectDataSource()`），不 import 其他业务模块，
 * 避免模块循环依赖。集成时只需在 `AppModule`（或 `ExecutorModule`）的 `imports` 中注册
 * `ExecutorCapacityModule`。
 */
@Module({
  controllers: [ExecutorCapacityController],
  providers: [ExecutorCapacityService],
  exports: [ExecutorCapacityService],
})
export class ExecutorCapacityModule {}
