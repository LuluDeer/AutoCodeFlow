import { Global, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AuditModule } from "../../audit/audit.module";
import { ProjectMember } from "../../project/entities/project-member.entity";
import { CredentialGrant } from "../../user-credentials/entities/credential-grant.entity";
import { UserCredential } from "../../user-credentials/entities/user-credential.entity";
import { Employee } from "../entities/employee.entity";
import { EmployeeEnvBindingsController } from "./employee-env-bindings.controller";
import { EmployeeEnvBindingsService } from "./employee-env-bindings.service";
import { EmployeeEnvBinding } from "./entities/employee-env-binding.entity";

/**
 * W44-16（r78 G8）：数字员工受控环境变量与凭据引用绑定独立模块。
 *
 * 与 `EmployeeLeaseModule` / `EmployeeBudgetModule` 同款 `@Global()` 独立模块：
 * - 由 `app.module.ts` 直接引入，不修改 `employee.module.ts`；
 * - 全局导出 `EmployeeEnvBindingsService`，供员工运行时 Prompt 组装与执行派发层
 *   直接消费 `resolveSafeSummaryForPrompt` / `resolveRuntimeEnv`，避免与 AgentModule 成环。
 */
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EmployeeEnvBinding,
      Employee,
      UserCredential,
      CredentialGrant,
      ProjectMember,
    ]),
    AuditModule,
  ],
  controllers: [EmployeeEnvBindingsController],
  providers: [EmployeeEnvBindingsService],
  exports: [EmployeeEnvBindingsService],
})
export class EmployeeEnvBindingsModule {}
