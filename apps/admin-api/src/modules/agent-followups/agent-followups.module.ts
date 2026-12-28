import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentSession } from "../agent/entities/agent-session.entity";
import { AgentFollowupTodosService } from "./agent-followup-todos.service";
import { AgentFollowupsController } from "./agent-followups.controller";
import { AgentSelfWakeService } from "./agent-self-wake.service";
import { AgentFollowupTodo } from "./entities/agent-followup-todo.entity";
import { AgentFollowupTodoDismissal } from "./entities/agent-followup-todo-dismissal.entity";
import { AgentSessionWake } from "./entities/agent-session-wake.entity";

/**
 * 跨会话可操作跟进待办与有界会话自唤醒调度独立模块。
 *
 * 依赖面：
 *  - 经 `TypeOrmModule.forFeature` 注册本域三张表与只读参照实体 `AgentSession`，
 *    不 import `AgentModule`，避免模块循环依赖；
 *  - `AuditService` 与 `LeaderGateService` 均由全局模块按 `@Optional()` 注入。
 *
 * 由主控在 `apps/admin-api/src/app.module.ts` 的 `imports` 中接入本模块（本切片不改共享文件）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      AgentFollowupTodo,
      AgentFollowupTodoDismissal,
      AgentSessionWake,
      AgentSession,
    ]),
  ],
  controllers: [AgentFollowupsController],
  providers: [AgentFollowupTodosService, AgentSelfWakeService],
  exports: [AgentFollowupTodosService, AgentSelfWakeService],
})
export class AgentFollowupsModule {}
