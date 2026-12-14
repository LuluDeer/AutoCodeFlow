import { Global, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { BudgetAllocation } from "./budget-allocation.entity";
import { EmployeeBudgetController } from "./employee-budget.controller";
import { EmployeeBudgetService } from "./employee-budget.service";
import { WorkItemBudgetAutomationController } from "./work-item-budget-automation.controller";
import { WorkItemBudgetAutomationService } from "./work-item-budget-automation.service";

/**
 * P3-C · 预算分配独立 Nest 模块（任务书 §4：由 `app.module.ts` 追加 import，
 * 不动 `employee.module.ts`）。
 *
 * 与 employee-lease.module.ts 同款 `@Global()` + 导出 service：后续切片
 * 的工具层可用 `ModuleRef.get({ strict: false })` 惰性解析，无需新增模块依赖。
 *
 * 预算自动化把 `employee-work-items/:id/budget-reserve|budget-settle` 两条
 * 路由挂在本模块（与 WorkItemController 同前缀、不同路径），避免改动
 * employee.module.ts；两条路由复用全局 JwtAuthGuard + 类级 @Roles(ADMIN)。
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([BudgetAllocation])],
  controllers: [EmployeeBudgetController, WorkItemBudgetAutomationController],
  providers: [EmployeeBudgetService, WorkItemBudgetAutomationService],
  exports: [EmployeeBudgetService],
})
export class EmployeeBudgetModule {}
