import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EmployeeEnvBinding } from "../../employee/env-bindings/entities/employee-env-binding.entity";
import { SandboxPolicyModule } from "../../sandbox-policy/sandbox-policy.module";
import { CredentialGrant } from "../../user-credentials/entities/credential-grant.entity";
import { AgentDurableApproval } from "../durable-approvals/entities/agent-durable-approval.entity";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentToolCall } from "../entities/agent-tool-call.entity";
import { AgentHookRun } from "../hooks/entities/agent-hook-run.entity";
import { AgentLifecycleHook } from "../hooks/entities/agent-lifecycle-hook.entity";
import { SessionManifestController } from "./session-manifest.controller";
import { SessionManifestService } from "./session-manifest.service";

/**
 * 会话有效能力与沙箱清单 + Hook 执行追踪独立子模块（零迁移、零循环依赖）。
 *
 * 装配说明：
 *  - 仅依赖相关实体的 `TypeOrmModule.forFeature(...)` 与 `SandboxPolicyModule`，
 *    不 import `AgentModule`，避免循环依赖；
 *  - 由主装配方将 `SessionManifestModule` 加入 `app.module.ts` 的 `imports`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      AgentSession,
      AgentToolCall,
      AgentDurableApproval,
      AgentHookRun,
      AgentLifecycleHook,
      CredentialGrant,
      EmployeeEnvBinding,
    ]),
    SandboxPolicyModule,
  ],
  controllers: [SessionManifestController],
  providers: [SessionManifestService],
  exports: [SessionManifestService],
})
export class SessionManifestModule {}
