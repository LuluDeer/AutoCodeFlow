import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AuditModule } from "../../audit/audit.module";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { AgentToolCall } from "../entities/agent-tool-call.entity";
import { GoalControllerController } from "./goal-controller.controller";
import { GoalControllerService } from "./goal-controller.service";

/**
 * 自主目标执行控制器子模块（零循环依赖）。
 *
 * 装配说明：
 *  - 仅依赖 `TypeOrmModule.forFeature([AgentSession, AgentStep, AgentToolCall])` 与 `AuditModule`，
 *    不 import `AgentModule` 或 `AgentSessionGoalModule`，避免循环依赖；
 *  - `agent_session_goals` 扩展列由迁移 `1790000000446-AddGoalControllerFields.ts` 维护，
 *    读写均走参数化条件 SQL；
 *  - 由主装配方将 `GoalControllerModule` 加入 `app.module.ts` 的 `imports`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AgentSession, AgentStep, AgentToolCall]),
    AuditModule,
  ],
  controllers: [GoalControllerController],
  providers: [GoalControllerService],
  exports: [GoalControllerService],
})
export class GoalControllerModule {}
