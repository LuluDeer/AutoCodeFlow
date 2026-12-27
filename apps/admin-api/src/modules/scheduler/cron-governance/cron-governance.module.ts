import { Module } from "@nestjs/common";
import { CronGovernanceController } from "./cron-governance.controller";
import { CronGovernanceService } from "./cron-governance.service";

/**
 * Cron 执行治理独立子模块（零迁移、纯计算 + 参数化只读 SQL）。
 *
 * 装配说明（供主控在 `app.module.ts` 或 `scheduler.module.ts` 接入）：
 * - 仅可选依赖全局 `DataSource` 执行只读参数化 SQL，与现有 `SchedulerModule` / `TaskModule` 零循环依赖；
 * - 所有路由均为静态路径（`/scheduler/cron-governance/simulate`、`/scheduler/cron-governance/fleet-clashes`）。
 */
@Module({
  controllers: [CronGovernanceController],
  providers: [CronGovernanceService],
  exports: [CronGovernanceService],
})
export class CronGovernanceModule {}
