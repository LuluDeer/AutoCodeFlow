import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentSessionReferenceController } from "./agent-session-reference.controller";
import { AgentSessionReferenceService } from "./agent-session-reference.service";
import { AgentSessionReference } from "./entities/agent-session-reference.entity";

/**
 * W20 session-reference slice 模块。
 *
 * - `TypeOrmModule.forFeature([AgentSessionReference])` 只注册本切片新表；
 * - 导入 `AgentModule` 以消费其导出的 `AgentSessionService`
 *   （findById / listSteps；单向依赖，AgentModule 不反向依赖本模块）；
 * - 由 lead 集成时在 `app.module.ts` 的 imports 接入本模块
 *   （本切片不改 app.module.ts）。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSessionReference])],
  controllers: [AgentSessionReferenceController],
  providers: [AgentSessionReferenceService],
  exports: [AgentSessionReferenceService],
})
export class AgentSessionReferenceModule {}
