import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AgentModule } from "../agent.module";
import { AgentTeamTask } from "./entities/agent-team-task.entity";
import { AgentTeamTaskController } from "./team-task.controller";
import { AgentTeamTaskService } from "./team-task.service";

/**
 * Wave 19（w19-team-task）：多 Agent 共享任务板模块。
 *
 * 装配：`AgentModule` 已导出 `AgentSessionService`（viewer 归属校验用），
 * TypeOrmModule.forFeature 注册 `AgentTeamTask` 仓库。本文件不改
 * `app.module.ts` —— 由 lead 在集成时把 `AgentTeamTaskModule` 加入 imports。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentTeamTask])],
  controllers: [AgentTeamTaskController],
  providers: [AgentTeamTaskService],
  exports: [AgentTeamTaskService],
})
export class AgentTeamTaskModule {}
