import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { McpClientServer } from "../../mcp-client/entities/mcp-client-server.entity";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { AgentToolCall } from "../entities/agent-tool-call.entity";
import { ToolSearchMicrocompactController } from "./tool-search-microcompact.controller";
import { ToolSearchMicrocompactService } from "./tool-search-microcompact.service";

/**
 * 延迟 MCP 工具 BM25 检索与 Stage-1 无损微压缩独立子模块（零迁移、零循环依赖）。
 *
 * 装配说明：
 *  - 仅依赖 `TypeOrmModule.forFeature([McpClientServer, AgentSession, AgentStep, AgentToolCall])`，
 *    不 import `AgentModule` 或 `McpClientModule`，彻底避免循环依赖；
 *  - 由编排方将 `ToolSearchMicrocompactModule` 加入 `app.module.ts` 的 `imports`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      McpClientServer,
      AgentSession,
      AgentStep,
      AgentToolCall,
    ]),
  ],
  controllers: [ToolSearchMicrocompactController],
  providers: [ToolSearchMicrocompactService],
  exports: [ToolSearchMicrocompactService],
})
export class ToolSearchMicrocompactModule {}
