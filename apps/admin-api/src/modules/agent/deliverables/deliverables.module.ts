import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentDeliverablesController } from "./deliverables.controller";
import { AgentDeliverablesService } from "./deliverables.service";
import { AgentTurnDeliverable } from "./entities/agent-turn-deliverable.entity";

/**
 * Wave 21（w21-deliverables）：每轮交付物与工作区变更摘要模块。
 *
 * - `TypeOrmModule.forFeature([AgentTurnDeliverable])` 只注册本切片新表；
 * - 导入 AgentModule 以消费其导出的 AgentSessionService（归属校验用）；
 * - 本文件不改 app.module.ts —— 由 lead 在集成时把本模块加入 imports。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentTurnDeliverable])],
  controllers: [AgentDeliverablesController],
  providers: [AgentDeliverablesService],
  exports: [AgentDeliverablesService],
})
export class AgentDeliverablesModule {}
