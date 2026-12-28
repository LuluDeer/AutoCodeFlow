import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentSessionSearchDoc } from "./entities/agent-session-search-doc.entity";
import { AgentSessionQueryController } from "./session-query.controller";
import { AgentSessionQueryService } from "./session-query.service";

/**
 * Wave 20（w20-session-query）：跨会话消息全文检索模块。
 *
 * 装配：`AgentModule` 已导出 `AgentSessionService`（listSteps / requireById），
 * TypeOrmModule.forFeature 注册 `AgentSessionSearchDoc` 仓库。本文件不改
 * `app.module.ts` —— 由 lead 在集成时把 `AgentSessionQueryModule` 加入 imports。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSessionSearchDoc])],
  controllers: [AgentSessionQueryController],
  providers: [AgentSessionQueryService],
  exports: [AgentSessionQueryService],
})
export class AgentSessionQueryModule {}
