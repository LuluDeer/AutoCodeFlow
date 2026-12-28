import { Global, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentKillSwitchService } from "./agent-kill-switch.service";
import { KillSwitchCacheSyncService } from "./kill-switch-cache-sync.service";
import { KillSwitchController } from "./kill-switch.controller";
import { RuntimeKillSwitch } from "./entities/runtime-kill-switch.entity";

/**
 * Agent 全局紧急停机闸独立模块（含 2s TTL 缓存 + 可选 Redis Pub/Sub 跨实例失效）。
 *
 * 依赖面：
 *  - `forFeature([RuntimeKillSwitch])` 注册本模块唯一实体（表 runtime_kill_switches）；
 *  - AuditService 由 @Global 的 AuditModule 全局提供（@Optional 注入，缺席 fail-open）；
 *  - ConfigService 由 @Global 的 ConfigModule 提供给 KillSwitchCacheSyncService（@Optional，缺席退化 2s TTL）；
 *  - `@Global()`：app.module.ts 接入后，runtime / controller / trigger / subagent 可直接注入 AgentKillSwitchService。
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([RuntimeKillSwitch])],
  controllers: [KillSwitchController],
  providers: [KillSwitchCacheSyncService, AgentKillSwitchService],
  exports: [AgentKillSwitchService],
})
export class KillSwitchModule {}
