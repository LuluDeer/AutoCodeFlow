import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentSessionFolder } from "../agent/session-folders/entities/agent-session-folder.entity";
import { ProjectMember } from "../project/entities/project-member.entity";
import { AiDefaultsCascadeController } from "./ai-defaults-cascade.controller";
import { AiDefaultsCascadeService } from "./ai-defaults-cascade.service";
import { ProjectAiDefaults } from "./entities/project-ai-defaults.entity";
import { UserWorkbenchPref } from "./entities/user-workbench-pref.entity";

/**
 * 项目 -> 文件夹 -> 会话级联 AI 默认配置与用户工作台偏好模块。
 *
 * 依赖边界：
 *  - 通过 `TypeOrmModule.forFeature` 直接注册本域实体与只读 `AgentSessionFolder`、`ProjectMember`，
 *    不引入 `ProjectsModule`、`ModelPresetsModule` 或 `AgentSessionFoldersModule`，
 *    杜绝模块间循环依赖；
 *  - 全局 `@Global()` 的 `AuditService` 以 `@Optional()` 注入。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProjectAiDefaults,
      UserWorkbenchPref,
      AgentSessionFolder,
      ProjectMember,
    ]),
  ],
  controllers: [AiDefaultsCascadeController],
  providers: [AiDefaultsCascadeService],
  exports: [AiDefaultsCascadeService],
})
export class AiDefaultsCascadeModule {}
