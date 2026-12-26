import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";

import { AiModule } from "../../ai/ai.module";
import { LlmGatewayModule } from "../../llm-gateway/llm-gateway.module";
import { AgentModule } from "../agent.module";
import { SessionModelPreferenceModule } from "../model-preference/session-model-preference.module";
import { AgentArenaController } from "./agent-arena.controller";
import { AgentArenaService } from "./agent-arena.service";

/**
 * FEAT-MULTI-MODEL-ARENA：多模型并行对比竞技场独立模块（零数据库迁移）。
 *
 * 装配说明：
 *  - 消费 `AiModule`（`AiService`）、`AgentModule`（只读 `AgentSessionService`）、
 *    `SessionModelPreferenceModule`（受控可用模型与标准别名解析）与 `LlmGatewayModule`（别名回退），无循环依赖；
 *  - 通过全局 `@InjectDataSource()` 只读加载 `model_prices` / `system_configs` 价目表估算费用；
 *  - 主控集成时仅需将 `AgentArenaModule` 加入 `apps/admin-api/src/app.module.ts` 的 `imports`。
 */
@Module({
  imports: [
    ConfigModule,
    AgentModule,
    AiModule,
    SessionModelPreferenceModule,
    LlmGatewayModule,
  ],
  controllers: [AgentArenaController],
  providers: [AgentArenaService],
  exports: [AgentArenaService],
})
export class AgentArenaModule {}
