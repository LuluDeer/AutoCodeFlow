import { Global, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EmployeeLeaseController } from "./employee-lease.controller";
import { EmployeeLeaseService } from "./employee-lease.service";
import { ResourceLease } from "./entities/resource-lease.entity";

/**
 * P2-B · 资源租约独立 Nest 模块（任务书 §1：由 `app.module.ts` 挂载，
 * 不与 P2-A 抢 `employee.module.ts`）。
 *
 * 标记 `@Global()` 的理由与 `user-notification.module.ts` 同款：Agent 工具层
 * （`ToolBinderService`）需要按资源键 acquire/release，但 AgentModule 不能
 * import EmployeeModule（既有依赖方向是 EmployeeModule → AgentModule）。
 * 全局导出后，工具层用既有 `ModuleRef.get({ strict:false })` 惰性解析即可，
 * 不新增模块依赖环，也不改 AgentModule 的装配面。
 *
 * 本模块只注册 `resource_lease` 实体；`resource_lease_counter` 仅由 service
 * 通过原始 SQL 维护（无实体、无 repository）。
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([ResourceLease])],
  controllers: [EmployeeLeaseController],
  providers: [EmployeeLeaseService],
  exports: [EmployeeLeaseService],
})
export class EmployeeLeaseModule {}
