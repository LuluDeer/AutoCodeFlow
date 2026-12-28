import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentRewindController } from "./agent-rewind.controller";
import { AgentRewindService } from "./agent-rewind.service";
import { AgentRewindCheckpoint } from "./entities/agent-rewind-checkpoint.entity";

/**
 * 会话检查点回溯与影响预览模块。
 *
 * - 通过 `TypeOrmModule.forFeature` 注册 `AgentRewindCheckpoint` 与 `AgentSession`；
 * - 单向导入 `AgentModule` 以复用其导出的 `AgentSessionService`；
 * - 审计日志经全局 `@Global() AuditModule` 按需注入（`@Optional()`）。
 */
@Module({
  imports: [
    AgentModule,
    TypeOrmModule.forFeature([AgentRewindCheckpoint, AgentSession]),
  ],
  controllers: [AgentRewindController],
  providers: [AgentRewindService],
  exports: [AgentRewindService],
})
export class AgentRewindModule {}
