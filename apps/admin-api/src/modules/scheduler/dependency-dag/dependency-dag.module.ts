import { Module } from "@nestjs/common";
import { DependencyDagController } from "./dependency-dag.controller";
import { DependencyDagService } from "./dependency-dag.service";

/**
 * 跨任务依赖与触发拓扑图谱独立子模块（零迁移、纯计算 + 参数化只读 SQL）。
 *
 * 装配说明（供主控在 `app.module.ts` 接入）：
 * - 仅可选依赖全局 `DataSource` 执行只读参数化 SQL，与现有 `SchedulerModule` / `TaskModule` 零循环依赖；
 * - 所有路由均为静态路径（`/scheduler/dependency-dag/graph`、`/scheduler/dependency-dag/blast-radius`）。
 */
@Module({
  controllers: [DependencyDagController],
  providers: [DependencyDagService],
  exports: [DependencyDagService],
})
export class DependencyDagModule {}
