import { Global, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { BudgetAllocation } from "./budget-allocation.entity";
import { EmployeeBudgetController } from "./employee-budget.controller";
import { EmployeeBudgetService } from "./employee-budget.service";

/**
 * P3-C · 预算分配独立 Nest 模块（任务书 §4：由 `app.module.ts` 追加 import，
 * 不动 `employee.module.ts`）。
 *
 * 与 employee-lease.module.ts 同款 `@Global()` + 导出 service：后续切片
 * 的工具层可用 `ModuleRef.get({ strict: false })` 惰性解析，无需新增模块依赖。
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([BudgetAllocation])],
  controllers: [EmployeeBudgetController],
  providers: [EmployeeBudgetService],
  exports: [EmployeeBudgetService],
})
export class EmployeeBudgetModule {}
