import { Global, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentKillSwitchService } from "./agent-kill-switch.service";
import { KillSwitchController } from "./kill-switch.controller";
import { RuntimeKillSwitch } from "./entities/runtime-kill-switch.entity";

/**
 * Wave 19（w19-kill-switch）：Agent 全局紧急停机闸独立模块。
 *
 * 依赖面：
 *  - `forFeature([RuntimeKillSwitch])` 注册本模块唯一实体（表 runtime_kill_switches）；
 *  - AuditService 由 @Global 的 AuditModule 全局提供（AgentKillSwitchService 里
 *    @Optional 注入，缺席 fail-open）；
 *  - `@Global()`：与 LoopGuardModule 同款，lead 在 app.module.ts imports 接一次后，
 *    AgentRuntime 可直接（@Optional）注入 AgentKillSwitchService 调 `isPaused()`。
 *
 * 切片边界：本切片不改 app.module.ts / agent.module.ts，接线由 lead 统一做。
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([RuntimeKillSwitch])],
  controllers: [KillSwitchController],
  providers: [AgentKillSwitchService],
  exports: [AgentKillSwitchService],
})
export class KillSwitchModule {}
