import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { MaintenanceWindow } from "./entities/maintenance-window.entity";
import { MaintenanceWindowsController } from "./maintenance-windows.controller";
import { MaintenanceWindowsService } from "./maintenance-windows.service";

/**
 * 企业级维护窗口与发布冻结日历模块。
 *
 * 导出 `MaintenanceWindowsService`（核心方法 `evaluateWindowForTask(projectId, tags, at)`），
 * 供调度器、编排引擎及其他业务模块在触发前查询当前冻结/审批策略。
 * 审计依赖由全局 `AuditModule` 自动注入（`@Optional()` 兼容独立单测装配）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([MaintenanceWindow])],
  controllers: [MaintenanceWindowsController],
  providers: [MaintenanceWindowsService],
  exports: [MaintenanceWindowsService],
})
export class MaintenanceWindowsModule {}
