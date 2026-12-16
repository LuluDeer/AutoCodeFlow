import { Global, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EmployeeQuotaLayerController } from "./employee-quota-layer.controller";
import { EmployeeQuotaLayer } from "./entities/employee-quota-layer.entity";
import { EmployeeQuotaLayerService } from "./quota-layers.service";

/**
 * Phase 2 · 三层配额独立 Nest 模块（任务书 §5：由 `app.module.ts` 追加
 * import，不动 `employee.module.ts`）。
 *
 * `@Global()` + 导出 service 的写法与 employee-lease / employee-budget 同款：
 * `EmployeeDeskService` 用属性注入按类型解析本 service，不新增构造器参数，
 * 也不引入 EmployeeModule ↔ 本模块的模块依赖环。
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([EmployeeQuotaLayer])],
  controllers: [EmployeeQuotaLayerController],
  providers: [EmployeeQuotaLayerService],
  exports: [EmployeeQuotaLayerService],
})
export class EmployeeQuotaLayerModule {}
