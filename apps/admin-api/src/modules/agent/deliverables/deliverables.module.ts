import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EmployeeGrant } from "../../employee/entities/employee-grant.entity";
import { Employee } from "../../employee/entities/employee.entity";
import { AgentModule } from "../agent.module";
import { AgentDeliverablesController } from "./deliverables.controller";
import { AgentDeliverablesService } from "./deliverables.service";
import { AgentTurnDeliverable } from "./entities/agent-turn-deliverable.entity";
import { EmployeeDeliverablesController } from "./employee-deliverables.controller";

/**
 * Wave 21（w21-deliverables）：每轮交付物与工作区变更摘要模块。
 *
 * - `TypeOrmModule.forFeature([AgentTurnDeliverable])` 只注册本切片新表；
 * - 导入 AgentModule 以消费其导出的 AgentSessionService（归属校验用）；
 * - 本文件不改 app.module.ts —— 由 lead 在集成时把本模块加入 imports。
 *
 * Wave 38（W38-2）：员工产出读面（`GET /employees/:id/deliverables`）注册在
 * 本模块而非 EmployeeModule——`employee.module.ts` 由 lead 收口，本切片不改；
 * forFeature 补 `Employee` / `EmployeeGrant` 两个只读仓储（员工存在性与
 * 「有效 grant 持有者」收窄），不引入 EmployeeModule（避免模块环）。
 */
@Module({
  imports: [
    AgentModule,
    TypeOrmModule.forFeature([AgentTurnDeliverable, Employee, EmployeeGrant]),
  ],
  controllers: [AgentDeliverablesController, EmployeeDeliverablesController],
  providers: [AgentDeliverablesService],
  exports: [AgentDeliverablesService],
})
export class AgentDeliverablesModule {}
