import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentSession } from "../entities/agent-session.entity";
import { AgentSessionBookmarksController } from "./agent-session-bookmarks.controller";
import { AgentSessionBookmarksService } from "./agent-session-bookmarks.service";
import { AgentSessionBookmark } from "./entities/agent-session-bookmark.entity";

/**
 * FEAT-SESSION-PINS-BOOKMARKS：工作台会话置顶 / 星标 / 自定义标签独立模块。
 *
 * 依赖面：
 *  - 通过 `TypeOrmModule.forFeature` 注册本域表 `AgentSessionBookmark` 与只读参照实体
 *    `AgentSession`，不 import `AgentModule`，杜绝模块循环依赖；
 *  - `AuditService` 由全局 `@Global() AuditModule` 按需注入（`@Optional()`）。
 *
 * 由主控在 `app.module.ts` 的 `imports` 中接入本模块（本切片不改共享文件）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentSessionBookmark, AgentSession])],
  controllers: [AgentSessionBookmarksController],
  providers: [AgentSessionBookmarksService],
  exports: [AgentSessionBookmarksService],
})
export class AgentSessionBookmarksModule {}
