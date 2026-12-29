import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EmployeeModule } from "../employee/employee.module";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { WorkItem } from "../employee/objects/entities/work-item.entity";
import { OrchestrationEdge } from "../orchestration/entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../orchestration/entities/orchestration-graph.entity";
import { OrchestrationNode } from "../orchestration/entities/orchestration-node.entity";
import { OrchestrationRun } from "../orchestration/entities/orchestration-run.entity";
import { EmployeeDelegation } from "./entities/employee-delegation.entity";
import { EmployeeDelegationEvent } from "./entities/employee-delegation-event.entity";
import { EmployeeDelegationService } from "./delegation.service";
import { RoundtableDelegationLinkService } from "./roundtable-delegation-link.service";
import { EmployeeDelegationController } from "./delegation.controller";
import { DelegationHandoffController } from "./delegation-handoff.controller";
import { DelegationRunFinishedListener } from "./delegation-run-finished.listener";
import { DelegationToGraphService } from "./delegation-to-graph.service";

/**
 * R40-S4 内部委派模块（租户内员工间委派，S6）。
 *
 * 依赖面刻意很窄：
 *  - `EmployeeModule` 仅复用其导出的 `WorkItemService`（接受后落工作项，复用既有
 *    冻结状态机与业务对象取/建逻辑）；EmployeeModule 不反向依赖本模块，无循环依赖；
 *  - 实体只在本模块 `forFeature` 声明只读用到的 Employee / EmployeeGrant / WorkItem，
 *    以及 W46-6 固化编排图写入用到的 OrchestrationGraph / Node / Edge，不引入 OrchestrationModule 避免成环；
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
      // W40-4：回流 listener 按 runId 回查 contextSnapshot（只读，判定 source=delegation）。
      OrchestrationRun,
      // W46-6：委派链一键固化为编排图（直接按实体写表，不反向 import OrchestrationModule）。
      OrchestrationGraph,
      OrchestrationNode,
      OrchestrationEdge,
    ]),
    EmployeeModule,
  ],
  controllers: [EmployeeDelegationController, DelegationHandoffController],
  providers: [
    EmployeeDelegationService,
    RoundtableDelegationLinkService,
    DelegationRunFinishedListener,
    DelegationToGraphService,
  ],
  exports: [
    EmployeeDelegationService,
    RoundtableDelegationLinkService,
    DelegationToGraphService,
  ],
})
export class EmployeeDelegationModule {}
