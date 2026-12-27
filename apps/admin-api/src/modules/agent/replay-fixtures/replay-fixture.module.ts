import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AuditModule } from "../../audit/audit.module";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { AgentToolCall } from "../entities/agent-tool-call.entity";
import { ReplayFixtureController } from "./replay-fixture.controller";
import { ReplayFixtureService } from "./replay-fixture.service";

/**
 * 确定性会话回放夹具导出与无密钥 CI 回归校验独立子模块（零迁移、零循环依赖）。
 *
 * 装配说明：
 *  - 仅依赖 `TypeOrmModule.forFeature([AgentSession, AgentStep, AgentToolCall])`
 *    与 `AuditModule`，不 import `AgentModule` 或 `AiModule`，彻底避免循环依赖并从
 *    依赖图层面保证离线校验零 LLM 调用、零工具副作用；
 *  - 由集成方将 `ReplayFixtureModule` 加入 `app.module.ts` 的 `imports`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AgentSession, AgentStep, AgentToolCall]),
    AuditModule,
  ],
  controllers: [ReplayFixtureController],
  providers: [ReplayFixtureService],
  exports: [ReplayFixtureService],
})
export class ReplayFixtureModule {}
