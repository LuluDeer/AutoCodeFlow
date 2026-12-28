import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentSessionGoal } from "./entities/agent-session-goal.entity";
import { AgentSessionGoalController } from "./session-goal.controller";
import { AgentSessionGoalService } from "./session-goal.service";

/**
 * Wave 21（w21-session-goal）：会话级目标模块。
 *
 * - TypeOrmModule.forFeature([AgentSessionGoal]) 只注册本切片新表；
 * - 导入 AgentModule 以消费其导出的 AgentSessionService（归属校验用）；
 * - 本文件不改 app.module.ts —— 由 lead 在集成时把本模块加入 imports。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSessionGoal])],
  controllers: [AgentSessionGoalController],
  providers: [AgentSessionGoalService],
  exports: [AgentSessionGoalService],
})
export class AgentSessionGoalModule {}
