import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";

import { McpClientServer } from "../mcp-client/entities/mcp-client-server.entity";
import { McpClientModule } from "../mcp-client/mcp-client.module";
import { McpHubProfile } from "./entities/mcp-hub-profile.entity";
import { McpHubController } from "./mcp-hub.controller";
import { McpHubService } from "./mcp-hub.service";

/**
 * 受控虚拟 MCP Hub 模块（Streamable-HTTP JSON-RPC 2.0 代理与凭据隔离）。
 *
 * 依赖单向无环：
 *  - 注册 `McpHubProfile` 与只读查询所需的 `McpClientServer` 仓储；
 *  - 单向 import `McpClientModule` 以复用 `McpClientService.callAgentTool`（下游凭据不出 `admin-api`）；
 *  - `AuditService`（`@Global() AuditModule`）、`AgentKillSwitchService`（`@Global() KillSwitchModule`）、
 *    `ConfigService`（`@Global() ConfigModule`）均以 `@Optional()` 注入，便于隔离单测与平滑降级。
 */
@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forFeature([McpHubProfile, McpClientServer]),
    McpClientModule,
  ],
  controllers: [McpHubController],
  providers: [McpHubService],
  exports: [McpHubService],
})
export class McpHubModule {}
