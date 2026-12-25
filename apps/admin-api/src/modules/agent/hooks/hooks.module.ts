import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentHooksController } from "./agent-hooks.controller";
import { AgentHooksService } from "./agent-hooks.service";
import { AgentHookRun } from "./entities/agent-hook-run.entity";
import { AgentLifecycleHook } from "./entities/agent-lifecycle-hook.entity";
import { defaultHookExecutor, HOOK_EXECUTOR } from "./hook-executor";

/**
 * Wave 21（w21-hooks）：Agent 生命周期 Hook 模块。
 *
 * - TypeOrmModule.forFeature 只注册本切片两张新表；
 * - HOOK_EXECUTOR 的 provider 用 import 的 Symbol（不是字符串字面量）；
 * - 本文件不改 app.module.ts —— 由 lead 在集成时把 AgentHooksModule 加入 imports。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentLifecycleHook, AgentHookRun])],
  controllers: [AgentHooksController],
  providers: [
    AgentHooksService,
    { provide: HOOK_EXECUTOR, useValue: defaultHookExecutor },
  ],
  exports: [AgentHooksService],
})
export class AgentHooksModule {}
