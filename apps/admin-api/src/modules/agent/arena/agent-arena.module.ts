import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AiModule } from "../../ai/ai.module";
import { LlmGatewayModule } from "../../llm-gateway/llm-gateway.module";
import { AgentModule } from "../agent.module";
import { SessionModelPreferenceModule } from "../model-preference/session-model-preference.module";
import { AgentArenaController } from "./agent-arena.controller";
import { AgentArenaService } from "./agent-arena.service";
import { AgentArenaRun } from "./entities/agent-arena-run.entity";
import { AgentArenaVote } from "./entities/agent-arena-vote.entity";

/**
 * FEAT-MULTI-MODEL-ARENA / FEAT-ARENA-BLIND-ELO：多模型并行对比、盲测成对投票与
 * 确定性企业 Elo 排行榜独立模块。
 *
 * 装配说明：
 *  - 消费 `AiModule`（`AiService`）、`AgentModule`（只读 `AgentSessionService`）、
 *    `SessionModelPreferenceModule`（受控可用模型与标准别名解析）与 `LlmGatewayModule`（别名回退），无循环依赖；
 *  - 注册 `AgentArenaRun` 与 `AgentArenaVote` 持久化仓储（表结构由迁移
 *    `1790000000420-AddAgentArenaVotes` 管理），并通过 `@InjectDataSource()` 只读加载价目表；
 *  - `AgentArenaModule` 已挂载在 `apps/admin-api/src/app.module.ts` 中，无需修改主装配文件。
 */
@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forFeature([AgentArenaRun, AgentArenaVote]),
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
