import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentSession } from "../entities/agent-session.entity";
import { AgentModule } from "../agent.module";
import { AgentSessionTitleController } from "./agent-session-title.controller";
import { AgentSessionTitleService } from "./agent-session-title.service";

/**
 * Wave 20（w20-session-title）：会话自动标题独立模块。
 *
 * 装配：`AgentModule` 已导出 `AgentSessionService`（取步骤与归属校验），
 * `TypeOrmModule.forFeature` 注册 `AgentSession` 仓库（读写标题三列）。
 * 本文件不改 `app.module.ts` —— 由 lead 在集成时把 `SessionTitleModule`
 * 加入 imports。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSession])],
  controllers: [AgentSessionTitleController],
  providers: [AgentSessionTitleService],
  exports: [AgentSessionTitleService],
})
export class SessionTitleModule {}
