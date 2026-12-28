import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { BriefingSchedulesController } from "./briefing-schedules.controller";
import { BriefingSchedulesService } from "./briefing-schedules.service";
import { BriefingSchedule } from "./entities/briefing-schedule.entity";

/**
 * 定时主动运维简报与订阅投递引擎模块。
 *
 * 零循环依赖设计：
 * - 仅导入 `TypeOrmModule.forFeature([BriefingSchedule])`；
 * - 聚合统计直接复用全局 `DataSource`（显式 `@InjectDataSource()`）；
 * - 审计（`AuditService`）与多副本 Leader 门禁（`LeaderGateService`）由全局模块提供；
 * - 站内信与通知渠道在投递期经 `ModuleRef` 惰性解析，避免模块间耦合。
 */
@Module({
  imports: [TypeOrmModule.forFeature([BriefingSchedule])],
  controllers: [BriefingSchedulesController],
  providers: [BriefingSchedulesService],
  exports: [BriefingSchedulesService],
})
export class BriefingSchedulesModule {}
