import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Employee } from "../employee/entities/employee.entity";
import { WorkItem } from "../employee/objects/entities/work-item.entity";
import { UserNotification } from "../user-notification/entities/user-notification.entity";
import { EmployeeDelegation } from "../employee-delegation/entities/employee-delegation.entity";
import { EmployeeDelegationModule } from "../employee-delegation/employee-delegation.module";
import { BulkOpsController } from "./bulk-ops.controller";
import { BulkOpsService } from "./bulk-ops.service";

/**
 * 批量操作模块（W4-10）。
 *
 * 依赖面：
 *  - `forFeature` 注册本模块读写用到的实体；授权员工范围走 DataSource 参数化只读
 *    SQL（与 my-todo 聚合同口径），不反向依赖 EmployeeModule 的服务层；
 *  - `EmployeeDelegationModule` 单向提供 `EmployeeDelegationService`，委派批量取消
 *    复用既有状态机 / 可见性 / 留痕逻辑，不重写 SQL；
 *  - `AuditService` 由全局 AuditModule 提供，无需在此 import。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      WorkItem,
      UserNotification,
      EmployeeDelegation,
      Employee,
    ]),
    EmployeeDelegationModule,
  ],
  controllers: [BulkOpsController],
  providers: [BulkOpsService],
  exports: [BulkOpsService],
})
export class BulkOpsModule {}
