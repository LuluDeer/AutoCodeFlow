import { Module } from "@nestjs/common";

import { EmployeePreflightController } from "./employee-preflight.controller";
import { EmployeePreflightService } from "./employee-preflight.service";

/**
 * FEAT-EMPLOYEE-PLAYGROUND：数字员工发布前体检与策略预演独立模块。
 *
 * - 零新增表 / 零迁移：仅经全局 `@InjectDataSource()` 执行参数化只读查询；
 * - 零 DI 环：不直接 import `EmployeeModule` / `AgentModule` / `SandboxPolicyModule`，
 *   所有跨模块协作服务（`SandboxPolicyService`、`ToolPolicyGateCollaborator`、
 *   `AgentToolPermissionService`、`SessionModelPreferenceService`）均以 `@Optional()` 注入
 *   并在运行时经 `ModuleRef` 惰性解析，缺席时按 fail-open 优雅降级；
 * - 由主控在 `app.module.ts` 集中注册，无需修改 `employee.module.ts`。
 */
@Module({
  imports: [],
  controllers: [EmployeePreflightController],
  providers: [EmployeePreflightService],
  exports: [EmployeePreflightService],
})
export class EmployeePreflightModule {}
