import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentAttachmentsController } from "./agent-attachments.controller";
import { AgentAttachmentsService } from "./agent-attachments.service";
import { AgentSessionAttachment } from "./entities/agent-session-attachment.entity";
import { ReadAttachmentToolHandler } from "./read-attachment.tool-handler";

/**
 * W44-6（r78 G1）：会话附件持久化、预览下载与跨轮回读工具模块。
 *
 * - 导入 `AgentModule` 消费其导出的 `AgentSessionService`（会话存在性与归属校验）；
 * - `TypeOrmModule.forFeature([AgentSessionAttachment])` 注册新表仓储；
 * - 导出 `AgentAttachmentsService` 与 `ReadAttachmentToolHandler` 供 `ToolBinderService`
 *   通过 `ModuleRef` 惰性解析（无模块循环依赖）。
 * - 本切片不修改 `app.module.ts` / `agent.module.ts` / `tool-registry.ts`，由主 agent 统一集成。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSessionAttachment])],
  controllers: [AgentAttachmentsController],
  providers: [AgentAttachmentsService, ReadAttachmentToolHandler],
  exports: [AgentAttachmentsService, ReadAttachmentToolHandler],
})
export class AgentAttachmentsModule {}
