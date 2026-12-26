import { Module } from "@nestjs/common";

import { PolicyExplainController } from "./policy-explain.controller";
import { PolicyExplainService } from "./policy-explain.service";

/**
 * 统一多层策略溯源诊断模块（Policy Explain，零数据库迁移、零循环依赖）。
 *
 * 装配说明：
 *  - `PolicyExplainService` 全部依赖均通过 `@Optional()` 声明并在运行期经
 *    `ModuleRef.get(..., { strict: false })` 惰性解析，因此本模块无需 import
 *    `AgentModule` / `SandboxPolicyModule` / `ExecutorNetworkPolicyModule` /
 *    `GuardrailsModule` 等特性模块，彻底杜绝循环依赖；
 *  - 集成时只需将 `PolicyExplainModule` 加入 `apps/admin-api/src/app.module.ts` 的 `imports`。
 */
@Module({
  controllers: [PolicyExplainController],
  providers: [PolicyExplainService],
  exports: [PolicyExplainService],
})
export class PolicyExplainModule {}
