import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentSessionWorktree } from "./entities/agent-session-worktree.entity";
import { AgentSessionWorktreeController } from "./session-worktree.controller";
import {
  AgentSessionWorktreeService,
  SESSION_WORKTREE_GIT_RUNNER,
  defaultSessionWorktreeGitRunner,
} from "./session-worktree.service";

/**
 * Wave 20（w20-session-worktree）：会话隔离工作树模块。
 *
 * - TypeOrmModule.forFeature([AgentSessionWorktree]) 只注册本切片新表；
 * - 导入 AgentModule 以消费其导出的 AgentSessionService（归属校验用）；
 * - SESSION_WORKTREE_GIT_RUNNER 提供默认真 git 执行器，单测可覆盖替换；
 * - 本文件不改 app.module.ts —— 由 lead 在集成时把本模块加入 imports。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSessionWorktree])],
  controllers: [AgentSessionWorktreeController],
  providers: [
    AgentSessionWorktreeService,
    {
      provide: SESSION_WORKTREE_GIT_RUNNER,
      useValue: defaultSessionWorktreeGitRunner,
    },
  ],
  exports: [AgentSessionWorktreeService],
})
export class AgentSessionWorktreeModule {}
