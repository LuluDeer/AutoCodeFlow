import { Module } from "@nestjs/common";
import { TaskReliabilityController } from "./task-reliability.controller";
import { TaskReliabilityService } from "./task-reliability.service";

/**
 * INNOV-15：定时任务抖动/脆弱度评分与执行器偏斜诊断引擎独立模块（零迁移、纯只读）。
 *
 * 装配说明（交由主控在 `app.module.ts` 集中接线）：
 * - 仅通过 `@InjectDataSource()` 依赖全局 `DataSource` 执行只读参数化 SQL，与 `TaskModule` 零循环依赖；
 * - ⚠️ 必须在 `AppModule.imports` 中置于 `TaskModule` **之前**，以确保静态路由
 *   `GET /api/tasks/reliability/flakiness` 优先于 `TaskController` 的参数路由
 *   `GET /api/tasks/:id` 注册。
 */
@Module({
  controllers: [TaskReliabilityController],
  providers: [TaskReliabilityService],
  exports: [TaskReliabilityService],
})
export class TaskReliabilityModule {}
