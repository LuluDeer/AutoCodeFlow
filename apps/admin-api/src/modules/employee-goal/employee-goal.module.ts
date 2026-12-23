import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { EmployeeGoalController } from "./employee-goal.controller";
import { EmployeeGoalService } from "./employee-goal.service";
import { EmployeeGoal } from "./entities/employee-goal.entity";
import { EmployeeGoalMilestone } from "./entities/employee-goal-milestone.entity";

/**
 * 员工目标与里程碑（R40-S1）独立模块。
 *
 * 不修改既有 `employee.module.ts`；由 lead 集成时在 `app.module.ts` 接线
 * `imports: [EmployeeGoalModule]`。`Employee` / `EmployeeGrant` 仅以只读实体
 * 注册用于存在性核对与授权谓词，不修改这两个实体文件。
 *
 * 审计走 `@Optional()` 注入：`AuditModule` 为 `@Global()`，standalone 单测 /
 * 裁剪装配未挂 AuditModule 时 service 内审计为 null，装配零变化。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EmployeeGoal,
      EmployeeGoalMilestone,
      Employee,
      EmployeeGrant,
    ]),
  ],
  controllers: [EmployeeGoalController],
  providers: [EmployeeGoalService],
  exports: [EmployeeGoalService],
})
export class EmployeeGoalModule {}
