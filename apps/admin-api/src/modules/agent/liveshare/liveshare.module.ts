import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentLiveSharePublicController } from "./agent-live-share-public.controller";
import { AgentLiveShareController } from "./agent-live-share.controller";
import { AgentLiveShareService } from "./agent-live-share.service";
import { AgentSessionShare } from "./entities/agent-session-share.entity";

/**
 * Wave 21（w21-liveshare）：会话只读分享模块。
 *
 * - TypeOrmModule.forFeature([AgentSessionShare]) 只注册本切片新表；
 * - 导入 AgentModule 以消费其导出的 AgentSessionService（步骤与归属校验用）；
 * - 本文件不改 app.module.ts —— 由 lead 在集成时把本模块加入 imports。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSessionShare])],
  controllers: [AgentLiveShareController, AgentLiveSharePublicController],
  providers: [AgentLiveShareService],
  exports: [AgentLiveShareService],
})
export class LiveShareModule {}
