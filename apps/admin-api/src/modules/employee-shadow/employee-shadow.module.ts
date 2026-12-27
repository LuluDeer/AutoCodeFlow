import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EmployeeVersion } from "../employee/entities/employee-version.entity";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeShadowController } from "./employee-shadow.controller";
import { EmployeeShadowService } from "./employee-shadow.service";
import { EmployeeShadowCampaign } from "./entities/employee-shadow-campaign.entity";
import { EmployeeShadowComparison } from "./entities/employee-shadow-comparison.entity";

/**
 * 数字员工灰度影子演练与差异比对模块。
 *
 * 依赖单向无环：
 *  - 仅通过 `TypeOrmModule.forFeature` 直接注册本模块实体与 `Employee` / `EmployeeVersion`
 *    只读校验仓储，避免引入 `EmployeeModule` 造成循环依赖；
 *  - `AuditModule` 为 `@Global()`，`AuditService` 以 `@Optional()` 注入。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EmployeeShadowCampaign,
      EmployeeShadowComparison,
      Employee,
      EmployeeVersion,
    ]),
  ],
  controllers: [EmployeeShadowController],
  providers: [EmployeeShadowService],
  exports: [EmployeeShadowService],
})
export class EmployeeShadowModule {}
