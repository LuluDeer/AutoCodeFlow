import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { SecretsCryptoModule } from "../../common/secrets/secrets-crypto.module";
import { RedisLockService } from "../../common/services/redis-lock.service";
import { SystemConfigModule } from "../config/config.module";
import { UserCredentialsModule } from "../user-credentials/user-credentials.module";
import { McpClientServer } from "./entities/mcp-client-server.entity";
import { McpClientService } from "./mcp-client.service";
import { McpHealthMonitorService } from "./mcp-health-monitor.service";
import { McpClientController } from "./mcp-client.controller";
import { McpOAuthController } from "./mcp-oauth.controller";
import { McpOAuthService } from "./mcp-oauth.service";

/**
 * R40-W2：入站 MCP 客户端模块。
 *
 * - 登记外部 MCP 服务器、secret（Bearer Token / OAuth 2.1 PKCE 加密令牌）存取、
 *   握手与工具清单缓存；
 * - 交互式 OAuth 2.1 + PKCE 授权、单次 state 回调与并发刷新租约治理；
 * - 导出 `McpClientService` / `McpHealthMonitorService` / `McpOAuthService` 供
 *   `AgentModule` 的静态桥接工具与上层编排消费。
 *
 * ## 依赖方向（防循环）
 *
 * 本模块**不**反向 import `AgentModule`；`AgentModule` 在自己的 imports 里接本模块，
 * 桥接 handler 经 ModuleRef / DI 取 `McpClientService`，单向依赖。
 *
 * 接线（`app.module.ts` 归集成方改，一行）：imports 加 `McpClientModule`。
 */
@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forFeature([McpClientServer]),
    SecretsCryptoModule,
    SystemConfigModule,
    // W3-1：凭据受控代取（单向依赖；UserCredentialsModule 不反向依赖本模块，无环）。
    UserCredentialsModule,
  ],
  controllers: [McpOAuthController, McpClientController],
  providers: [
    McpOAuthService,
    McpClientService,
    McpHealthMonitorService,
    RedisLockService,
  ],
  exports: [McpOAuthService, McpClientService, McpHealthMonitorService],
})
export class McpClientModule {}
