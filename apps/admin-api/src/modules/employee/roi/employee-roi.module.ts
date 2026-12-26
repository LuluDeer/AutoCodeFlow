import { Module } from "@nestjs/common";

import { EmployeeRoiController } from "./employee-roi.controller";
import { EmployeeRoiService } from "./employee-roi.service";

/**
 * INNOV-16：企业数字员工效能与投资回报（ROI）记分卡独立模块（零迁移、纯只读）。
 *
 * 装配说明（交由主控在 `app.module.ts` 集中接线）：
 * - 仅依赖全局 `DataSource` 执行只读参数化 SQL，与 `EmployeeModule` 零循环依赖；
 * - 建议在 `AppModule.imports` 中置于 `EmployeeModule` **之前**，确保静态路由
 *   `GET /api/employees/analytics/roi-scorecard` 优先于 `EmployeeController` 的
 *   参数路由 `GET /api/employees/:id/*` 注册。
 */
@Module({
  controllers: [EmployeeRoiController],
  providers: [EmployeeRoiService],
  exports: [EmployeeRoiService],
})
export class EmployeeRoiModule {}
