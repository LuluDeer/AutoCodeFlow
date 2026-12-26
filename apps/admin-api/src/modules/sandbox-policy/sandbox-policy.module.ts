import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { SystemConfigModule } from "../config/config.module";
import { SandboxAuditEvent } from "./entities/sandbox-audit-event.entity";
import { SandboxPolicy } from "./entities/sandbox-policy.entity";
import { SandboxPolicyAuthHelper } from "./sandbox-policy-auth.helper";
import { SandboxPolicyController } from "./sandbox-policy.controller";
import { SandboxPolicyService } from "./sandbox-policy.service";

/**
 * W45-9（r78 K3）：沙箱姿态策略化与执行器沙箱审计回传模块。
 *
 * 依赖面：
 *  - `TypeOrmModule.forFeature` 注册 `sandbox_policies` 与 `sandbox_audit_events`；
 *  - `SystemConfigModule` 提供 `SystemConfigService` 供执行器共享令牌校验复用；
 *  - `AuditModule` 与 `ConfigModule` 均为全局模块，无需重复导入。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([SandboxPolicy, SandboxAuditEvent]),
    SystemConfigModule,
  ],
  controllers: [SandboxPolicyController],
  providers: [SandboxPolicyService, SandboxPolicyAuthHelper],
  exports: [SandboxPolicyService],
})
export class SandboxPolicyModule {}
