import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AiModule } from "../../ai/ai.module";
import { SystemConfigModule } from "../../config/config.module";
import { LlmGatewayModule } from "../../llm-gateway/llm-gateway.module";
import { AgentModule } from "../agent.module";
import { AgentSessionModelPreference } from "./entities/agent-session-model-preference.entity";
import { SessionModelPreferenceController } from "./session-model-preference.controller";
import { SessionModelPreferenceService } from "./session-model-preference.service";

/**
 * W44-15（r78 G3）：会话级模型 / Provider 偏好与受控模型选择器独立模块。
 *
 * - 只注册本切片新表 `AgentSessionModelPreference`，不侵入 `AgentModule` 或 `agent-session.entity.ts`；
 * - 导入 `AgentModule`（归属校验）、`AiModule`（注册表视图与默认路由）、`LlmGatewayModule`（别名与能力评估）、
 *   `SystemConfigModule`（企业策略约束）；无循环依赖；
 * - `AiProviderHealthService` 为 `@Optional()` 注入：待集成阶段由 `AiModule` 导出后自动启用实时冷却熔断感知；
 * - 集成时由编排者将本模块加入 `app.module.ts` 的 `imports`，并通过 `ModuleRef` 在运行时注入 `resolveEffectiveModelForSession`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AgentSessionModelPreference]),
    AgentModule,
    AiModule,
    LlmGatewayModule,
    SystemConfigModule,
  ],
  controllers: [SessionModelPreferenceController],
  providers: [SessionModelPreferenceService],
  exports: [SessionModelPreferenceService],
})
export class SessionModelPreferenceModule {}
