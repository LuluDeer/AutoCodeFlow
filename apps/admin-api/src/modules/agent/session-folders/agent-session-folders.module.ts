import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ProjectMember } from "../../project/entities/project-member.entity";
import { Project } from "../../project/project.entity";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentSessionFoldersController } from "./agent-session-folders.controller";
import { AgentSessionFoldersService } from "./agent-session-folders.service";
import { AgentSessionFolderItem } from "./entities/agent-session-folder-item.entity";
import { AgentSessionFolder } from "./entities/agent-session-folder.entity";

/**
 * W44-7（r78 G2）：会话分组 / 项目文件夹独立模块。
 *
 * 依赖面：
 *  - 通过 `TypeOrmModule.forFeature` 直接注册本域两张新表与只读参照实体
 *    （`AgentSession`、`Project`、`ProjectMember`），不 import `AgentModule` 或
 *    `ProjectsModule`，杜绝模块循环依赖；
 *  - `AuditService` 由全局 `@Global() AuditModule` 按需注入（`@Optional()`）。
 *
 * 由集成者在 `app.module.ts` 的 `imports` 中接入本模块（本切片不改共享文件）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      AgentSessionFolder,
      AgentSessionFolderItem,
      AgentSession,
      Project,
      ProjectMember,
    ]),
  ],
  controllers: [AgentSessionFoldersController],
  providers: [AgentSessionFoldersService],
  exports: [AgentSessionFoldersService],
})
export class AgentSessionFoldersModule {}
