import { Global, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { SystemConfigModule } from "../config/config.module";
import { LoopGuardController } from "./loop-guard.controller";
import { LoopGuardService } from "./loop-guard.service";
import { PairLoopGuard } from "./entities/pair-loop-guard.entity";

/**
 * W17-3：A2A / 个人自动化回环防护独立模块。
 *
 * 依赖面：
 *  - `forFeature([PairLoopGuard])` 注册本模块唯一实体；
 *  - `SystemConfigModule` 提供 SystemConfigService（读 loop_guard.config 配置）；
 *  - AuditService 由 @Global 的 AuditModule 全局提供（@Optional 注入，缺席 fail-open）；
 *  - `@Global()`：A2aTaskService / PersonalAutomationsService 用 `@Optional()` 注入
 *    LoopGuardService，无需改各自模块文件。由 lead 在 app.module.ts imports 接一次即可。
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([PairLoopGuard]), SystemConfigModule],
  controllers: [LoopGuardController],
  providers: [LoopGuardService],
  exports: [LoopGuardService],
})
export class LoopGuardModule {}
