import { Module } from "@nestjs/common";
import { ScheduleAdvisorController } from "./schedule-advisor.controller";
import { ScheduleAdvisorService } from "./schedule-advisor.service";

/**
 * INNOV-3：定时任务并发热力图与智能错峰顾问独立模块（零迁移、纯只读）。
 *
 * 装配说明（交由主控在 `app.module.ts` 集中接线）：
 * - 仅依赖全局 `DataSource` 执行只读参数化 SQL，与 `TaskModule` 零循环依赖；
 * - ⚠️ 必须在 `AppModule.imports` 中置于 `TaskModule` **之前**，以确保静态路由
 *   `GET /api/tasks/schedule-advisor/heatmap` 优先于 `TaskController` 的参数路由
 *   `GET /api/tasks/:id` 注册。
 */
@Module({
  controllers: [ScheduleAdvisorController],
  providers: [ScheduleAdvisorService],
  exports: [ScheduleAdvisorService],
})
export class ScheduleAdvisorModule {}
