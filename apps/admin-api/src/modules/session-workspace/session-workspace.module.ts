import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentSession } from "../agent/entities/agent-session.entity";
import { KnowledgeBaseModule } from "../knowledge-base/knowledge-base.module";
import { SessionWorkspaceItem } from "./entities/session-workspace-item.entity";
import { SessionWorkspaceController } from "./session-workspace.controller";
import { SessionWorkspaceService } from "./session-workspace.service";

/**
 * 工作台实时会话画布与置顶产物独立模块。
 *
 * 依赖面：
 *  - 通过 `TypeOrmModule.forFeature` 注册本域实体 `SessionWorkspaceItem` 与只读参照实体
 *    `AgentSession`，不 import `AgentModule`，避免模块循环依赖；
 *  - import `KnowledgeBaseModule` 复用公开的 `KbDocService`，使 `promote(target="kb_doc")`
 *    在完整版本快照、审计与分块索引链路上直接创建知识库文档草稿；
 *  - `AuditService` 由全局 `@Global() AuditModule` 按需注入（`@Optional()`）。
 *
 * 由集成者在 `app.module.ts` 的 `imports` 中接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([SessionWorkspaceItem, AgentSession]),
    KnowledgeBaseModule,
  ],
  controllers: [SessionWorkspaceController],
  providers: [SessionWorkspaceService],
  exports: [SessionWorkspaceService],
})
export class SessionWorkspaceModule {}
