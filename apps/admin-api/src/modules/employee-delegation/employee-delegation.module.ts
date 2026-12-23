import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EmployeeModule } from "../employee/employee.module";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { WorkItem } from "../employee/objects/entities/work-item.entity";
import { EmployeeDelegation } from "./entities/employee-delegation.entity";
import { EmployeeDelegationEvent } from "./entities/employee-delegation-event.entity";
import { EmployeeDelegationService } from "./delegation.service";
import { EmployeeDelegationController } from "./delegation.controller";

/**
 * R40-S4 内部委派模块（租户内员工间委派，S6）。
 *
 * 依赖面刻意很窄：
 *  - `EmployeeModule` 仅复用其导出的 `WorkItemService`（接受后落工作项，复用既有
 *    冻结状态机与业务对象取/建逻辑）；EmployeeModule 不反向依赖本模块，无循环依赖；
 *  - 实体只在本模块 `forFeature` 声明只读用到的 Employee / EmployeeGrant / WorkItem，
 *    不改动这些既有实体文件；
 *  - 不引入新队列、调度器或审计 provider（AuditService 由全局 AuditModule 提供）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EmployeeDelegation,
      EmployeeDelegationEvent,
      Employee,
      EmployeeGrant,
      WorkItem,
    ]),
    EmployeeModule,
  ],
  controllers: [EmployeeDelegationController],
  providers: [EmployeeDelegationService],
  exports: [EmployeeDelegationService],
})
export class EmployeeDelegationModule {}
